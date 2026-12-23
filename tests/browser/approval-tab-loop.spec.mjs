import { test, expect } from '@playwright/test';
import { loadTradingPage } from '../helpers/browser-load-navigation.mjs';

const reference = 'ab'.repeat(32);
const mailbox = { recipient_mailbox: reference };
const peer = { author_pubkey: reference, payload: { contact: mailbox } };
const relays = ['ws://127.0.0.1:19991/ws'];

const cases = [
  {
    title: 'Send TAKE privately',
    module: 'take-send-dialog',
    approve: 'approveTakeSend',
    request: { operation: 'SEND_TAKE', funds_authorized: false, relay_urls: relays,
      order_json: JSON.stringify(peer), take_json: JSON.stringify({ event_id: reference }) },
  },
  {
    title: 'Send ACCEPT privately',
    module: 'accept-send-dialog',
    approve: 'approveAcceptSend',
    request: { operation: 'SEND_ACCEPT', funds_authorized: false, relay_urls: relays,
      take_json: JSON.stringify(peer), accept_json: JSON.stringify({
        event_id: reference, payload: { agreement_id: reference },
      }) },
  },
  {
    title: 'Recover the original transaction',
    module: 'wallet-control-recovery-dialog',
    approve: 'approveControlReconcile',
    details: true,
    request: { operation: 'RECONCILE_SWAP_RECOVERY', wallet_id: reference,
      session_id: reference, binding_id: reference, nonce: reference, context: reference,
      sdk_revision: '1' },
  },
  {
    title: 'Disclose your signed redeem transaction',
    module: 'wallet-first-redeem-dialog',
    approve: 'approveFirstRedeemDisclosure',
    request: { operation: 'DISCLOSE_SIGNED_FIRST_REDEEM', secret_will_be_public: true,
      service_can_broadcast: true, trade_id: reference, agreement_id: reference,
      endpoint: 'http://127.0.0.1:19993/v1/query', txid: reference, wtxid: reference,
      raw_digest: reference, exposure_id: reference },
  },
  {
    title: 'Sign your READY',
    module: 'wallet-ready-dialog',
    approve: 'approveWalletReady',
    request: { operation: 'SIGN_READY', funds_authorized: false, session_id: reference,
      prepared: { author_pubkey: reference, payload: { sender_role: 'Initiator',
        trade_id: reference, agreement_id: reference, observation_start: {}, capabilities: {},
      } } },
  },
];

for (const scenario of cases) {
  test(`approval Tab stays in ${scenario.title} and Escape refuses`, async ({ page }) => {
    await loadTradingPage(page);
    await page.evaluate(async ({ module, approve, request }) => {
      const approval = await import(`/dist/${module}.js`);
      const expiresAt = String(Math.floor(Date.now() / 1000) + 90);
      request.expires_at_utc = expiresAt;
      if (request.operation === 'DISCLOSE_SIGNED_FIRST_REDEEM') {
        request.assessment = { signature: { risk: { utc_upper: expiresAt, expires_at_utc: expiresAt } } };
      }
      const trigger = document.createElement('button');
      trigger.id = 'approval-test-trigger';
      trigger.textContent = 'Open local test approval';
      document.body.prepend(trigger);
      trigger.onclick = async () => {
        const allowed = await approval[approve](request, new AbortController().signal);
        trigger.dataset.allowed = String(allowed);
      };
    }, scenario);

    const trigger = page.locator('#approval-test-trigger');
    await trigger.press('Enter');
    const dialog = page.getByRole('dialog', { name: scenario.title, exact: true });
    await expect(dialog.getByRole('heading', { level: 2 })).toBeFocused();
    const reject = dialog.getByRole('button', { name: 'Decline', exact: true });
    const approve = dialog.getByRole('button').last();
    const first = scenario.details ? dialog.locator('summary') : reject;

    await page.keyboard.press('Tab');
    await expect(first).toBeFocused({ timeout: 1500 });
    if (scenario.details) {
      await page.keyboard.press('Space');
      await expect(dialog.locator('details')).toHaveAttribute('open', '');
    }
    await page.keyboard.press('Shift+Tab');
    await expect(approve).toBeFocused({ timeout: 1500 });
    await page.keyboard.press('Tab');
    await expect(first).toBeFocused({ timeout: 1500 });
    if (scenario.details) {
      await page.keyboard.press('Tab');
      await expect(reject).toBeFocused({ timeout: 1500 });
    }
    await page.keyboard.press('Tab');
    await expect(approve).toBeFocused({ timeout: 1500 });
    await expect(trigger).not.toHaveAttribute('data-allowed');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('data-allowed', 'false');
  });
}
