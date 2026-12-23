import { expect, test } from '@playwright/test';
import { loadTradingPage } from '../helpers/browser-load-navigation.mjs';

for (const width of [320, 1280]) {
  test(`wallet installation approval details are keyboard-readable at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 480 });
    await loadTradingPage(page);

    const marker = 'End of the public check';
    await page.evaluate(async finalDetail => {
      const { approveRecoveryAction } = await import('/dist/wallet-recovery-ui.js');
      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.textContent = 'Turn on the resume approval test kit.';
      trigger.addEventListener('click', async () => {
        trigger.dataset.result = 'pending';
        const result = await approveRecoveryAction({
          operation: 'INSTALL_RECOVERED_WALLET',
          expires_at_utc: String(Math.floor(Date.now() / 1000) + 30),
          source_id: 'a'.repeat(64),
          wallet_id: 'b'.repeat(64),
          recovery_only: true,
          records_validated: false,
          runtime_restored: false,
          source_latestness_verified: false,
          funds_authorized: false,
          signing_authorized: false,
          broadcast_authorized: false,
          secret_exposure_authorized: false,
          inventory_release_authorized: false,
          receipt_authorized: false,
          recovery_reactivated: false,
          session_manifest: { count: '40' },
          recovery_manifest: { count: '40' },
          sdk_manifest: { count: '40' },
          session_missing: 40,
          recovery_missing: 40,
          sdk_missing: 40,
          root_published: false,
          fixture_detail: [...Array.from({ length: 40 }, (_, index) => `Public records ${index}`), finalDetail],
        }, new AbortController().signal);
        trigger.dataset.result = String(result);
      });
      document.querySelector('main').prepend(trigger);
      trigger.focus();
    }, marker);

    const trigger = page.getByRole('button', { name: 'Turn on the resume approval test kit.' });
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Installation of quarantine wallet records' });
    await expect(dialog.getByRole('heading', { name: 'Installation of quarantine wallet records' })).toBeFocused();
    expect(await dialog.evaluate(element => element.matches(':modal'))).toBe(true);
    const details = dialog.locator('details');
    const summary = details.locator('summary');
    const pre = details.locator('pre');
    const refuse = dialog.getByRole('button', { name: 'Decline', exact: true });
    const approve = dialog.getByRole('button', { name: 'Approve Installation of quarantine wallet records' });
    const visual = {};
    const capture = async (stage, control) => {
      const visible = () => control.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const panel = element.closest('dialog').getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 &&
          rect.left >= Math.max(0, panel.left) && rect.right <= Math.min(innerWidth, panel.right) &&
          rect.top >= Math.max(0, panel.top) && rect.bottom <= Math.min(innerHeight, panel.bottom);
      });
      await expect.poll(visible).toBe(true);
      visual[stage] = await control.boundingBox();
      const path = testInfo.outputPath(stage + '.png');
      await page.screenshot({ path, scale: 'css' });
      await testInfo.attach(stage, { path, contentType: 'image/png' });
    };
    await expect(pre).toBeHidden();
    const collapsed = await dialog.ariaSnapshot();
    expect(collapsed).toContain('dialog "Installation of quarantine wallet records"');
    expect(collapsed).toContain('heading "Installation of quarantine wallet records"');
    expect(collapsed).toContain('They don’t unlock ordinary wallets, sign or send transactions.');
    expect(collapsed).toContain('Number of records');
    expect(collapsed).toContain('Check this check for details.');
    expect(collapsed).toContain('button "Decline"');
    expect(collapsed).toContain('button "Approve Installation of quarantine wallet records"');
    expect(collapsed).not.toContain(marker);
    await capture('initial-heading', dialog.getByRole('heading', { name: 'Installation of quarantine wallet records' }));
    await page.keyboard.press('Tab');
    await expect(summary).toBeFocused();
    await capture('detail-summary', summary);
    await page.keyboard.press('Enter');
    await expect(pre).toBeVisible();
    await expect(pre).toContainText(marker);
    expect(await dialog.ariaSnapshot()).toContain(marker);

    const clipping = await pre.evaluate(element => element.scrollHeight - element.clientHeight);
    expect.soft(clipping, 'the detail must be readable through the dialog scroll container').toBeLessThanOrEqual(1);
    const terminalLineVisible = () => pre.evaluate((element, text) => {
      const node = element.firstChild;
      const start = node.textContent.lastIndexOf(text);
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      const line = range.getBoundingClientRect();
      const panel = element.closest('dialog').getBoundingClientRect();
      const area = element.getBoundingClientRect();
      return line.height > 0 && line.top >= Math.max(panel.top, area.top) &&
        line.bottom <= Math.min(panel.bottom, area.bottom, innerHeight);
    }, marker);

    await page.keyboard.press('Tab');
    await expect(refuse).toBeFocused();
    await expect.poll(terminalLineVisible).toBe(true);
    await capture('refusal-focus', refuse);
    await page.keyboard.press('Tab');
    await expect(approve).toBeFocused();
    await capture('approval-focus', approve);
    await page.keyboard.press('Tab');
    await expect(summary).toBeFocused();
    await expect(trigger).toHaveAttribute('data-result', 'pending');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toHaveAttribute('data-result', 'false');
    await expect(trigger).toBeFocused();

    await testInfo.attach('recovery-approval-keyboard', {
      body: JSON.stringify({ width, height: 480, clipping, detailEndVisible: true, escaped: true, visual }),
      contentType: 'application/json',
    });
  });
}
