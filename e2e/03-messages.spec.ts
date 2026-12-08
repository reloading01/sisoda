import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Runs after 01/02, which create the admin and member accounts.
test.describe.configure({ mode: 'serial' });

let adminPage: Page;
let memberPage: Page;
let serverId = '';
let generalId = '';
let otherId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
const composer = (page: Page) => page.getByRole('textbox', { name: 'Mesaj' });
const messageBy = (page: Page, username: string, text: string | RegExp) =>
  log(page)
    .getByRole('article', { name: `${username} mesajı` })
    .filter({ hasText: text });

async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press('Enter');
}

async function openActions(page: Page, message: ReturnType<typeof messageBy>) {
  await message.hover();
  await message.click({ position: { x: 5, y: 5 } });
  return message.getByRole('toolbar', { name: 'Mesaj işlemleri' });
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
  memberPage = await signedIn(browser, member);
  const created = await adminPage.request.post('/api/servers', { data: { name: 'Mesaj Odası' } });
  const { server } = await created.json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const other = await adminPage.request.post(`/api/servers/${serverId}/channels`, {
    data: { name: 'sohbet', type: 'TEXT', categoryId: null },
  });
  otherId = (await other.json()).channel.id;
  const inviteRes = await adminPage.request.post(`/api/servers/${serverId}/invites`, {
    data: { maxUses: null, expiresInMinutes: null },
  });
  const { invite } = await inviteRes.json();
  expect((await memberPage.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  await adminPage.goto(`/app/servers/${serverId}/${generalId}`);
  await memberPage.goto(`/app/servers/${serverId}/${generalId}`);
});

test('messages and the typing indicator arrive in real time', async () => {
  await composer(memberPage).pressSequentially('Selam', { delay: 50 });
  await expect(adminPage.getByText(`${member.username} yazıyor…`)).toBeVisible();
  await composer(memberPage).press('Enter');
  await expect(messageBy(adminPage, member.username, 'Selam')).toBeVisible();
  await expect(composer(memberPage)).toHaveValue('');
});

test('markdown is rendered safely and spoilers stay hidden until clicked', async () => {
  await send(memberPage, '**kalın** *eğik* `kod` <img src=x onerror=alert(1)> https://ornek.test ||sır||');
  const message = messageBy(adminPage, member.username, 'kalın');
  await expect(message.locator('strong', { hasText: 'kalın' })).toBeVisible();
  await expect(message.locator('em', { hasText: 'eğik' })).toBeVisible();
  await expect(message.locator('code', { hasText: 'kod' })).toBeVisible();
  await expect(message.locator('img')).toHaveCount(0);
  await expect(message.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
  const link = message.getByRole('link', { name: 'https://ornek.test' });
  await expect(link).toHaveAttribute('rel', /noopener/);
  await expect(link).toHaveAttribute('target', '_blank');
  const spoiler = message.getByRole('button', { name: 'Spoiler' });
  await expect(spoiler).toBeVisible();
  await spoiler.click();
  await expect(message.getByText('sır')).toBeVisible();
});

test('lists and headings keep their shape in chat', async () => {
  await send(memberPage, '## Kurallar listesi\n1. **Saygılı ol.** Hakaret yok.\n2. Spam yapma.\n- madde');
  const message = messageBy(adminPage, member.username, 'Kurallar listesi');
  await expect(message.getByRole('heading', { name: 'Kurallar listesi', level: 2 })).toBeVisible();
  await expect(message.locator('ol > li')).toHaveCount(2);
  await expect(message.locator('ol > li').first()).toContainText('Saygılı ol. Hakaret yok.');
  await expect(message.locator('ul > li')).toHaveText('madde');
});

test('a mention highlights the message and counts as unread elsewhere', async () => {
  await adminPage.goto(`/app/servers/${serverId}/${otherId}`);
  await send(memberPage, `@${admin.username} bakar mısın?`);
  const channels = adminPage.getByRole('navigation', { name: 'Kanallar' });
  await expect(channels.getByRole('img', { name: '1 bahsetme' })).toBeVisible();
  await expect(adminPage).toHaveTitle(/^\(1\) /);

  await channels.getByRole('link', { name: 'genel', exact: true }).click();
  const message = messageBy(adminPage, member.username, 'bakar mısın');
  await expect(message.getByText(`@${admin.username}`)).toBeVisible();
  await expect(adminPage.getByText('Yeni mesajlar')).toBeVisible();
  await expect(channels.getByRole('img', { name: '1 bahsetme' })).toHaveCount(0);
  await expect(adminPage).not.toHaveTitle(/^\(1\) /);
});

test('reply, edit, react and delete are visible to the other user', async () => {
  const original = messageBy(adminPage, member.username, 'Selam');
  const toolbar = await openActions(adminPage, original);
  await toolbar.getByRole('button', { name: 'Yanıtla' }).click();
  await send(adminPage, 'Merhaba, hoş geldin');
  const reply = messageBy(memberPage, admin.username, 'hoş geldin');
  await expect(reply).toContainText('Selam');

  const own = messageBy(adminPage, admin.username, 'hoş geldin');
  await (await openActions(adminPage, own)).getByRole('button', { name: 'Düzenle' }).click();
  const editor = adminPage.getByRole('textbox', { name: 'Mesajı düzenle' });
  await editor.fill('Merhaba, hoş geldin dostum');
  await editor.press('Enter');
  await expect(messageBy(memberPage, admin.username, 'dostum')).toContainText('düzenlendi');

  const target = messageBy(adminPage, member.username, 'Selam');
  const res = await adminPage.request.put(
    `/api/channels/${generalId}/messages/${await messageId(adminPage, 'Selam')}/reactions/${encodeURIComponent('👍')}`,
  );
  expect(res.status()).toBe(204);
  const memberPill = messageBy(memberPage, member.username, 'Selam').getByRole('button').filter({ hasText: '👍' });
  await expect(memberPill).toContainText('1');
  await expect(memberPill).toHaveAttribute('aria-pressed', 'false');
  await memberPill.click();
  await expect(target.getByRole('button').filter({ hasText: '👍' })).toContainText('2');

  await (await openActions(adminPage, own)).getByRole('button', { name: 'Diğer' }).click();
  await adminPage.getByRole('menuitem', { name: 'Sil' }).click();
  await adminPage.getByRole('dialog', { name: 'Mesajı sil' }).getByRole('button', { name: 'Sil' }).click();
  await expect(messageBy(memberPage, admin.username, 'dostum')).toHaveCount(0);
});

test('the box is focused on open, and Up in an empty box edits the last own message', async () => {
  await memberPage.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(composer(memberPage)).toBeFocused();
  await send(memberPage, 'yukarı okla düzeltilecek');
  await expect(messageBy(adminPage, member.username, 'yukarı okla düzeltilecek')).toBeVisible();
  await composer(memberPage).press('ArrowUp');
  const edit = memberPage.getByRole('textbox', { name: 'Mesajı düzenle' });
  await expect(edit).toBeFocused();
  await edit.fill('yukarı okla düzeltildi');
  await edit.press('Enter');
  await expect(messageBy(adminPage, member.username, 'yukarı okla düzeltildi')).toBeVisible();
  await expect(composer(memberPage)).toBeFocused();
});

test('a phone gets a send button once there is something to send', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await loginAs(page, member);
  await page.goto(`/app/servers/${serverId}/${generalId}`);
  const sendButton = page.getByRole('button', { name: 'Gönder', exact: true });
  await expect(sendButton).toHaveCount(0);
  await composer(page).fill('gönder düğmesiyle');
  await sendButton.click();
  await expect(messageBy(adminPage, member.username, 'gönder düğmesiyle')).toBeVisible();
  await context.close();
});

async function messageId(page: Page, text: string) {
  const res = await page.request.get(`/api/channels/${generalId}/messages`);
  const { messages } = await res.json();
  return messages.find((m: { content: string }) => m.content.includes(text)).id as string;
}

test('the owner pins a message; members cannot', async () => {
  const message = messageBy(adminPage, member.username, 'Selam');
  await (await openActions(adminPage, message)).getByRole('button', { name: 'Diğer' }).click();
  await adminPage.getByRole('menuitem', { name: 'Sabitle' }).click();
  await expect
    .poll(async () => (await (await adminPage.request.get(`/api/channels/${generalId}/pins`)).json()).messages.length)
    .toBe(1);
  await memberPage.getByRole('button', { name: 'Sabitlenen mesajlar' }).click();
  await expect(
    memberPage
      .getByRole('dialog', { name: 'Sabitlenen mesajlar' })
      .or(memberPage.getByRole('region', { name: 'Sabitlenen mesajlar' })),
  ).toContainText('Selam');
  await memberPage.keyboard.press('Escape');
  const id = await messageId(memberPage, 'Selam');
  expect((await memberPage.request.put(`/api/channels/${generalId}/messages/${id}/pin`)).status()).toBe(403);
});

test('images and files are uploaded and shown to the other user', async () => {
  const chooser = memberPage.waitForEvent('filechooser');
  await memberPage.getByRole('button', { name: 'Diğer eklemeler' }).click();
  await memberPage.getByRole('menuitem', { name: 'Dosya ekle' }).click();
  await (await chooser).setFiles([
    { name: 'ikon.png', mimeType: 'image/png', buffer: readFileSync('apps/web/public/apple-touch-icon.png') },
    { name: 'notlar.txt', mimeType: 'text/plain', buffer: Buffer.from('toplantı notları') },
  ]);
  await expect(memberPage.getByText('notlar.txt')).toBeVisible();
  await expect(memberPage.getByRole('progressbar')).toHaveCount(0);
  await composer(memberPage).fill('Dosyalar');
  await composer(memberPage).press('Enter');
  const message = messageBy(adminPage, member.username, 'Dosyalar');
  await expect(message.getByRole('button', { name: 'ikon.png görselini büyüt' })).toBeVisible();
  // Text files show their first lines; the download link sits in the preview's header.
  await expect(message.locator('pre')).toContainText('toplantı notları');
  const file = message.getByRole('link', { name: 'İndir' });
  await expect(file).toHaveAttribute('download', 'notlar.txt');
  const href = (await file.getAttribute('href'))!;
  const res = await adminPage.request.get(href);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-security-policy']).toContain('sandbox');
});

test('a half-written message survives switching channels', async () => {
  await composer(adminPage).fill('yarım kalan mesaj');
  await adminPage
    .getByRole('navigation', { name: 'Kanallar' })
    .getByRole('link', { name: 'sohbet', exact: true })
    .click();
  await expect(composer(adminPage)).toHaveValue('');
  await adminPage
    .getByRole('navigation', { name: 'Kanallar' })
    .getByRole('link', { name: 'genel', exact: true })
    .click();
  await expect(composer(adminPage)).toHaveValue('yarım kalan mesaj');
  await composer(adminPage).fill('');
});

test('older messages load when scrolling up', async () => {
  test.setTimeout(120_000);
  // Two senders keep the per-user send limit (10 per 10 s) out of the way.
  for (let i = 0; i < 60; i++) {
    const page = i % 2 ? adminPage : memberPage;
    const res = await page.request.post(`/api/channels/${otherId}/messages`, { data: { content: `eski mesaj ${i}` } });
    if (res.status() === 429) {
      await page.waitForTimeout(10_000);
      i--;
    }
  }
  await memberPage.goto(`/app/servers/${serverId}/${otherId}`);
  await expect(log(memberPage).getByText('eski mesaj 59', { exact: true })).toBeVisible();
  await expect(log(memberPage).getByText('eski mesaj 0', { exact: true })).toHaveCount(0);
  for (let i = 0; i < 10; i++) {
    await log(memberPage).evaluate((el) => {
      let scroller: HTMLElement | null = el as HTMLElement;
      while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
      scroller?.scrollTo({ top: 0 });
    });
    if (await log(memberPage).getByText('eski mesaj 0', { exact: true }).count()) break;
    await memberPage.waitForTimeout(500);
  }
  await expect(log(memberPage).getByText('eski mesaj 0', { exact: true })).toBeVisible();
});

test('status and custom status show in the member list; invisible looks offline', async () => {
  await memberPage.goto('/app/settings/profile');
  await memberPage.getByRole('radio', { name: 'Rahatsız etmeyin' }).check();
  await memberPage.getByLabel('Durum mesajı').fill('maçtayım');
  await memberPage.getByRole('button', { name: 'Kaydet' }).click();
  await adminPage.goto(`/app/servers/${serverId}/${generalId}`);
  const members = adminPage.getByRole('complementary', { name: 'Üyeler' });
  await expect(members.getByText('maçtayım')).toBeVisible();

  await memberPage.getByLabel('Avatar yükle').setInputFiles('apps/web/public/apple-touch-icon.png');
  await memberPage.getByRole('dialog', { name: 'Resmi kırp' }).getByRole('button', { name: 'Uygula' }).click();
  await expect(members.locator('img[src^="/files/avatars/"]')).toHaveCount(1);

  // Invisible must look exactly like offline to others, custom status included.
  await memberPage.getByRole('radio', { name: 'Görünmez' }).check();
  await memberPage.getByRole('button', { name: 'Kaydet' }).click();
  await expect(members.getByText('Çevrimdışı — 1')).toBeVisible();
  await expect(members.getByText('maçtayım')).toHaveCount(0);
  await memberPage.getByRole('radio', { name: 'Çevrimiçi' }).check();
  await memberPage.getByRole('button', { name: 'Kaydet' }).click();
  await expect(members.getByText('Çevrimdışı — 1')).toHaveCount(0);
});

test('on a phone the composer and message actions are usable', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  await loginAs(page, admin);
  await page.goto(`/app/servers/${serverId}/${generalId}`);
  await send(page, 'telefondan yazıyorum');
  const message = messageBy(page, admin.username, 'telefondan');
  await expect(message).toBeVisible();
  await message.tap();
  await expect(message.getByRole('toolbar', { name: 'Mesaj işlemleri' })).toBeVisible();
  // The emoji button stays on the phone composer too, so the field is a little narrower than on desktop.
  const box = await composer(page).boundingBox();
  expect(box!.width).toBeGreaterThan(200);
});
