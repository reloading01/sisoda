import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import { admin, loginAs, member, resetRateLimits, sql } from './helpers';

// RSVP answers, capacity and waitlist, role slots, the server calendar and the iCal feed.
// Admin owns a fresh server; member and outsider (created in 02) join it.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', username: 'yabanci', password: 'yabanci-sifre-1' };
const baseURL = 'https://localhost:8443';

let owner: Page;
let guest: Page;
let third: Page;
let anon: APIRequestContext;
let ids: Record<'owner' | 'guest' | 'third', string>;
let serverId = '';
let hiddenVoiceId = '';

interface View {
  id: string;
  rsvpCount: number;
  going: boolean;
  rsvpCounts: Record<'GOING' | 'MAYBE' | 'NOT_GOING', number>;
  waitlistCount: number;
  myRsvp: string | null;
  waitlistPosition: number | null;
  mySlotId: string | null;
  capacity: number | null;
  goingUsers: { id: string }[];
  maybeUsers: { id: string }[];
  slots: { id: string; name: string; capacity: number; users: { id: string }[] }[];
}

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function socketOf(page: Page) {
  const cookies = await page.context().cookies();
  const socket: Socket = io(baseURL, {
    path: '/socket.io',
    transports: ['websocket'],
    rejectUnauthorized: false,
    extraHeaders: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') },
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  return socket;
}

const inHours = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();

async function createEvent(data: Record<string, unknown>) {
  const res = await owner.request.post(`/api/servers/${serverId}/events`, {
    data: { description: null, endsAt: null, channelId: null, location: null, startsAt: inHours(48), ...data },
  });
  expect(res.status()).toBe(201);
  return (await res.json()).event as View;
}

const answer = (page: Page, eventId: string, data?: Record<string, unknown>) =>
  page.request.put(`/api/servers/${serverId}/events/${eventId}/rsvp`, data ? { data } : {});

async function viewOf(page: Page, eventId: string) {
  const { events } = await (await page.request.get(`/api/servers/${serverId}/events`)).json();
  return events.find((e: View) => e.id === eventId) as View;
}

async function feedUrl(page: Page) {
  const res = await page.request.post(`/api/servers/${serverId}/calendar-feed`);
  expect(res.ok()).toBe(true);
  const { url } = await res.json();
  expect(url).toMatch(/^https:\/\/localhost:8443\/api\/calendar\/[\w-]{40,}\.ics$/);
  return new URL(url).pathname;
}

// Unfolds RFC 5545 continuation lines.
const unfold = (body: string) => body.replace(/\r\n /g, '');

test.beforeEach(() => resetRateLimits());

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  third = await signedIn(browser, outsider);
  anon = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  const me = async (page: Page) => (await (await page.request.get('/api/users/me')).json()).user.id as string;
  ids = { owner: await me(owner), guest: await me(guest), third: await me(third) };
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Etkinlik, Takvim; Oda' } })).json();
  serverId = server.id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  for (const page of [guest, third]) expect((await page.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  const everyoneId = server.roles.find((r: { isDefault: boolean }) => r.isDefault).id;
  const created = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name: 'yonetim-ses', type: 'VOICE', categoryId: null } });
  hiddenVoiceId = (await created.json()).channel.id;
  const hidden = await owner.request.put(`/api/channels/${hiddenVoiceId}/overwrites`, { data: { roleId: everyoneId, allow: '0', deny: '1' } });
  expect(hidden.ok()).toBe(true);
});

test.afterAll(async () => {
  await anon.dispose();
});

