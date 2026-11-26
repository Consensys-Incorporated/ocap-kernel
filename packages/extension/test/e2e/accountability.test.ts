import { test, expect } from '@playwright/test';
import type { Page, BrowserContext } from '@playwright/test';

import { loadExtension } from '../helpers.ts';

test.describe('Accountability', () => {
  let extensionContext: BrowserContext;
  let popupPage: Page;

  test.beforeEach(async () => {
    const extension = await loadExtension();
    extensionContext = extension.browserContext;
    popupPage = extension.popupPage;
    await popupPage.click('button:text("Accountability")');
    await expect(
      popupPage.locator('text=Accountability Records'),
    ).toBeVisible();
  });

  test.afterEach(async () => {
    await extensionContext.close();
  });

  /**
   * Read the records table's rows.
   *
   * @returns The rows, each as its cells' text.
   */
  const readRows = async (): Promise<string[][]> => {
    const rows = popupPage.locator('[data-testid^="record-row-"]');
    return Promise.all(
      (await rows.all()).map(async (row) => row.locator('td').allInnerTexts()),
    );
  };

  test('should show the introductions the bootstrap made', async () => {
    // Read once on opening, which can be before the bootstrap has finished.
    await expect(async () => {
      await popupPage.click('[data-testid="refresh-records-button"]');
      const rows = await readRows();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row[2] === 'introduction')).toBe(true);
      expect(rows.every((row) => row[3] === 'kernel')).toBe(true);
    }).toPass({ timeout: 10_000 });
  });

  test('should filter by a clicked object', async () => {
    await expect(async () => {
      await popupPage.click('[data-testid="refresh-records-button"]');
      expect((await readRows()).length).toBeGreaterThan(0);
    }).toPass({ timeout: 10_000 });
    const first = popupPage.locator('[data-testid^="record-object-"]').first();
    const kref = await first.innerText();
    await first.click();
    await expect(
      popupPage.locator('[data-testid="records-kref-filter"]'),
    ).toHaveValue(kref);
    await expect(async () => {
      const rows = await readRows();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row[4] === kref)).toBe(true);
    }).toPass({ timeout: 10_000 });
  });

  test('should show no records of a kind nothing wrote', async () => {
    await popupPage
      .locator('[data-testid="records-kind-filter"]')
      .selectOption('exercise');
    await popupPage.click('[data-testid="refresh-records-button"]');
    await expect(popupPage.locator('[data-testid="records-count"]')).toHaveText(
      '0 records',
    );
  });
});
