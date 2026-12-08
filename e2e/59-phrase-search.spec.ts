import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, resetRateLimits } from './helpers';

// Quoted phrases in message search.
test.describe.configure({ mode: 'serial' });

let owner: Page;
let serverId = '';
let generalId = '';

async function search(q: string) {
  const res = await owner.request.get(`/api/servers/${serverId}/search?q=${encodeURIComponent(q)}`);
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()).messages as { content: string }[]).map((m) => m.content).sort();
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await (await browser.newContext({ viewport: { width: 1400, height: 850 } })).newPage();
  await loginAs(owner, admin);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Öbek Arama' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  for (const content of ['yarın akşam maç var', 'akşam yarın belli olur', 'yarın, akşam üstü buluşalım', 'yarınki akşamlar uzun', 'Yarın Akşam görüşürüz']) {
    expect((await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content } })).ok()).toBe(true);
  }
});

test('quoted words must appear together and as typed; other words still match by stem', async () => {
  expect(await search('yarın akşam')).toContain('akşam yarın belli olur');
  expect(await search('"yarın akşam"')).toEqual(['Yarın Akşam görüşürüz', 'yarın akşam maç var', 'yarın, akşam üstü buluşalım']);
  expect(await search('"yarın akşam" maç')).toEqual(['yarın akşam maç var']);
  expect(await search('"akşam yarın"')).toEqual(['akşam yarın belli olur']);
  // An unclosed quote while typing is a phrase, not a prefix search.
  const typing = await search('"yarın akşam');
  expect(typing).toContain('yarın akşam maç var');
  expect(typing).not.toContain('akşam yarın belli olur');
  expect(await search('"')).toEqual([]);
});

test('the search box offers the quote hint while empty', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const box = owner.getByRole('searchbox', { name: 'Mesajlarda ara' });
  await box.click();
  const hint = owner.getByRole('listbox', { name: 'Öneriler' }).getByRole('option', { name: /tırnak içindeki kelimeler/ });
  await expect(hint).toBeVisible();
  await hint.click();
  await expect(box).toHaveValue('"');
  await box.pressSequentially('akşam yarın"');
  await box.press('Enter');
  const results = owner.getByRole('region', { name: 'Arama sonuçları' });
  await expect(results).toContainText('akşam yarın belli olur');
  await expect(results).not.toContainText('yarın akşam maç var');
});