test('answers are going, maybe or not going, counted per status and cleared with DELETE', async () => {
  const event = await createEvent({ title: 'Kamp ateşi' });
  expect(event).toMatchObject({ rsvpCount: 0, myRsvp: null, capacity: null, slots: [], rsvpCounts: { GOING: 0, MAYBE: 0, NOT_GOING: 0 } });

  // An empty PUT still means going, as older clients send it.
  expect((await answer(owner, event.id)).ok()).toBe(true);
  expect((await answer(guest, event.id, { status: 'MAYBE' })).ok()).toBe(true);
  const res = await answer(third, event.id, { status: 'NOT_GOING' });
  const mine = (await res.json()).event as View;
  expect(mine).toMatchObject({ myRsvp: 'NOT_GOING', going: false, rsvpCount: 1, rsvpCounts: { GOING: 1, MAYBE: 1, NOT_GOING: 1 } });
  expect(mine.goingUsers.map((u) => u.id)).toEqual([ids.owner]);
  expect(mine.maybeUsers.map((u) => u.id)).toEqual([ids.guest]);
  expect((await viewOf(guest, event.id)).myRsvp).toBe('MAYBE');

  const maybes = await (await owner.request.get(`/api/servers/${serverId}/events/${event.id}/users?status=MAYBE`)).json();
  expect(maybes.users.map((u: { id: string }) => u.id)).toEqual([ids.guest]);
  const going = await (await owner.request.get(`/api/servers/${serverId}/events/${event.id}/users`)).json();
  expect(going.users.map((u: { id: string }) => u.id)).toEqual([ids.owner]);

  expect((await answer(guest, event.id, { status: 'GOING' })).ok()).toBe(true);
  const cleared = (await (await guest.request.delete(`/api/servers/${serverId}/events/${event.id}/rsvp`)).json()).event as View;
  expect(cleared).toMatchObject({ myRsvp: null, rsvpCounts: { GOING: 1, MAYBE: 0, NOT_GOING: 1 } });
  expect((await answer(guest, event.id, { status: 'SOMETIMES' })).status()).toBe(400);
});

test('a full event puts new going answers on the waitlist and promotes in join order', async () => {
  const event = await createEvent({ title: 'Masa oyunu', capacity: 1 });
  expect(event.capacity).toBe(1);
  expect(((await (await answer(owner, event.id, { status: 'GOING' })).json()).event as View).going).toBe(true);

  const guestWait = ((await (await answer(guest, event.id, { status: 'GOING' })).json()).event as View);
  expect(guestWait).toMatchObject({ going: false, myRsvp: 'GOING', waitlistPosition: 1, waitlistCount: 1, rsvpCount: 1 });
  const thirdWait = ((await (await answer(third, event.id, { status: 'GOING' })).json()).event as View);
  expect(thirdWait).toMatchObject({ going: false, waitlistPosition: 2, waitlistCount: 2 });
  // Saying going again keeps the place in line.
  expect(((await (await answer(guest, event.id, { status: 'GOING' })).json()).event as View).waitlistPosition).toBe(1);
  const waitlist = await (await owner.request.get(`/api/servers/${serverId}/events/${event.id}/users?status=WAITLIST`)).json();
  expect(waitlist.users.map((u: { id: string }) => u.id)).toEqual([ids.guest, ids.third]);

  const socket = await socketOf(guest);
  try {
    const promoted = new Promise<View>((resolve) => socket.once('event:promoted', ({ event: view }: { event: View }) => resolve(view)));
    expect((await owner.request.delete(`/api/servers/${serverId}/events/${event.id}/rsvp`)).ok()).toBe(true);
    expect(await promoted).toMatchObject({ id: event.id, going: true, waitlistPosition: null });
  } finally {
    socket.disconnect();
  }
  expect(await viewOf(third, event.id)).toMatchObject({ going: false, waitlistPosition: 1, rsvpCount: 1, waitlistCount: 1 });

  // Moving from going to maybe frees the spot too; raising the capacity lets the rest in.
  expect((await answer(guest, event.id, { status: 'MAYBE' })).ok()).toBe(true);
  expect(await viewOf(third, event.id)).toMatchObject({ going: true, waitlistPosition: null, waitlistCount: 0 });
  expect((await answer(owner, event.id, { status: 'GOING' })).ok()).toBe(true);
  expect((await viewOf(owner, event.id)).waitlistPosition).toBe(1);
  const raised = await owner.request.patch(`/api/servers/${serverId}/events/${event.id}`, {
    data: { title: 'Masa oyunu', description: null, startsAt: event.startsAt, endsAt: null, channelId: null, location: null, capacity: 2 },
  });
  expect(raised.ok()).toBe(true);
  expect(((await raised.json()).event as View)).toMatchObject({ going: true, capacity: 2, rsvpCount: 2, waitlistCount: 0 });
  // Left out on PATCH, the capacity stays.
  const kept = await owner.request.patch(`/api/servers/${serverId}/events/${event.id}`, {
    data: { title: 'Masa oyunu!', description: null, startsAt: event.startsAt, endsAt: null, channelId: null, location: null },
  });
  expect(((await kept.json()).event as View).capacity).toBe(2);
  expect((await owner.request.post(`/api/servers/${serverId}/events`, {
    data: { title: 'Çok büyük', description: null, startsAt: inHours(30), endsAt: null, channelId: null, location: null, capacity: 1001 },
  })).status()).toBe(400);
});

