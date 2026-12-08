import { expect, test, type Page } from '@playwright/test';

const phone = { width: 375, height: 740 };

async function fitsWidth(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
}

const pages = {
  tr: [
    ['/guidelines', 'Topluluk İlkeleri', '112'],
    ['/developers/policy', 'Geliştirici politikası ve şartları', 'Anahtarlar gizlidir'],
  ],
  en: [
    ['/guidelines', 'Community Guidelines', '112'],
    ['/developers/policy', 'Developer Policy and Terms', 'Tokens are secret'],
  ],
} as const;

for (const [language, docs] of Object.entries(pages)) {
  test(`the new policy pages render in ${language} on a phone`, async ({ browser }) => {
    const context = await browser.newContext({ locale: language === 'en' ? 'en-US' : 'tr-TR', viewport: phone });
    const page = await context.newPage();
    for (const [path, title, text] of docs) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      await expect(page.getByText(text).first()).toBeVisible();
      await fitsWidth(page);
    }
    await context.close();
  });
}

test('the policies page lists every document with its current date', async ({ browser }) => {
  const context = await browser.newContext({ viewport: phone });
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('contentinfo').getByRole('link', { name: 'Politikalar' }).click();
  await expect(page).toHaveURL(/\/policies$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Politikalar');
  const titles = ['Kullanım şartları', 'Gizlilik politikası', 'Çerez politikası', 'Topluluk İlkeleri', 'Geliştirici politikası ve şartları', 'Destek', 'Lisanslar'];
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(titles);
  await expect(page.getByRole('link', { name: /^Güncel · \d+ \S+ \d{4}$/ })).toHaveCount(titles.length);
  await fitsWidth(page);

  await page.getByRole('link', { name: 'Topluluk İlkeleri' }).click();
  await expect(page).toHaveURL(/\/guidelines$/);
  await page.getByRole('link', { name: 'kullanım şartlarının' }).click();
  await expect(page.getByRole('link', { name: 'Topluluk İlkeleri' }).first()).toHaveAttribute('href', '/guidelines');
  await context.close();
});
