import { test, expect } from '@playwright/test';
import { loadTradingPage } from '../helpers/browser-load-navigation.mjs';

const histories = [
  ['backup-refund-result', 'Refund of Wallet Installed'],
  ['signet-funding-notice-delivery', 'Signet Financial Notification Launch History'],
];

test('End brings the final history line into a 320px viewport', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await loadTradingPage(page);
  await page.locator('#signet-wallet-panel > summary').press('Enter');
  const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  const history = Array.from({ length: 48 }, (_, index) => `Public testing records ${index + 1} ${'ab'.repeat(40)}`)
    .concat('Last line of the full record').join('\n');

  for (const [id, name] of histories) {
    const region = page.locator('#' + id);
    const summary = region.locator('xpath=../summary');
    await region.evaluate((element, text) => { element.textContent = text; }, history);
    await expect(region).toBeHidden();
    await summary.press('Enter');
    const stops = await summary.evaluate((element, targetId) =>
      Array.from(element.parentElement.querySelectorAll('pre[tabindex="0"]')).findIndex(node => node.id === targetId) + 1, id);
    expect(stops).toBeGreaterThan(0);
    for (let stop = 0; stop < stops; stop++) await page.keyboard.press(tab);
    await expect(page.getByRole('region', { name, exact: true })).toBeFocused();

    await page.keyboard.press('End');
    await expect.poll(() => region.evaluate(element => {
      const text = element.firstChild;
      const lastLine = document.createRange();
      lastLine.setStart(text, text.textContent.lastIndexOf('\n') + 1);
      lastLine.setEnd(text, text.textContent.length);
      const line = lastLine.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return line.width > 0 && line.top >= Math.max(0, box.top) && line.bottom <= Math.min(innerHeight, box.bottom);
    }), { message: name }).toBe(true);
    await expect(region).toBeFocused();
    await page.keyboard.press('Home');
    await expect.poll(() => region.evaluate(element => element.scrollTop)).toBe(0);

    for (let stop = 0; stop < stops; stop++) await page.keyboard.press('Shift+' + tab);
    await expect(summary).toBeFocused();
    await summary.press('Enter');
    await expect(region).toBeHidden();
  }
});
