import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { NowPlaying } from './api';

const run = promisify(execFile);
const POLL_MS = 12_000;
// Unit separator: never part of a track, artist or album name.
const SEP = '\u001f';

const track = (fields: Partial<NowPlaying> & Pick<NowPlaying, 'track' | 'artists'>): NowPlaying => ({
  album: null,
  spotifyTrackId: null,
  positionMs: null,
  durationMs: null,
  ...fields,
});

const trackId = (uri: string) => /track[:/]([A-Za-z0-9]{22})$/.exec(uri.trim())?.[1] ?? null;
const whole = (text: string | undefined) => (text && /^\d+$/.test(text.trim()) ? Number(text.trim()) : null);

// Windows: Spotify names its window "Artist - Title" while playing, "Spotify", "Spotify Premium" or
// "Spotify Free" while paused. Artists rarely contain " - ", titles often do ("Song - Remastered").
export function parseWindowTitle(title: string): NowPlaying | null {
  const text = title.trim();
  if (/^Spotify( Premium| Free)?$/i.test(text)) return null;
  const at = text.indexOf(' - ');
  if (at <= 0) return null;
  const artists = text.slice(0, at).trim();
  const name = text.slice(at + 3).trim();
  return artists && name ? track({ track: name, artists }) : null;
}

// macOS: the AppleScript below prints the playing track's fields joined by SEP, or nothing.
// `is running` reads the process list, so Spotify is never launched by asking.
const appleScript = `if application id "com.spotify.client" is running then
  tell application id "com.spotify.client"
    if player state is playing then
      set sep to character id 31
      return (name of current track) & sep & (artist of current track) & sep & (album of current track) & sep & (id of current track) & sep & (duration of current track) & sep & (round (player position * 1000))
    end if
  end tell
end if
return ""`;

export function parseAppleScript(output: string): NowPlaying | null {
  const [name, artists, album, id, duration, position] = output.replace(/\r?\n$/, '').split(SEP);
  if (!name?.trim()) return null;
  const durationMs = whole(duration);
  const positionMs = whole(position);
  return track({
    track: name.trim(),
    artists: artists?.trim() ?? '',
    album: album?.trim() || null,
    spotifyTrackId: id ? trackId(id) : null,
    // A position past the end means a stale answer; keep neither.
    ...(durationMs && positionMs !== null && positionMs <= durationMs ? { durationMs, positionMs } : {}),
  });
}

// Linux, playerctl: `playerctl --player=spotify metadata --format <playerctlFormat>`.
export const playerctlFormat = ['{{status}}', '{{title}}', '{{artist}}', '{{album}}', '{{mpris:trackid}}'].join(SEP);

export function parsePlayerctl(output: string): NowPlaying | null {
  const [status, name, artists, album, id] = output.replace(/\r?\n$/, '').split(SEP);
  if (status !== 'Playing' || !name?.trim()) return null;
  return track({ track: name.trim(), artists: artists?.trim() ?? '', album: album?.trim() || null, spotifyTrackId: id ? trackId(id) : null });
}

// Linux without playerctl: the MPRIS properties as `dbus-send --print-reply ... GetAll` prints them.
export function parseDbusPlayer(output: string): NowPlaying | null {
  const text = (key: string) => new RegExp(`string "${key}"\\s+variant\\s+(?:string|object path) "(.*)"`).exec(output)?.[1];
  if (text('PlaybackStatus') !== 'Playing') return null;
  const name = text('xesam:title')?.trim();
  if (!name) return null;
  const artistList = /string "xesam:artist"\s+variant\s+array \[([\s\S]*?)\]/.exec(output)?.[1] ?? '';
  const artists = [...artistList.matchAll(/string "(.*)"/g)].map((m) => m[1]).join(', ');
  const id = text('mpris:trackid');
  return track({ track: name, artists, album: text('xesam:album')?.trim() || null, spotifyTrackId: id ? trackId(id) : null });
}

let playerctlMissing = false;

async function linuxNowPlaying() {
  if (!playerctlMissing) {
    try {
      return parsePlayerctl((await run('playerctl', ['--player=spotify', 'metadata', '--format', playerctlFormat], { timeout: 5_000 })).stdout);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return null;
      playerctlMissing = true;
    }
  }
  const args = [
    '--print-reply',
    '--dest=org.mpris.MediaPlayer2.spotify',
    '/org/mpris/MediaPlayer2',
    'org.freedesktop.DBus.Properties.GetAll',
    'string:org.mpris.MediaPlayer2.Player',
  ];
  // No Spotify on the bus answers with an error exit; that only means nothing plays.
  return run('dbus-send', args, { timeout: 5_000 }).then(
    ({ stdout }) => parseDbusPlayer(stdout),
    () => null,
  );
}

// Asking the Spotify process directly avoids PowerShell's start-up cost while Spotify is closed.
async function windowsNowPlaying() {
  const { stdout: list } = await run('tasklist', ['/fi', 'imagename eq Spotify.exe', '/fo', 'csv', '/nh'], { windowsHide: true });
  if (!/"Spotify\.exe"/i.test(list)) return null;
  const script =
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process -Name Spotify -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | Select-Object -First 1 -ExpandProperty MainWindowTitle';
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 10_000 });
  return parseWindowTitle(stdout);
}

let automationDenied = false;

async function macNowPlaying() {
  if (automationDenied) return null;
  // The script names Spotify's terms, so it is only compiled while Spotify runs.
  const running = await run('pgrep', ['-x', 'Spotify']).then(
    () => true,
    () => false,
  );
  if (!running) return null;
  try {
    return parseAppleScript((await run('osascript', ['-e', appleScript], { timeout: 5_000 })).stdout);
  } catch (err) {
    // -1743: the user said no to "Sisoda wants to control Spotify"; ask again only after a restart.
    if (/-1743/.test(String((err as { stderr?: string }).stderr))) {
      automationDenied = true;
      console.warn('Spotify automation not allowed; listening detection is off until restart');
      return null;
    }
    throw err;
  }
}

function nowPlaying(): Promise<NowPlaying | null> {
  if (process.platform === 'darwin') return macNowPlaying();
  if (process.platform === 'win32') return windowsNowPlaying();
  return linuxNowPlaying();
}

let current: NowPlaying | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let notify: (playing: NowPlaying | null) => void = () => {};

const sameTrack = (a: NowPlaying | null, b: NowPlaying | null) => a?.track === b?.track && a?.artists === b?.artists;

async function poll() {
  let next: NowPlaying | null = null;
  try {
    next = await nowPlaying();
  } catch (err) {
    console.error('Reading what Spotify plays failed', err);
  }
  const changed = !sameTrack(next, current);
  current = next;
  if (changed) notify(current);
}

export function startSpotifyDetection(callback: (playing: NowPlaying | null) => void) {
  notify = callback;
  if (timer) return;
  void poll();
  timer = setInterval(() => void poll(), POLL_MS);
}

export function stopSpotifyDetection() {
  if (timer) clearInterval(timer);
  timer = null;
  if (current) {
    current = null;
    notify(null);
  }
}

export const spotifyNowPlaying = () => current;
