import { expect, test } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => resetRateLimits());

test('a member sends feedback from the user panel menu and an admin reads it', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, member);
  await page.goto('/app');
  await page.getByRole('region', { name: 'Kullanıcı paneli' }).getByRole('button', { name: member.username }).click({ button: 'right' });
  await page.getByRole('menu', { name: 'Durumunu değiştir' }).getByRole('menuitem', { name: 'Geri bildirim gönder' }).click();
  const dialog = page.getByRole('dialog', { name: 'Geri bildirim' });
  await dialog.getByRole('button', { name: 'Gönder' }).click();
  await expect(dialog.getByText('Bir şeyler yaz.')).toBeVisible();
  await dialog.getByLabel('Mesajın').fill('Ses kanalında ekran paylaşımı çok iyi.');
  await dialog.getByRole('button', { name: 'Gönder' }).click();
  await expect(dialog.getByText('Teşekkürler, mesajın ekibe ulaştı.')).toBeVisible();

  const exported = await (await page.request.get('/api/users/me/export')).json();
  expect(exported.feedback).toEqual([expect.objectContaining({ message: 'Ses kanalında ekran paylaşımı çok iyi.', page: '/app' })]);
  expect((await page.request.get('/api/admin/feedback')).status()).toBe(403);
  await page.context().close();

  const adminPage = await (await browser.newContext()).newPage();
  await loginAs(adminPage, admin);
  await adminPage.goto('/app/settings/feedback');
  const search = adminPage.getByRole('dialog').getByRole('searchbox', { name: 'Ara' });
  await search.fill('yok-boyle-bir-sey');
  await expect(adminPage.getByText('Henüz geri bildirim yok.')).toBeVisible();
  await search.fill(member.username);
  const list = adminPage.getByRole('list', { name: 'Geri bildirimler' });
  const entry = list.getByRole('listitem').filter({ hasText: 'Ses kanalında ekran paylaşımı çok iyi.' });
  await expect(entry).toContainText(member.username);
  await entry.getByRole('button', { name: 'Sil' }).click();
  await expect(entry).toHaveCount(0);
  await adminPage.context().close();
});
