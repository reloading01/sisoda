import { expect, test } from '@playwright/test';
import { activityOf, closeGameRoom, expectFitsPhone, gameTile, openGameRoom, patchActivity, patchSecret, type GameRoom } from './games';
import { resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

let room: GameRoom;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  room = await openGameRoom(browser, '101 Masası');
});

test.afterAll(async () => {
  await closeGameRoom(room);
});

// Two stand-in players who are not in the voice room fill the other seats, so the two real ones can play.
const absent = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];

test('101 Okey: the picker shows the rules, seats deal 21 and 22 tiles', async () => {
  const { host, guest } = room;
  await host.page.getByRole('button', { name: 'Etkinlikler' }).click();
  const dialog = host.page.getByRole('dialog', { name: 'Etkinlik başlat' });
  await dialog.locator('label').filter({ has: host.page.getByRole('radio', { name: /^101 Okey/ }) }).click();
  const rules = dialog.getByRole('list', { name: '101 Okey' });
  await expect(rules.getByRole('listitem')).toHaveCount(6);
  await expect(rules).toContainText('perlerin toplamı en az 101 olmalı ya da en az 5 çift');
  await expect(rules).toContainText('12-13-1 per değildir');
  await expect(rules).toContainText('101 ceza');
  await dialog.getByLabel('El sayısı').selectOption({ label: '5 el' });
  await dialog.getByRole('button', { name: 'Başlat' }).click();

  const hostGame = gameTile(host.page, '101 Okey');
  const guestGame = gameTile(guest.page, '101 Okey');
  await expect(hostGame.getByRole('status')).toHaveText('Oyun için 3 oyuncu daha gerekli');
  await guestGame.getByRole('button', { name: 'Otur' }).first().click();
  await expect(hostGame.getByRole('status')).toHaveText('Oyun için 2 oyuncu daha gerekli');
  const started = await activityOf(room);
  expect(started.players).toEqual([host.id, guest.id, null, null]);
  expect(started.rounds).toBe(5);
  expect(started.turn).toBe(1);
  // The seat after the dealer starts with 22 tiles.
  await expect(hostGame.getByRole('group', { name: 'Istakan' }).getByRole('button')).toHaveCount(21);
  await expect(guestGame.getByRole('group', { name: 'Istakan' }).getByRole('button')).toHaveCount(22);
  await expect(hostGame.getByText('1. el / 5')).toBeVisible();
});

test('101 Okey: grouping tiles shows the total toward 101, opening lays them on the table for everyone', async () => {
  const { host, guest } = room;
  const hostGame = gameTile(host.page, '101 Okey');
  const guestGame = gameTile(guest.page, '101 Okey');
  // Indicator yellow 4 makes yellow 5 the okey.
  const rack = ['r10a', 'r11a', 'r12a', 'r13a', 'b9a', 'b10a', 'b11a', 'k8a', 'k9a', 'y5b', 'k1a', 'b5a'];
  patchSecret(room, { pile: ['k2b', 'k3b', 'k4b'], hands: [rack, ['r1a', 'r2a'], ['b1a'], ['b2a']] });
  patchActivity(room, { players: [host.id, guest.id, ...absent], indicator: 'y4a', turn: 0, phase: 'play', pile: 3, hands: [12, 2, 1, 1] });
  await guestGame.getByRole('button', { name: 'Kalk' }).click();
  await guestGame.getByRole('button', { name: 'Otur' }).first().click();
  await expect(hostGame.getByRole('status')).toHaveText('Sıra sende: perlerini grupla ve aç ya da bir taş at');

  const tiles = hostGame.getByRole('group', { name: 'Istakan' });
  const group = async (names: string[]) => {
    for (const name of names) await tiles.getByRole('button', { name, exact: true }).click();
    await hostGame.getByRole('button', { name: 'Grup yap' }).click();
  };
  await group(['Kırmızı 10', 'Kırmızı 11', 'Kırmızı 12', 'Kırmızı 13']);
  await expect(hostGame.getByText('46 / 101')).toBeVisible();
  await expect(hostGame.getByRole('button', { name: 'Aç', exact: true })).toBeDisabled();
  await group(['Mavi 9', 'Mavi 10', 'Mavi 11']);
  await group(['Siyah 8', 'Siyah 9', 'Sarı 5, okey']);
  await expect(hostGame.getByText('103 / 101')).toBeVisible();
  await hostGame.getByRole('button', { name: 'Aç', exact: true }).click();

  const table = guestGame.getByRole('region', { name: 'Masadaki perler' });
  await expect(table.getByRole('button', { name: /^Per: / })).toHaveCount(3);
  await tiles.getByRole('button', { name: 'Siyah 1', exact: true }).click();
  await hostGame.getByRole('button', { name: 'At', exact: true }).click();
  await expect(guestGame.getByRole('status')).toHaveText('Sıra sende: ortadan çek ya da yandan al');
  await expect(guestGame.getByText('103 ile açtı')).toBeVisible();
  const after = await activityOf(room);
  expect(after.opened).toEqual(['melds', null, null, null]);
  expect(after.penalties).toEqual([0, 0, 0, 0]);
});

test('101 Okey: the score sheet between hands, and the game fits a phone', async ({}, testInfo) => {
  const { host, guest } = room;
  const guestGame = gameTile(guest.page, '101 Okey');
  patchActivity(room, {
    result: { winner: 0, reason: 'finish', okeyDiscard: false, direct: false, points: [-101, 202, 202, 202], left: [[], ['r1a', 'r2a'], ['b1a'], ['b2a']] },
    sheet: [
      [12, 40, 202, -101],
      [-101, 202, 202, 202],
    ],
    score: [-89, 242, 404, 101],
    round: 2,
  });
  await guestGame.getByRole('button', { name: 'Kalk' }).click();
  await guestGame.getByRole('button', { name: 'Otur' }).first().click();
  const sheet = guestGame.getByRole('table', { name: 'Puan tablosu' });
  await expect(sheet.getByRole('row')).toHaveCount(4);
  await expect(sheet.getByRole('row').last()).toContainText('-89');
  await expect(gameTile(host.page, '101 Okey').getByRole('button', { name: 'Yeni el' })).toBeVisible();
  for (const page of [host.page, guest.page]) await expectFitsPhone(page, gameTile(page, '101 Okey'));
  await guest.page.screenshot({ path: testInfo.outputPath('okey101-phone.png') });
  for (const page of [host.page, guest.page]) await page.setViewportSize({ width: 1280, height: 800 });
});
