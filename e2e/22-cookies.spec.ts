import { expect, test, type Page } from '@playwright/test';

// The e2e stack has no Google Ads id, so the page gets one the way Caddy would fill it in.
async function withAdsId(page: Page) {
  const tagRequests: string[] = [];
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (/google|doubleclick/.test(new URL(url).hostname)) {
      tagRequests.push(url);
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
    }
    if (route.request().resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    const body = (await response.text())
      .replace('name="sisoda-ads-id" content=""', 'name="sisoda-ads-id" content="AW-123456789"')
      .replace('name="sisoda-ads-signup" content=""', 'name="sisoda-ads-signup" content="kayit"');
    return route.fulfill({ response, body });
  });
  return tagRequests;
}

const banner = (page: Page) => page.getByRole('region', { name: 'Çerez tercihlerin' });

test('without an ads id there is no cookie banner', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
});

test('rejecting keeps Google away and the choice is remembered', async ({ page }) => {
  const tagRequests = await withAdsId(page);
  await page.goto('/');
  const panel = banner(page);
  for (const name of ['Kabul et', 'Reddet', 'Çerez tercihleri']) await expect(panel.getByRole('button', { name })).toBeVisible();
  expect(tagRequests).toEqual([]);
  await panel.getByRole('button', { name: 'Reddet' }).click();
  await expect(panel).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
  expect(tagRequests).toEqual([]);
});

test('ad measurement is off until switched on, and accepting loads the tag', async ({ page }) => {
  const tagRequests = await withAdsId(page);
  await page.goto('/?gclid=deneme');
  const panel = banner(page);
  await panel.getByRole('button', { name: 'Çerez tercihleri' }).click();
  await expect(panel.getByRole('switch', { name: 'Reklam ölçümü' })).not.toBeChecked();
  await expect(panel.getByRole('switch', { name: 'Zorunlu çerezler' })).toBeChecked();
  await panel.getByRole('button', { name: 'Kabul et' }).click();
  await expect.poll(() => tagRequests.some((url) => url.includes('googletagmanager.com/gtag/js?id=AW-123456789'))).toBe(true);

  // The click id rides along to the sign-up page.
  await page.getByRole('main').getByRole('link', { name: 'Kayıt ol' }).first().click();
  await expect(page).toHaveURL(/\/register\?gclid=deneme$/);

  await page.getByRole('button', { name: 'Çerez tercihleri' }).click();
  await banner(page).getByRole('button', { name: 'Reddet' }).click();
  await page.waitForLoadState('load');
  await expect(banner(page)).toHaveCount(0);
});

test('the cookie policy lists the cookies', async ({ page }) => {
  await page.goto('/cookies');
  await expect(page.getByRole('heading', { level: 1, name: 'Çerez politikası' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '_gcl_au, _gcl_aw' })).toBeVisible();
});
