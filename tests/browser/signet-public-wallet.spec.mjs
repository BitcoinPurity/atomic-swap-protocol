import {test, expect} from '@playwright/test';
import {installSignetFundingUI} from '../helpers/signet-funding-ui.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';

for (const side of ['BUY', 'SELL']) test(`public Signet ${side} funding preserves independent approvals, witness evidence and recovery`, async ({page, browser}) => {
  await page.route('https://**', route => route.abort());
  const {chain, trade} = await installSignetFundingUI(page, {side});
  const lostResponse = side === 'SELL';
  const result = await page.evaluate(async ({chain, trade, lostResponse}) => {
    const h = window.fundingHarness;
    const endpoints = {
      bitcoin: 'https://mempool.space/signet/api',
      purity: 'https://mempool.bitcoinpurity.org/signet/api',
    };
    const endpoint = endpoints[chain];
    let wrongSource = true;
    let expirePreflight = false;
    let expiredGuard = false;
    let witnessed;
    for (const [name, reader] of Object.entries(h.readers)) {
      const getSnapshot = reader.getVerifiedSnapshot.bind(reader);
      const getOutpoints = reader.getOutpointStatusHints.bind(reader);
      const preflight = reader.preflightFunding.bind(reader);
      const broadcast = reader.broadcastFunding.bind(reader);
      const getMempool = reader.getFundingMempoolHint.bind(reader);
      let fundingMtp;
      reader.getVerifiedSnapshot = async (...args) => {
        const tip = await getSnapshot(...args);
        fundingMtp ??= tip.mtp;
        tip.mtp = fundingMtp;
        tip.sources = [endpoints[name]];
        return tip;
      };
      reader.getOutpointStatusHints = async (...args) => (await getOutpoints(...args)).map(hint => ({
        ...hint, source: 'signet_public_outpoint_hint', mempool_sequence: wrongSource ? '1' : null,
      }));
      reader.preflightFunding = async (tip, url, request, persist, signal, live) => {
        if (expirePreflight) {
          const {raw, ...tx} = request;
          await persist({...tx, endpoint: url, chain, tip_hash: tip.tip_hash, tip_height: tip.height});
          const now = Date.now;
          Date.now = () => now() + 31_000;
          try {
            live();
          } catch (error) {
            expiredGuard = String(error).includes('approval expired');
            throw error;
          } finally { Date.now = now; }
          throw Error('expired approval still permitted disclosure');
        }
        const hint = await preflight(tip, url, request, async scope => { await persist(scope); live(); }, signal);
        delete hint.chain;
        return {...hint, source: 'signet_public_funding_policy_hint'};
      };
      reader.broadcastFunding = async (tip, url, request, persist, signal, live) => {
        const result = await broadcast(tip, url, request, async scope => { await persist(scope); live(); }, signal);
        delete result.chain;
        return {...result, source: 'signet_public_funding_submission'};
      };
      reader.getFundingMempoolHint = async (...args) => ({
        ...await getMempool(...args), source: 'signet_public_funding_mempool_hint', wtxid: witnessed, mempool_sequence: null,
      });
    }
    const [own, remote] = await Promise.all([
      h.wallet.getSwapReady(trade), h.wallet.getSwapPeerReady(trade),
    ]);
    const prepare = () => h.wallet.prepareFunding(chain, h.readers, [h.locator], h.inputPolicy, {
      ...h.fees, context: h.contexts.maker, leg: 'first',
      initiator_ready: JSON.parse(own.event_json), participant_ready: JSON.parse(remote.inner_event_json),
    });
    const refusedFalseSequence = await prepare().then(() => false, () => true);
    wrongSource = false;
    const preview = await prepare();
    await h.wallet.freezeFunding(preview);
    const signed = await h.wallet.stageFundingSignature(preview, h.policy, () => true);
    await h.wallet.observeSwapWatch(trade, h.readers);
    await h.wallet.stageSwapFundingNotice(trade, '300');
    witnessed = signed.wtxid;

    const deniedPreflight = await h.wallet.preflightSwapFunding(trade, h.readers, endpoint, '2', h.policy, () => false);
    expirePreflight = true;
    const expired = await h.wallet.preflightSwapFunding(trade, h.readers, endpoint, '2', h.policy, () => true);
    expirePreflight = false;
    const preflight = await h.wallet.preflightSwapFunding(trade, h.readers, endpoint, '2', h.policy, () => true);
    let broadcastWatchScans = 0;
    let broadcastInputReviews = 0;
    let broadcastPeerScans = 0;
    const observeWatch = h.wallet.observeSwapWatch.bind(h.wallet);
    const prepareFunding = h.wallet.prepareFunding.bind(h.wallet);
    h.wallet.observeSwapWatch = (...args) => {
      broadcastWatchScans++;
      return observeWatch(...args);
    };
    h.wallet.prepareFunding = (...args) => {
      broadcastInputReviews++;
      return prepareFunding(...args);
    };
    const opposite = h.readers[chain === 'bitcoin' ? 'purity' : 'bitcoin'];
    const scanPeer = opposite.discoverConfirmedScript.bind(opposite);
    opposite.discoverConfirmedScript = (...args) => {
      broadcastPeerScans++;
      return scanPeer(...args);
    };
    const sameTip = opposite.getVerifiedSnapshot;
    const recheckSameTip = opposite.recheckVerifiedTip;
    opposite.getVerifiedSnapshot = async (...args) => {
      const tip = await sameTip(...args);
      tip.tip_hash = '44'.repeat(32);
      return tip;
    };
    opposite.recheckVerifiedTip = async () => { throw Error('public Signet tip moved'); };
    let movedTipApproval = false;
    const movedTipRejected = await h.wallet.broadcastSwapFunding(trade, h.readers, endpoint, preflight.attempt_id, h.policy, () => {
      movedTipApproval = true;
      return true;
    }).then(() => false, error => String(error).includes('Signet verified paths changed'));
    opposite.getVerifiedSnapshot = sameTip;
    opposite.recheckVerifiedTip = recheckSameTip;
    const fundingReader = h.readers[chain];
    const readInput = fundingReader.getOutpointStatusHints.bind(fundingReader);
    let repeatedInputReads = 0;
    let inputReadsAtApproval;
    fundingReader.getOutpointStatusHints = (...args) => {
      repeatedInputReads++;
      return readInput(...args);
    };
    const changedInputRejected = await h.wallet.broadcastSwapFunding(trade, h.readers, endpoint, preflight.attempt_id, h.policy, () => {
      inputReadsAtApproval = repeatedInputReads;
      wrongSource = true;
      return true;
    }).then(() => false, error => String(error).includes('funding node hints changed'));
    wrongSource = false;
    fundingReader.getOutpointStatusHints = readInput;
    const deniedBroadcast = await h.wallet.broadcastSwapFunding(trade, h.readers, endpoint, preflight.attempt_id, h.policy, () => false);
    h.mode.broadcast = lostResponse ? 'unknown' : 'accepted';
    const submitted = await h.wallet.broadcastSwapFunding(trade, h.readers, endpoint, preflight.attempt_id, h.policy, () => true);
    const watchScansBeforeReconciliation = broadcastWatchScans;
    const inputReviewsBeforeReconciliation = broadcastInputReviews;
    const peerScansBeforeReconciliation = broadcastPeerScans;
    h.wallet.observeSwapWatch = observeWatch;
    h.wallet.prepareFunding = prepareFunding;
    opposite.discoverConfirmedScript = scanPeer;
    const reconciled = await h.wallet.reconcileSwapFundingBroadcast(trade, h.readers, undefined, endpoint);
    const duplicate = await h.wallet.broadcastSwapFunding(trade, h.readers, endpoint, preflight.attempt_id, h.policy, () => true)
      .then(() => true, () => false);

    const reader = h.readers[chain], getSnapshot = reader.getVerifiedSnapshot.bind(reader);
    const funding = h.watch.ownership.first;
    const locktime = h.contexts.maker.accept.payload.settlement.first.refund_locktime;
    let mature = false;
    reader.getVerifiedSnapshot = async (...args) => {
      const tip = await getSnapshot(...args);
      tip.height = '327132';
      tip.tip_hash = '66'.repeat(32);
      tip.mtp = String(BigInt(locktime) + (mature ? 1n : 0n));
      return tip;
    };
    const creation = '327131';
    const refundPositions = [];
    reader.getWatchSnapshot = async (startHeight, signal, creationHeight) => {
      refundPositions.push([startHeight, creationHeight]);
      return reader.getVerifiedSnapshot(signal);
    };
    h.funds[signed.template.txid] = {
      chain, txid: signed.template.txid, wtxid: signed.wtxid, vout: '0',
      amount_sat: funding.amount_sat, script_pubkey: funding.script_pubkey,
      creation_height: creation, creation_block_hash: '44'.repeat(32), confirmations: '2',
      is_coinbase: false, chain_status: 'no_confirmed_spend', spend: null,
    };
    const refundFees = {fee_sat: '1000', local_fee_cap: '1000', local_min_net_amount: '546'};
    let refundApprovals = 0;
    const stageRefund = () => h.wallet.stageSwapRefund(trade, reader, creation, refundFees, () => {
      refundApprovals++;
      return true;
    });
    const waitingForMtp = await stageRefund().then(() => false, error => String(error).includes('MTP'));
    mature = true;
    const refund = await stageRefund();
    const stageRefundPositions = refundPositions.slice();
    const realNow = Date.now;
    const confirmedOutpoint = reader.getConfirmedOutpoint.bind(reader);
    reader.getConfirmedOutpoint = async (...args) => {
      const evidence = await confirmedOutpoint(...args);
      Date.now = () => realNow() + 18_000;
      return evidence;
    };
    reader.preflightRefund = async (tip, url, candidate, persist, signal, live) => {
      const {raw, blocks, ...tx} = candidate;
      const scope = {...tx, endpoint: url, chain, tip_hash: tip.tip_hash, tip_height: tip.height};
      Date.now = () => realNow() + 36_000;
      await persist({...scope, blocks});
      const journal = await h.wallet.getSwapRefundSubmissions(trade);
      if (journal.length !== 1 || journal[0].status !== 'unknown' || journal[0].wtxid !== tx.wtxid)
        throw Error('refund disclosure was not durable');
      live();
      Date.now = () => realNow() + 45_000;
      const {refund_locktime, ...fields} = tx;
      return {...fields, endpoint: url, tip_hash: tip.tip_hash, tip_height: tip.height,
        source: 'signet_public_refund_policy_hint', requested_blocks: blocks, estimate: null,
        mempool_acceptance: 'allowed', funds_authorized: false, broadcast_authorized: false};
    };
    reader.broadcastRefund = async (tip, url, candidate, persist, signal, live) => {
      const {raw, ...tx} = candidate;
      const scope = {...tx, endpoint: url, chain, tip_hash: tip.tip_hash, tip_height: tip.height};
      await persist(scope);
      live();
      const {refund_locktime, ...fields} = tx;
      return {...fields, endpoint: url, tip_hash: tip.tip_hash, tip_height: tip.height,
        source: 'signet_public_refund_submission', state: 'accepted', funds_authorized: false, broadcast_authorized: false};
    };
    reader.getRefundMempoolHint = async (tip, url, txid) => ({
      source: 'signet_public_refund_mempool_hint', endpoint: url, txid,
      wtxid: refund.wtxid, mempool_sequence: null, tip_hash: tip.tip_hash, tip_height: tip.height,
      funds_authorized: false, broadcast_authorized: false,
    });
    const refundPreflight = await h.wallet.preflightSwapRefund(trade, reader, creation, refund.fee_sat, endpoint, '2', () => true);
    let repeatRefundScans = 0;
    reader.getConfirmedOutpoint = async (...args) => {
      repeatRefundScans++;
      const evidence = await confirmedOutpoint(...args);
      Date.now = () => realNow() + 76_000;
      return evidence;
    };
    Date.now = () => realNow() + 68_000;
    const refundBroadcast = await h.wallet.broadcastSwapRefund(
      trade, reader, creation, refund.fee_sat, endpoint, refundPreflight.attempt_id, () => true,
    );
    reader.getConfirmedOutpoint = confirmedOutpoint;
    Date.now = realNow;
    if (repeatRefundScans || Number(refundBroadcast.approved_at_utc) < Number(refundPreflight.attempted_at_utc) + 30 ||
        Number(refundBroadcast.approval_deadline_utc) > Number(refundPreflight.observed_at_utc) + 30)
      throw Error('Broadcast did not use the independently bounded public refund window');
    const countBeforeReconcile = refundPositions.length;
    const refundObserved = await h.wallet.reconcileSwapRefund(trade, reader, undefined, refundBroadcast.attempt_id);
    const reconcilePositions = refundPositions.slice(countBeforeReconcile);
    const packet = await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
    h.wallet.close();
    const cold = await h.W.open(h.wallet.id, h.unlock, h.w);
    const history = await cold.getSwapFundingBroadcasts(trade);
    const observations = await cold.getSwapWatchObservations(trade);
    const refundHistory = await cold.getSwapRefundSubmissions(trade);
    const refundCold = await cold.getSwapRefundReconciliation(trade);
    cold.close();
    return {refusedFalseSequence, deniedPreflight, deniedBroadcast, preflight: preflight.status,
      movedTipRejected, movedTipApproval, inputReadsAtApproval, changedInputRejected,
      watchScansBeforeReconciliation, inputReviewsBeforeReconciliation, peerScansBeforeReconciliation,
      submitted: submitted.status, mempoolStatus: reconciled.state, witness: reconciled.mempool_hint.wtxid === witnessed,
      sequence: reconciled.mempool_hint.mempool_sequence, duplicate, calls: h.calls, history, observations, packet,
      expired: expired.status, expiredGuard, waitingForMtp, refundApprovals, stageRefundPositions, reconcilePositions,
      expectedRefundPositions: [h.watch.first.height, creation],
      refundPreflight: refundPreflight.status, refundBroadcast: refundBroadcast.status,
      refundObserved, refundHistory, refundCold};
  }, {chain, trade, lostResponse});
  const submitted = lostResponse ? 'unknown' : 'accepted';
  expect(result).toMatchObject({refusedFalseSequence: true, deniedPreflight: null, deniedBroadcast: null,
    expired: 'unknown', expiredGuard: true, preflight: 'allowed', submitted, mempoolStatus: 'mempool_observed', witness: true,
    sequence: null, duplicate: false, movedTipRejected: true, movedTipApproval: false,
    inputReadsAtApproval: 0, changedInputRejected: true,
    watchScansBeforeReconciliation: 0, inputReviewsBeforeReconciliation: 0, peerScansBeforeReconciliation: 0,
    calls: {preflight: 1, broadcast: 1}});
  expect(result.history).toHaveLength(1);
  expect(result.history[0]).toMatchObject({status: submitted,
    outcome: lostResponse ? null : {source: 'signet_public_funding_submission', state: 'accepted'}});
  expect(result.observations.first.mempool.first_seen).toMatchObject({
    source: 'signet_public_funding_mempool_hint', mempool_sequence: null,
  });
  expect(result).toMatchObject({
    waitingForMtp: true, refundApprovals: 1, refundPreflight: 'allowed', refundBroadcast: 'accepted',
    refundObserved: {latest: {state: 'unknown'}, mempool: {latest: {status: 'match', mempool_sequence: null}}},
  });
  expect(result.stageRefundPositions).toEqual([result.expectedRefundPositions, result.expectedRefundPositions]);
  expect(result.reconcilePositions).toEqual([[result.expectedRefundPositions[0], undefined]]);
  expect(result.refundCold).toEqual(result.refundObserved);
  expect(result.refundHistory).toHaveLength(2);

  const profile = await browser.newContext();
  try {
    const target = await profile.newPage();
    await target.route('https://**', route => route.abort());
    await loadTradingPage(target);
    const restored = await target.evaluate(async ({trade, packet}) => {
      const [{BrowserSignetWallet}, verifier] = await Promise.all([
        import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js'),
      ]);
      await verifier.default();
      const wallet = await BrowserSignetWallet.restoreRecoveryBackup(
        packet, new Uint8Array(32).fill(53), new Uint8Array(32).fill(63), verifier,
      );
      try {
        return {recoveryOnly: wallet.recoveryOnly, history: await wallet.getSwapFundingBroadcasts(trade),
          observations: await wallet.getSwapWatchObservations(trade), refundHistory: await wallet.getSwapRefundSubmissions(trade)};
      } finally { wallet.close(); }
    }, {trade, packet: result.packet});
    expect(restored).toEqual({recoveryOnly: true, history: result.history,
      observations: result.observations, refundHistory: result.refundHistory});
  } finally { await profile.close(); }
});