test('three people racing for the last spot: exactly one gets it', async () => {
  for (let round = 0; round < 3; round++) {
    const event = await createEvent({ title: `Son yer ${round}`, capacity: 1 });
    const results = await Promise.all([owner, guest, third].map((page) => answer(page, event.id, { status: 'GOING' })));
    for (const res of results) expect(res.ok()).toBe(true);
    const views = await Promise.all(results.map(async (res) => ((await res.json()).event as View)));
    expect(views.filter((v) => v.going)).toHaveLength(1);
    expect(views.map((v) => v.waitlistPosition).filter((p) => p !== null).sort()).toEqual([1, 2]);
    expect(sql(`SELECT count(*) FROM event_rsvps WHERE event_id = '${event.id}' AND status = 'GOING' AND waitlisted_at IS NULL`)).toBe('1');
  }
});

test('going members take one open slot each; full slots and waitlisted members are refused', async () => {
  const event = await createEvent({ title: 'Baskın', capacity: 3, slots: [{ name: 'Tank', capacity: 1 }, { name: 'Destek', capacity: 2 }] });
  expect(event.slots.map((s) => [s.name, s.capacity])).toEqual([['Tank', 1], ['Destek', 2]]);
  const [tank, support] = event.slots;

  // Going and a slot in one answer.
  const taken = ((await (await answer(owner, event.id, { status: 'GOING', slotId: tank!.id })).json()).event as View);
  expect(taken.mySlotId).toBe(tank!.id);
  expect(taken.slots[0]!.users.map((u) => u.id)).toEqual([ids.owner]);
  expect((await answer(guest, event.id, { status: 'GOING', slotId: tank!.id })).status()).toBe(409);
  expect((await answer(guest, event.id, { status: 'MAYBE', slotId: support!.id })).status()).toBe(400);
  expect((await answer(guest, event.id, { status: 'GOING', slotId: support!.id })).ok()).toBe(true);
  // Without slotId the slot is kept; null leaves it.
  expect(((await (await answer(guest, event.id, { status: 'GOING' })).json()).event as View).mySlotId).toBe(support!.id);
  expect(((await (await answer(guest, event.id, { status: 'GOING', slotId: null })).json()).event as View).mySlotId).toBeNull();
  expect((await answer(guest, event.id, { status: 'GOING', slotId: support!.id })).ok()).toBe(true);
  expect((await answer(guest, event.id, { status: 'GOING', slotId: '00000000-0000-7000-8000-000000000000' })).status()).toBe(400);

  // Leaving going drops the slot.
  const maybe = ((await (await answer(owner, event.id, { status: 'MAYBE' })).json()).event as View);
  expect(maybe.mySlotId).toBeNull();
  expect(maybe.slots[0]!.users).toHaveLength(0);

  // Editing keeps slots that keep their id; dropped slots free their people.
  const edited = await owner.request.patch(`/api/servers/${serverId}/events/${event.id}`, {
    data: {
      title: 'Baskın',
      description: null,
      startsAt: event.startsAt,
      endsAt: null,
      channelId: null,
      location: null,
      slots: [{ id: support!.id, name: 'Şifacı', capacity: 2 }, { name: 'Hasar', capacity: 2 }],
    },
  });
  expect(edited.ok()).toBe(true);
  const view = await viewOf(guest, event.id);
  expect(view.slots.map((s) => s.name)).toEqual(['Şifacı', 'Hasar']);
  expect(view.mySlotId).toBe(support!.id);
  expect(view.slots[0]!.users.map((u) => u.id)).toEqual([ids.guest]);
  const tooMany = Array.from({ length: 11 }, (_, i) => ({ name: `Rol ${i}`, capacity: 1 }));
  expect((await owner.request.post(`/api/servers/${serverId}/events`, {
    data: { title: 'Fazla rol', description: null, startsAt: inHours(30), endsAt: null, channelId: null, location: null, slots: tooMany },
  })).status()).toBe(400);
});

