import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Board channels ("Pano"): default columns, cards made, moved and edited live, assignment through
// the inbox, a card's comment thread, permissions, concurrent moves, keyboard moves and the phone
// layout. Admin owns the server, member joins it.
test.describe.configure({ mode: 'serial' });

const SEND_MESSAGES = 1n << 1n;
const shots = process.env.E2E_SHOTS;

interface Card {
  id: string;
  columnId: string;
  position: number;
  title: string;
  creatorId: string | null;
  threadId: string | null;
  assigneeIds: string[];
}
interface Board {
  columns: { id: string; name: string }[];
  cards: Card[];
}

let owner: Page;
let guest: Page;
let serverId = '';
let boardId = '';
let ownerId = '';
let guestId = '';
let columns: Board['columns'] = [];

async function signedIn(browser: Browser, user: { email: string; password: string }, phone = false) {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1400, height: 850 } },
  );
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

const boardApi = (path = '') => `/api/channels/${boardId}/board${path}`;
const readBoard = async (page: Page) => (await (await page.request.get(boardApi())).json()) as Board;
const columnId = (name: string) => columns.find((c) => c.name === name)!.id;

async function createCard(page: Page, title: string, column = 'Yapılacak') {
  const res = await page.request.post(boardApi('/cards'), { data: { columnId: columnId(column), title } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).card as Card;
}

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const cardButton = (page: Page, title: string) => page.getByRole('button', { name: `${title} kartı`, exact: true });
const cardPanel = (page: Page) => page.getByRole('complementary', { name: /^Kart: / });
const cardIdsIn = (page: Page, name: string) => column(page, name).locator('[data-card-id]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-card-id')));

