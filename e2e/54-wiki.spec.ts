import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits, sql } from './helpers';

// The server wiki: pages, revisions, MANAGE_WIKI and community pages, "Wiki'ye ekle",
// [[links]] in chat, unsafe markdown and the phone layout. Admin owns the server, member joins it.
test.describe.configure({ mode: 'serial' });

const MANAGE_WIKI = 1n << 31n;
const shots = process.env.E2E_SHOTS;

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let guestId = '';
let faqId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }, phone = false) {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1400, height: 850 } },
  );
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, content: string) {
  const res = await page.request.post(`/api/channels/${generalId}/messages`, { data: { content } });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()).message as { id: string };
}

const wikiApi = (path = '') => `/api/servers/${serverId}/wiki${path}`;
const pageBySlug = async (page: Page, slug: string) => (await (await page.request.get(wikiApi(`/${slug}`))).json()).page;
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
const article = (page: Page) => page.getByRole('main').getByRole('article');

test.beforeEach(() => resetRateLimits());

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Rehber Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
});

test('a manager creates and edits a page, sees the diff and restores an older revision', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'Wiki', exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/servers/${serverId}/wiki$`));
  await owner.getByRole('button', { name: 'İlk sayfayı oluştur' }).click();
  await owner.getByLabel('Başlık').fill('Sık sorulanlar');
  await owner.getByLabel('İçerik', { exact: true }).fill('## Kurallar\n\n- Saygılı ol\n- Reklam yapma\n\n#### Küçük başlık\n\n| Gün | Saat |\n| --- | --- |\n| Cuma | 20:00 |');
  await owner.getByRole('button', { name: 'Önizleme' }).click();
  await expect(owner.getByRole('heading', { name: 'Kurallar', level: 2 })).toBeVisible();
  await owner.getByRole('button', { name: 'Kaydet' }).click();

  await expect(owner).toHaveURL(new RegExp(`/wiki/sik-sorulanlar$`));
  await expect(owner.getByRole('heading', { name: 'Sık sorulanlar', level: 2 })).toBeVisible();
  await expect(article(owner).getByRole('heading', { name: 'Kurallar', level: 2 })).toBeVisible();
  await expect(article(owner).getByRole('heading', { name: 'Küçük başlık', level: 4 })).toBeVisible();
  await expect(article(owner).getByRole('listitem')).toHaveText(['Saygılı ol', 'Reklam yapma']);
  await expect(article(owner).getByRole('cell', { name: 'Cuma' })).toBeVisible();
  await expect(owner.getByRole('navigation', { name: 'Sayfalar' }).getByRole('link', { name: 'Sık sorulanlar' })).toBeVisible();
  faqId = (await pageBySlug(owner, 'sik-sorulanlar')).id;

  // A member with the page open sees the edit without reloading.
  await guest.goto(`/app/servers/${serverId}/wiki/sik-sorulanlar`);
  await expect(article(guest).getByRole('listitem')).toHaveCount(2);

  await owner.getByRole('button', { name: 'Düzenle', exact: true }).click();
  const body = owner.getByLabel('İçerik', { exact: true });
  await body.fill((await body.inputValue()).replace('- Reklam yapma', '- Reklam yapma\n- Spoiler etiketi kullan'));
  await owner.getByRole('button', { name: 'Kaydet' }).click();
  await expect(article(owner).getByRole('listitem')).toHaveCount(3);
  await expect(article(guest).getByRole('listitem')).toHaveText(['Saygılı ol', 'Reklam yapma', 'Spoiler etiketi kullan']);

  await owner.getByRole('button', { name: 'Geçmiş' }).click();
  const revisions = owner.getByRole('list', { name: 'Sürümler' }).getByRole('button');
  await expect(revisions).toHaveCount(2);
  const diff = owner.getByLabel('Değişiklikler');
  await expect(diff.locator('[data-diff="add"]')).toHaveText(['+eklendi: - Spoiler etiketi kullan']);
  await expect(diff.locator('[data-diff="del"]')).toHaveCount(0);
  // The current revision can't be restored; the older one can.
  await expect(owner.getByRole('button', { name: 'Bu sürüme dön' })).toHaveCount(0);
  await revisions.nth(1).click();
  await expect(owner.getByText('İlk sürüm')).toBeVisible();
  await owner.getByRole('button', { name: 'Bu sürüme dön' }).click();
  await expect(article(owner).getByRole('listitem')).toHaveCount(2);
  await expect(article(guest).getByRole('listitem')).toHaveCount(2);
  const history = (await (await owner.request.get(wikiApi(`/${faqId}/revisions`))).json()).revisions;
  expect(history).toHaveLength(3);
  if (shots) await owner.screenshot({ path: `${shots}/wiki-desktop.png` });

  // Only the newest 100 revisions are kept.
  sql(`INSERT INTO wiki_revisions (id, page_id, title, body, created_at)
       SELECT gen_random_uuid(), '${faqId}', 'eski', 'eski', now() - (n || ' minutes')::interval FROM generate_series(1, 105) n`);
  const page = await pageBySlug(owner, 'sik-sorulanlar');
  expect((await owner.request.patch(wikiApi(`/${faqId}`), { data: { body: `${page.body}\n\nSon satır.` } })).ok()).toBe(true);
  expect(Number(sql(`SELECT count(*) FROM wiki_revisions WHERE page_id = '${faqId}'`))).toBe(100);
  const kept = (await (await owner.request.get(wikiApi(`/${faqId}/revisions`))).json()).revisions;
  expect(kept[0].size).toBe(page.body.length + '\n\nSon satır.'.length);

  // The quick switcher finds pages by title.
  await owner.keyboard.press('Control+k');
  await owner.getByRole('combobox', { name: 'Nereye gitmek istiyorsun?' }).fill('? sık sor');
  await expect(owner.getByRole('option').first()).toContainText('Sık sorulanlar');
  await owner.keyboard.press('Enter');
  await expect(owner).toHaveURL(new RegExp(`/wiki/sik-sorulanlar$`));

  const audit = (await (await owner.request.get(`/api/servers/${serverId}/audit-log`)).json()).entries.map((e: { action: string }) => e.action);
  expect(audit).toEqual(expect.arrayContaining(['WIKI_PAGE_CREATE', 'WIKI_PAGE_RESTORE']));
});

test('editing needs MANAGE_WIKI, or send rights on a community page', async () => {
  const list = await (await guest.request.get(wikiApi())).json();
  expect(list.canManage).toBe(false);
  expect(list.pages[0].canEdit).toBe(false);
  expect((await guest.request.post(wikiApi(), { data: { title: 'Benim sayfam', body: 'x' } })).status()).toBe(403);
  expect((await guest.request.patch(wikiApi(`/${faqId}`), { data: { body: 'silindi' } })).status()).toBe(403);
  expect((await guest.request.delete(wikiApi(`/${faqId}`))).status()).toBe(403);
  await guest.goto(`/app/servers/${serverId}/wiki/sik-sorulanlar`);
  await expect(guest.getByRole('heading', { name: 'Sık sorulanlar', level: 2 })).toBeVisible();
  await expect(guest.getByRole('button', { name: 'Düzenle', exact: true })).toHaveCount(0);
  await expect(guest.getByRole('button', { name: 'Yeni sayfa' })).toHaveCount(0);

  // A community page: the member may change the text, not the page's settings.
  expect((await owner.request.patch(wikiApi(`/${faqId}`), { data: { communityEditable: true } })).ok()).toBe(true);
  await expect(guest.getByText('Herkes düzenleyebilir')).toBeVisible();
  await guest.getByRole('button', { name: 'Düzenle', exact: true }).click();
  await expect(guest.getByLabel('Adres')).toHaveCount(0);
  const body = guest.getByLabel('İçerik', { exact: true });
  await body.fill(`${await body.inputValue()}\n\nÜyeden ek bilgi.`);
  await guest.getByRole('button', { name: 'Kaydet' }).click();
  await expect(article(guest).getByText('Üyeden ek bilgi.')).toBeVisible();
  expect((await guest.request.patch(wikiApi(`/${faqId}`), { data: { slug: 'yeni-adres' } })).status()).toBe(403);
  expect((await guest.request.patch(wikiApi(`/${faqId}`), { data: { communityEditable: false } })).status()).toBe(403);
  const latest = (await (await guest.request.get(wikiApi(`/${faqId}/revisions`))).json()).revisions[0];
  expect(latest.author.id).toBe(guestId);

  // Send rights taken away: community editing goes with them.
  const everyone = (await (await owner.request.get(`/api/servers/${serverId}`)).json()).server.roles.find((r: { isDefault: boolean }) => r.isDefault);
  const SEND_MESSAGES = 1n << 1n;
  const without = (BigInt(everyone.permissions) & ~SEND_MESSAGES).toString();
  expect((await owner.request.patch(`/api/servers/${serverId}/roles/${everyone.id}`, { data: { permissions: without } })).ok()).toBe(true);
  expect((await guest.request.patch(wikiApi(`/${faqId}`), { data: { body: 'yazamam' } })).status()).toBe(403);
  expect((await owner.request.patch(`/api/servers/${serverId}/roles/${everyone.id}`, { data: { permissions: everyone.permissions } })).ok()).toBe(true);
  expect((await owner.request.patch(wikiApi(`/${faqId}`), { data: { communityEditable: false } })).ok()).toBe(true);

  // MANAGE_WIKI through a role, granted in the role editor.
  const { role } = await (await owner.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Rehberci' } })).json();
  await owner.goto(`/app/servers/${serverId}/settings/roles`);
  await owner.getByRole('button', { name: 'Rehberci 0 üye' }).click();
  await owner.getByRole('switch', { name: "Wiki'yi yönet" }).check();
  await owner.getByRole('button', { name: 'Değişiklikleri kaydet' }).click();
  await expect
    .poll(async () => (BigInt((await (await owner.request.get(`/api/servers/${serverId}`)).json()).server.roles.find((r: { id: string }) => r.id === role.id).permissions) & MANAGE_WIKI) === MANAGE_WIKI)
    .toBe(true);
  expect((await owner.request.put(`/api/servers/${serverId}/members/${guestId}/roles/${role.id}`)).ok()).toBe(true);
  const created = await guest.request.post(wikiApi(), { data: { title: 'Üye sayfası', body: 'rol ile', parentId: faqId } });
  expect(created.status()).toBe(201);
  const child = (await created.json()).page;
  expect(child.parentId).toBe(faqId);
  // One level of nesting only.
  expect((await guest.request.post(wikiApi(), { data: { title: 'Torun', body: '', parentId: child.id } })).status()).toBe(400);
  expect((await guest.request.delete(wikiApi(`/${child.id}`))).status()).toBe(204);
  expect((await owner.request.delete(`/api/servers/${serverId}/members/${guestId}/roles/${role.id}`)).ok()).toBe(true);
  expect((await guest.request.post(wikiApi(), { data: { title: 'Artık olmaz', body: '' } })).status()).toBe(403);
});

test(`"Wiki'ye ekle" turns a message into a page with the quote and a link back`, async () => {
  const message = await send(guest, 'Toplantılar her cuma saat 20:00\'de.\nGeç kalan sessize alınır.');
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const row = log(owner).getByRole('article').filter({ hasText: 'Toplantılar her cuma' });
  await row.click({ button: 'right' });
  await owner.getByRole('menuitem', { name: "Wiki'ye ekle" }).click();
  const dialog = owner.getByRole('dialog', { name: "Wiki'ye ekle" });
  await expect(dialog.getByLabel('Başlık')).toHaveValue("Toplantılar her cuma saat 20:00'de.");
  await expect(dialog.getByLabel('İçerik', { exact: true })).toHaveValue(new RegExp(`^> Toplantılar her cuma saat 20:00'de\\.\\n> Geç kalan sessize alınır\\.\\n> -# <@${guestId}> · https://localhost:8443/app/servers/${serverId}/${generalId}\\?message=${message.id}$`));
  await dialog.getByLabel('Başlık').fill('Toplantı saatleri');
  await dialog.getByRole('button', { name: 'Sayfayı oluştur' }).click();

  await expect(owner).toHaveURL(new RegExp(`/wiki/toplanti-saatleri$`));
  const quote = article(owner).locator('blockquote');
  await expect(quote).toContainText('Toplantılar her cuma saat 20:00\'de.');
  await expect(quote.getByRole('button', { name: /^@/ })).toBeVisible();
  const source = owner.getByRole('link', { name: 'Kaynak mesaja git' });
  await expect(source).toHaveAttribute('href', `/app/servers/${serverId}/${generalId}?message=${message.id}`);
  const created = await pageBySlug(owner, 'toplanti-saatleri');
  expect(created.source).toMatchObject({ channelId: generalId, messageId: message.id });

  // Appending to an existing page.
  await send(guest, 'Yeni kural: kamera isteğe bağlı.');
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await log(owner).getByRole('article').filter({ hasText: 'Yeni kural: kamera' }).click({ button: 'right' });
  await owner.getByRole('menuitem', { name: "Wiki'ye ekle" }).click();
  await dialog.getByText('Var olan sayfaya').click();
  await dialog.getByLabel('Sayfa', { exact: true }).selectOption({ label: 'Toplantı saatleri' });
  await dialog.getByRole('button', { name: 'Sayfaya ekle' }).click();
  await expect(owner).toHaveURL(new RegExp(`/wiki/toplanti-saatleri$`));
  await expect(article(owner).locator('blockquote')).toHaveCount(2);
  expect((await pageBySlug(owner, 'toplanti-saatleri')).body).toContain('> Yeni kural: kamera isteğe bağlı.');

  // From a thread: the starter message.
  const starter = await send(guest, 'Bu konuda oyun gecesini planlıyoruz.');
  const { thread } = await (
    await owner.request.post(`/api/channels/${generalId}/messages/${starter.id}/threads`, { data: { name: 'oyun gecesi' } })
  ).json();
  await owner.goto(`/app/servers/${serverId}/${generalId}/threads/${thread.id}`);
  await owner.getByRole('button', { name: 'Konu seçenekleri' }).click();
  await owner.getByRole('menuitem', { name: "Wiki'ye ekle" }).click();
  await expect(dialog.getByLabel('İçerik', { exact: true })).toHaveValue(/^> Bu konuda oyun gecesini planlıyoruz\./);
  await dialog.getByLabel('Başlık').fill('Oyun gecesi');
  await dialog.getByRole('button', { name: 'Sayfayı oluştur' }).click();
  await expect(owner).toHaveURL(new RegExp(`/wiki/oyun-gecesi$`));
  expect((await pageBySlug(owner, 'oyun-gecesi')).source).toMatchObject({ channelId: generalId, messageId: starter.id });

  // Members who can't edit the wiki don't get the action.
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await log(guest).getByRole('article').filter({ hasText: 'Yeni kural: kamera' }).click({ button: 'right' });
  await expect(guest.getByRole('menuitem', { name: 'Metni kopyala' })).toBeVisible();
  await expect(guest.getByRole('menuitem', { name: "Wiki'ye ekle" })).toHaveCount(0);
  await guest.keyboard.press('Escape');
});

