import {test, expect} from '@playwright/test';

const values = {maker: '31'.repeat(32), taker: '32'.repeat(32)};
const relay = 'ws://127.0.0.1:18877/ws';
const demo = (page, name) => page.locator('#signet-demo-' + name);
const market = (page, name) => page.locator('#signet-market-' + name);
const tipURL = '**/electrum/signet/tips';
const tipResponse = {bitcoin: 332402, purity: 332144};

test.use({locale: 'zh-CN'});

test('demo retries a temporary tip failure and leaves manual retry for incomplete data', async ({page}) => {
  let calls = 0;
  const historyRequests = [];
  await page.route(tipURL, route => {
    calls++;
    if (calls === 1 || calls === 3) return route.fulfill({status: 502});
    return route.fulfill({json: calls === 2 ? {bitcoin: tipResponse.bitcoin} : tipResponse});
  });
  await page.route('https://**/signet/api/**', route => {
    historyRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto('/trading.html?demo=maker');
  await expect(demo(page, 'chain-retry')).toBeVisible();
  expect(calls).toBe(2);
  await demo(page, 'chain-retry').click();
  await expect(demo(page, 'chain-status')).toHaveText('Both chain connections are ready');
  await expect(demo(page, 'chain-retry')).toBeHidden();
  expect(calls).toBe(4);
  expect(historyRequests).toEqual([]);
});

async function approve(page, title) {
  const dialog = page.getByRole('dialog', {name: title, exact: true});
  await expect(dialog).toBeVisible({timeout:15000});
  await dialog.getByRole('button', {name: 'Approve ' + title, exact: true}).click();
  await expect(dialog).toHaveCount(0);
}

async function wallet(page, url, role, create) {
  await page.goto(url);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('#signet-demo')).toHaveAccessibleName('BTC1 ↔ BTC live swap');
  await expect(demo(page, 'role')).toHaveText(role === 'maker' ? 'Window A · Maker' : 'Window B · Taker');
  await expect(demo(page, 'stage')).toHaveText('Prepare both wallets');
  await expect(demo(page, 'status')).toContainText('Create or unlock your wallet');
  await expect(demo(page, 'chain-status')).toHaveText('Both chain connections are ready');
  await expect(page.locator('#signet-demo-workspace #signet-wallet-key')).toBeInViewport();
  await page.locator('#signet-wallet-key').fill(values[role]);
  if (create) await page.locator('#signet-wallet-retained').check();
  await page.locator(create ? '#signet-wallet-create' : '#signet-wallet-open').click();
  await expect(page.locator('#signet-wallet-status')).toContainText('unlocked');
  await expect(demo(page, 'stage')).toHaveText('Confirm the order');
  await expect(page.locator('#signet-demo')).toHaveAttribute('data-view','market');
  await expect(page).toHaveURL(/view=market/);
  await expect(page.locator('#signet-wallet-setup')).toBeHidden();
}

async function modelWatchReaders(page, role) {
  await page.evaluate(async key => {
    const [{BrowserSignetReader}, {BrowserSignetWallet}, wasm] = await Promise.all([
      import('/dist/signet-reader.js'), import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const wallet = await BrowserSignetWallet.open(document.querySelector('#signet-wallet-select').value,
      Uint8Array.from(key.match(/../g), byte => parseInt(byte, 16)), wasm);
    let identity;
    try {identity = await wallet.getPublic();} finally {wallet.close();}
    const tips = new WeakMap(), order = ['purity', 'bitcoin'];
    BrowserSignetReader.prototype.getIndexedSnapshot = async function (signal) {
      signal.throwIfAborted();
      if (window.demoStaleTip) throw Error('stale Signet tip');
      const chain = order.shift();
      const tip = {network: 'signet', chain, tip_hash: (chain === 'bitcoin' ? '11' : '22').repeat(32),
        height: '327023', activation_block_hash: identity[chain].activation_block_hash, funds_authorized: false};
      tips.set(this, tip);
      return tip;
    };
    BrowserSignetReader.prototype.assertCurrentSnapshot = function (tip) {
      if (tips.get(this) !== tip) throw Error('unexpected modeled tip');
    };
    BrowserSignetReader.prototype.getWatchSnapshot = async function (height, signal) {
      signal.throwIfAborted();
      const tip = tips.get(this);
      if (tip?.height !== height) throw Error('unexpected modeled watch height');
      return tip;
    };
    BrowserSignetReader.prototype.getVerifiedBlockHash = function (tip, height) {
      this.assertCurrentSnapshot(tip);
      if (tip.height !== height) throw Error('unexpected modeled block height');
      return tip.tip_hash;
    };
    BrowserSignetReader.prototype.captureScriptEvidence = undefined;
    BrowserSignetReader.prototype.discoverConfirmedScript = async function (tip, script, start, signal) {
      signal.throwIfAborted(); this.assertCurrentSnapshot(tip);
      return {network: 'signet', chain: tip.chain, tip_hash: tip.tip_hash, tip_height: tip.height,
        start_height: start, script_pubkey: script, outputs: [], funds_authorized: false};
    };
    BrowserSignetReader.prototype.recheckVerifiedTip = async function (tip, signal) {
      signal.throwIfAborted(); this.assertCurrentSnapshot(tip);
    };
  }, values[role]);
}

async function readyRecords(page, role) {
  return page.evaluate(async key => {
    const [{BrowserSignetWallet}, wasm] = await Promise.all([import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js')]);
    const wallet = await BrowserSignetWallet.open(document.querySelector('#signet-wallet-select').value,
      Uint8Array.from(key.match(/../g), byte => parseInt(byte, 16)), wasm);
    try {
      const [watch] = await wallet.listSwapWatches();
      if (!watch) return {deliveries: []};
      const id = watch.ownership.trade_id;
      const local = await wallet.getSwapReady(id), peer = await wallet.getSwapPeerReady(id);
      return {id: local?.event_id, peer: peer?.inner_event_id,
        expires: local && JSON.parse(local.event_json).expires_at,
        deliveries: (await wallet.getSwapReadyDeliveries(id)).map(row => row.status)};
    } finally {wallet.close();}
  }, values[role]);
}

async function modelProgress(page, role) {
  await page.evaluate(async role => {
    const {BrowserSignetWallet} = await import('/dist/signet-wallet-vault.js');
    const state = {first: 0, second: 0, btc: 0, pur: 0, reorg: false, unknown: false, accepted: false,
      disclosure: false, bitcoinRead: 'observed', purityRead: 'observed'};
    window.demoChain = {...state};
    const now = () => Math.floor(Date.now() / 1000);
    const ready = () => JSON.stringify({created_at: String(now() - 1), expires_at: String(now() + 3600)});
    const firstTx = '33'.repeat(32), secondTx = '44'.repeat(32);
    const btcTx = '55'.repeat(32), purTx = '66'.repeat(32);
    BrowserSignetWallet.prototype.getSwapReady = async () => ({event_json: ready()});
    BrowserSignetWallet.prototype.getSwapPeerReady = async () => ({inner_event_json: ready()});
    BrowserSignetWallet.prototype.getSwapFundingBroadcasts = async () => state.unknown || state.accepted ?
      [{status: state.accepted ? 'accepted' : 'unknown', preflight_attempt_id: null,
        endpoint: 'ssl://test.invalid:60602', txid: firstTx, wtxid: '77'.repeat(32)}] : [];
    BrowserSignetWallet.prototype.reconcileSwapFundingBroadcast = async function (id, readers, signal, endpoint) {
      window.demoFundingPolls = [...(window.demoFundingPolls ?? []), {id, endpoint}];
      await this.observeSwapWatch(id, readers, signal);
      return {observation: {outcome: 'observed', pause: null}, witness_status: 'unknown', mempool_status: 'unknown'};
    };
    BrowserSignetWallet.prototype.getSwapFundingDisclosures = async () => state.disclosure ? [{status: 'unknown'}] : [];
    BrowserSignetWallet.prototype.getSwapPeerFundingNotice = async () => role === 'taker' && state.first
      ? {leg: 'first', txid: firstTx, vout: '0', event_json: '{}'} : null;
    if (role === 'taker') BrowserSignetWallet.prototype.getSwapRedeemSignature = async (_id, fee) =>
      fee === '500' ? {fee_sat: fee, txid: purTx} : null;
    BrowserSignetWallet.prototype.getSwapWatchObservations = async () => {
      const leg = (txid, confirmations, spend, spendConfirmations, height, read = 'observed') => {
        if (!confirmations) return read === 'read_failed' ? {outcome: read, pause: {reason: read}} : null;
        const output = {txid, vout: '0', confirmations: String(confirmations), creation_height: height,
          wtxid: '77'.repeat(32), creation_block_hash: '88'.repeat(32),
          spend: spendConfirmations ? {txid: spend, confirmations: String(spendConfirmations)} : null};
        return {funding: {first_output: output}, latest: {matches: [output]},
          outcome: state.reorg ? 'chain_reorg' : read === 'read_failed' ? read : 'observed',
          pause: state.reorg || read === 'reorg_recovered' ? {reason: 'chain_reorg'} : read === 'observed' ? null : {reason: 'read_failed'}};
      };
      return {first: leg(firstTx, state.first, purTx, state.pur, '327030', state.purityRead),
        second: leg(secondTx, state.second, btcTx, state.btc, '327032', state.bitcoinRead)};
    };
    BrowserSignetWallet.prototype.observeSwapWatch = async function (id) {
      Object.assign(state, window.demoChain);
      return this.getSwapWatchObservations(id);
    };
    BrowserSignetWallet.prototype.reviewSwapSettlement = async function (id, readers, policy) {
      window.demoSettlementReviews = (window.demoSettlementReviews ?? 0) + 1;
      if (state.btc < 2 || state.pur < 4 || state.reorg || policy.first.min_confirmations !== '4' ||
          policy.second.min_confirmations !== '2' || policy.second.max_recent_reorg_depth !== '1' ||
          !(await this.listSwapWatches()).some(row => row.ownership.trade_id === id))
        throw Error('missing modeled dual settlement');
      return {settlement_json: JSON.stringify({outcome: 'redeemed', first: {spend_txid: purTx}, second: {spend_txid: btcTx}})};
    };
  }, role);
}

async function progress(page, change, heading) {
  await page.evaluate(change => Object.assign(window.demoChain, change), change);
  await demo(page, 'observe').click();
  await expect(demo(page, 'stage')).toHaveText(heading, {timeout: 15000});
  await expect(demo(page, 'operation')).toHaveText('Refreshed the local monitoring records for both chains.');
}

test('two isolated wallets automatically exchange READY and resume the exact order after reload', async ({page, browser}) => {
  test.setTimeout(240_000);
  const other = await browser.newContext({locale: 'zh-CN', viewport: {width: 375, height: 800}});
  const taker = await other.newPage();
  const marketModules = [];
  let legacyTaker = true;
  try {
    for (const window of [page,taker]) {
      await window.route(tipURL, route => route.fulfill({json: tipResponse}));
      await window.route(/\/dist\/signet-reader\.js(?:\?.*)?$/,async route=>{
        const response = await route.fetch();
        const script = await response.text();
        await route.fulfill({response, body: script + `
          window.demoSyncs = 0;
          BrowserSignetReader.prototype.synchronizeVerifiedSnapshot = async function (signal) {
            signal.throwIfAborted();
            window.demoSyncs++;
            return {height:'327023',mtp:'0',tip_hash:'1'.repeat(64)};
          };
        `});
      });
      await window.route(/\/dist\/signet-market-ui\.js(?:\?.*)?$/,async route=>{
        marketModules.push(new URL(route.request().url()).search);
        const response = await route.fetch();
        let script = (await response.text()).replace('wss://relay.bitcoinpurity.org',relay);
        if (window === taker && legacyTaker) script = script
          .replace('latest_first_funding_utc: now + demoFirstFundingSeconds', 'latest_first_funding_utc: now + 60 * 60')
          .replace('latest_second_funding_utc: now + 150 * 60', 'latest_second_funding_utc: now + 90 * 60')
          .replace('latest_reveal_utc: now + 159 * 60', 'latest_reveal_utc: now + 99 * 60');
        await route.fulfill({response, body: script});
      });
    }
    await wallet(page, '/trading.html?demo=maker', 'maker', true);
    await expect(market(page, 'order-sign')).toBeInViewport();
    await demo(page, 'wallet').click();
    await expect(page).toHaveURL(/view=wallet/);
    await expect(market(page, 'order-sign')).toBeHidden();
    const lookups = [];
    await page.route('**/electrum/signet/outputs', route => {
      const {chain, scripthash} = route.request().postDataJSON();
      lookups.push({chain, scripthash});
      const activation_block_hash = chain === 'bitcoin'
        ? '00000007deafc2100a30b01024a48470df1a73bd5c957df746cc173d7ee9dc2a'
        : '00000004b42cf68f94be9dd89b65e44cae31eee382137221b83b5b261d3e3c20';
      return route.fulfill({json: {chain, scripthash, activation_block_hash, height: 332000, tip_hash: '0'.repeat(64),
        outputs: chain === 'purity' ? [{txid: '1'.repeat(64), vout: 0, height: 331990, amount_sat: 8500}] : []}});
    });
    await page.getByRole('button', {name: 'Query confirmed balances', exact: true}).click();
    await expect(page.locator('#signet-wallet-purity-scan')).toContainText('8500');
    await expect(page.locator('#signet-wallet-bitcoin-scan')).toContainText('0 smallest units');
    expect(lookups.map(row => row.chain).sort()).toEqual(['bitcoin','purity']);
    expect(lookups.every(row => /^[0-9a-f]{64}$/.test(row.scripthash))).toBe(true);
    expect(await page.evaluate(() => window.demoSyncs)).toBe(0);
    await page.goBack();
    await expect(market(page, 'order-sign')).toBeEnabled();
    await expect(market(page, 'order-sign')).toBeInViewport();
    await expect(market(page, 'order-amount')).toHaveValue('0.00005');
    await page.evaluate(async () => {
      const {BrowserSignetWallet} = await import('/dist/signet-wallet-vault.js');
      const original = BrowserSignetWallet.prototype.publishMakerOrder;
      BrowserSignetWallet.prototype.publishMakerOrder = async function (nonce, ...rest) {
        window.orderSendAttempts = [...(window.orderSendAttempts ?? []), nonce];
        if (window.orderSendAttempts.length === 1) throw Error('modeled relay response unavailable');
        return original.call(this, nonce, ...rest);
      };
    });
    await market(page, 'order-sign').click();
    const declinedOrder = page.getByRole('dialog', {name: 'Publish demo order', exact: true});
    await expect(declinedOrder).toContainText('0.00005 BTC1 for 7,500 sats');
    await expect(declinedOrder.getByText('Full proposal and risks', {exact: true})).toBeHidden();
    await declinedOrder.press('Escape');
    await expect(declinedOrder).toHaveCount(0);
    expect(await page.evaluate(() => window.orderSendAttempts ?? [])).toEqual([]);
    await expect(market(page, 'order-sign')).toBeEnabled();
    await market(page, 'order-sign').click();
    await approve(page, 'Publish demo order');
    await expect(market(page, 'status')).toContainText('Delivery unconfirmed');
    await expect(demo(page, 'share')).toBeHidden();
    await expect(market(page, 'order-sign')).toBeHidden();
    await market(page, 'send').click();
    await approve(page, 'Issue Signet Orders');
    const attempts = await page.evaluate(() => window.orderSendAttempts);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toBe(attempts[1]);
    await expect(demo(page, 'invite')).toHaveValue(/\?demo=taker#order=[0-9a-f]{64}$/);
    let invite = new URL(await demo(page, 'invite').inputValue());
    const realOrder = invite.hash.slice('#order='.length);
    await demo(page, 'progress').click();
    await expect(demo(page, 'invite')).toBeHidden();
    await expect(demo(page, 'steps')).toBeVisible();
    await demo(page, 'market').click();
    await expect(demo(page, 'invite')).toBeVisible();

    await wallet(taker, invite.href.replace(realOrder, '0'.repeat(64)), 'taker', true);
    await expect(market(taker, 'sources')).toContainText('Waiting for the order in the invite');
    await expect(market(taker, 'take-sign')).toBeDisabled();
    await wallet(taker, invite.href, 'taker', false);
    await expect(market(taker, 'sources')).toContainText('Found the order in the invite');
    await expect(market(taker, 'relays')).toBeHidden();
    await expect(market(taker, 'take-sign')).toBeEnabled();
    await expect(market(taker, 'take-sign')).toBeInViewport();
    expect(marketModules.length).toBeGreaterThanOrEqual(2);
    expect([...new Set(marketModules)]).toEqual(['?demo-funding-depth=1']);
    await market(taker, 'take-sign').click();
    await approve(taker, 'Confirm TAKE');
    await expect(market(taker, 'status')).toContainText('TAKE sent');
    await expect(market(taker, 'send')).toBeHidden();
    await expect(market(page, 'inbox')).toContainText('This TAKE uses legacy funding deadlines', {timeout: 30000});
    await expect(market(page, 'inbox').getByRole('button', {name: 'Select this TAKE', exact: true})).toHaveCount(0);
    await expect(market(page, 'accept-sign')).toBeDisabled();

    legacyTaker = false;
    await wallet(page, '/trading.html?demo=maker', 'maker', false);
    await market(page, 'order-sign').click();
    await approve(page, 'Publish demo order');
    await expect(demo(page, 'invite')).toHaveValue(/\?demo=taker#order=[0-9a-f]{64}$/);
    invite = new URL(await demo(page, 'invite').inputValue());
    expect(invite.hash).not.toBe('#order=' + realOrder);
    await wallet(taker, invite.href, 'taker', false);
    await expect(market(taker, 'sources')).toContainText('Found the order in the invite');
    await expect(market(taker, 'take-sign')).toBeEnabled();
    await taker.evaluate(() => {
      const NativeSocket = window.WebSocket;
      window.WebSocket = class extends NativeSocket {
        send(raw) {
          const frame = JSON.parse(raw);
          if (frame[0] === 'REQ' && frame[2]?.['#b']?.length) {
            setTimeout(() => {if (this.readyState === NativeSocket.OPEN) super.send(raw);}, 4500);
          } else super.send(raw);
        }
      };
    });
    await market(taker, 'take-sign').click();
    await approve(taker, 'Confirm TAKE');
    const [takeExpiry, firstFunding, secondFunding, reveal] = await Promise.all([
      'take-expiry', 'take-latest_first_funding_utc', 'take-latest_second_funding_utc', 'take-latest_reveal_utc',
    ].map(async name => Number(await market(taker, name).inputValue())));
    await expect(market(taker, 'purity-min_confirmations')).toHaveValue('4');
    await expect(market(taker, 'bitcoin-min_confirmations')).toHaveValue('1');
    expect(firstFunding - takeExpiry).toBe(105 * 60);
    expect(secondFunding - firstFunding).toBe(30 * 60);
    expect(reveal - secondFunding).toBe(9 * 60);
    await expect(market(taker, 'send')).toBeHidden();

    await expect(market(page, 'accept-sign')).toBeEnabled({timeout: 30000});
    await expect(market(page, 'inbox').getByRole('button', {name: 'Select this TAKE', exact: true})).toHaveCount(0);
    await expect(market(page, 'accept-first_funding_utc')).toHaveValue(String(firstFunding));
    await expect(market(page, 'accept-second_funding_utc')).toHaveValue(String(secondFunding));
    await expect(market(page, 'accept-latest_reveal_utc')).toHaveValue(String(reveal));
    await modelWatchReaders(page, 'maker');
    await page.evaluate(() => {window.demoStaleTip = true;});
    await market(page, 'accept-sign').click();
    await expect(page.getByRole('dialog')).toContainText('exchange READY automatically');
    await approve(page, 'Accept and confirm order');
    await expect(demo(page, 'status')).toContainText('The chain tip is too old');
    await page.evaluate(() => {window.demoStaleTip = false;});
    await expect.poll(async () => (await readyRecords(page, 'maker')).deliveries, {timeout: 20000}).toEqual(['accepted']);
    const original = await readyRecords(page, 'maker');
    await expect(demo(page, 'status')).toContainText('Waiting for window B');
    await expect(page.locator('#signet-ready-sign')).toBeHidden();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('#signet-wallet-select option')).toHaveCount(2);
    await page.locator('#signet-wallet-key').fill(values.maker);
    await page.locator('#signet-wallet-open').click();
    await expect(demo(page, 'status')).toContainText('Waiting for window B');
    await expect(market(taker, 'bind')).toBeEnabled({timeout: 30000});
    await modelWatchReaders(taker, 'taker');
    await market(taker, 'bind').click();
    await expect(taker.getByRole('dialog')).toContainText('exchange READY automatically');
    await expect(taker.getByRole('dialog')).toContainText('BTC1 funding deadline');
    await expect(taker.getByRole('dialog')).toContainText('BTC funding deadline');
    await approve(taker, 'Confirm swap');
    for (const side of [page, taker]) {
      await expect(side.locator('#signet-demo')).toHaveAttribute('data-view', 'funding', {timeout: 45000});
      await expect(side.getByRole('dialog')).toHaveCount(0);
    }
    for (const side of [page, taker]) expect(await side.evaluate(() => window.demoSyncs)).toBe(0);
    const a = await readyRecords(page, 'maker'), b = await readyRecords(taker, 'taker');
    expect(a).toEqual({id: original.id, peer: b.id, expires: String(secondFunding), deliveries: ['accepted']});
    expect(b).toEqual({id: a.peer, peer: a.id, expires: String(secondFunding), deliveries: ['accepted']});
    await demo(page, 'progress').click();
    await modelProgress(page, 'maker');
    await modelProgress(taker, 'taker');
    await page.evaluate(async () => {
      const {BrowserSignetWallet} = await import('/dist/signet-wallet-vault.js');
      const original = BrowserSignetWallet.prototype.getSwapFundingDisclosures;
      BrowserSignetWallet.prototype.getSwapFundingDisclosures = async function (...args) {
        BrowserSignetWallet.prototype.getSwapFundingDisclosures = original;
        const old = await original.apply(this, args);
        await new Promise(resolve => {window.releaseOldDemoDisclosures = resolve;});
        return old;
      };
      document.querySelector('#signet-wallet-backup-key').dispatchEvent(new Event('input'));
    });
    await expect.poll(() => page.evaluate(() => typeof window.releaseOldDemoDisclosures)).toBe('function');
    await page.evaluate(() => {window.demoChain.disclosure = true;});
    await demo(page, 'observe').click();
    await expect(demo(page, 'operation')).toHaveText('Refreshed the local monitoring records for both chains.');
    await page.evaluate(() => {
      const status = document.querySelector('#signet-demo-status');
      window.demoRefreshStatuses = [];
      new MutationObserver(() => window.demoRefreshStatuses.push(status.textContent)).observe(status, {childList: true});
      window.releaseOldDemoDisclosures();
    });
    await expect(demo(page, 'stage')).toHaveText('Lock test coins on Bitcoin Purity', {timeout: 15000});
    await expect(demo(page, 'status')).toContainText('Funding preflight outcome is unknown');
    const refreshStatuses = await page.evaluate(() => window.demoRefreshStatuses);
    expect(refreshStatuses.length).toBeGreaterThan(0);
    expect(refreshStatuses.every(status => status.includes('Funding preflight outcome is unknown'))).toBe(true);
    await demo(page, 'funding').click();
    await progress(page, {first: 1, disclosure: false, unknown: true}, 'Lock test coins on Bitcoin Purity');
    await expect(demo(page, 'status')).toContainText('Broadcast outcome is unknown');
    await expect.poll(() => page.evaluate(() => window.demoFundingPolls?.[0]?.endpoint)).toBe('ssl://test.invalid:60602');
    await progress(taker, {first: 3}, 'Lock test coins on Bitcoin Purity');
    await expect(demo(taker, 'confirmations')).toContainText('3 / 4 confirmations');
    await taker.evaluate(() => {window.demoChain.first = 4;});
    await expect(demo(taker, 'stage')).toHaveText('Lock test coins on Bitcoin Core', {timeout: 40_000});
    await demo(taker, 'funding').click();
    await expect(taker.locator('#signet-funding-peer-height')).toHaveValue('327030');
    await expect(taker.locator('#signet-funding-prepare')).toBeInViewport();
    await expect(taker.locator('#signet-funding-preflight')).toBeHidden();
    await expect(taker.locator('#signet-funding-endpoint')).toHaveValue('ssl://node202.fra.mempool.space:60602');
    await progress(page, {first: 4, second: 0, unknown: false}, 'Lock test coins on Bitcoin Core');
    await page.evaluate(() => {window.demoChain.bitcoinRead = 'read_failed';});
    await demo(page, 'observe').click();
    await expect(demo(page, 'stage')).toHaveText('Review original transactions and refunds');
    await demo(page, 'funding').click();
    await expect(demo(page, 'funding')).toHaveAttribute('aria-current', 'page');
    await progress(page, {second: 2, bitcoinRead: 'observed'}, 'Maker redeems BTC');
    await expect(demo(page, 'redeem')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#signet-wallet-redeem-preflight')).toBeHidden();
    await expect(page.locator('#signet-wallet-redeem-endpoint')).toHaveValue('ssl://node202.fra.mempool.space:60602');
    await demo(page, 'progress').click();
    await expect(demo(page, 'steps').getByText('Maker redeems BTC · 0 confirmations')).toBeVisible();
    await expect(demo(page, 'steps').getByText('Taker redeems BTC1 · 0 confirmations')).toBeVisible();
    await progress(taker, {second: 1}, 'Maker redeems BTC');
    await demo(taker, 'redeem').click();
    await expect(demo(taker, 'status')).toContainText('Verify the preimage revealed by window A in the Bitcoin Core mempool');
    const redeemNote = taker.locator('#signet-wallet-redeem-role-note');
    await expect(redeemNote).toBeVisible();
    await expect(redeemNote).toContainText('Verify the preimage window A revealed on Bitcoin Core to assemble the BTC1 redemption.');
    const confirmations = demo(taker, 'confirmations');
    await expect(confirmations.locator('dt', {hasText:'Bitcoin Core funding'}).locator('+ dd')).toHaveText('1 / 1 confirmations');
    const bitcoinRedeem = confirmations.getByText('Bitcoin Core redemption', {exact:true}).locator('+ dd');
    await expect(bitcoinRedeem).toHaveText('0 confirmations');
    await expect(taker.locator('#signet-wallet-redeem-candidate')).toContainText('Staged the signature without the preimage');
    const assemble = taker.getByRole('button', {name:'Verify the second leg and assemble the redemption', exact:true});
    await expect(assemble).toBeEnabled();
    await taker.evaluate(async () => {
      const {BrowserSignetWallet} = await import('/dist/signet-wallet-vault.js');
      BrowserSignetWallet.prototype.stageSwapParticipantRedeem = async (id, readers, fee) => {
        window.demoRedeemChecks = [...(window.demoRedeemChecks ?? []), {id, fee}];
        throw Error('Temporarily unable to verify the original transaction');
      };
      window.demoChain.bitcoinRead = 'read_failed';
    });
    await demo(taker, 'observe').click();
    await expect(bitcoinRedeem).toHaveText('Pending review');
    await expect(assemble).toBeEnabled();
    const trade = await taker.locator('#signet-wallet-redeem-trade').inputValue();
    await assemble.click();
    await expect(taker.locator('#signet-wallet-redeem-status')).toContainText('Temporarily unable to verify the original transaction');
    expect(await taker.evaluate(() => window.demoRedeemChecks)).toEqual([{id: trade, fee:'500'}]);
    await expect(taker.locator('#signet-wallet-redeem-broadcast')).toBeDisabled();
    await progress(taker, {bitcoinRead: 'recovered'}, 'Maker redeems BTC');
    await expect(assemble).toBeEnabled();
    await progress(taker, {btc: 1, bitcoinRead: 'observed'}, 'Taker redeems BTC1');
    await expect(bitcoinRedeem).toHaveText('1 confirmation');
    await expect(assemble).toBeEnabled();
    await expect(taker.locator('#signet-wallet-redeem-preflight')).toBeHidden();
    await expect(taker.locator('#signet-wallet-redeem-endpoint')).toHaveValue('ssl://electrum.bitcoinpurity.org:60002');
    await demo(taker, 'progress').click();
    const steps = demo(taker, 'steps');
    await expect(steps.getByText('Maker redeems BTC · 1 confirmation')).toBeVisible();
    await expect(steps.getByText('Taker redeems BTC1 · 0 confirmations')).toBeVisible();
    await progress(taker, {first: 6, second: 6, btc: 2, pur: 1}, 'Verify both redemptions');
    await expect(demo(taker, 'status')).toContainText('BTC1 redemption 1 / 4 confirmations');
    await expect(demo(taker, 'verify')).toBeDisabled();
    await taker.evaluate(() => document.querySelector('#signet-demo-verify').click());
    expect(await taker.evaluate(() => window.demoSettlementReviews ?? 0)).toBe(0);
    await progress(taker, {btc: 1, pur: 4}, 'Verify both redemptions');
    await expect(demo(taker, 'status')).toContainText('BTC redemption 1 / 2 confirmations');
    await expect(demo(taker, 'verify')).toBeDisabled();
    await progress(taker, {btc: 4, pur: 4}, 'Verify both redemptions');
    await expect(steps.getByText('Maker redeems BTC · 4 confirmations')).toBeVisible();
    await expect(steps.getByText('Taker redeems BTC1 · 4 confirmations')).toBeVisible();
    await taker.evaluate(() => {window.demoChain.bitcoinRead = 'read_failed';});
    await demo(taker, 'observe').click();
    await expect(demo(taker, 'operation')).toHaveText('Bitcoin Core could not refresh. Try again.');
    await expect(demo(taker, 'stage')).toHaveText('Verify both redemptions');
    await expect(steps.getByText('Maker redeems BTC · pending review')).toBeVisible();
    await expect(steps.getByText('Taker redeems BTC1 · 4 confirmations')).toBeVisible();
    await expect(demo(taker, 'verify')).toBeHidden();
    await progress(taker, {bitcoinRead: 'recovered'}, 'Verify both redemptions');
    await expect(steps.getByText('Maker redeems BTC · 4 confirmations')).toBeVisible();
    await expect(demo(taker, 'verify')).toBeVisible();
    await progress(taker, {bitcoinRead: 'reorg_recovered'}, 'Verify both redemptions');
    await expect(steps.getByText('Maker redeems BTC · 4 confirmations')).toBeVisible();
    await expect(demo(taker, 'verify')).toBeVisible();
    await expect(demo(taker, 'transactions')).toBeHidden();
    await taker.evaluate(async () => {
      const {BrowserSignetWallet} = await import('/dist/signet-wallet-vault.js');
      const original = BrowserSignetWallet.prototype.getTakerTake;
      BrowserSignetWallet.prototype.getTakerTake = async function (...args) {
        BrowserSignetWallet.prototype.getTakerTake = original;
        await new Promise(resolve => {window.resumeDemoRead = resolve;});
        return original.apply(this, args);
      };
      document.querySelector('#signet-wallet-backup-key').dispatchEvent(new Event('input'));
    });
    await expect.poll(() => taker.evaluate(() => typeof window.resumeDemoRead)).toBe('function');
    await demo(taker, 'verify').click();
    await expect.poll(() => taker.evaluate(() => window.demoSettlementReviews ?? 0)).toBe(1);
    await taker.evaluate(() => window.resumeDemoRead());
    await expect(demo(taker, 'stage')).toHaveText('Swap complete');
    await expect(demo(taker, 'transactions').getByRole('link')).toHaveCount(2);
    await progress(taker, {pur: 1}, 'Verify both redemptions');
    await expect(demo(taker, 'verify')).toBeDisabled();
    await expect(demo(taker, 'transactions')).toBeHidden();
    await progress(taker, {reorg: true}, 'Review original transactions and refunds');
    await expect(demo(taker, 'transactions')).toBeHidden();
    await expect(demo(taker, 'status')).toContainText('Reorganization detected');
    await expect(demo(taker, 'confirmations')).toContainText('Refund timelock');
    await expect(steps.getByText('Maker redeems BTC · pending review')).toBeVisible();
    await expect(steps.getByText('Taker redeems BTC1 · pending review')).toBeVisible();
    await demo(taker, 'redeem').click();
    await expect(assemble).toBeDisabled();
    await demo(taker, 'refund').click();
    await expect(taker).toHaveURL(/view=refund/);
    await expect(taker.getByRole('heading', {name: 'Signet Refund', exact: true})).toBeVisible();
    await expect(taker.locator('#signet-wallet-refund-sign')).toBeInViewport();
    await expect(taker.locator('#signet-wallet-refund-preflight')).toBeHidden();
    expect(await taker.evaluate(() => document.documentElement.scrollWidth)).toBe(375);

    await page.evaluate(() => Object.assign(window.demoChain, {
      first: 11, second: 0, accepted: true, purityRead: 'read_failed', bitcoinRead: 'read_failed',
    }));
    await demo(page, 'observe').click();
    await expect(demo(page, 'status')).toContainText('review and resume monitoring');
    await demo(page, 'ready').click();
    await expect(page.locator('#signet-ready-resume-watch')).toBeEnabled();
    await page.clock.setFixedTime(new Date((firstFunding + 1) * 1000));
    await expect(demo(page, 'status')).toContainText('The deadline to send the original funding notice has passed');
    await expect(page.locator('#signet-ready-resume-watch')).toBeDisabled();
    await expect(demo(page, 'confirmations').getByText(/Last checked 11 \/ 4 confirmations/)).toBeVisible();
    await expect(demo(page, 'confirmations').getByText(/Confirmations pending review/)).toBeVisible();
    await expect(demo(page, 'next')).toHaveText('Review refunds');
  } finally {
    await other.close();
  }
});
