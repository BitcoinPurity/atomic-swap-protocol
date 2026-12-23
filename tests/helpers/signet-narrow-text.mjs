import {expect, test} from '@playwright/test';

export async function expectSignetNarrowText(locator, token, screenshot) {
  const page = locator.page();
  const originalViewport = page.viewportSize();
  await expect(locator).toBeVisible();
  await expect(locator).toContainText(token);
  await page.setViewportSize({width:320, height:640});
  try {
    const layout = await locator.evaluate((element, text) => {
      const node = Array.from(element.childNodes).find(child => child.nodeType === Node.TEXT_NODE && child.textContent.includes(text));
      if (!node) throw Error('Expected identifier in the rendered summary');
      const start = node.textContent.indexOf(text);
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      const lines = Array.from(range.getClientRects());
      const bounds = element.getBoundingClientRect();
      return {
        lines: lines.length,
        withinSummary: lines.every(line => line.left >= bounds.left - 1 && line.right <= bounds.right + 1),
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
      };
    }, token);
    expect.soft(layout.lines, 'complete identifier wraps at 320px').toBeGreaterThan(1);
    expect.soft(layout.withinSummary, 'identifier stays within its summary').toBe(true);
    expect.soft(layout.documentWidth, 'trading page fits its 320px viewport').toBe(layout.viewportWidth);
    if (screenshot) {
      await locator.scrollIntoViewIfNeeded();
      await page.screenshot({path:test.info().outputPath(screenshot), scale:'css'});
    }
  } finally {
    await page.setViewportSize(originalViewport);
  }
}
