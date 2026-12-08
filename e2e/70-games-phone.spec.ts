import { expect, test } from '@playwright/test';
import { act, activityOf, closeGameRoom, gameTile, openGameRoom, type GameRoom } from './games';
import { resetRateLimits } from './helpers';

// The games without a two-browser flow of their own: each one opens on the stage, shows the seated
// player their own cards or tiles, and fits a phone screen without sideways scrolling.
test.describe.configure({ mode: 'serial' });

let room: GameRoom;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  room = await openGameRoom(browser, 'Oyun Masası');
});

test.afterAll(async () => {
  await closeGameRoom(room);
});

const start = (kind: string) => room.host.socket.timeout(5000).emitWithAck('activity:start', { channelId: room.voiceId, kind });

const games = [
  // The seat after the dealer gets fifteen tiles; the host sits next to the dealer's left.
  { kind: 'okey', label: 'Okey', own: 'Istakan', buttons: 14 },
  { kind: 'words', label: 'Kelime Ligi', own: 'Harflerin', buttons: 7 },
  { kind: 'telephone', label: 'Çizip Devam Ettir', own: null, buttons: 0 },
] as const;

for (const game of games) {
  test(`${game.label}: opens on the stage and fits a phone`, async ({}, testInfo) => {
    const { host, guest } = room;
    expect(await start(game.kind)).toBeNull();
    const hostTile = gameTile(host.page, game.label);
    const guestTile = gameTile(guest.page, game.label);
    await expect(guestTile).toBeVisible();
    if (game.kind === 'telephone') {
      await guestTile.getByRole('button', { name: 'Katıl' }).click();
      await expect(hostTile.getByRole('list', { name: 'Oyuncular' }).getByRole('listitem')).toHaveCount(2);
    } else {
      await guestTile.getByRole('button', { name: 'Otur' }).first().click();
      await expect.poll(async () => (await activityOf(room)).players).toContain(guest.id);
    }
    if (game.kind === 'words') expect(await act(room, host, { type: 'begin' })).toBeNull();
    // Okey deals four racks at once; with seats still empty play waits, but each rack is there.
    if (game.own) {
      await expect(hostTile.getByRole('group', { name: game.own })).toBeVisible();
      await expect(hostTile.getByRole('group', { name: game.own }).getByRole('button')).toHaveCount(game.buttons);
    }
    await host.page.screenshot({ path: testInfo.outputPath(`${game.kind}-desktop.png`) });
    for (const page of [host.page, guest.page]) {
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(gameTile(page, game.label)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
    await guest.page.screenshot({ path: testInfo.outputPath(`${game.kind}-phone.png`) });
    for (const page of [host.page, guest.page]) await page.setViewportSize({ width: 1280, height: 800 });
    expect(await act(room, host, { type: 'stop' })).toBeNull();
    await expect(guestTile).toHaveCount(0);
  });
}
