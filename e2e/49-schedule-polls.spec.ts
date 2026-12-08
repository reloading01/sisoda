import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

let owner: Page;
let guest: Page;
let serverId = '';
let textId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

const inDays = (days: number, hour: number) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  date.setUTCHours(hour, 0, 0, 0);
  return date.toISOString();
};

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Plan Odası' } })).json();
  serverId = server.id;
  textId = server.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('a scheduling poll takes times, everyone ticks several, and a manager turns the winner into an event', async () => {
  const slots = [inDays(3, 18), inDays(2, 18), inDays(4, 20)];
  const created = await owner.request.post(`/api/channels/${textId}/polls`, {
    data: { question: 'Oyun gecesi ne zaman?', slots, multiple: false, durationHours: 48 },
  });
  expect(created.status()).toBe(201);
  const { poll } = (await created.json()).message;
  // Times come back in order, as multiple choice, with empty texts.
  expect(poll.multiple).toBe(true);
  expect(poll.options.map((o: { startsAt: string }) => o.startsAt)).toEqual([...slots].sort());
  expect(poll.options.every((o: { text: string }) => o.text === '')).toBe(true);
  expect(poll.eventId).toBeNull();

  const [first, second] = poll.options as { id: string }[];
  expect((await owner.request.post(`/api/polls/${poll.id}/votes`, { data: { optionIds: [first!.id, second!.id] } })).ok()).toBe(true);
  expect((await guest.request.post(`/api/polls/${poll.id}/votes`, { data: { optionIds: [second!.id] } })).ok()).toBe(true);

  // Members without event permissions can vote but not schedule.
  expect((await guest.request.post(`/api/polls/${poll.id}/event`, { data: { optionId: second!.id } })).status()).toBe(403);
  const scheduled = await owner.request.post(`/api/polls/${poll.id}/event`, { data: { optionId: second!.id } });
  expect(scheduled.status()).toBe(201);
  const { event } = await scheduled.json();
  expect(event).toMatchObject({ title: 'Oyun gecesi ne zaman?', startsAt: [...slots].sort()[1] });

  const again = await owner.request.post(`/api/polls/${poll.id}/event`, { data: { optionId: first!.id } });
  expect(again.status()).toBe(409);
  const { events } = await (await guest.request.get(`/api/servers/${serverId}/events`)).json();
  expect(events.map((e: { id: string }) => e.id)).toContain(event.id);
  const { messages } = await (await guest.request.get(`/api/channels/${textId}/messages`)).json();
  expect(messages.find((m: { poll: { id: string } | null }) => m.poll?.id === poll.id).poll.eventId).toBe(event.id);
});

test('times must be distinct and ahead, and text polls cannot become events', async () => {
  const past = await owner.request.post(`/api/channels/${textId}/polls`, {
    data: { question: 'Dün?', slots: [new Date(Date.now() - 3_600_000).toISOString(), inDays(1, 12)], multiple: true, durationHours: null },
  });
  expect(past.status()).toBe(400);
  const twice = await owner.request.post(`/api/channels/${textId}/polls`, {
    data: { question: 'Aynı', slots: [inDays(1, 12), inDays(1, 12)], multiple: true, durationHours: null },
  });
  expect(twice.status()).toBe(400);
  const both = await owner.request.post(`/api/channels/${textId}/polls`, {
    data: { question: 'Karışık', options: ['a', 'b'], slots: [inDays(1, 12), inDays(2, 12)], multiple: true, durationHours: null },
  });
  expect(both.status()).toBe(400);

  const text = await owner.request.post(`/api/channels/${textId}/polls`, {
    data: { question: 'Pizza mı?', options: ['Evet', 'Hayır'], multiple: false, durationHours: null },
  });
  const { poll } = (await text.json()).message;
  expect((await owner.request.post(`/api/polls/${poll.id}/event`, { data: { optionId: poll.options[0].id } })).status()).toBe(400);
});

// YYYY-MM-DD in local time, as <input type="date"> takes it; the browser runs in the same zone.
const localDate = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

test('a time poll made in the composer becomes an event from its leading time', async () => {
  // The tests above use up the owner's poll quota.
  resetRateLimits();
  await owner.goto(`/app/servers/${serverId}/${textId}`);
  await guest.goto(`/app/servers/${serverId}/${textId}`);
  await owner.getByRole('button', { name: 'Diğer eklemeler' }).click();
  await owner.getByRole('menuitem', { name: 'Anket oluştur' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Anket oluştur' });
  await dialog.getByText('Zaman', { exact: true }).click();
  await expect(dialog.getByLabel('Soru')).toHaveAttribute('placeholder', 'Ne zaman müsaitsiniz?');
  await dialog.getByLabel('Zaman 1 tarihi').fill(localDate(5));
  await dialog.getByLabel('Zaman 1 saati').fill('20:00');
  await dialog.getByLabel('Zaman 2 tarihi').fill(localDate(6));
  await dialog.getByLabel('Zaman 2 saati').fill('21:30');
  await dialog.getByRole('button', { name: 'Gönder' }).click();
  await expect(dialog).toBeHidden();

  const pollOf = (page: Page) => page.getByRole('region', { name: 'Anket: Ne zaman müsaitsiniz?' });
  const guestPoll = pollOf(guest);
  await expect(guestPoll.getByRole('checkbox')).toHaveCount(2);
  await expect(guestPoll.getByRole('checkbox').nth(1)).toHaveAccessibleName(/^\S+ \S+ \S+ · 21:30/);
  await guestPoll.getByRole('checkbox').nth(1).check();
  await guestPoll.getByRole('button', { name: 'Oy ver' }).click();
  await expect(guestPoll.getByText('Önde')).toBeVisible();
  await expect(guestPoll.getByRole('button', { name: 'Etkinlik oluştur' })).toHaveCount(0);

  await pollOf(owner).getByRole('button', { name: 'Etkinlik oluştur' }).click();
  const confirm = owner.getByRole('dialog', { name: 'Etkinlik oluştur' });
  await expect(confirm.getByRole('radio', { checked: true })).toHaveAccessibleName(/21:30 1 kişi$/);
  await confirm.getByRole('button', { name: 'Etkinlik oluştur' }).click();
  await expect(confirm).toBeHidden();

  for (const page of [owner, guest]) await expect(pollOf(page).getByRole('link', { name: 'Etkinlik oluşturuldu' })).toBeVisible();
  await expect(pollOf(owner).getByRole('button', { name: 'Etkinlik oluştur' })).toHaveCount(0);
  const { events } = await (await guest.request.get(`/api/servers/${serverId}/events`)).json();
  const event = events.find((e: { title: string }) => e.title === 'Ne zaman müsaitsiniz?');
  expect(new Date(event.startsAt).getTime()).toBe(new Date(`${localDate(6)}T21:30`).getTime());

  await pollOf(guest).getByRole('link', { name: 'Etkinlik oluşturuldu' }).click();
  await expect(guest).toHaveURL(new RegExp(`/app/servers/${serverId}/events$`));
});
