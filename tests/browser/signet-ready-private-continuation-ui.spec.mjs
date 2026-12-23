import {test, expect} from '@playwright/test';
import {installReadyPrivateContinuation} from '../helpers/signet-ready-private-continuation.mjs';
import {attachReadyRecoveryUI} from '../helpers/signet-ready-recovery-ui.mjs';

const field = (page, name) => page.locator('#signet-ready-' + name);
const title = 'Independent Envelope Signet READY';
const consent = page => page.getByRole('dialog', {name: title, exact: true});
const relay = 'ws://127.0.0.1:18877/ws';

async function readTrade(page, trade) {
  await field(page, 'list').click();
  await field(page, 'trades').selectOption(trade);
  await field(page, 'read').click();
  await expect(field(page, 'status')).toContainText('Local authentication records read');
}

async function openUnknown(page, {localOnly = false, ...options} = {}) {
  await installReadyPrivateContinuation(page, options);
  if (localOnly) await attachReadyRecoveryUI(page);
  else await page.evaluate(() => window.fundingHarness.mountPrivateUI());
  const original = await page.evaluate(async () => {
    const h = window.fundingHarness;
    return {trade: h.trade, ready: h.localReady, intent: await h.wallet.getSwapReadyPrivateIntent(h.trade)};
  });
  await readTrade(page, original.trade);
  return original;
}

test('unknown READY has an independent seal approval and separate send approval', async ({page}) => {
  const original = await openUnknown(page);
  await field(page, 'relay').fill(relay);
  await expect(field(page, 'send')).toBeDisabled();
  await field(page, 'seal-private').click();
  const dialog = consent(page);
  await expect(dialog.getByRole('heading')).toBeFocused();
  await expect(dialog).toContainText(original.ready.event_id);
  await expect(dialog).toContainText(original.intent.nonce);
  await expect(dialog).toContainText(original.intent.source_digest);
  await dialog.getByRole('button', {name: 'Approve ' + title, exact: true}).click();
  await expect(field(page, 'status')).toContainText('New envelope saved encrypted');
  await expect(field(page, 'seal-private')).toBeDisabled();
  await expect(field(page, 'send')).toBeEnabled();

  const persisted = await page.evaluate(async () => {
    const h = window.fundingHarness;
    return {intent: await h.wallet.getSwapReadyPrivateIntent(h.trade),
      continuation: await h.wallet.getSwapReadyPrivateContinuation(h.trade),
      deliveries: await h.wallet.getSwapReadyDeliveries(h.trade), seals: h.contSeals};
  });
  expect(persisted.intent).toEqual(original.intent);
  expect(persisted.continuation.inner_event_json).toBe(original.ready.event_json);
  expect(persisted.continuation.nonce).not.toBe(original.intent.nonce);
  expect(persisted.deliveries).toEqual([]);
  expect(persisted.seals).toBe(1);

  await field(page, 'send').click();
  const send = page.getByRole('dialog', {name: 'Send Signet READY', exact: true});
  await expect(send).toContainText(persisted.continuation.result.outer_event_id);
  await send.getByRole('button', {name: 'Approve Send Signet READY', exact: true}).click();
  await expect(field(page, 'status')).toContainText('Relay delivery:accepted');
  const deliveries = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const results = await h.wallet.getSwapReadyDeliveries(h.trade);
    h.cleanupContinuation();
    return results;
  });
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0].event_id).toBe(persisted.continuation.result.outer_event_id);
});

test('READY seal approval supports keyboard rejection without starting a new intent', async ({page}) => {
  const original = await openUnknown(page);
  await field(page, 'seal-private').click();
  const dialog = consent(page);
  const decline = dialog.getByRole('button', {name: 'Decline', exact: true});
  const approve = dialog.getByRole('button', {name: 'Approve ' + title, exact: true});
  await expect(dialog.getByRole('heading')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(decline).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(approve).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(field(page, 'status')).toContainText('Declined the new envelope');
  await expect(field(page, 'seal-private')).toBeFocused();
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const value = {intent: await h.wallet.getSwapReadyPrivateIntent(h.trade),
      continuation: await h.wallet.getSwapReadyPrivateContinuation(h.trade), seals: h.contSeals};
    h.cleanupContinuation();
    return value;
  });
  expect(result).toEqual({intent: original.intent, continuation: null, seals: 0});
});

