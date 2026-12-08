import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CustomGame, GameState } from './api';
import { saveSettings, settings } from './settings';

const run = promisify(execFile);

// Executable names (lower case, as the process list shows them) of widely played games.
const knownGames: Record<string, string> = {
  'cs2.exe': 'Counter-Strike 2',
  'cs2': 'Counter-Strike 2',
  'valorant-win64-shipping.exe': 'VALORANT',
  'league of legends.exe': 'League of Legends',
  'leagueoflegends': 'League of Legends',
  'dota2.exe': 'Dota 2',
  'dota2': 'Dota 2',
  'fortniteclient-win64-shipping.exe': 'Fortnite',
  'r5apex.exe': 'Apex Legends',
  'r5apex_dx12.exe': 'Apex Legends',
  'overwatch.exe': 'Overwatch 2',
  'rocketleague.exe': 'Rocket League',
  'gta5.exe': 'Grand Theft Auto V',
  'gta5_enhanced.exe': 'Grand Theft Auto V',
  'rdr2.exe': 'Red Dead Redemption 2',
  'minecraft.windows.exe': 'Minecraft',
  'robloxplayerbeta.exe': 'Roblox',
  'robloxplayer': 'Roblox',
  'eldenring.exe': 'ELDEN RING',
  'cyberpunk2077.exe': 'Cyberpunk 2077',
  'bg3.exe': "Baldur's Gate 3",
  'bg3_dx11.exe': "Baldur's Gate 3",
  'witcher3.exe': 'The Witcher 3: Wild Hunt',
  'pubg.exe': 'PUBG: BATTLEGROUNDS',
  'tslgame.exe': 'PUBG: BATTLEGROUNDS',
  'rainbowsix.exe': 'Rainbow Six Siege',
  'rainbowsix_vulkan.exe': 'Rainbow Six Siege',
  'cod.exe': 'Call of Duty',
  'cod24-cod.exe': 'Call of Duty',
  'destiny2.exe': 'Destiny 2',
  'eurotrucks2.exe': 'Euro Truck Simulator 2',
  'amtrucks.exe': 'American Truck Simulator',
  'terraria.exe': 'Terraria',
  'terraria': 'Terraria',
  'stardew valley.exe': 'Stardew Valley',
  'stardewvalley': 'Stardew Valley',
  'among us.exe': 'Among Us',
  'hollow_knight.exe': 'Hollow Knight',
  'hollow knight': 'Hollow Knight',
  'factorio.exe': 'Factorio',
  'factorio': 'Factorio',
  'rimworldwin64.exe': 'RimWorld',
  'valheim.exe': 'Valheim',
  'rust.exe': 'Rust',
  'rustclient.exe': 'Rust',
  'deadbydaylight-win64-shipping.exe': 'Dead by Daylight',
  'phasmophobia.exe': 'Phasmophobia',
  'lethal company.exe': 'Lethal Company',
  'helldivers2.exe': 'HELLDIVERS 2',
  'palworld-win64-shipping.exe': 'Palworld',
  'marvel-win64-shipping.exe': 'Marvel Rivals',
  'thefinals.exe': 'THE FINALS',
  'warframe.x64.exe': 'Warframe',
  'pathofexile_x64.exe': 'Path of Exile',
  'pathofexile_x64steam.exe': 'Path of Exile',
  'pathofexile2.exe': 'Path of Exile 2',
  'diablo iv.exe': 'Diablo IV',
  'wow.exe': 'World of Warcraft',
  'world of warcraft': 'World of Warcraft',
  'hearthstone.exe': 'Hearthstone',
  'hearthstone': 'Hearthstone',
  'sc2_x64.exe': 'StarCraft II',
  'ffxiv_dx11.exe': 'FINAL FANTASY XIV',
  'genshinimpact.exe': 'Genshin Impact',
  'starrail.exe': 'Honkai: Star Rail',
  'zenlesszonezero.exe': 'Zenless Zone Zero',
  'osu!.exe': 'osu!',
  'tft.exe': 'Teamfight Tactics',
  'fc25.exe': 'EA SPORTS FC 25',
  'fc26.exe': 'EA SPORTS FC 26',
  'nba2k25.exe': 'NBA 2K25',
  'forzahorizon5.exe': 'Forza Horizon 5',
  'f1_24.exe': 'F1 24',
  'satisfactory.exe': 'Satisfactory',
  'subnautica.exe': 'Subnautica',
  'deeprockgalactic.exe': 'Deep Rock Galactic',
  'fsd-win64-shipping.exe': 'Deep Rock Galactic',
  'sea of thieves.exe': 'Sea of Thieves',
  'sotgame.exe': 'Sea of Thieves',
  'portal2.exe': 'Portal 2',
  'portal2_linux': 'Portal 2',
  'hl2.exe': 'Half-Life 2',
  'tf_win64.exe': 'Team Fortress 2',
  'tf_linux64': 'Team Fortress 2',
  'metin2client.exe': 'Metin2',
  'knight online client.exe': 'Knight Online',
  'knightonline.exe': 'Knight Online',
  'wolfteam.bin': 'Wolfteam',
  'zula.exe': 'Zula',
  'pes2021.exe': 'eFootball PES 2021',
  'efootball.exe': 'eFootball',
};

