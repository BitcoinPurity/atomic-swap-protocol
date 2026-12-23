import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { loadTradingPage } from '../helpers/browser-load-navigation.mjs';

const cases = ['settlement', 'transaction-approvals'].flatMap(file =>
  JSON.parse(readFileSync(new URL(`../accessibility/orca/${file}.json`, import.meta.url))));

for (const scenario of cases) {
  test(`the initial dialog description conveys ${scenario.title}`, async ({ page }) => {
    await loadTradingPage(page);
    await page.evaluate(async ({ module, approve, request, signing_context }) => {
      const approval = await import(`/dist/${module}.js`);
      const deadline = String(Math.floor(Date.now() / 1000) + 90);
      const consent = JSON.parse(JSON.stringify(request).replaceAll('DEADLINE', deadline));
      if (signing_context) {
        const { walletSigningDigest } = await import('/dist/wallet-signing.js');
        consent.context = await walletSigningDigest(consent.body);
      }
      const trigger = document.createElement('button');
      trigger.id = 'settlement-consent-test-trigger';
      trigger.textContent = 'Open local test approval';
      trigger.onclick = async () => {
        trigger.dataset.allowed = String(await approval[approve](consent, new AbortController().signal));
      };
      document.body.prepend(trigger);
    }, scenario);

    const trigger = page.locator('#settlement-consent-test-trigger');
    await trigger.press('Enter');
    const dialog = page.getByRole('dialog', { name: scenario.title, exact: true });
    await expect(dialog.getByRole('heading', { level: 2 })).toBeFocused();
    await expect(dialog).toHaveAccessibleDescription(new RegExp(scenario.warning), { timeout: 1500 });

    const buttons = dialog.getByRole('button');
    await page.keyboard.press('Shift+Tab');
    await expect(buttons.last()).toBeFocused();
    await page.keyboard.press('Tab');
    if (scenario.details) {
      await expect(dialog.locator('summary')).toBeFocused();
      await page.keyboard.press('Space');
      await expect(dialog.locator('details')).toHaveAttribute('open', '');
      await page.keyboard.press('Tab');
    }
    await expect(buttons.first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('data-allowed', 'false');
  });
}