test('stopping a queued READY seal requires a fresh history read before approval', async ({page}) => {
  const original = await openUnknown(page, {localOnly: true});
  await page.evaluate(async () => {
    const h = window.fundingHarness;
    let acquired;
    const entered = new Promise(resolve => { acquired = resolve; });
    h.holdContinuationLock = navigator.locks.request(
      'Purity/SignetWallet/v1/' + h.wallet.id + '/ready-private-continuation', async () => {
        const wait = new Promise(resolve => { h.releaseContinuationLock = resolve; });
        acquired();
        await wait;
      });
    await entered;
  });
  try {
    await field(page, 'seal-private').click();
    await field(page, 'seal-stop').click();
    await expect(field(page, 'status')).toContainText('Canceled waiting');
    await expect(field(page, 'seal-stop')).toBeDisabled();
    await expect(field(page, 'seal-private')).toBeDisabled();
    await expect(consent(page)).toHaveCount(0);
  } finally {
    await page.evaluate(async () => {
      const h = window.fundingHarness;
      h.releaseContinuationLock();
      await h.holdContinuationLock;
    });
  }
  await field(page, 'read').click();
  await expect(field(page, 'seal-private')).toBeEnabled();
  const state = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const value = {intent: await h.wallet.getSwapReadyPrivateIntent(h.trade),
      continuation: await h.wallet.getSwapReadyPrivateContinuation(h.trade), seals: h.contSeals};
    h.cleanupContinuation();
    return value;
  });
  expect(state).toEqual({intent: original.intent, continuation: null, seals: 0});
});

test('changing observation settings revokes the current READY seal approval', async ({page}) => {
  await openUnknown(page);
  await field(page, 'seal-private').click();
  await expect(consent(page)).toBeVisible();
  await page.locator('#signet-observation-settings').evaluate(element => {
    element.dispatchEvent(new Event('input', {bubbles: true}));
  });
  await expect(consent(page)).toHaveCount(0);
  await expect(field(page, 'seal-stop')).toBeDisabled();
  await expect(field(page, 'seal-private')).toBeDisabled();
  await expect(field(page, 'send')).toBeDisabled();
  const outcome = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const value = {continuation: await h.wallet.getSwapReadyPrivateContinuation(h.trade), seals: h.contSeals};
    h.cleanupContinuation();
    return value;
  });
  expect(outcome).toEqual({continuation: null, seals: 0});
});

test('unknown continuation closes seal and send after failure and cold reopen', async ({page}) => {
  const original = await openUnknown(page);
  await field(page, 'relay').fill(relay);
  await page.evaluate(() => { window.fundingHarness.contMode = 'throw'; });
  await field(page, 'seal-private').click();
  await consent(page).getByRole('button', {name: 'Approve ' + title, exact: true}).click();
  await expect(field(page, 'overview')).toContainText('The results of the new seal are unknown');
  await expect(field(page, 'seal-private')).toBeDisabled();
  await expect(field(page, 'send')).toBeDisabled();
  await expect(field(page, 'observe')).toBeEnabled();

  await page.evaluate(async () => {
    const h = window.fundingHarness;
    await h.coldContinuation();
    h.owner = h.wallet;
    h.ui.update();
  });
  await readTrade(page, original.trade);
  await field(page, 'relay').fill(relay);
  await expect(field(page, 'overview')).toContainText('The results of the original PRIVATE sealing are unknown');
  await expect(field(page, 'overview')).toContainText('The results of the new seal are unknown');
  await expect(field(page, 'seal-private')).toBeDisabled();
  await expect(field(page, 'send')).toBeDisabled();
  const state = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const value = {intent: await h.wallet.getSwapReadyPrivateIntent(h.trade),
      continuation: await h.wallet.getSwapReadyPrivateContinuation(h.trade),
      deliveries: await h.wallet.getSwapReadyDeliveries(h.trade), seals: h.contSeals};
    h.cleanupContinuation();
    return value;
  });
  expect(state.intent).toEqual(original.intent);
  expect(state.continuation.status).toBe('prepared');
  expect(state.continuation.result).toBeNull();
  expect(state.deliveries).toEqual([]);
  expect(state.seals).toBe(1);
});

test('paused and expired READY histories keep sealing and sending disabled', async ({page}) => {
  await openUnknown(page);
  await field(page, 'relay').fill(relay);
  await page.evaluate(() => {
    const h = window.fundingHarness;
    h.setReadyNow(Number(JSON.parse(h.localReady.event_json).expires_at));
  });
  await field(page, 'read').click();
  await expect(field(page, 'status')).toContainText('Local authentication records read');
  await expect(field(page, 'seal-private')).toBeDisabled();
  await expect(field(page, 'send')).toBeDisabled();

  await page.evaluate(async () => {
    const h = window.fundingHarness;
    h.setReadyNow(Number(JSON.parse(h.localReady.event_json).created_at));
    await h.wallet.stageSwapAbort(h.trade, 'USER_ABORT', '300', () => true);
  });
  await field(page, 'read').click();
  await expect(field(page, 'overview')).toContainText('Cooperation has been suspended');
  await expect(field(page, 'seal-private')).toBeDisabled();
  await expect(field(page, 'send')).toBeDisabled();
  await expect(field(page, 'observe')).toBeEnabled();
  await page.evaluate(() => window.fundingHarness.cleanupContinuation());
});