test('[[Page title]] and page addresses in chat render as chips when the page exists here', async () => {
  await send(guest, `Bak: [[toplantı saatleri]], [[Olmayan sayfa]] ve https://localhost:8443/app/servers/${serverId}/wiki/sik-sorulanlar`);
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const row = log(guest).getByRole('article').filter({ hasText: 'Bak:' });
  const chip = row.getByRole('link', { name: 'Toplantı saatleri' });
  await expect(chip).toHaveAttribute('href', `/app/servers/${serverId}/wiki/toplanti-saatleri`);
  await expect(row).toContainText('[[Olmayan sayfa]]');
  await expect(row.getByRole('link', { name: 'Sık sorulanlar' })).toHaveAttribute('href', `/app/servers/${serverId}/wiki/sik-sorulanlar`);
  await chip.click();
  await expect(guest).toHaveURL(new RegExp(`/wiki/toplanti-saatleri$`));
  await expect(guest.getByRole('heading', { name: 'Toplantı saatleri', level: 2 })).toBeVisible();

  // Inside a page too.
  expect((await owner.request.patch(wikiApi(`/${faqId}`), { data: { body: 'Ayrıntı için [[Oyun gecesi]].' } })).ok()).toBe(true);
  await guest.goto(`/app/servers/${serverId}/wiki/sik-sorulanlar`);
  await expect(article(guest).getByRole('link', { name: 'Oyun gecesi' })).toHaveAttribute('href', `/app/servers/${serverId}/wiki/oyun-gecesi`);
});

