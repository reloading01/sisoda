import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// The e2e stack has no KLIPY key, so the key and KLIPY itself are answered here.
const pixel = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const media = (name: string, size: string) => `https://static.klipy.com/ii/e2e/${name}-${size}.gif`;
const fakeGifs = (query: string) =>
  Array.from({ length: 6 }, (_, i) => {
    const name = `${query || 'trend'}-${i}`;
    const file = (size: string, height: number) => ({ gif: { url: media(name, size), width: 200, height, size: 43 } });
    return { id: i, slug: name, title: `${query || 'trend'} ${i}`, type: 'gif', file: { md: file('md', 300), sm: file('sm', 120 + i * 20) } };
  });

async function mockGifs(page: Page) {
  const shared: string[] = [];
  await page.route('**/api/gifs/config', (route) => route.fulfill({ json: { appKey: 'e2e-klipy' } }));
  await page.route('https://api.klipy.com/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.includes('/gifs/share/')) {
      shared.push(url.pathname.split('/').pop()!);
      return route.fulfill({ json: { result: true } });
    }
    const q = url.searchParams.get('q') ?? '';
    return route.fulfill({ json: { result: true, data: { data: fakeGifs(q), current_page: 1, per_page: 24, has_next: false } } });
  });
  await page.route('https://static.klipy.com/**', (route) => route.fulfill({ contentType: 'image/gif', body: pixel }));
  return shared;
}

test('the GIF picker shows categories, trending GIFs and starred favorites', async ({ browser }) => {
  resetRateLimits();
  const page = await (await browser.newContext()).newPage();
  await mockGifs(page);
  await loginAs(page, admin);
  const { server } = await (await page.request.post('/api/servers', { data: { name: 'GIF Odası' } })).json();
  const general = server.channels.find((c: { type: string }) => c.type === 'TEXT');
  await page.goto(`/app/servers/${server.id}/${general.id}`);
  await page.getByRole('button', { name: 'GIF gönder' }).click();
  const dialog = page.getByRole('dialog', { name: 'GIF seç' });
  for (const name of ['Favoriler', "Popüler GIF'ler", 'merhaba', 'doğum günü']) await expect(dialog.getByRole('button', { name })).toBeVisible();

  await dialog.getByRole('button', { name: "Popüler GIF'ler" }).click();
  await expect(dialog.getByRole('button', { name: "trend 0 GIF'ini gönder" })).toBeVisible();
  await dialog.getByRole('listitem').first().hover();
  await dialog.getByRole('button', { name: 'Favorilere ekle' }).first().click();
  await dialog.getByRole('button', { name: 'Geri' }).click();
  await dialog.getByRole('button', { name: 'Favoriler' }).click();
  await expect(dialog.getByRole('button', { name: "trend 0 GIF'ini gönder" })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Favorilerden çıkar' })).toHaveCount(1);

  await dialog.getByRole('button', { name: 'Geri' }).click();
  await dialog.getByRole('button', { name: 'merhaba' }).click();
  await expect(dialog.getByLabel("KLIPY'de ara")).toHaveValue('merhaba');
  await expect(dialog.getByRole('button', { name: "merhaba 0 GIF'ini gönder" })).toBeVisible();

  await dialog.getByRole('button', { name: 'Geri' }).click();
  await expect(dialog.getByRole('button', { name: 'merhaba', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'merhaba', exact: true }).click();

  // It opens as a small panel over the message box, not a centered window, and closes like a popover.
  const panel = (await dialog.boundingBox())!;
  const composer = (await page.getByRole('textbox', { name: 'Mesaj' }).boundingBox())!;
  expect(panel.y + panel.height).toBeLessThanOrEqual(composer.y);
  if (process.env.SP) await page.screenshot({ path: `${process.env.SP}/gif-panel.png` });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'GIF gönder' }).click();
  await expect(dialog).toBeVisible();
  await page.getByRole('button', { name: 'GIF gönder' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'GIF gönder' }).click();
  await page.getByRole('log', { name: 'Mesajlar' }).click({ position: { x: 20, y: 20 } });
  await expect(dialog).toHaveCount(0);
  await page.request.delete(`/api/servers/${server.id}`);
});

test('a sent GIF is a message with the KLIPY link, shown as the image from KLIPY', async ({ browser }) => {
  resetRateLimits();
  const page = await (await browser.newContext()).newPage();
  const shared = await mockGifs(page);
  await loginAs(page, admin);
  const { server } = await (await page.request.post('/api/servers', { data: { name: 'GIF Gönderme' } })).json();
  const general = server.channels.find((c: { type: string }) => c.type === 'TEXT');
  await page.goto(`/app/servers/${server.id}/${general.id}`);
  await page.getByRole('button', { name: 'GIF gönder' }).click();
  const dialog = page.getByRole('dialog', { name: 'GIF seç' });
  await dialog.getByLabel("KLIPY'de ara").fill('kedi');
  await dialog.getByRole('button', { name: "kedi 2 GIF'ini gönder" }).click();
  await expect(dialog).toHaveCount(0);

  const log = page.getByRole('log', { name: 'Mesajlar' });
  await expect(log.locator(`img[src="${media('kedi-2', 'md')}"]`)).toBeVisible();
  await expect(log.getByRole('link', { name: media('kedi-2', 'md') })).toHaveCount(0);
  expect(shared).toEqual(['kedi-2']);
  const { messages } = await (await page.request.get(`/api/channels/${general.id}/messages`)).json();
  // No link preview: the server never fetches KLIPY media.
  expect(messages.find((m: { content: string }) => m.content === media('kedi-2', 'md'))).toMatchObject({ attachments: [], embeds: [] });
  await page.request.delete(`/api/servers/${server.id}`);
});

test('an unread DM shows in the server rail, and member rows offer profile and message', async ({ browser }) => {
  resetRateLimits();
  const page = await (await browser.newContext()).newPage();
  const friend = await (await browser.newContext()).newPage();
  await loginAs(page, admin);
  await loginAs(friend, member);
  const { server } = await (await page.request.post('/api/servers', { data: { name: 'Raf Odası' } })).json();
  const general = server.channels.find((c: { type: string }) => c.type === 'TEXT');
  await page.goto(`/app/servers/${server.id}/${general.id}`);

  const adminId = (await (await page.request.get('/api/users/me')).json()).user.id;
  const { channel } = await (await friend.request.post('/api/dms', { data: { userIds: [adminId] } })).json();
  await friend.request.post(`/api/channels/${channel.id}/messages`, { data: { content: 'rafta görün' } });
  const rail = page.getByRole('navigation', { name: 'Sunucular' });
  const dmLink = rail.locator(`a[href="/app/dm/${channel.id}"]`);
  await expect(dmLink).toBeVisible();
  await dmLink.click();
  await expect(page).toHaveURL(new RegExp(`/app/dm/${channel.id}$`));
  await expect(dmLink).toHaveCount(0);

  await page.goto(`/app/servers/${server.id}/${general.id}`);
  await page.getByRole('complementary', { name: 'Üyeler' }).getByText(admin.username, { exact: true }).click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Profil', exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Kullanıcı kimliğini kopyala' })).toBeVisible();
  await page.request.delete(`/api/servers/${server.id}`);
});
