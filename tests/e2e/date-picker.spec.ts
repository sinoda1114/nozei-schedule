// 納付期限のカレンダーの E2E。キーボード入力は crud.spec.ts が見ている。

import { expect, test } from '@playwright/test';

import { login } from './fixtures';

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('カレンダーアイコンをクリックするとカレンダーが dialog 付近に表示される', async ({
  page,
}) => {
  await page.getByTestId('add-btn').click();
  const dialog = page.getByRole('dialog', { name: '予定を追加' });
  await expect(dialog).toBeVisible();

  // カレンダートリガーボタンをクリック
  // DatePicker.Trigger には aria-label や data-slot="date-picker-trigger" が付く
  const trigger = dialog.locator('[data-slot="date-picker-trigger"]').first();
  await expect(trigger).toBeVisible();
  await trigger.click();

  // カレンダーポップアップが表示される（role="application" は React Aria Calendar のデフォルト）
  const calendar = page.locator('[role="application"]');
  await expect(calendar).toBeVisible({ timeout: 5_000 });

  // ── カレンダーが画面左上に飛ばず、dialog 付近にある ──
  const dialogBox = await dialog.boundingBox();
  const calBox = await calendar.boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(calBox).not.toBeNull();
  if (dialogBox && calBox) {
    // ポップアップの左端が dialog の左端から画面外にはみ出ていないこと（左上固定の症状を検出）
    // dialog の左端より 200px 以上左に飛んでいたら位置バグとみなす
    expect(calBox.x).toBeGreaterThan(dialogBox.x - 200);
    // ポップアップは dialog よりも大幅に上に出ていないこと
    expect(calBox.y).toBeGreaterThan(dialogBox.y - 100);
  }
});

test('カレンダーで日付をクリックするとポップアップが閉じて日付が入る', async ({ page }) => {
  await page.getByTestId('add-btn').click();
  const dialog = page.getByRole('dialog', { name: '予定を追加' });
  await expect(dialog).toBeVisible();

  const trigger = dialog.locator('[data-slot="date-picker-trigger"]').first();
  await trigger.click();

  const calendar = page.locator('[role="application"]');
  await expect(calendar).toBeVisible({ timeout: 5_000 });

  // 15 日をクリック（どの月でも 15 日は通常表示される）。
  // gridcell のアクセシブル名は子ボタンの aria-label 由来で「2026年9月15日火曜日」形式。
  // 日付番号では一致しないため、表示テキストで絞る。
  await calendar.getByRole('gridcell').filter({ hasText: /^15$/ }).click();

  // カレンダーが閉じる
  await expect(calendar).not.toBeVisible({ timeout: 5_000 });

  // クリックした 15 日が日セグメントに入っている
  const daySegment = dialog.getByRole('spinbutton', { name: /^日,/ });
  await expect(daySegment).toHaveAttribute('aria-valuenow', '15');
});
