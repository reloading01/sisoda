import { execFileSync } from 'node:child_process';
import { expect, type Page } from '@playwright/test';

export const admin = { email: 'yonetici@ornek.test', username: 'yonetici', password: 'sisli-oda-123' };
export const member = { email: 'uye@ornek.test', username: 'uye', password: 'uye-sifresi-456' };

export async function register(page: Page, user: typeof admin, code: string) {
  await page.goto(`/register?code=${code}`);
  await page.getByLabel('E-posta').fill(user.email);
  await page.getByLabel('Kullanıcı adı').fill(user.username);
  await page.getByLabel('Şifre').fill(user.password);
  await page.getByLabel('Doğum yılı').fill(String(new Date().getUTCFullYear() - 30));
  await page.getByRole('checkbox', { name: /kabul ediyorum/ }).check();
  await page.getByRole('button', { name: 'Hesap oluştur' }).click();
}

// The e2e stack sends mail to its own Mailpit (UI/API on host port 18025).
const mailpit = 'http://localhost:18025/api/v1';

export async function latestMailLink(to: string, path: string) {
  let link: string | undefined;
  await expect
    .poll(async () => {
      const search = await fetch(`${mailpit}/search?query=${encodeURIComponent(`to:"${to}"`)}`).then((r) => r.json());
      for (const summary of search.messages ?? []) {
        const message = await fetch(`${mailpit}/message/${summary.ID}`).then((r) => r.json());
        const match = (message.Text as string).match(new RegExp(`https?://[^\\s]*${path}\\?token=[\\w-]+`));
        if (match) {
          link = match[0];
          return true;
        }
      }
      return false;
    })
    .toBe(true);
  const url = new URL(link!);
  return `${url.pathname}${url.search}`;
}

// The page sends the token after it renders, so leaving at `load` could skip the verification.
export async function verifyEmail(page: Page, email: string) {
  await page.goto(await latestMailLink(email, '/verify-email'));
  await expect(page.getByText('E-posta adresin doğrulandı.')).toBeVisible();
}

const e2eCompose = ['compose', '-p', 'sisoda-e2e', '-f', 'docker-compose.yml', '-f', 'e2e/compose.e2e.yml'];

// Each spec file logs in several users from one IP; clearing the counters keeps the per-IP login
// limit (meant for real users) from failing later files. Only the isolated test stack is touched.
export function resetRateLimits() {
  execFileSync('docker', [
    ...e2eCompose,
    'exec',
    '-T',
    'redis',
    'sh',
    '-c',
    "redis-cli --scan --pattern 'sisoda-rl-*' | xargs -r redis-cli del",
  ]);
}

// Runs SQL against the isolated test stack's database, for state no API can create.
export function sql(statement: string) {
  return execFileSync('docker', [...e2eCompose, 'exec', '-T', 'postgres', 'psql', '-U', 'sisoda', '-d', 'sisoda', '-Atc', statement]).toString().trim();
}

export function redisKeyExists(key: string) {
  return execFileSync('docker', [...e2eCompose, 'exec', '-T', 'redis', 'redis-cli', 'EXISTS', key]).toString().trim() === '1';
}

// Runs a redis-cli command against the isolated test stack, to move game deadlines without waiting.
export function redisCli(...args: string[]) {
  return execFileSync('docker', [...e2eCompose, 'exec', '-T', 'redis', 'redis-cli', ...args]).toString().trim();
}

// What e2e/discord-mock.mjs saw of the Sisoda bot: 429s sent, message pages served, guilds left.
export function discordMockCalls(): { throttled: number; pages: number; leaves: number } {
  const script = "fetch('http://localhost:8080/_calls').then((r) => r.text()).then(console.log)";
  return JSON.parse(execFileSync('docker', [...e2eCompose, 'exec', '-T', 'discord-mock', 'node', '-e', script]).toString());
}

// The FCM messages e2e/fcm-mock.mjs was sent so far: device token and data fields.
export function fcmMessages(): { token: string; data: Record<string, string>; android: { priority: string } }[] {
  const script = "fetch('http://localhost:8080/_messages').then((r) => r.text()).then(console.log)";
  return JSON.parse(execFileSync('docker', [...e2eCompose, 'exec', '-T', 'fcm-mock', 'node', '-e', script]).toString());
}

export function apiEnv(name: string) {
  return execFileSync('docker', [...e2eCompose, 'exec', '-T', 'api', 'printenv', name]).toString().trim();
}

export function apiLog() {
  return execFileSync('docker', [...e2eCompose, 'logs', '--no-log-prefix', 'api'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

export function setupCodeFromLog() {
  const log = execFileSync(
    'docker',
    ['compose', '-p', 'sisoda-e2e', '-f', 'docker-compose.yml', '-f', 'e2e/compose.e2e.yml', 'logs', 'api'],
    { encoding: 'utf8' },
  );
  const codes = [...log.matchAll(/kurulum kodu: ([\w-]+)/g)];
  const code = codes.at(-1)?.[1];
  if (!code) throw new Error('setup code not found in the api log');
  return code;
}

export async function login(page: Page, identifier: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('E-posta veya kullanıcı adı').fill(identifier);
  await page.getByLabel('Şifre').fill(password);
  await page.getByRole('button', { name: 'Giriş yap', exact: true }).click();
}

// Logs in and waits for the app shell.
export async function loginAs(page: Page, user: { email: string; password: string }) {
  await login(page, user.email, user.password);
  await expect(page).toHaveURL(/\/app$/);
}

// Opens a page and waits for its socket.io CONNECT packet: the server joins the socket's rooms before
// sending it, so events emitted after this reach the page.
export async function gotoLive(page: Page, url: string) {
  const connected = page
    .waitForEvent('websocket')
    .then((ws) => ws.waitForEvent('framereceived', { predicate: (frame) => String(frame.payload).startsWith('40') }));
  await page.goto(url);
  await connected;
}