test('reminders go to going and maybe, not to not going', async () => {
  test.setTimeout(120_000);
  const event = await createEvent({ title: 'Hemen başlıyor', startsAt: inHours(0.1) });
  expect((await answer(guest, event.id, { status: 'MAYBE' })).ok()).toBe(true);
  expect((await answer(third, event.id, { status: 'NOT_GOING' })).ok()).toBe(true);
  const [guestSocket, thirdSocket] = await Promise.all([socketOf(guest), socketOf(third)]);
  const thirdReminders: string[] = [];
  thirdSocket.on('event:reminder', ({ event: view }: { event: View }) => thirdReminders.push(view.id));
  try {
    const reminded = await new Promise<string>((resolve) => {
      guestSocket.on('event:reminder', ({ event: view }: { event: View }) => {
        if (view.id === event.id) resolve(view.id);
      });
    });
    expect(reminded).toBe(event.id);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(thirdReminders).not.toContain(event.id);
  } finally {
    guestSocket.disconnect();
    thirdSocket.disconnect();
  }
});

test('events take a voice or stage channel, not a text channel', async () => {
  const channel = async (type: string) =>
    (await (await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name: `etkinlik-${type.toLowerCase()}`, type, categoryId: null } })).json())
      .channel.id as string;
  const stageId = await channel('STAGE');
  expect((await createEvent({ title: 'Sahnede söyleşi', channelId: stageId })).channelId).toBe(stageId);
  const textId = await channel('TEXT');
  const res = await owner.request.post(`/api/servers/${serverId}/events`, {
    data: { title: 'Yazılı', description: null, endsAt: null, channelId: textId, location: null, startsAt: inHours(48) },
  });
  expect(res.status()).toBe(400);
});