const POLL_MS = 15_000;
let current: string | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let notify: (name: string | null) => void = () => {};
const processListeners = new Set<(processes: string[]) => void>();

// Other checks that need the running programs (streamer mode) read each poll's list.
export function onProcessList(listener: (processes: string[]) => void) {
  processListeners.add(listener);
}

// The executable names of running programs, deduplicated.
export async function runningProcesses(): Promise<string[]> {
  const names =
    process.platform === 'win32'
      ? (await run('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 })).stdout
          .split(/\r?\n/)
          .map((line) => /^"([^"]+)"/.exec(line)?.[1] ?? '')
      : (await run('ps', ['-A', '-o', process.platform === 'darwin' ? 'comm=' : 'args='], { maxBuffer: 8 * 1024 * 1024 })).stdout
          .split('\n')
          // Linux args start with the command; Wine games show a Windows path.
          .map((line) => (process.platform === 'darwin' ? line.trim() : (line.trim().split(' ')[0] ?? '')).split(/[\\/]/).pop() ?? '');
  return [...new Set(names.filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function detect(processes: string[]) {
  const custom = new Map((settings.customGames ?? []).map((g) => [g.process.toLowerCase(), g.name]));
  for (const process of processes) {
    const key = process.toLowerCase();
    const name = custom.get(key) ?? knownGames[key];
    if (name) return name;
  }
  return null;
}

async function poll() {
  try {
    const processes = await runningProcesses();
    for (const listener of processListeners) listener(processes);
    const next = detect(processes);
    if (next === current) return;
    current = next;
    notify(current);
  } catch (err) {
    console.error('Listing running programs failed', err);
  }
}

export function startGameDetection(callback: (name: string | null) => void) {
  notify = callback;
  if (timer) return;
  void poll();
  timer = setInterval(() => void poll(), POLL_MS);
}

// Nobody is listening, so the next start reads the list afresh instead of reporting a stale game.
export function stopGameDetection() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  current = null;
  for (const listener of processListeners) listener([]);
}

export const gameState = (): GameState => ({ current, custom: settings.customGames ?? [] });

const validGame = (game: unknown): game is CustomGame => {
  const { process, name } = (game ?? {}) as Partial<CustomGame>;
  return typeof process === 'string' && typeof name === 'string' && process.trim().length > 0 && process.length <= 260 && name.trim().length > 0 && name.length <= 64;
};

export async function setCustomGames(games: unknown): Promise<GameState> {
  if (!Array.isArray(games) || games.length > 200 || !games.every(validGame)) throw new Error('Invalid game list');
  saveSettings({ customGames: games.map((g) => ({ process: g.process.trim(), name: g.name.trim() })) });
  await poll();
  return gameState();
}
