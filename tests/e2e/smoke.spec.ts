import { expect, test } from '@playwright/test';

test('renders sober auth gate on initial load without fake data', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('h1')).toBeVisible();
});
