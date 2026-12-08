import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAppleScript, parseDbusPlayer, parsePlayerctl, parseWindowTitle, playerctlFormat } from '../src/spotify.ts';

const SEP = '\u001f';
const bare = { album: null, spotifyTrackId: null, positionMs: null, durationMs: null };

test('a Windows title splits into artist and title at the first dash', () => {
  assert.deepEqual(parseWindowTitle('Barış Manço - Gülpembe\r\n'), { ...bare, track: 'Gülpembe', artists: 'Barış Manço' });
  assert.deepEqual(parseWindowTitle('Queen - Bohemian Rhapsody - Remastered 2011'), {
    ...bare,
    track: 'Bohemian Rhapsody - Remastered 2011',
    artists: 'Queen',
  });
});

test('a paused or idle Spotify window means nothing plays', () => {
  for (const title of ['Spotify', 'Spotify Premium', 'Spotify Free', '', '\r\n', 'Advertisement', ' - Song', 'Artist - ']) {
    assert.equal(parseWindowTitle(title), null, JSON.stringify(title));
  }
});

test('the AppleScript answer carries album, link and progress', () => {
  const out = ['Gülpembe', 'Barış Manço', 'Sözüm Meclisten Dışarı', 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', '245000', '61000'].join(SEP);
  assert.deepEqual(parseAppleScript(`${out}\n`), {
    track: 'Gülpembe',
    artists: 'Barış Manço',
    album: 'Sözüm Meclisten Dışarı',
    spotifyTrackId: '4uLU6hMCjMI75M1A2tKUQC',
    positionMs: 61000,
    durationMs: 245000,
  });
});

test('an empty AppleScript answer, a local file or a stale position stays safe', () => {
  assert.equal(parseAppleScript('\n'), null);
  const local = parseAppleScript(['Demo', 'Me', '', 'spotify:local:Me::Demo:120', '120000', '500000'].join(SEP));
  assert.deepEqual(local, { ...bare, track: 'Demo', artists: 'Me' });
});

test('playerctl output is read only while playing', () => {
  assert.equal(playerctlFormat.split(SEP).length, 5);
  const playing = ['Playing', 'Gülpembe', 'Barış Manço', 'Sözüm Meclisten Dışarı', '/com/spotify/track/4uLU6hMCjMI75M1A2tKUQC'].join(SEP);
  assert.deepEqual(parsePlayerctl(`${playing}\n`), {
    ...bare,
    track: 'Gülpembe',
    artists: 'Barış Manço',
    album: 'Sözüm Meclisten Dışarı',
    spotifyTrackId: '4uLU6hMCjMI75M1A2tKUQC',
  });
  assert.equal(parsePlayerctl(['Paused', 'Gülpembe', 'Barış Manço', '', ''].join(SEP)), null);
});

test('dbus-send GetAll output gives the track and every artist', () => {
  const reply = `method return time=1.2 sender=:1.80 -> destination=:1.99 serial=5 reply_serial=2
   array [
      dict entry(
         string "PlaybackStatus"
         variant             string "Playing"
      )
      dict entry(
         string "Metadata"
         variant             array [
               dict entry(
                  string "mpris:trackid"
                  variant                      object path "/com/spotify/track/4uLU6hMCjMI75M1A2tKUQC"
               )
               dict entry(
                  string "xesam:album"
                  variant                      string "Duets"
               )
               dict entry(
                  string "xesam:artist"
                  variant                      array [
                        string "Sezen Aksu"
                        string "Tarkan"
                     ]
               )
               dict entry(
                  string "xesam:title"
                  variant                      string "Şımarık"
               )
            ]
      )
   ]`;
  assert.deepEqual(parseDbusPlayer(reply), {
    ...bare,
    track: 'Şımarık',
    artists: 'Sezen Aksu, Tarkan',
    album: 'Duets',
    spotifyTrackId: '4uLU6hMCjMI75M1A2tKUQC',
  });
  assert.equal(parseDbusPlayer(reply.replace('"Playing"', '"Paused"')), null);
});