function apiOrder(board: Board, name: string) {
  return board.cards
    .filter((c) => c.columnId === columnId(name))
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
    .map((c) => c.id);
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  ownerId = (await (await owner.request.get('/api/users/me')).json()).user.id;
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Pano Evi' } })).json();
  serverId = server.id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('a board channel is created from the channel dialog with the default columns', async () => {
  await owner.goto(`/app/servers/${serverId}`);
  await owner.getByRole('button', { name: 'Sunucu menüsü' }).click();
  await owner.getByRole('menuitem', { name: 'Kanal oluştur' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Kanal oluştur' });
  await expect(dialog.getByText('Sütunlarda görev kartları; her kartın kendi yorumları')).toBeVisible();
  await dialog.getByRole('radio', { name: /Pano/ }).check();
  await dialog.getByLabel('Kanal adı').fill('Görevler');
  await expect(dialog.getByText('#görevler')).toBeVisible();
  await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
  await expect(owner.getByRole('heading', { name: 'görevler', level: 1 })).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/servers/${serverId}/[0-9a-f-]{36}$`));
  boardId = owner.url().split('/').pop()!;

  for (const name of ['Yapılacak', 'Yapılıyor', 'Bitti']) await expect(column(owner, name)).toBeVisible();
  const board = await readBoard(owner);
  expect(board.columns.map((c) => c.name)).toEqual(['Yapılacak', 'Yapılıyor', 'Bitti']);
  expect(board.cards).toEqual([]);
  columns = board.columns;

  // A board holds cards, not loose messages, and has no voice room.
  expect((await owner.request.post(`/api/channels/${boardId}/messages`, { data: { content: 'doğrudan' } })).status()).toBe(400);
  expect((await owner.request.post(`/api/voice/${boardId}/token`, { data: { e2ee: true } })).status()).toBe(400);
  // Only boards answer the board endpoints.
  const generalId = (await (await owner.request.get(`/api/servers/${serverId}`)).json()).server.channels.find((c: { name: string }) => c.name === 'genel').id;
  expect((await owner.request.get(`/api/channels/${generalId}/board`)).status()).toBe(400);
});

test('cards are created, moved and edited, and the other member sees it live', async () => {
  await guest.goto(`/app/servers/${serverId}/${boardId}`);
  await expect(column(guest, 'Yapılacak')).toBeVisible();

  await column(owner, 'Yapılacak').getByRole('button', { name: 'Kart ekle' }).click();
  await owner.getByLabel('Kart başlığı').fill('Afiş tasarla');
  await owner.getByLabel('Kart başlığı').press('Enter');
  await expect(cardButton(owner, 'Afiş tasarla')).toBeVisible();
  await expect(column(guest, 'Yapılacak').getByRole('button', { name: 'Afiş tasarla kartı' })).toBeVisible();

  await cardButton(owner, 'Afiş tasarla').click();
  const panel = cardPanel(owner);
  await expect(panel).toBeVisible();
  const title = panel.getByLabel('Kart başlığı');
  await title.fill('Etkinlik afişini tasarla');
  await title.press('Enter');
  await expect(column(guest, 'Yapılacak').getByRole('button', { name: 'Etkinlik afişini tasarla kartı' })).toBeVisible();

  await panel.getByRole('button', { name: 'Düzenle' }).click();
  await panel.getByLabel('Açıklama').fill('**A3** boyutunda, iki renk.');
  await panel.getByRole('button', { name: 'Kaydet' }).click();
  await expect(panel.locator('strong', { hasText: 'A3' })).toBeVisible();

  await panel.getByRole('button', { name: 'Etiket ekle' }).click();
  await panel.getByLabel('Etiket adı').fill('acil');
  await panel.getByRole('radio', { name: '#c4584b' }).click();
  await panel.getByRole('button', { name: 'Etiket ekle' }).click();
  await expect(column(guest, 'Yapılacak').getByText('acil', { exact: true })).toBeVisible();

  // A due date in the past shows the card as overdue, in the danger color.
  await panel.getByLabel('Bitiş tarihi').fill('2020-01-15');
  const guestCard = cardButton(guest, 'Etkinlik afişini tasarla');
  await expect(guestCard.getByText('Süresi geçti')).toBeAttached();
  await expect(guestCard.locator('time').locator('..')).toHaveClass(/text-danger/);
  let board = await readBoard(owner);
  const card = board.cards[0]!;
  expect(card).toMatchObject({ title: 'Etkinlik afişini tasarla', creatorId: ownerId, labels: [{ name: 'acil', color: '#c4584b' }] });

  // Labels only take the role color presets.
  const badColor = await owner.request.patch(boardApi(`/cards/${card.id}`), { data: { labels: [{ name: 'x', color: '#123456' }] } });
  expect(badColor.status()).toBe(400);

  // The column picker in the panel moves the card; a drag with the mouse moves it too.
  await panel.getByRole('combobox', { name: 'Sütun' }).selectOption({ label: 'Yapılıyor' });
  await expect(column(guest, 'Yapılıyor').getByRole('button', { name: 'Etkinlik afişini tasarla kartı' })).toBeVisible();
  await panel.getByRole('button', { name: 'Kartı kapat' }).click();
  await expect(panel).toHaveCount(0);

  const second = await createCard(owner, 'Salon rezervasyonu');
  await expect(cardButton(owner, 'Salon rezervasyonu')).toBeVisible();
  const from = (await cardButton(owner, 'Salon rezervasyonu').boundingBox())!;
  const to = (await column(owner, 'Yapılıyor').boundingBox())!;
  await owner.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await owner.mouse.down();
  await owner.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
  await owner.mouse.move(to.x + to.width / 2, to.y + 60, { steps: 15 });
  await owner.mouse.up();
  await expect(column(guest, 'Yapılıyor').getByRole('button', { name: 'Salon rezervasyonu kartı' })).toBeVisible();
  board = await readBoard(owner);
  expect(board.cards.find((c) => c.id === second.id)?.columnId).toBe(columnId('Yapılıyor'));
  expect(await cardIdsIn(guest, 'Yapılıyor')).toEqual(apiOrder(board, 'Yapılıyor'));
  if (shots) await owner.screenshot({ path: `${shots}/board-desktop.png` });
});

test('assigning a member notifies them through the inbox, and "Bana atanan" filters to their cards', async () => {
  const before = (await (await guest.request.get('/api/inbox?unread=true')).json()).unreadCount as number;
  await cardButton(owner, 'Etkinlik afişini tasarla').click();
  const panel = cardPanel(owner);
  await panel.getByRole('combobox', { name: 'Kişi ekle' }).selectOption(guestId);
  await expect(panel.getByRole('button', { name: /karttan çıkar$/ })).toHaveCount(1);
  await expect(cardButton(guest, 'Etkinlik afişini tasarla').getByLabel(/^Atananlar: /)).toBeVisible();

  await expect(guest.getByRole('button', { name: /^Gelen kutusu/ })).toHaveAccessibleName(`Gelen kutusu, ${before + 1} okunmamış`);
  const inbox = (await (await guest.request.get('/api/inbox?unread=true')).json()) as {
    items: { reason: string; channelName: string; threadParentId: string; message: { system: { type: string } | null; author: { id: string } } }[];
  };
  expect(inbox.items[0]).toMatchObject({
    reason: 'MENTION',
    channelName: 'Etkinlik afişini tasarla',
    threadParentId: boardId,
    message: { system: { type: 'BOARD_ASSIGN' }, author: { id: ownerId } },
  });
  await guest.getByRole('button', { name: /^Gelen kutusu/ }).click();
  const inboxPanel = guest.getByRole('region', { name: 'Gelen kutusu' });
  await expect(inboxPanel.getByText('seni bir karta atadı')).toBeVisible();
  // Opening it goes to the board with the card's panel.
  await inboxPanel.getByText('seni bir karta atadı').click();
  await expect(cardPanel(guest)).toHaveAccessibleName('Kart: Etkinlik afişini tasarla');
  await expect(cardPanel(guest).getByText('karta atadı:')).toBeVisible();
  await guest.getByRole('button', { name: 'Kartı kapat' }).click();
  await expect(guest).toHaveURL(new RegExp(`/app/servers/${serverId}/${boardId}$`));

  // Assigning yourself pings nobody.
  const unread = (await (await owner.request.get('/api/inbox?unread=true')).json()).unreadCount as number;
  await panel.getByRole('combobox', { name: 'Kişi ekle' }).selectOption(ownerId);
  await expect(panel.getByRole('button', { name: /karttan çıkar$/ })).toHaveCount(2);
  expect((await (await owner.request.get('/api/inbox?unread=true')).json()).unreadCount).toBe(unread);
  await panel.getByRole('button', { name: 'Kartı kapat' }).click();

  // Only server members who can see the board can be assigned.
  const card = (await readBoard(owner)).cards.find((c) => c.title === 'Salon rezervasyonu')!;
  const stranger = await owner.request.patch(boardApi(`/cards/${card.id}`), { data: { assigneeIds: ['00000000-0000-7000-8000-000000000000'] } });
  expect(stranger.status()).toBe(400);

  await guest.getByRole('button', { name: 'Bana atanan' }).click();
  await expect(cardButton(guest, 'Etkinlik afişini tasarla')).toBeVisible();
  await expect(cardButton(guest, 'Salon rezervasyonu')).toHaveCount(0);
  await guest.getByRole('button', { name: 'Filtreleri temizle' }).click();
  await expect(cardButton(guest, 'Salon rezervasyonu')).toBeVisible();
});

test('a card gets a comment thread on the first comment, and finishing it posts a quiet line', async () => {
  let card = (await readBoard(owner)).cards.find((c) => c.title === 'Salon rezervasyonu')!;
  expect(card.threadId).toBeNull();
  await cardButton(guest, 'Salon rezervasyonu').click();
  const panel = cardPanel(guest);
  await panel.getByLabel('Yorum yaz').fill('Cuma akşamı için sordum, yarın dönecekler.');
  await panel.getByLabel('Yorum yaz').press('Enter');
  await expect(panel.getByRole('log', { name: 'Mesajlar' }).getByText('Cuma akşamı için sordum')).toBeVisible();
  card = (await readBoard(owner)).cards.find((c) => c.id === card.id)!;
  expect(card.threadId).not.toBeNull();
  await expect(cardButton(owner, 'Salon rezervasyonu').getByLabel('1 yorum')).toBeVisible();

  // Later comments are ordinary messages of the thread, with the usual composer.
  await panel.getByRole('textbox', { name: 'Mesaj' }).fill(`<@${ownerId}> onay gelince haber veririm`);
  await panel.getByRole('textbox', { name: 'Mesaj' }).press('Enter');
  await expect(panel.getByRole('log', { name: 'Mesajlar' }).getByText('onay gelince haber veririm')).toBeVisible();
  const threadMessages = async () =>
    (await (await owner.request.get(`/api/channels/${card.threadId}/messages`)).json()).messages as { content: string; mentionIds: string[] }[];
  // The composer shows the message before the server has it.
  await expect.poll(async () => (await threadMessages()).map((m) => m.content)).toEqual([
    'Cuma akşamı için sordum, yarın dönecekler.',
    `<@${ownerId}> onay gelince haber veririm`,
  ]);
  const messages = await threadMessages();
  expect(messages[1]!.mentionIds).toEqual([ownerId]);
  const inbox = (await (await owner.request.get('/api/inbox')).json()).items as { message: { content: string }; reason: string }[];
  expect(inbox[0]).toMatchObject({ reason: 'MENTION', message: { content: `<@${ownerId}> onay gelince haber veririm` } });

  // A second "first comment" goes into the same thread.
  const again = await owner.request.post(boardApi(`/cards/${card.id}/comments`), { data: { content: 'tamam' } });
  expect(again.status()).toBe(201);
  expect((await again.json()).card.threadId).toBe(card.threadId);
  await expect(cardButton(owner, 'Salon rezervasyonu').getByLabel('3 yorum')).toBeVisible();

  // Moving it into the last column says so in the thread, without a ping.
  const moved = await owner.request.post(boardApi(`/cards/${card.id}/move`), { data: { columnId: columnId('Bitti'), index: 0 } });
  expect(moved.ok()).toBe(true);
  await expect(panel.getByText('kartı tamamladı.')).toBeVisible();
  await expect(column(guest, 'Bitti').getByRole('button', { name: 'Salon rezervasyonu kartı' })).toBeVisible();
  await panel.getByRole('button', { name: 'Kartı kapat' }).click();
});

test('permissions: writing needs send rights; deleting and archiving need the creator or Manage messages', async () => {
  const set = async (deny: bigint) => {
    const res = await owner.request.put(`/api/channels/${boardId}/overwrites`, { data: { userId: guestId, allow: '0', deny: deny.toString() } });
    expect(res.ok(), await res.text()).toBe(true);
  };
  await set(SEND_MESSAGES);
  const blocked = await guest.request.post(boardApi('/cards'), { data: { columnId: columnId('Yapılacak'), title: 'olmaz' } });
  expect(blocked.status()).toBe(403);
  await guest.reload();
  await expect(column(guest, 'Yapılacak')).toBeVisible();
  await expect(guest.getByRole('button', { name: 'Kart ekle' })).toHaveCount(0);
  await set(0n);
  await guest.reload();
  await expect(guest.getByRole('button', { name: 'Kart ekle' }).first()).toBeVisible();

  const mine = await createCard(guest, 'Ses sistemini dene');
  const theirs = (await readBoard(owner)).cards.find((c) => c.title === 'Etkinlik afişini tasarla')!;
  // Members may edit anyone's card, but not delete or archive it.
  expect((await guest.request.patch(boardApi(`/cards/${theirs.id}`), { data: { description: 'İki renk, mat kâğıt.' } })).ok()).toBe(true);
  expect((await guest.request.delete(boardApi(`/cards/${theirs.id}`))).status()).toBe(403);
  expect((await guest.request.patch(boardApi(`/cards/${theirs.id}`), { data: { archived: true } })).status()).toBe(403);
  expect((await guest.request.put(boardApi('/columns'), { data: { columns: [{ name: 'Tek' }] } })).status()).toBe(403);

  // The creator archives their own card and brings it back.
  const archived = await guest.request.patch(boardApi(`/cards/${mine.id}`), { data: { archived: true } });
  expect((await archived.json()).card.archived).toBe(true);
  await expect(cardButton(owner, 'Ses sistemini dene')).toHaveCount(0);
  const list = (await (await guest.request.get(boardApi('?archived=true'))).json()) as Board;
  expect(list.cards.map((c) => c.id)).toEqual([mine.id]);
  await guest.getByRole('button', { name: 'Arşiv' }).click();
  const dialog = guest.getByRole('dialog', { name: 'Arşivlenen kartlar' });
  await dialog.getByRole('button', { name: 'Arşivden çıkar' }).click();
  await expect(cardButton(owner, 'Ses sistemini dene')).toBeVisible();
  await guest.keyboard.press('Escape');

  // A moderator deletes someone else's card, which lands in the audit log; the creator deletes their own.
  const other = await createCard(guest, 'Silinecek kart');
  expect((await owner.request.delete(boardApi(`/cards/${other.id}`))).status()).toBe(204);
  await expect(cardButton(guest, 'Silinecek kart')).toHaveCount(0);
  const { entries } = await (await owner.request.get(`/api/servers/${serverId}/audit-log`)).json();
  expect(entries[0]).toMatchObject({ action: 'BOARD_CARD_DELETE', targetId: other.id, details: { name: 'Silinecek kart' } });
  expect((await guest.request.delete(boardApi(`/cards/${mine.id}`))).status()).toBe(204);
  await expect(cardButton(owner, 'Ses sistemini dene')).toHaveCount(0);
});

test('concurrent moves keep every column in one consistent order', async () => {
  const titles = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6'];
  const created: Card[] = [];
  for (const title of titles) created.push(await createCard(owner, title));
  const names = ['Yapılacak', 'Yapılıyor', 'Bitti'];
  const moves = Array.from({ length: 18 }, (_, i) => {
    const page = i % 2 === 0 ? owner : guest;
    const card = created[i % created.length]!;
    return page.request.post(boardApi(`/cards/${card.id}/move`), { data: { columnId: columnId(names[(i * 7) % 3]!), index: (i * 5) % 4 } });
  });
  for (const res of await Promise.all(moves)) expect(res.ok(), await res.text()).toBe(true);

  const board = await readBoard(owner);
  expect(board.cards.filter((c) => titles.includes(c.title))).toHaveLength(titles.length);
  for (const name of names) {
    const positions = board.cards.filter((c) => c.columnId === columnId(name)).map((c) => c.position);
    expect(new Set(positions).size, `duplicate positions in ${name}`).toBe(positions.length);
  }
  // Two cards sent to the top of one column at once both get there, one above the other.
  const [a, b] = [created[0]!, created[1]!];
  await Promise.all([
    owner.request.post(boardApi(`/cards/${a.id}/move`), { data: { columnId: columnId('Yapılıyor'), index: 0 } }),
    guest.request.post(boardApi(`/cards/${b.id}/move`), { data: { columnId: columnId('Yapılıyor'), index: 0 } }),
  ]);
  const after = await readBoard(owner);
  expect(apiOrder(after, 'Yapılıyor').slice(0, 2).sort()).toEqual([a.id, b.id].sort());
  const top = after.cards.filter((c) => c.id === a.id || c.id === b.id).map((c) => c.position).sort();
  expect(top).toEqual([0, 1]);
  // Both members' boards end up showing the server's order.
  for (const name of names) {
    await expect.poll(() => cardIdsIn(owner, name)).toEqual(apiOrder(after, name));
    await expect.poll(() => cardIdsIn(guest, name)).toEqual(apiOrder(after, name));
  }
});

test('a card moves with the keyboard: Space picks it up, arrows move it, Space drops it', async () => {
  const card = await createCard(owner, 'Klavyeyle taşı');
  const button = cardButton(owner, 'Klavyeyle taşı');
  await expect(button).toBeVisible();
  await button.focus();
  await owner.keyboard.press('Space');
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  // An arrow pressed within milliseconds of picking the card up comes before dnd-kit has measured the
  // columns and is ignored, so the press is repeated until the card is over the next column.
  const overNext = owner.getByRole('status').filter({ hasText: 'Klavyeyle taşı kartı Yapılıyor sütununda' });
  await expect(async () => {
    await owner.keyboard.press('ArrowRight');
    await expect(overNext).toBeAttached({ timeout: 500 });
  }).toPass();
  await owner.keyboard.press('Space');
  await expect.poll(async () => (await readBoard(owner)).cards.find((c) => c.id === card.id)?.columnId).toBe(columnId('Yapılıyor'));
  await expect(column(guest, 'Yapılıyor').getByRole('button', { name: 'Klavyeyle taşı kartı' })).toBeVisible();

  // Enter opens the card instead.
  await cardButton(owner, 'Klavyeyle taşı').focus();
  await owner.keyboard.press('Enter');
  await expect(cardPanel(owner)).toHaveAccessibleName('Kart: Klavyeyle taşı');
  await owner.keyboard.press('Escape');
  await expect(cardPanel(owner)).toHaveCount(0);
});

test('managers rename, add, reorder and remove columns; removed columns hand their cards to the first', async () => {
  await owner.getByRole('button', { name: 'Sütunlar', exact: true }).click();
  const dialog = owner.getByRole('dialog', { name: 'Sütunları düzenle' });
  await dialog.getByLabel('2. sütunun adı').fill('Sürüyor');
  await dialog.getByRole('button', { name: 'Sütun ekle' }).click();
  await dialog.getByLabel('4. sütunun adı').fill('İnceleme');
  await dialog.getByRole('button', { name: 'İnceleme sütununu yukarı taşı' }).click();
  await dialog.getByRole('button', { name: 'Kaydet' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(column(guest, 'İnceleme')).toBeVisible();
  let board = await readBoard(owner);
  expect(board.columns.map((c) => c.name)).toEqual(['Yapılacak', 'Sürüyor', 'İnceleme', 'Bitti']);
  columns = board.columns;

  const moving = apiOrder(board, 'Sürüyor');
  const res = await owner.request.put(boardApi('/columns'), {
    data: { columns: board.columns.filter((c) => c.name !== 'Sürüyor').map(({ id, name }) => ({ id, name })) },
  });
  expect(res.ok()).toBe(true);
  board = await readBoard(owner);
  expect(board.columns.map((c) => c.name)).toEqual(['Yapılacak', 'İnceleme', 'Bitti']);
  columns = board.columns;
  expect(apiOrder(board, 'Yapılacak').slice(-moving.length)).toEqual(moving);
  await expect(column(guest, 'Sürüyor')).toHaveCount(0);
  await expect.poll(() => cardIdsIn(guest, 'Yapılacak')).toEqual(apiOrder(board, 'Yapılacak'));

  const tooMany = await owner.request.put(boardApi('/columns'), { data: { columns: Array.from({ length: 11 }, (_, i) => ({ name: `S${i}` })) } });
  expect(tooMany.status()).toBe(400);
  expect((await owner.request.put(boardApi('/columns'), { data: { columns: [] } })).status()).toBe(400);
});

test('on a phone the board shows one column at a time with tabs, and a card opens as a full sheet', async ({ browser }) => {
  const phone = await signedIn(browser, member, true);
  await phone.goto(`/app/servers/${serverId}/${boardId}`);
  const tabs = phone.getByRole('tablist', { name: 'Sütunlar' });
  await expect(tabs.getByRole('tab')).toHaveCount(3);
  await expect(tabs.getByRole('tab', { name: /^Yapılacak/ })).toHaveAttribute('aria-selected', 'true');
  await expect(phone.getByRole('tabpanel')).toHaveCount(1);
  await expect(phone.getByRole('tabpanel')).toHaveAccessibleName(/^Yapılacak/);
  await tabs.getByRole('tab', { name: /^Bitti/ }).tap();
  await expect(phone.getByRole('tabpanel')).toHaveAccessibleName(/^Bitti/);
  await expect(phone.getByRole('tabpanel').getByRole('button', { name: 'Salon rezervasyonu kartı' })).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await phone.getByRole('button', { name: 'Salon rezervasyonu kartı' }).tap();
  const panel = cardPanel(phone);
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.width).toBe(390);
  expect(box.x).toBe(0);
  await expect(panel.getByRole('log', { name: 'Mesajlar' }).getByText('Cuma akşamı için sordum')).toBeVisible();
  if (shots) await phone.screenshot({ path: `${shots}/board-phone-card.png` });
  await panel.getByRole('button', { name: 'Kartı kapat' }).tap();
  await expect(panel).toHaveCount(0);
  if (shots) await phone.screenshot({ path: `${shots}/board-phone.png` });
  await phone.context().close();
});
