import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// A recorded voice as the microphone (the default fake beep is removed by noise suppression), and clips on.
test.use({
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${join(process.cwd(), 'e2e/fixtures/speech.wav')}`,
    ],
  },
});
test.describe.configure({ mode: 'serial' });

let host: Page;
let guest: Page;
let serverId = '';
let voiceId = '';
let textId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript(() => localStorage.setItem('sisoda-voice', JSON.stringify({ clipsEnabled: true })));
  await loginAs(page, user);
  return page;
}

const panel = (page: Page) => page.getByRole('region', { name: 'Ses bağlantısı' });

async function joinVoice(page: Page) {
  await page.goto(`/app/servers/${serverId}/${voiceId}`);
  await page.getByRole('button', { name: 'Katıl' }).click();
  await expect(panel(page).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 20_000 });
}

// The loudest level the page's remote audio reaches over a second; silence when frames can't be decrypted.
function remoteAudioLevel(page: Page) {
  return page.evaluate(async () => {
    const elements = [...document.querySelectorAll('audio')].filter((a) => a.srcObject instanceof MediaStream);
    const ctx = new AudioContext();
    const analysers = elements.map((a) => {
      const analyser = ctx.createAnalyser();
      ctx.createMediaStreamSource(a.srcObject as MediaStream).connect(analyser);
      return analyser;
    });
    let peak = 0;
    const samples = new Float32Array(2048);
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      for (const analyser of analysers) {
        analyser.getFloatTimeDomainData(samples);
        for (const s of samples) peak = Math.max(peak, Math.abs(s));
      }
    }
    await ctx.close();
    return peak;
  });
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  host = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const { server } = await (await host.request.post('/api/servers', { data: { name: 'Ses Ekleri' } })).json();
  serverId = server.id;
  voiceId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id;
  textId = server.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  const { invite } = await (await host.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test.afterAll(async () => {
  await host.request.delete(`/api/servers/${serverId}`);
  await host.context().close();
  await guest.context().close();
});

test('a client without end-to-end encryption gets no voice token', async () => {
  const refused = await host.request.post(`/api/voice/${voiceId}/token`);
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error.message).toContain('Uçtan uca şifreleme');
  expect((await host.request.post(`/api/voice/${voiceId}/token`, { data: { e2ee: true } })).ok()).toBe(true);
});

// The room's verification code, from the lock's tooltip.
const e2eeCode = async (page: Page) =>
  ((await page.locator('header').getByRole('img', { name: 'Uçtan uca şifreli' }).getAttribute('title')) ?? '').replace('Doğrulama kodu: ', '');

test('voice is end-to-end encrypted: both sides share one key and still hear each other', async () => {
  await joinVoice(host);
  await joinVoice(guest);
  for (const page of [host, guest]) {
    await expect(panel(page).getByRole('img', { name: 'Uçtan uca şifreli' })).toBeVisible({ timeout: 15_000 });
  }
  const codes: string[] = [];
  for (const page of [host, guest]) {
    codes.push(await e2eeCode(page));
  }
  expect(codes[0]).toMatch(/^\d{5} \d{5}$/);
  expect(codes[1]).toBe(codes[0]);
  // Decrypted speech is loud; frames that failed to decrypt would play as silence.
  await expect.poll(() => remoteAudioLevel(guest), { timeout: 15_000 }).toBeGreaterThan(0.05);
});

test('a voice channel status shows in the channel list and goes when the room empties', async () => {
  await host.locator('header').getByRole('button', { name: 'Durum ekle' }).click();
  const dialog = host.getByRole('dialog', { name: 'Ses kanalı durumu' });
  await dialog.getByLabel('Durum').fill('Ders çalışıyoruz');
  await dialog.getByRole('button', { name: 'Kaydet' }).click();
  await expect(guest.getByRole('navigation', { name: 'Kanallar' }).getByText('Ders çalışıyoruz')).toBeVisible();
  const states = await (await guest.request.get(`/api/servers/${serverId}/voice`)).json();
  const room = states.channels.find((c: { channelId: string }) => c.channelId === voiceId);
  expect(room.status).toBe('Ders çalışıyoruz');
  expect(Date.parse(room.activeSince)).toBeLessThanOrEqual(Date.now());
});

// A running activity is a tile on the stage, named like the label in its corner.
const activityTile = (page: Page, name: string | RegExp) => page.getByRole('listitem', { name });

async function openActivity(page: Page, option: RegExp) {
  await page.getByRole('button', { name: 'Etkinlikler' }).click();
  const dialog = page.getByRole('dialog', { name: 'Etkinlik başlat' });
  // The radio is visually hidden; people pick the card around it.
  await dialog.locator('label').filter({ hasText: option }).click();
  await expect(dialog.getByRole('radio', { name: option })).toBeChecked();
  return dialog;
}

test('Dört Taş: two players sit down, drop discs and the win shows', async () => {
  await (await openActivity(host, /Dört Taş/)).getByRole('button', { name: 'Başlat' }).click();
  const hostGame = activityTile(host, 'Dört Taş');
  const guestGame = activityTile(guest, 'Dört Taş');
  // The starter may already be seated; the host sits first so it plays red and moves first.
  await expect(hostGame.getByRole('status')).toHaveText(/^(Oyuncu bekleniyor|Rakip bekleniyor)$/);
  if ((await hostGame.getByRole('status').textContent()) === 'Oyuncu bekleniyor') await hostGame.getByRole('button', { name: 'Otur' }).click();
  await expect(guestGame.getByRole('status')).toHaveText('Rakip bekleniyor');
  await guestGame.getByRole('button', { name: 'Otur' }).click();
  await expect(hostGame.getByRole('status')).toHaveText('Sıra sende');
  const column = (game: typeof hostGame, n: number) => game.getByRole('button', { name: `${n}. sütun`, exact: true });
  // The guest can't drop out of turn.
  await expect(column(guestGame, 1)).toHaveAttribute('aria-disabled', 'true');
  for (const [game, n] of [
    [hostGame, 1],
    [guestGame, 2],
    [hostGame, 1],
    [guestGame, 2],
    [hostGame, 1],
    [guestGame, 2],
    [hostGame, 1],
  ] as const) {
    await expect(column(game, n)).toHaveAttribute('aria-disabled', 'false');
    await column(game, n).click();
  }
  await expect(guestGame.getByRole('status')).toHaveText(`${admin.username} kazandı`);
  await expect(hostGame.getByRole('status')).toHaveText('Kazandın');
  await expect(guestGame.getByText('Skor: kırmızı 1, sarı 0')).toBeAttached();
  await expect(hostGame.getByRole('button', { name: 'Yeni raund' })).toBeVisible();
  const { activity } = await (await guest.request.get(`/api/voice/${voiceId}/activity`)).json();
  expect(activity).toMatchObject({ kind: 'connect4', winner: 0, score: [1, 0] });
  expect(activity.winLine).toHaveLength(4);
  await hostGame.getByRole('button', { name: 'Etkinliği bitir' }).click();
  await expect(guestGame).toHaveCount(0);
});

test('Çiz Bil: players join, the drawer picks a word and a right guess scores', async () => {
  const dialog = await openActivity(host, /Çiz Bil/);
  await dialog.getByText('Türkçe', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Başlat' }).click();
  const hostGame = activityTile(host, 'Çiz Bil');
  const guestGame = activityTile(guest, 'Çiz Bil');
  for (const game of [hostGame, guestGame]) {
    await expect(game.getByText('Oyuncular toplanıyor')).toBeVisible();
    const join = game.getByRole('button', { name: 'Katıl' });
    if (await join.isVisible()) await join.click();
    await expect(game.getByRole('button', { name: 'Ayrıl' })).toBeVisible();
  }
  await hostGame.getByRole('button', { name: 'Başlat' }).click();

  const words = (game: typeof hostGame) => game.getByRole('group', { name: 'Bir kelime seç' });
  await expect.poll(async () => (await words(hostGame).isVisible()) || (await words(guestGame).isVisible())).toBe(true);
  const hostDraws = await words(hostGame).isVisible();
  const [drawerGame, guesserGame] = hostDraws ? [hostGame, guestGame] : [guestGame, hostGame];
  const [drawerName, guesserName] = hostDraws ? [admin.username, member.username] : [member.username, admin.username];
  await expect(words(drawerGame).getByRole('button')).toHaveCount(3);
  await expect(guesserGame.getByText(`${drawerName} kelime seçiyor`)).toBeVisible();
  const word = ((await words(drawerGame).getByRole('button').first().textContent()) ?? '').trim();
  await words(drawerGame).getByRole('button', { name: word, exact: true }).click();
  await expect(drawerGame.getByText(`Çizdiğin kelime: ${word}`)).toBeAttached();

  const input = guesserGame.getByRole('textbox', { name: 'Tahminin' });
  await expect(input).toBeEnabled();
  await input.fill('qxq');
  await input.press('Enter');
  await expect(drawerGame.getByRole('log', { name: 'Tahminler' })).toContainText('qxq');
  await input.fill(word);
  await input.press('Enter');
  await expect(drawerGame.getByRole('log', { name: 'Tahminler' })).toContainText(`${guesserName} bildi!`);
  const row = guesserGame.getByRole('list', { name: 'Puan durumu' }).getByRole('listitem').filter({ hasText: guesserName });
  await expect(row.getByRole('img', { name: 'Bildi' })).toBeVisible();
  await expect(input).toBeDisabled();
  const { activity } = await (await guest.request.get(`/api/voice/${voiceId}/activity`)).json();
  expect(activity.guessed).toHaveLength(1);
  expect(activity.scores[activity.guessed[0]]).toBeGreaterThan(0);
  await hostGame.getByRole('button', { name: 'Etkinliği bitir' }).click();
  await expect(guestGame).toHaveCount(0);
});

test('watch together keeps play and pause in step', async () => {
  const dialog = await openActivity(host, /Birlikte izle/);
  await dialog.getByRole('textbox', { name: 'YouTube bağlantısı' }).fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  await dialog.getByRole('button', { name: 'Başlat' }).click();
  const hostWatch = activityTile(host, `YouTube · ${admin.username}`);
  const guestWatch = activityTile(guest, `YouTube · ${admin.username}`);
  await expect(guestWatch.locator('iframe')).toHaveAttribute('src', /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?enablejsapi=1/);
  // The player's controls show while the pointer is over the tile.
  await guestWatch.hover();
  await expect(guestWatch.getByRole('button', { name: 'Duraklat' })).toBeVisible();
  await hostWatch.hover();
  await hostWatch.getByRole('button', { name: 'Duraklat' }).click();
  await expect(guestWatch.getByRole('button', { name: 'Oynat' })).toBeVisible();
  const { activity } = await (await guest.request.get(`/api/voice/${voiceId}/activity`)).json();
  expect(activity).toMatchObject({ kind: 'watch', videoId: 'dQw4w9WgXcQ', playing: false });
  await hostWatch.getByRole('button', { name: 'Etkinliği bitir' }).click();
  await expect(guestWatch).toHaveCount(0);
});

test('a clip of the room goes to the channel, and people can opt out of clips', async () => {
  await host.getByRole('button', { name: 'Klip al (son 30 saniye)' }).click();
  const dialog = host.getByRole('dialog', { name: 'Klip hazır' });
  await dialog.getByRole('button', { name: 'Kanala gönder' }).click();
  await expect(dialog.getByText('Klip kanala gönderildi.')).toBeVisible({ timeout: 15_000 });
  const { messages } = await (await guest.request.get(`/api/channels/${voiceId}/messages`)).json();
  const clip = messages.find((m: { attachments: { contentType: string }[] }) => m.attachments.length > 0);
  expect(clip.attachments[0].contentType).toMatch(/^(audio|video)\/webm/);
  await dialog.getByRole('button', { name: 'Kapat' }).click();

  expect((await guest.request.patch('/api/users/me', { data: { allowClips: false } })).ok()).toBe(true);
  // allowClips is re-read with the room state, which the next voice:self from the guest refreshes.
  await guest.getByRole('region', { name: 'Kullanıcı paneli' }).getByRole('button', { name: 'Mikrofonu kapat' }).first().click();
  await expect
    .poll(async () => {
      const states = await (await host.request.get(`/api/servers/${serverId}/voice`)).json();
      const room = states.channels.find((c: { channelId: string }) => c.channelId === voiceId);
      return room.participants.find((p: { user: { username: string } }) => p.user.username === member.username)?.allowClips;
    })
    .toBe(false);
  expect((await guest.request.patch('/api/users/me', { data: { allowClips: true } })).ok()).toBe(true);
});

test('the status is cleared once everyone left', async () => {
  for (const page of [host, guest]) await panel(page).getByRole('button', { name: 'Bağlantıyı kes' }).click();
  await expect
    .poll(async () => {
      const states = await (await host.request.get(`/api/servers/${serverId}/voice`)).json();
      return states.channels.find((c: { channelId: string }) => c.channelId === voiceId)?.status ?? null;
    })
    .toBeNull();
  // Out of the room, only someone who manages channels could set it, and not while it is empty.
  expect((await guest.request.put(`/api/voice/${voiceId}/status`, { data: { status: 'x' } })).status()).toBe(403);
});

test('streamer mode hides invite links, in chat too', async () => {
  const { invite } = await (await host.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  const link = `${new URL(host.url()).origin}/davet/${invite.code}`;
  await host.request.post(`/api/channels/${textId}/messages`, { data: { content: `gel ${link}` } });
  await host.goto(`/app/servers/${serverId}/${textId}`);
  await expect(host.getByRole('link', { name: link })).toBeVisible();

  await host.goto('/app/settings/streamer');
  await host.getByRole('switch', { name: 'Yayıncı modunu aç' }).check();
  await expect(host.getByRole('status').filter({ hasText: 'Yayıncı modu açık' })).toBeVisible();
  await host.goto(`/app/servers/${serverId}/${textId}`);
  await expect(host.getByText('Davet bağlantısı (yayıncı modunda gizli)')).toBeVisible();
  await expect(host.getByText(invite.code)).toHaveCount(0);
  await host.goto(`/app/servers/${serverId}/settings/invites`);
  await expect(host.getByText('••••••').first()).toBeVisible();
  await host.goto('/app/settings/streamer');
  await host.getByRole('switch', { name: 'Yayıncı modunu aç' }).uncheck();
});

test('a newcomer whose hellos are lost and who makes its own key still ends up on the room key', async ({ browser }) => {
  await joinVoice(guest);
  await expect(panel(guest).getByRole('img', { name: 'Uçtan uca şifreli' })).toBeVisible({ timeout: 15_000 });
  // The admin's id is older than the member's, so after the unanswered hellos the admin makes a key of its own.
  const newcomer = await (await browser.newContext()).newPage();
  await newcomer.routeWebSocket(/\/socket\.io\//, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      if (typeof message === 'string' && message.includes('"e2ee:hello"')) return;
      server.send(message);
    });
  });
  await loginAs(newcomer, admin);
  await joinVoice(newcomer);
  const codes: string[] = [];
  for (const page of [guest, newcomer]) {
    await expect(panel(page).getByRole('img', { name: 'Uçtan uca şifreli' })).toBeVisible({ timeout: 15_000 });
  }
  await expect
    .poll(
      async () => {
        codes.length = 0;
        for (const page of [guest, newcomer]) {
          codes.push(await e2eeCode(page));
        }
        return codes[0] === codes[1];
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  await expect.poll(() => remoteAudioLevel(guest), { timeout: 15_000 }).toBeGreaterThan(0.05);
  await panel(guest).getByRole('button', { name: 'Bağlantıyı kes' }).click();
  await newcomer.context().close();
});

test('the voice chat button shows unread messages and mentions while the chat is closed', async ({ browser }) => {
  const viewer = await signedIn(browser, member);
  const viewerId = (await (await viewer.request.get('/api/users/me')).json()).user.id as string;
  await viewer.goto(`/app/servers/${serverId}/${voiceId}`);
  const chat = viewer.locator('header').getByRole('button', { name: /^Sohbet/ });
  // Earlier tests left messages here; opening the chat reads them.
  await chat.click();
  await expect(viewer.getByRole('log', { name: 'Mesajlar' })).toBeVisible();
  await expect(chat).toHaveAccessibleName('Sohbet');
  await chat.click();
  await expect(chat).toHaveAttribute('aria-expanded', 'false');

  const send = (content: string) => host.request.post(`/api/channels/${voiceId}/messages`, { data: { content } });
  expect((await send('Sesteki sohbete bir not')).ok()).toBe(true);
  await expect(chat).toHaveAccessibleName('Sohbeti aç, okunmamış mesajlar var');
  expect((await send(`<@${viewerId}> sen de gel`)).ok()).toBe(true);
  await expect(chat).toHaveAccessibleName('Sohbeti aç, 1 bahsetme');
  await expect(chat).toHaveText('1');

  await chat.click();
  await expect(viewer.getByRole('log', { name: 'Mesajlar' }).getByText('sen de gel')).toBeVisible();
  await chat.click();
  await expect(chat).toHaveAccessibleName('Sohbet');
  await viewer.context().close();
});
