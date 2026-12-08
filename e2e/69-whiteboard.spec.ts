import { expect, test, type Locator, type Page } from '@playwright/test';
import { closeGameRoom, expectFitsPhone, gameTile, openGameRoom, startFromPicker, type GameRoom } from './games';
import { resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

let room: GameRoom;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  room = await openGameRoom(browser, 'Ortak Tahta Odası');
});

test.afterAll(async () => {
  await closeGameRoom(room);
});

const strokes = async (page: Page) => (await (await page.request.get(`/api/voice/${room.voiceId}/activity`)).json()).strokes as { by: string }[];

async function scribble(page: Page, canvas: Locator, y: number) {
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width * (0.2 + i * 0.05), box.y + box.height * y + (i % 2) * 8);
  await page.mouse.up();
}

test('Ortak Tahta: everyone draws, undo takes back only your own lines and only the starter clears', async () => {
  const { host, guest } = room;
  await startFromPicker(host.page, /^Ortak Tahta/);
  const hostBoard = gameTile(host.page, 'Ortak Tahta');
  const guestBoard = gameTile(guest.page, 'Ortak Tahta');
  const hostCanvas = hostBoard.getByRole('img', { name: 'Ortak tahta' });
  const guestCanvas = guestBoard.getByRole('img', { name: 'Ortak tahta' });

  await scribble(host.page, hostCanvas, 0.3);
  await expect.poll(async () => (await strokes(guest.page)).length).toBeGreaterThan(0);
  await scribble(guest.page, guestCanvas, 0.6);
  await expect.poll(async () => (await strokes(host.page)).some((s) => s.by === guest.id)).toBe(true);
  const hostLines = (await strokes(host.page)).filter((s) => s.by === host.id).length;

  // The guest's undo removes the guest's line, not the host's, even though the host drew first.
  await guestBoard.getByRole('button', { name: 'Geri al' }).click();
  await expect.poll(async () => (await strokes(host.page)).filter((s) => s.by === guest.id).length).toBe(0);
  expect((await strokes(host.page)).filter((s) => s.by === host.id)).toHaveLength(hostLines);

  await expect(guestBoard.getByRole('button', { name: 'Temizle' })).toHaveCount(0);
  await hostBoard.getByRole('button', { name: 'Temizle' }).click();
  await expect.poll(async () => (await strokes(guest.page)).length).toBe(0);

  await expectFitsPhone(guest.page, guestCanvas);
  await guest.page.setViewportSize({ width: 1280, height: 800 });
  await hostBoard.getByRole('button', { name: 'Etkinliği bitir' }).click();
  await expect(guestBoard).toHaveCount(0);
});
