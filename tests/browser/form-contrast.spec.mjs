import { expect, test } from '@playwright/test';
import { loadTradingPage } from '../helpers/browser-load-navigation.mjs';

test('public form text and input boundaries remain distinguishable', async ({ page }) => {
  const results = [];
  for (const file of ['index.html', 'trading.html']) {
    if (file === 'trading.html') {
      await loadTradingPage(page);
    } else {
      await page.goto('/index.html');
      await expect(page.locator('#status')).toContainText('WASM ready');
    }

    const controls = await page.evaluate(() => {
      function color(value) {
        const parts = value.match(/[\d.]+/g)?.map(Number);
        if (!parts || parts.length < 3 || parts.length > 4) {
          throw new Error('Expected an sRGB computed color');
        }
        return parts;
      }

      function contrast(a, b) {
        function luminance(rgb) {
          const linear = rgb.slice(0, 3).map(component => {
            const value = component / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
        }
        const x = luminance(a);
        const y = luminance(b);
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
      }

      const inputs = document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select');
      const measured = [];
      for (const input of inputs) {
        const style = getComputedStyle(input);
        if (input.matches(':disabled') || !input.getClientRects().length || style.visibility !== 'visible') continue;
        let outside;
        for (let parent = input.parentElement; parent; parent = parent.parentElement) {
          const background = color(getComputedStyle(parent).backgroundColor);
          if (background[3] === 0) continue;
          if ((background[3] ?? 1) !== 1) throw new Error('Unexpected translucent control background');
          outside = background;
          break;
        }
        if (!outside || style.borderTopStyle === 'none' || parseFloat(style.borderTopWidth) < 1) {
          throw new Error('Expected a visible form control boundary');
        }
        const inside = color(style.backgroundColor);
        const border = color(style.borderTopColor);
        measured.push({
          id: input.id,
          boundary: Math.min(contrast(border, inside), contrast(border, outside)),
          text: contrast(color(style.color), inside),
        });
      }
      return measured;
    });
    expect(controls.length).toBeGreaterThan(5);
    results.push({ file, controls });
    for (const { id, boundary, text } of controls) {
      expect.soft(boundary, `${file} #${id} boundary contrast`).toBeGreaterThanOrEqual(3);
      expect.soft(text, `${file} #${id} text contrast`).toBeGreaterThanOrEqual(4.5);
    }
  }
  await test.info().attach('form-contrast', { body: JSON.stringify(results), contentType: 'application/json' });
});