test('a readonly restored READY continuation shows both clocks and disables actions', async ({page, browser}) => {
  const original = await openUnknown(page);
  const data = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const continuation = await h.continueReady();
    const packet = await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
    const now = h.readyNow();
    h.cleanupContinuation();
    return {continuation, packet, now};
  });
  const context = await browser.newContext();
  try {
    const target = await context.newPage();
    const {loadTradingPage} = await import('../helpers/browser-load-navigation.mjs');
    await loadTradingPage(target);
    await target.evaluate(async ({packet, now}) => {
      const [{BrowserSignetWallet}, wasm] = await Promise.all([
        import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js'),
      ]);
      await wasm.default();
      Date.now = () => now * 1000;
      const wallet = await BrowserSignetWallet.restoreRecoveryBackup(
        packet, new Uint8Array(32).fill(53), new Uint8Array(32).fill(61), wasm);
      window.fundingHarness = {wallet};
    }, {packet: data.packet, now: data.now});
    await attachReadyRecoveryUI(target);
    await readTrade(target, original.trade);
    await expect(field(target, 'overview')).toContainText('Read-only restored copy');
    await expect(field(target, 'overview')).toContainText('The results of the original PRIVATE sealing are unknown');
    await expect(field(target, 'overview')).toContainText('New envelope saved encrypted');
    const history = JSON.parse(await field(target, 'record').textContent());
    expect(history.private_intent).toEqual(original.intent);
    expect(history.private_continuation).toMatchObject({
      status: 'sealed', approved_at_utc: data.continuation.approved_at_utc,
      native_at_utc: data.continuation.native_at_utc, sealed_at_utc: data.continuation.sealed_at_utc,
      outer_event_id: data.continuation.result.outer_event_id,
    });
    expect(history.private_continuation).not.toHaveProperty('completion_reserve');
    expect(history.private_continuation).not.toHaveProperty('result');
    for (const name of ['sign', 'seal-private', 'seal-stop', 'send', 'receive', 'observe']) {
      await expect(field(target, name)).toBeDisabled();
    }
  } finally {
    await context.close();
  }
});

test('a READY continuation with missing original history closes panel actions', async ({page}) => {
  await openUnknown(page);
  await field(page, 'relay').fill(relay);
  await page.evaluate(async () => {
    const h = window.fundingHarness;
    await h.continueReady();
    await h.readyAccess.write(h.privateSlot, undefined);
  });
  await field(page, 'read').click();
  await expect(field(page, 'status')).toContainText('READY operation not completed');
  await expect(field(page, 'record')).toBeEmpty();
  await expect(field(page, 'seal-private')).toBeDisabled();
  await expect(field(page, 'send')).toBeDisabled();
  await page.evaluate(() => window.fundingHarness.cleanupContinuation());
});

test('READY publication rejects incomplete continuation history before preparing a replacement', async ({page}) => {
  await installReadyPrivateContinuation(page);
  const outcome = await page.evaluate(async () => {
    const h = window.fundingHarness;
    try {
      await h.continueReady();
      await h.readyAccess.write(h.privateSlot, undefined);
      const rejected = await h.wallet.prepareSwapReadyPrivate(h.trade).then(() => false, () => true);
      const slots = (await h.readyAccess.rows()).map(([slot]) => slot);
      return {rejected, original: slots.includes(h.privateSlot), continuation: slots.includes(h.contSlot), seals: h.contSeals};
    } finally {
      h.cleanupContinuation();
    }
  });
  expect(outcome).toEqual({rejected: true, original: false, continuation: true, seals: 1});
});

test('the wallet host opens independent READY approval and clears it on lock', async ({page}) => {
  const original = await openUnknown(page, {side: 'BUY', initiator: 'taker', party: 'taker'});
  const walletId = await page.evaluate(() => {
    const h = window.fundingHarness;
    const id = h.wallet.id;
    h.cleanupContinuation();
    return id;
  });
  const {loadTradingPage} = await import('../helpers/browser-load-navigation.mjs');
  await loadTradingPage(page);
  await page.locator('#signet-wallet-panel').evaluate(panel => { panel.open = true; });
  await page.locator('#signet-wallet-select').selectOption(walletId);
  await page.locator('#signet-wallet-key').fill('2a'.repeat(32));
  await page.locator('#signet-wallet-open').click();
  await readTrade(page, original.trade);
  await field(page, 'seal-private').click();
  await expect(consent(page)).toBeVisible();
  await page.locator('#signet-wallet-lock').evaluate(button => button.click());
  await expect(consent(page)).toHaveCount(0);
  await expect(field(page, 'record')).toBeEmpty();
  await expect(field(page, 'seal-private')).toBeDisabled();
  await expect(field(page, 'send')).toBeDisabled();
});