test('HTML and script links in a page body stay inert', async () => {
  const body = [
    '<img src=x onerror="window.__wikiXss = 1">',
    '<script>window.__wikiXss = 2</script>',
    '[tıkla](javascript:window.__wikiXss=3)',
    '<a href="javascript:window.__wikiXss=4">bağlantı</a>',
  ].join('\n\n');
  const res = await owner.request.post(wikiApi(), { data: { title: 'Güvenlik denemesi', body } });
  expect(res.status()).toBe(201);
  await owner.goto(`/app/servers/${serverId}/wiki/guvenlik-denemesi`);
  await expect(article(owner)).toContainText('<img src=x onerror=');
  await expect(article(owner)).toContainText('<script>');
  await expect(article(owner).locator('img, script, iframe')).toHaveCount(0);
  await expect(article(owner).locator('a[href^="javascript"]')).toHaveCount(0);
  await article(owner).getByText('tıkla').click();
  expect(await owner.evaluate(() => (window as { __wikiXss?: number }).__wikiXss)).toBeUndefined();
});

test('on a phone the page list is a drawer and nothing scrolls sideways', async ({ browser }) => {
  const phone = await signedIn(browser, member, true);
  await phone.goto(`/app/servers/${serverId}/wiki/sik-sorulanlar`);
  await expect(phone.getByRole('heading', { name: 'Sık sorulanlar', level: 2 })).toBeVisible();
  await expect(phone.getByRole('navigation', { name: 'Sayfalar' })).toBeHidden();
  await phone.getByRole('button', { name: 'Sayfalar' }).click();
  const drawer = phone.getByRole('navigation', { name: 'Sayfalar' });
  await expect(drawer).toBeVisible();
  if (shots) await phone.screenshot({ path: `${shots}/wiki-phone-drawer.png` });
  await drawer.getByRole('link', { name: 'Toplantı saatleri' }).click();
  await expect(phone).toHaveURL(new RegExp(`/wiki/toplanti-saatleri$`));
  await expect(drawer).toBeHidden();
  await expect(phone.getByRole('heading', { name: 'Toplantı saatleri', level: 2 })).toBeVisible();
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // On a phone the page's buttons live in its options menu.
  await phone.getByRole('button', { name: 'Sayfa seçenekleri' }).click();
  await phone.getByRole('menuitem', { name: 'Geçmiş' }).click();
  await expect(phone.getByRole('list', { name: 'Sürümler' })).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (shots) await phone.screenshot({ path: `${shots}/wiki-phone-history.png` });
  await phone.context().close();
});
