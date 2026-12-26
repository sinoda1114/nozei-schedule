import { expect, test, type Page } from '@playwright/test';

import { E2E_PASSPHRASE } from './fixtures';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
);

async function addItem(page: Page, label: string, approx = false): Promise<void> {
  await page.getByTestId('add-btn').click();
  const dialog = page.getByRole('dialog', { name: '予定を追加' });
  await dialog.locator('input[name="label"]').fill(label);
  await dialog.getByRole('spinbutton').first().click();
  await page.keyboard.type('20270310');
  if (approx) await dialog.getByText('「〜月ごろ」表記').click();
  await dialog.getByRole('button', { name: '追加' }).click();
  await expect(page.getByTestId('schedule-row').filter({ hasText: label })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('recovery-input').fill(E2E_PASSPHRASE);
  await page.getByTestId('recovery-submit').click();
  await expect(page.getByTestId('topbar')).toBeVisible();
});

test('一覧のチェックを続けて2件押すと、どちらも支払済みで保存される', async ({ page }) => {
  const stamp = Date.now();
  const labels = [`E2E支払A-${stamp}`, `E2E支払B-${stamp}`];
  for (const label of labels) await addItem(page, label);
  await expect(page.getByTestId('save-status')).toHaveText('保存しました');

  // 1 本目の保存が終わる前に 2 本目を押す状況を作る
  await page.route('**/api/schedule', async (route) => {
    if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 400));
    await route.continue();
  });
  const dialogs: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.accept();
  });
  const row = (label: string) => page.getByTestId('schedule-row').filter({ hasText: label });
  for (const label of labels) await row(label).getByTestId('toggle-paid').click();
  await expect(page.getByTestId('save-status')).toHaveText('保存しました');

  await page.reload();
  for (const label of labels) await expect(row(label)).toContainText('支払済み');
  expect(dialogs).toEqual([]);
});

test('「〜月ごろ」をチェックして追加すると、概算の期限で表示される', async ({ page }) => {
  const label = `E2E概算-${Date.now()}`;
  await addItem(page, label, true);
  await expect(page.getByTestId('schedule-row').filter({ hasText: label })).toContainText('2027/3月ごろ');
});

test('予測の予定を支払済みで更新しても、支払いを取り消すと予測に戻る', async ({ page }) => {
  const label = `E2E予測-${Date.now()}`;
  await addItem(page, label);
  const row = page.getByTestId('schedule-row').filter({ hasText: label });
  const edit = async (from: string, to?: string): Promise<void> => {
    await row.getByRole('button', { name: '編集' }).click();
    const dialog = page.getByRole('dialog', { name: '予定を編集' });
    if (to) {
      await dialog.getByRole('button', { name: from }).click();
      await page.getByRole('option', { name: to }).click();
    }
    await dialog.getByRole('button', { name: '更新' }).click();
    await expect(dialog).toBeHidden();
  };
  await edit('確定', '予測');
  await edit('予測', '支払済み');
  await expect(row).toContainText('支払済み');
  await row.getByTestId('toggle-paid').click();
  await expect(row).toContainText('予測');
});

test('解析候補のチェックを外すと、その候補は取り込まれない', async ({ page }) => {
  const before = await page.getByTestId('schedule-row').count();
  await page.getByTestId('media-input').setInputFiles({
    name: 'notice.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await page.getByTestId('analyze-candidate').first().locator('[data-slot="checkbox-control"]').click();
  await page.getByRole('button', { name: '1件を取り込む' }).click();
  await expect(page.getByTestId('schedule-row')).toHaveCount(before + 1);
});