test('the iCal feed lists visible events in RFC 5545 form and is private to its token', async () => {
  const weekly = await createEvent({
    title: 'Haftalık sohbet, çay; kahve',
    description: `Uzun açıklama: ${'çok güzel bir buluşma olacak '.repeat(6)}\nikinci satır`,
    location: 'Kütüphane',
    recurrence: 'WEEKLY',
    startsAt: '2030-01-07T18:00:00.000Z',
    endsAt: '2030-01-07T19:30:00.000Z',
  });
  const cancelled = await createEvent({ title: 'İptal olan buluşma' });
  expect((await owner.request.delete(`/api/servers/${serverId}/events/${cancelled.id}`)).status()).toBe(204);
  const secret = await createEvent({ title: 'Yönetim toplantısı', channelId: hiddenVoiceId });
  expect((await viewOf(guest, secret.id))).toBeUndefined();

  const ownerPath = await feedUrl(owner);
  const ownerFeed = await anon.get(ownerPath);
  expect(ownerFeed.status()).toBe(200);
  expect(ownerFeed.headers()['content-type']).toBe('text/calendar; charset=utf-8');
  const raw = await ownerFeed.text();
  expect(raw.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
  expect(raw.endsWith('END:VCALENDAR\r\n')).toBe(true);
  expect(raw.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  for (const line of raw.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  const text = unfold(raw);
  expect(text).toContain('X-WR-CALNAME:Etkinlik\\, Takvim\\; Oda');
  expect(text).toContain(`UID:${weekly.id}@sisoda`);
  expect(text).toContain('SUMMARY:Haftalık sohbet\\, çay\\; kahve');
  expect(text).toContain(`DESCRIPTION:Uzun açıklama: ${'çok güzel bir buluşma olacak '.repeat(6)}\\nikinci satır`);
  expect(text).toContain('DTSTART:20300107T180000Z\r\nDTEND:20300107T193000Z');
  expect(text).toContain('RRULE:FREQ=WEEKLY');
  expect(text).toContain('LOCATION:Kütüphane');
  expect(text).toMatch(new RegExp(`UID:${cancelled.id}@sisoda[\\s\\S]*?STATUS:CANCELLED\\r\\nEND:VEVENT`));
  expect(text).toContain(`UID:${secret.id}@sisoda`);
  expect(text).toContain('LOCATION:yonetim-ses');
  expect(text.match(/BEGIN:VEVENT/g)?.length).toBe(text.match(/END:VEVENT/g)?.length);

  const guestPath = await feedUrl(guest);
  const guestText = unfold(await (await anon.get(guestPath)).text());
  expect(guestText).toContain(`UID:${weekly.id}@sisoda`);
  expect(guestText).not.toContain(secret.id);
  expect(guestText).not.toContain('Yönetim toplantısı');

  const status = await (await guest.request.get(`/api/servers/${serverId}/calendar-feed`)).json();
  expect(status.feed.createdAt).toBeTruthy();
  expect(JSON.stringify(status)).not.toContain(guestPath.split('/').at(-1)!.replace('.ics', ''));

  for (const bad of ['/api/calendar/yanlis.ics', '/api/calendar/.ics', `${guestPath.slice(0, -5)}x.ics`]) {
    expect((await anon.get(bad)).status()).toBe(404);
  }

  const renewed = await feedUrl(guest);
  expect(renewed).not.toBe(guestPath);
  expect((await anon.get(guestPath)).status()).toBe(404);
  expect((await anon.get(renewed)).status()).toBe(200);
  expect((await guest.request.delete(`/api/servers/${serverId}/calendar-feed`)).status()).toBe(204);
  expect((await anon.get(renewed)).status()).toBe(404);
  // Someone who left the server gets nothing from an old feed.
  const thirdPath = await feedUrl(third);
  expect((await third.request.post(`/api/servers/${serverId}/leave`)).ok()).toBe(true);
  expect((await anon.get(thirdPath)).status()).toBe(404);
});

test('the events page answers, shows capacity, the waitlist and slots, and edits them', async () => {
  const event = await createEvent({ title: 'Ekran turnuvası', capacity: 1, slots: [{ name: 'Kaptan', capacity: 1 }] });
  expect((await answer(owner, event.id, { status: 'GOING' })).ok()).toBe(true);

  await guest.goto(`/app/servers/${serverId}/events`);
  const card = guest.getByRole('article', { name: 'Ekran turnuvası' });
  await expect(card.getByText('1/1 kişi · Dolu')).toBeVisible();
  await card.getByRole('button', { name: 'Belki' }).click();
  await expect(card.getByRole('button', { name: 'Belki' })).toHaveAttribute('aria-pressed', 'true');
  await expect(card.getByText(/1 kişi belki/)).toBeVisible();
  await card.getByRole('button', { name: 'Katılıyorum' }).click();
  await expect(card.getByText('Yedek listede 1. sıradasın')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Kaptan rolünü seç' })).toHaveCount(0);

  // The owner steps back: the guest is promoted live and can take the slot.
  expect((await owner.request.delete(`/api/servers/${serverId}/events/${event.id}/rsvp`)).ok()).toBe(true);
  await expect(card.getByText('Yedek listede 1. sıradasın')).toBeHidden();
  await expect(guest.getByRole('status').getByText('Yedek listeden çıktın, yerin ayrıldı: Ekran turnuvası')).toBeVisible();
  await card.getByRole('button', { name: 'Kaptan rolünü seç' }).click();
  await expect(card.getByRole('button', { name: 'Kaptan rolünü bırak' })).toHaveAttribute('aria-pressed', 'true');
  await expect(card.getByRole('list', { name: 'Roller' })).toContainText('1/1');
  await card.getByRole('button', { name: 'Katılıyorum' }).click();
  await expect(card.getByRole('button', { name: 'Katılıyorum' })).toHaveAttribute('aria-pressed', 'false');

  // Creating with a capacity and slots from the dialog.
  await owner.goto(`/app/servers/${serverId}/events`);
  await owner.getByRole('button', { name: 'Etkinlik oluştur' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Etkinlik oluştur' });
  await dialog.getByLabel('Etkinlik adı').fill('Sahne gecesi');
  const start = new Date(Date.now() + 26 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  await dialog.getByLabel('Başlangıç').fill(`${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}T20:00`);
  await dialog.getByLabel('Kişi sınırı').fill('5');
  await dialog.getByRole('button', { name: 'Rol ekle' }).click();
  await dialog.getByLabel('1. rolün adı').fill('Vokal');
  await dialog.getByLabel('1. roldeki kişi sayısı').fill('2');
  await dialog.getByRole('button', { name: 'Rol ekle' }).click();
  await dialog.getByLabel('2. rolün adı').fill('Gitar');
  await dialog.getByRole('button', { name: 'Oluştur' }).click();
  await expect(dialog).toBeHidden();
  const created = owner.getByRole('article', { name: 'Sahne gecesi' });
  await expect(created.getByText('0/5 kişi')).toBeVisible();
  await expect(created.getByRole('list', { name: 'Roller' })).toContainText('Vokal0/2');
  await expect(created.getByRole('list', { name: 'Roller' })).toContainText('Gitar0/1');

  // Editing removes a slot and the capacity.
  await created.getByRole('button', { name: 'Sahne gecesi seçenekleri' }).click();
  await owner.getByRole('menuitem', { name: 'Düzenle' }).click();
  const edit = owner.getByRole('dialog', { name: 'Etkinliği düzenle' });
  await expect(edit.getByLabel('Kişi sınırı')).toHaveValue('5');
  await edit.getByLabel('Kişi sınırı').fill('');
  await edit.getByRole('button', { name: '2. rolü kaldır' }).click();
  await edit.getByRole('button', { name: 'Kaydet' }).click();
  await expect(edit).toBeHidden();
  await expect(created.getByText('0 kişi katılıyor')).toBeVisible();
  await expect(created.getByRole('list', { name: 'Roller' })).not.toContainText('Gitar');
});

test('the calendar tab marks days with events and lists a picked day; the feed dialog hands out the URL', async () => {
  const startsAt = new Date(Date.now() + 3 * 24 * 3600_000);
  startsAt.setHours(19, 0, 0, 0);
  await createEvent({ title: 'Takvimdeki buluşma', startsAt: startsAt.toISOString() });
  await guest.goto(`/app/servers/${serverId}/events`);
  await guest.getByRole('tab', { name: 'Takvim' }).click();
  await expect(guest.getByRole('tab', { name: 'Takvim' })).toHaveAttribute('aria-selected', 'true');
  // Turkish weeks start on Monday.
  const heads = guest.getByRole('tabpanel').locator('.grid > div');
  await expect(heads.first()).toHaveText(/pzt/i);
  if (startsAt.getMonth() !== new Date().getMonth()) await guest.getByRole('button', { name: 'Sonraki ay' }).click();
  const dayLabel = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long' }).format(startsAt);
  const day = guest.getByRole('button', { name: new RegExp(`^${dayLabel} .*etkinlik$`) });
  await expect(day).toBeVisible();
  await day.click();
  await expect(day).toHaveAttribute('aria-pressed', 'true');
  await expect(guest.getByRole('article', { name: 'Takvimdeki buluşma' })).toBeVisible();

  await guest.getByRole('button', { name: 'Takvime ekle' }).click();
  const dialog = guest.getByRole('dialog', { name: 'Takvime ekle' });
  await expect(dialog.getByText('Google Takvim', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Takvim adresi oluştur' }).click();
  const url = await dialog.getByLabel('Takvim adresi').inputValue();
  expect(url).toMatch(/\/api\/calendar\/[\w-]+\.ics$/);
  await expect(dialog.getByRole('link', { name: 'Apple Takvim’de aç' })).toHaveAttribute('href', url.replace('https:', 'webcal:'));
  const feed = unfold(await (await anon.get(new URL(url).pathname)).text());
  expect(feed).toContain('SUMMARY:Takvimdeki buluşma');
  await dialog.getByRole('button', { name: 'Kapat' }).last().click();
  await guest.getByRole('button', { name: 'Takvime ekle' }).click();
  await expect(guest.getByRole('dialog', { name: 'Takvime ekle' }).getByRole('button', { name: 'Yeni adres oluştur' })).toBeVisible();
  await guest.keyboard.press('Escape');

  // Phone width: the month grid fits without sideways scrolling.
  await guest.setViewportSize({ width: 375, height: 812 });
  await guest.goto(`/app/servers/${serverId}/events`);
  await guest.getByRole('tab', { name: 'Takvim' }).click();
  await expect(guest.getByRole('button', { name: 'Önceki ay' })).toBeVisible();
  expect(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await guest.screenshot({ path: 'test-results/47-calendar-mobile.png' });
  await guest.setViewportSize({ width: 1280, height: 800 });
  await guest.getByRole('tab', { name: 'Liste' }).click();
  await guest.screenshot({ path: 'test-results/47-events-desktop.png' });
});
