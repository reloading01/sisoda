import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// A recorded voice as the microphone: the default fake device is a beep, which noise suppression removes.
test.use({
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${join(process.cwd(), 'e2e/fixtures/speech.wav')}`,
    ],
  },
});

test.beforeEach(() => resetRateLimits());

for (const denoise of [false, true]) {
  test(`speech reaches the others with noise suppression ${denoise ? 'on' : 'off'}`, async ({ browser }) => {
    const speaker = await (await browser.newContext()).newPage();
    const listener = await (await browser.newContext()).newPage();
    await speaker.addInitScript((on) => localStorage.setItem('sisoda-voice', JSON.stringify({ noiseSuppression: on })), denoise);
    await loginAs(speaker, admin);
    await loginAs(listener, member);
    const { server } = await (await speaker.request.post('/api/servers', { data: { name: `Konuşma ${denoise}` } })).json();
    const { invite } = await (
      await speaker.request.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
    ).json();
    expect((await listener.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
    for (const page of [speaker, listener]) {
      await page.goto(`/app/servers/${server.id}`);
      await page.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'Genel', exact: true }).click();
    }
    await expect(speaker.getByRole('region', { name: 'Ses bağlantısı' }).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', {
      timeout: 20_000,
    });
    // The speaking outline only lights up when the voice server receives sound from the speaker.
    await expect(listener.locator('.outline-success').first()).toBeVisible({ timeout: 20_000 });
    await speaker.request.delete(`/api/servers/${server.id}`);
    await speaker.context().close();
    await listener.context().close();
  });
}

test('a screen share has its own volume, kept apart from the person\'s voice', async ({ browser }) => {
  const sharer = await (await browser.newContext()).newPage();
  const viewer = await (await browser.newContext()).newPage();
  await loginAs(sharer, admin);
  await loginAs(viewer, member);
  const { server } = await (await sharer.request.post('/api/servers', { data: { name: 'Yayın Sesi' } })).json();
  const { invite } = await (
    await sharer.request.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await viewer.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  for (const page of [sharer, viewer]) {
    await page.goto(`/app/servers/${server.id}`);
    await page.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'Genel', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Ses bağlantısı' }).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', {
      timeout: 20_000,
    });
  }
  await sharer.getByRole('region', { name: 'Ses bağlantısı' }).getByRole('button', { name: 'Ekranı paylaş' }).click();

  const { user } = await (await sharer.request.get('/api/users/me')).json();
  const screenTile = viewer.getByRole('listitem', { name: `${admin.username} ekranı` });
  await screenTile.hover();
  await screenTile.getByRole('button', { name: 'Yayın sesi' }).click();
  await screenTile.getByRole('slider').fill('40');
  const personTile = viewer.getByRole('listitem', { name: admin.username, exact: true });
  await personTile.hover();
  await expect(personTile.getByRole('button', { name: 'Ses seviyesi' })).toBeVisible();
  const volumes = JSON.parse((await viewer.evaluate(() => localStorage.getItem('sisoda-voice-volumes'))) ?? '{}');
  expect(volumes).toEqual({ [`${user.id}:screen`]: 0.4 });
  await sharer.request.delete(`/api/servers/${server.id}`);
  await sharer.context().close();
  await viewer.context().close();
});
