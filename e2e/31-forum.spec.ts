import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Admin owns a server the member joined; the member is a plain member there.
test.describe.configure({ mode: 'serial' });

const VIEW_CHANNEL = 1n << 0n;

let owner: Page;
let guest: Page;
let guestId = '';
let serverId = '';
let forumId = '';
const tagIds: Record<string, string> = {};

interface Post {
  id: string;
  name: string;
  parentId: string;
  tagIds: string[];
  pinned: boolean;
  locked: boolean;
  messageCount: number;
  thumbnail: { url: string } | null;
  preview: string;
}

const channelList = (page: Page) => page.getByRole('navigation', { name: 'Kanallar' });
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
const forumPath = () => `/app/servers/${serverId}/${forumId}`;

async function createPost(page: Page, data: Record<string, unknown>) {
  const res = await page.request.post(`/api/channels/${forumId}/posts`, { data });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).post as Post;
}

async function listPosts(page: Page, query = '') {
  const res = await page.request.get(`/api/channels/${forumId}/posts${query}`);
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()).posts as Post[];
}

const reply = (page: Page, postId: string, content: string) =>
  page.request.post(`/api/channels/${postId}/messages`, { data: { content } });

const patchPost = (page: Page, postId: string, data: Record<string, unknown>) =>
  page.request.patch(`/api/threads/${postId}`, { data });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  guest = await (await browser.newContext()).newPage();
  await loginAs(guest, member);
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;

  const res = await owner.request.post('/api/servers', { data: { name: 'Forum Evi' } });
  expect(res.ok()).toBe(true);
  serverId = (await res.json()).server.id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('a forum is created from the channel dialog', async () => {
  await owner.goto(`/app/servers/${serverId}`);
  await owner.getByRole('button', { name: 'Sunucu menüsü' }).click();
  await owner.getByRole('menuitem', { name: 'Kanal oluştur' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Kanal oluştur' });
  await expect(dialog.getByText('Başlıklı gönderiler, etiketler ve düzenli tartışmalar')).toBeVisible();
  await dialog.getByRole('radio', { name: /Forum/ }).check();
  await dialog.getByLabel('Kanal adı').fill('Soru Cevap');
  await expect(dialog.getByText('#soru-cevap')).toBeVisible();
  await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
  // The server page already sits on a channel URL; the heading shows the forum is open.
  await expect(owner.getByRole('heading', { name: 'soru-cevap', level: 1 })).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/servers/${serverId}/[0-9a-f-]{36}$`));
  forumId = owner.url().split('/').pop()!;
  await expect(owner.getByText('Bu forumda henüz gönderi yok.')).toBeVisible();
  await expect(channelList(guest).getByRole('link', { name: 'soru-cevap' })).toHaveCount(0);
  await guest.goto(`/app/servers/${serverId}`);
  await expect(channelList(guest).getByRole('link', { name: 'soru-cevap' })).toBeVisible();

  // A forum holds posts, not loose messages.
  const direct = await owner.request.post(`/api/channels/${forumId}/messages`, { data: { content: 'doğrudan' } });
  expect(direct.status()).toBe(400);
  // Forums have no voice room.
  expect((await owner.request.post(`/api/voice/${forumId}/token`, { data: { e2ee: true } })).status()).toBe(400);
});

test('forum settings: guidelines, tags and the tag rules', async () => {
  await owner.goto(`/app/servers/${serverId}/channels/${forumId}/settings/forum`);
  await owner.getByLabel('Gönderi kuralları').fill('Sormadan önce **aramayı** dene.');
  await owner.getByRole('button', { name: 'Etiket ekle' }).click();
  await owner.getByLabel('Etiket adı').fill('Soru');
  await owner.getByRole('button', { name: 'Kaydet' }).click();
  await expect(owner.getByText('Kaydedildi.')).toBeVisible();

  const current = (await (await owner.request.get(`/api/channels/${forumId}/forum`)).json()).forum;
  expect(current.guidelines).toBe('Sormadan önce **aramayı** dene.');
  expect(current.tags).toHaveLength(1);

  const res = await owner.request.patch(`/api/channels/${forumId}/forum`, {
    data: {
      requireTag: true,
      tags: [
        { id: current.tags[0].id, name: 'Soru', emoji: '❓' },
        { name: 'Çözüldü', emoji: '✅', moderated: true },
        { name: 'Öneri' },
      ],
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const forum = (await res.json()).forum;
  for (const tag of forum.tags) tagIds[tag.name] = tag.id;
  expect(tagIds.Soru).toBe(current.tags[0].id);
  expect(forum.requireTag).toBe(true);

  // Only channel managers edit the forum; duplicate names and more than 20 tags are refused.
  expect((await guest.request.patch(`/api/channels/${forumId}/forum`, { data: { requireTag: false } })).status()).toBe(403);
  const duplicate = await owner.request.patch(`/api/channels/${forumId}/forum`, { data: { tags: [{ name: 'a' }, { name: 'A' }] } });
  expect(duplicate.status()).toBe(400);
  const many = Array.from({ length: 21 }, (_, i) => ({ name: `etiket-${i}` }));
  expect((await owner.request.patch(`/api/channels/${forumId}/forum`, { data: { tags: many } })).status()).toBe(400);

  // Requiring a tag needs at least one.
  const second = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name: 'bos-forum', type: 'FORUM', categoryId: null } });
  const emptyForumId = (await second.json()).channel.id;
  expect((await owner.request.patch(`/api/channels/${emptyForumId}/forum`, { data: { requireTag: true } })).status()).toBe(400);
  expect((await owner.request.delete(`/api/servers/${serverId}/channels/${emptyForumId}`)).status()).toBe(204);

  // Require-tag and moderated tags hold for a plain member.
  const untagged = await guest.request.post(`/api/channels/${forumId}/posts`, { data: { title: 'Etiketsiz', content: 'x' } });
  expect(untagged.status()).toBe(400);
  const moderated = await guest.request.post(`/api/channels/${forumId}/posts`, {
    data: { title: 'Kendi kendine çözüldü', content: 'x', tagIds: [tagIds['Çözüldü']] },
  });
  expect(moderated.status()).toBe(403);
  const unknown = await guest.request.post(`/api/channels/${forumId}/posts`, {
    data: { title: 'Yabancı etiket', content: 'x', tagIds: ['00000000-0000-7000-8000-000000000000'] },
  });
  expect(unknown.status()).toBe(400);
  expect(await listPosts(owner)).toHaveLength(0);
});

test('a member creates a post with an image from the dialog', async () => {
  await guest.goto(forumPath());
  await expect(guest.getByRole('region', { name: 'Gönderi kuralları' })).toContainText('aramayı');
  await guest.getByRole('button', { name: 'Yeni gönderi' }).click();
  const dialog = guest.getByRole('dialog', { name: 'Yeni gönderi' });
  // A moderator-only tag can't be picked by a member.
  await expect(dialog.getByRole('button', { name: /Çözüldü/ })).toHaveCount(0);
  await dialog.getByLabel('Başlık').fill('Sis nasıl kalkar?');
  await dialog.getByRole('button', { name: 'Gönder' }).click();
  await expect(dialog.getByText('Bu forumda en az bir etiket seçmelisin.')).toBeVisible();
  await dialog.getByRole('button', { name: /Soru/ }).click();
  await dialog.getByLabel('Gönderi', { exact: true }).fill('Sabah sisi ne zaman dağılır?');
  await dialog.locator('input[type=file]').setInputFiles('apps/web/public/apple-touch-icon.png');
  await expect(dialog.getByRole('img', { name: 'apple-touch-icon.png' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Gönder' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Gönder' }).click();

  await expect(guest).toHaveURL(new RegExp(`/app/servers/${serverId}/${forumId}/threads/[0-9a-f-]{36}$`));
  await expect(log(guest).getByRole('heading', { name: 'Sis nasıl kalkar?', level: 2 })).toBeVisible();
  await expect(log(guest).getByText('Sabah sisi ne zaman dağılır?')).toBeVisible();

  const [post] = await listPosts(guest);
  expect(post).toMatchObject({ name: 'Sis nasıl kalkar?', tagIds: [tagIds.Soru], pinned: false, locked: false, messageCount: 1 });
  expect(post!.preview).toBe('Sabah sisi ne zaman dağılır?');
  expect(post!.thumbnail?.url).toMatch(/^\/files\//);

  await guest.goto(forumPath());
  // The sidebar also lists the post under the forum, since its author joined it.
  const card = guest.getByRole('main').getByRole('link', { name: /Sis nasıl kalkar\?/ });
  await expect(card).toBeVisible();
  await guest.getByRole('radio', { name: 'Galeri' }).click();
  await expect(card.locator('img[src^="/files/attachments/"]')).toBeVisible();
  await guest.getByRole('radio', { name: 'Liste' }).click();
});

test('the list sorts by activity or creation and filters by tag and text', async () => {
  const first = await createPost(owner, { title: 'Eski ama canlı', content: 'kahve önerisi', tagIds: [tagIds['Öneri']] });
  const second = await createPost(owner, { title: 'Yeni ve sessiz', content: 'çay önerisi', tagIds: [tagIds.Soru, tagIds['Çözüldü']] });
  expect((await reply(guest, first.id, 'katılıyorum')).status()).toBe(201);

  const byActivity = (await listPosts(owner, '?sort=LATEST_ACTIVITY')).map((p) => p.name);
  expect(byActivity.slice(0, 2)).toEqual(['Eski ama canlı', 'Yeni ve sessiz']);
  const byCreation = (await listPosts(owner, '?sort=CREATION_DATE')).map((p) => p.name);
  expect(byCreation.slice(0, 2)).toEqual(['Yeni ve sessiz', 'Eski ama canlı']);

  const suggestions = (await listPosts(owner, `?tagIds=${tagIds['Öneri']}`)).map((p) => p.id);
  expect(suggestions).toEqual([first.id]);
  const anyOf = (await listPosts(owner, `?tagIds=${tagIds['Öneri']},${tagIds['Çözüldü']}`)).map((p) => p.id).sort();
  expect(anyOf).toEqual([first.id, second.id].sort());
  expect((await listPosts(owner, '?q=çay')).map((p) => p.id)).toEqual([second.id]);
  expect((await listPosts(owner, '?q=sessiz')).map((p) => p.id)).toEqual([second.id]);

  await owner.goto(forumPath());
  const list = owner.getByRole('main').getByRole('list').filter({ has: owner.getByRole('link', { name: /Eski ama canlı/ }) });
  await expect(list.getByRole('link')).toHaveCount(3);
  await owner.getByRole('group', { name: 'Etiketlere göre süz' }).getByRole('button', { name: /Öneri/ }).click();
  await expect(list.getByRole('link')).toHaveCount(1);
  await owner.getByRole('group', { name: 'Etiketlere göre süz' }).getByRole('button', { name: 'Tümü' }).click();
  await owner.getByRole('searchbox', { name: 'Bu forumda ara' }).fill('sessiz');
  await expect(owner.getByRole('main').getByRole('link', { name: /Eski ama canlı/ })).toHaveCount(0);
  await expect(owner.getByRole('main').getByRole('link', { name: /Yeni ve sessiz/ })).toBeVisible();
  await owner.getByRole('searchbox', { name: 'Bu forumda ara' }).fill('');

  await owner.getByRole('button', { name: 'Sıralama' }).click();
  await owner.getByRole('menuitemradio', { name: 'Açılış tarihi' }).click();
  await expect
    .poll(async () => {
      const titles = await owner.getByRole('heading', { level: 3 }).allInnerTexts();
      return titles.indexOf('Yeni ve sessiz') < titles.indexOf('Eski ama canlı');
    })
    .toBe(true);
});

test('replies, locking, pinning and tag edits follow the permissions', async () => {
  const posts = await listPosts(guest);
  const own = posts.find((p) => p.name === 'Sis nasıl kalkar?')!;
  const others = posts.find((p) => p.name === 'Eski ama canlı')!;

  // The author edits their own title and tags, but can't put a moderated tag on.
  expect((await patchPost(guest, own.id, { name: 'Sis ne zaman kalkar?' })).ok()).toBe(true);
  expect((await patchPost(guest, own.id, { tagIds: [tagIds.Soru, tagIds['Çözüldü']] })).status()).toBe(403);
  expect((await patchPost(guest, own.id, { tagIds: [] })).status()).toBe(400);
  expect((await patchPost(guest, others.id, { name: 'başkasının' })).status()).toBe(403);
  expect((await patchPost(owner, own.id, { tagIds: [tagIds.Soru, tagIds['Çözüldü']] })).ok()).toBe(true);

  // Pinning is for moderators; a pinned post leads the list.
  expect((await patchPost(guest, own.id, { pinned: true })).status()).toBe(403);
  expect((await patchPost(owner, own.id, { pinned: true })).ok()).toBe(true);
  const pinnedFirst = await listPosts(guest, '?sort=CREATION_DATE');
  expect(pinnedFirst[0]).toMatchObject({ id: own.id, pinned: true });

  // A locked post takes replies only from moderators; the author can lock but not unlock it.
  expect((await reply(guest, own.id, 'ilk yanıt')).status()).toBe(201);
  expect((await patchPost(guest, own.id, { locked: true })).ok()).toBe(true);
  expect((await reply(guest, own.id, 'kilitten sonra')).status()).toBe(403);
  expect((await reply(owner, own.id, 'moderatör notu')).status()).toBe(201);
  expect((await patchPost(guest, own.id, { locked: false })).status()).toBe(403);

  await guest.goto(`${forumPath()}/threads/${own.id}`);
  await expect(log(guest).getByRole('heading', { name: 'Sis ne zaman kalkar?', level: 2 })).toBeVisible();
  await expect(guest.getByText('Bu gönderi kilitlendi. Yalnızca moderatörler yanıt yazabilir.')).toBeVisible();
  await expect(guest.getByText('Bu gönderi kilitli; yanıt yazılamıyor.')).toBeVisible();
  await expect(guest.getByRole('textbox', { name: 'Mesaj' })).toHaveCount(0);
  await expect(log(guest).getByText('moderatör notu')).toBeVisible();

  // Through the menu the moderator unlocks it and the member's composer comes back live.
  await owner.goto(`${forumPath()}/threads/${own.id}`);
  await owner.getByRole('button', { name: 'Gönderi seçenekleri' }).click();
  await owner.getByRole('menuitem', { name: 'Kilidi aç' }).click();
  await expect(guest.getByRole('textbox', { name: 'Mesaj' })).toBeVisible();
  await guest.getByRole('textbox', { name: 'Mesaj' }).fill('teşekkürler');
  await guest.keyboard.press('Enter');
  await expect(log(owner).getByText('teşekkürler')).toBeVisible();

  // Forum-only fields are refused on plain threads.
  const general = (await (await owner.request.get(`/api/servers/${serverId}`)).json()).server.channels.find(
    (c: { name: string }) => c.name === 'genel',
  );
  const thread = (await (await owner.request.post(`/api/channels/${general.id}/threads`, { data: { name: 'düz konu' } })).json()).thread;
  expect((await patchPost(owner, thread.id, { pinned: true })).status()).toBe(400);
});

test('a new post and its replies reach another page live', async () => {
  await guest.goto(forumPath());
  await expect(guest.getByRole('main').getByRole('link', { name: /Sis ne zaman kalkar\?/ })).toBeVisible();
  const post = await createPost(owner, { title: 'Canlı duyuru', content: 'herkese merhaba', tagIds: [tagIds['Öneri']] });
  const card = guest.getByRole('main').getByRole('link', { name: /Canlı duyuru/ });
  await expect(card).toBeVisible();
  await expect(card).toContainText('Yanıt yok');
  expect((await reply(owner, post.id, 'ek bilgi')).status()).toBe(201);
  await expect(card).toContainText('1 yanıt');
  expect((await patchPost(owner, post.id, { name: 'Canlı duyuru (güncel)' })).ok()).toBe(true);
  await expect(guest.getByRole('main').getByRole('link', { name: /Canlı duyuru \(güncel\)/ })).toBeVisible();
  expect((await owner.request.delete(`/api/threads/${post.id}`)).status()).toBe(204);
  await expect(guest.getByRole('main').getByRole('link', { name: /Canlı duyuru/ })).toHaveCount(0);
});

test('the forum list works on a phone', async ({ browser }) => {
  const context = await browser.newContext({
    storageState: await guest.context().storageState(),
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const phone = await context.newPage();
  await phone.goto(forumPath());
  const chips = phone.getByRole('group', { name: 'Etiketlere göre süz' });
  await expect(chips).toBeVisible();
  await expect(phone.getByRole('button', { name: 'Yeni gönderi' })).toBeVisible();
  const card = phone.getByRole('main').getByRole('link', { name: /Sis ne zaman kalkar\?/ });
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  // The page never scrolls sideways; the chip row scrolls on its own.
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await chips.evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto');
  if (process.env.SP) await phone.screenshot({ path: `${process.env.SP}/forum-phone.png` });

  await card.click();
  // The post opens as a full-screen sheet whose Back returns to the list.
  await expect(phone.getByRole('region', { name: 'Sis ne zaman kalkar?' }).getByRole('button', { name: 'Geri' })).toBeVisible();
  await expect(phone.getByRole('textbox', { name: 'Mesaj' })).toBeVisible();
  await context.close();
});

test('a member who cannot see the forum cannot read its posts', async () => {
  const [post] = await listPosts(owner);
  const res = await owner.request.put(`/api/channels/${forumId}/overwrites`, {
    data: { userId: guestId, allow: '0', deny: VIEW_CHANNEL.toString() },
  });
  expect(res.ok(), await res.text()).toBe(true);

  expect((await guest.request.get(`/api/channels/${forumId}/posts`)).status()).toBe(404);
  expect((await guest.request.get(`/api/channels/${forumId}/posts/${post!.id}`)).status()).toBe(404);
  expect((await guest.request.get(`/api/channels/${forumId}/forum`)).status()).toBe(404);
  expect((await guest.request.get(`/api/channels/${forumId}/threads`)).status()).toBe(404);
  expect((await guest.request.get(`/api/channels/${post!.id}/messages`)).status()).toBe(404);
  expect((await reply(guest, post!.id, 'gizlice')).status()).toBe(404);
  expect((await guest.request.post(`/api/channels/${forumId}/posts`, { data: { title: 'x', content: 'x', tagIds: [tagIds.Soru] } })).status()).toBe(404);
  const search = (await (await guest.request.get(`/api/servers/${serverId}/search?q=kahve`)).json()).messages as unknown[];
  expect(search).toHaveLength(0);
  const unread = (await (await guest.request.get('/api/unread')).json()).channels as { channelId: string }[];
  expect(unread.some((s) => s.channelId === post!.id)).toBe(false);

  await guest.goto(`${forumPath()}/threads/${post!.id}`);
  await expect(guest).toHaveURL(new RegExp(`/app/servers/${serverId}(/[0-9a-f-]{36})?$`));
  await expect(channelList(guest).getByRole('link', { name: 'soru-cevap' })).toHaveCount(0);
});
