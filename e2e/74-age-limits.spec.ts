import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits, sql } from './helpers';

// An age-restricted forum's post list and forwarding out of an age-restricted channel both need the
// 18+ confirmation, like reading the channel's messages does.
test.describe.configure({ mode: 'serial' });

let owner: Page;
let guest: Page;
let guestId = '';
let confirmedBefore = '';
let serverId = '';
let generalId = '';
let forumId = '';
let postId = '';
let adultId = '';
let adultMessageId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function ok<T>(response: Promise<{ ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<T> }>) {
  const res = await response;
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
}

const setConfirmed = (value: string) => sql(`UPDATE users SET age_confirmed_at = ${value} WHERE id = '${guestId}'`);

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  guestId = (await ok<{ user: { id: string } }>(guest.request.get('/api/users/me'))).user.id;
  confirmedBefore = sql(`SELECT coalesce(age_confirmed_at::text, '') FROM users WHERE id = '${guestId}'`);

  const { server } = await ok<{ server: { id: string; channels: { id: string; name: string }[] } }>(
    owner.request.post('/api/servers', { data: { name: 'Yaş Sınırı' } }),
  );
  serverId = server.id;
  generalId = server.channels.find((c) => c.name === 'genel')!.id;
  const channel = (name: string, type: string) =>
    ok<{ channel: { id: string } }>(owner.request.post(`/api/servers/${serverId}/channels`, { data: { name, type, categoryId: null } }));
  forumId = (await channel('yetiskin-forum', 'FORUM')).channel.id;
  adultId = (await channel('yetiskin', 'TEXT')).channel.id;
  postId = (await ok<{ post: { id: string } }>(owner.request.post(`/api/channels/${forumId}/posts`, { data: { title: 'Gizli konu', content: 'ilk mesaj' } }))).post.id;
  adultMessageId = (await ok<{ message: { id: string } }>(owner.request.post(`/api/channels/${adultId}/messages`, { data: { content: 'yetişkin içerik' } }))).message.id;
  for (const id of [forumId, adultId]) await ok(owner.request.patch(`/api/servers/${serverId}/channels/${id}`, { data: { nsfw: true } }));

  const { invite } = await ok<{ invite: { code: string } }>(
    owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } }),
  );
  await ok(guest.request.post(`/api/invites/${invite.code}/accept`));
  setConfirmed('NULL');
});

test.afterAll(async () => {
  setConfirmed(confirmedBefore ? `'${confirmedBefore}'` : 'NULL');
  await owner.request.delete(`/api/servers/${serverId}`);
  await owner.context().close();
  await guest.context().close();
});

test('posts of an age-restricted forum stay hidden until the age is confirmed', async () => {
  const list = await guest.request.get(`/api/channels/${forumId}/posts`);
  expect(list.status()).toBe(403);
  expect(await list.text()).not.toContain('Gizli konu');
  expect((await guest.request.get(`/api/channels/${forumId}/posts/${postId}`)).status()).toBe(403);

  setConfirmed('now()');
  const { posts } = await ok<{ posts: { name: string }[] }>(guest.request.get(`/api/channels/${forumId}/posts`));
  expect(posts.map((p) => p.name)).toContain('Gizli konu');
  setConfirmed('NULL');
});

test('a message is not forwarded out of an age-restricted channel without the confirmation', async () => {
  const forward = () => guest.request.post(`/api/channels/${adultId}/messages/${adultMessageId}/forward`, { data: { channelIds: [generalId] } });
  expect((await forward()).status()).toBe(403);
  const { messages } = await ok<{ messages: { content: string; forward: { content: string } | null }[] }>(guest.request.get(`/api/channels/${generalId}/messages`));
  expect(messages.some((m) => m.forward?.content === 'yetişkin içerik')).toBe(false);

  setConfirmed('now()');
  expect((await forward()).ok()).toBe(true);
});
