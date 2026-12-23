import {test, expect} from '@playwright/test';
import {installWalletSettlement} from '../helpers/signet-wallet-settlement.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {evidenceNow} from '../helpers/signet-evidence-fixture.mjs';
import {publicationRelay} from '../helpers/signet-publication-relay.mjs';

for (const mode of ['demo', 'strict', 'missing-first-output']) {
  test(`Signet Participant retains or resumes a read-only pause (${mode})`, async ({page}) => {
    await installWalletSettlement(page, {party: 'taker', unfundedParticipant: true});
    const result = await page.evaluate(async mode => {
      const {wallet, trade, readers, states, fundings} = window.settlementHarness;
      const first = fundings.first.chain, second = first === 'purity' ? 'bitcoin' : 'purity';
      states[first].confirmFunding = true;
      await wallet.observeSwapWatch(trade, readers);
      states[first].onBlock = () => { throw Error('temporary Electrum read failure'); };
      const failed = await wallet.observeSwapWatch(trade, readers);
      states[first].onBlock = null;
      if (mode !== 'strict') {
        for (const reader of Object.values(readers)) Object.defineProperty(reader, 'demoTrustElectrum', {value: true});
      }
      states[second].onBlock = () => { throw Error('other Electrum service still unavailable'); };
      const partial = await wallet.observeSwapWatch(trade, readers);
      states[second].onBlock = null;
      if (mode === 'missing-first-output') states[first].confirmFunding = false;
      const refreshed = await wallet.observeSwapWatch(trade, readers);
      if (mode === 'missing-first-output') states[first].confirmFunding = true;
      const saved = await wallet.observeSwapWatch(trade, readers);
      return {failed: failed.first.pause?.reason, oldPoint: failed.first.funding?.first_output.txid,
        partial: [partial.first.pause?.reason, partial.second.outcome], outcomes: [refreshed.first.outcome, refreshed.second.outcome],
        pauses: [saved.first.pause?.reason ?? null, saved.second.pause?.reason ?? null],
        point: saved.first.funding?.first_output.txid, expectedPoint: fundings.first.txid,
        durable: await wallet.getSwapWatchObservations(trade), signed: await wallet.listSignedFunding()};
    }, mode);
    expect(result.failed).toBe('read_failed');
    expect(result.partial).toEqual(['read_failed', 'read_failed']);
    expect(result.outcomes).toEqual([mode === 'missing-first-output' ? 'chain_reorg' : 'observed', 'observed']);
    expect(result.pauses).toEqual(mode === 'demo' ? [null, null] : ['read_failed', 'read_failed']);
    expect(result.durable.first.pause?.reason ?? null).toBe(result.pauses[0]);
    expect(result.point).toBe(result.expectedPoint);
    expect(result.oldPoint).toBe(result.expectedPoint);
    expect(result.signed).toEqual([]);
  });
}

for (const mode of ['demo', 'strict', 'reorg', 'legacy-mempool']) {
  test(`funded Signet Initiator recovers the original second leg (${mode})`, async ({page}) => {
    await installWalletSettlement(page);
    const result = await page.evaluate(async mode => {
      const {wallet, trade, readers, states, fundings, unlock} = window.settlementHarness;
      const first = fundings.first.chain, second = fundings.second.chain;
      if (mode !== 'strict') {
        for (const reader of Object.values(readers)) Object.defineProperty(reader, 'demoTrustElectrum', {value: true});
      }
      if (mode === 'legacy-mempool') {
        const {PUBLIC_SIGNET_ELECTRUM} = await import('/dist/signet-electrum.js');
        const {canonicalJson} = await import('/dist/canonical.js');
        const text = new TextEncoder(), identity = await wallet.getPublic();
        const domain = 'Purity/SignetWallet/v1', format = 'purity-signet-wallet-frozen-funding-v1';
        const bytes = hex => Uint8Array.from(hex.match(/../g), v => parseInt(v, 16));
        const hex = bytes => Array.from(new Uint8Array(bytes), v => v.toString(16).padStart(2, '0')).join('');
        const suffix = wallet.id + '/' + hex(await crypto.subtle.digest('SHA-256', text.encode(canonicalJson([trade]))));
        const base = await crypto.subtle.importKey('raw', unlock, 'HKDF', false, ['deriveKey']);
        const key = await crypto.subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: bytes(wallet.id), info: text.encode(domain + '/' + format)},
          base, {name: 'AES-GCM', length: 256}, false, ['encrypt']);
        const attempt_id = 'a6'.repeat(32), slot = 'funding-broadcast/' + suffix + '/' + attempt_id;
        const endpoint = PUBLIC_SIGNET_ELECTRUM[first], signed = (await wallet.listSignedFunding())[0];
        const now = Math.floor(Date.now() / 1000), tip = await readers[first].getVerifiedSnapshot();
        const {txid, wtxid} = fundings.first;
        const attempt = {trade_id: trade, attempt_id, endpoint, chain: first, txid, wtxid, fee_sat: signed.template.fee_sat,
          vsize: signed.vsize, tip_hash: tip.tip_hash, tip_height: tip.height, preflight_attempt_id: null,
          approved_at_utc: String(now - 2), attempted_at_utc: String(now - 2), approval_deadline_utc: String(now - 1)};
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const additionalData = text.encode(JSON.stringify([domain, format, wallet.id, identity.bitcoin.activation_block_hash, identity.purity.activation_block_hash, slot]));
        const ciphertext = await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData}, key, text.encode(JSON.stringify(attempt)));
        const db = await new Promise((resolve, reject) => {const q = indexedDB.open('purity-signet-wallet-v1'); q.onsuccess = () => resolve(q.result); q.onerror = reject;});
        try {
          await new Promise((resolve, reject) => {
            const tx = db.transaction('funding', 'readwrite');
            tx.objectStore('funding').add({iv: hex(iv), ciphertext}, slot);
            tx.oncomplete = resolve; tx.onabort = reject;
          });
        } finally {db.close();}
        readers[first].getFundingMempoolHint = async tip => ({source: 'signet_public_funding_mempool_hint', endpoint, txid, wtxid,
          tip_hash: tip.tip_hash, tip_height: tip.height, mempool_sequence: null, funds_authorized: false, broadcast_authorized: false});
        const result = await wallet.reconcileSwapFundingBroadcast(trade, readers, undefined, endpoint);
        if (result.mempool_status !== 'match') throw Error('fixture must record the matching original funding witness');
      }
      states[first].confirmFunding = true;
      states[second].confirmFunding = mode === 'reorg';
      await wallet.observeSwapWatch(trade, readers);
      states[second].onBlock = () => { throw Error('temporary Bitcoin Core read failure'); };
      const failed = await wallet.observeSwapWatch(trade, readers);
      states[second].onBlock = null;
      states[second].confirmFunding = mode !== 'reorg';
      const next = await wallet.observeSwapWatch(trade, readers);
      states[second].confirmFunding = true;
      await wallet.observeSwapWatch(trade, readers);
      const saved = await wallet.getSwapWatchObservations(trade);
      const evidence = await wallet.getSwapWatchEvidence(trade);
      return {failed: failed.second.pause?.reason, outcome: next.second.outcome, pause: saved.second.pause?.reason ?? null,
        points: [saved.first.funding.first_output.txid, saved.second.funding.first_output.txid],
        gap: evidence.first.records.flatMap((record, index, rows) =>
          record.phase === 'unproved' ? [rows[index + 1]?.phase] : []),
        originals: [fundings.first.txid, fundings.second.txid], broadcast: await wallet.getSwapFirstRedeemBroadcast(trade)};
    }, mode);
    expect(result.failed).toBe('read_failed');
    expect(result.outcome).toBe(mode === 'reorg' ? 'chain_reorg' : 'observed');
    if (mode === 'legacy-mempool') expect(result.gap).toEqual(['captured', 'observed']);
    expect(result.pause).toBe(['demo', 'legacy-mempool'].includes(mode) ? null : 'read_failed');
    expect(result.points).toEqual(result.originals);
    expect(result.broadcast).toBeNull();
  });
}

for (const mode of ['available', 'prior-evidence', 'unknown', 'present', 'confirmed', 'spent', 'spent-after-approval', 'tip-moved-before-approval', 'tip-moved-after-approval', 'broadcast',
  'broadcasted-accepted', 'broadcasted-confirmed', 'broadcasted-mismatch', 'broadcasted-unknown', 'broadcasted-decline', 'broadcasted-lost-after-approval',
  'broadcasted-output-unavailable', 'broadcasted-confirmed-output-changed']) {
  test(`${mode.startsWith('broadcasted-') ? 'broadcasted Signet watch resume binds the original funding' : 'preflighted Signet watch resume requires unchanged and available original funding'} (${mode})`, async ({page}) => {
    await installWalletSettlement(page, {undisclosed: true});
    const shouldDeliver = ['broadcasted-accepted', 'broadcasted-confirmed'].includes(mode);
    const relay = shouldDeliver ? await publicationRelay({mailbox: true}) : undefined;
    const result = await page.evaluate(async ({mode, relayUrl}) => {
      const {wallet, wallets, trade, watch, readers, states, unlock, journal} = window.settlementHarness;
      const {canonicalJson} = await import('/dist/canonical.js');
      const {PUBLIC_SIGNET_ELECTRUM} = await import('/dist/signet-electrum.js');
      const broadcasted = mode.startsWith('broadcasted-');
      const leg = watch.ownership.first;
      const chain = leg.chain;
      const reader = readers[chain];
      const original = (await wallet.listSignedFunding())[0];
      const identity = await wallet.getPublic();
      const {tip_hash, height: tip_height} = await reader.getVerifiedSnapshot();
      const endpoint = broadcasted ? PUBLIC_SIGNET_ELECTRUM[chain] : 'https://historical.example/query';
      const encoder = new TextEncoder();
      const domain = 'Purity/SignetWallet/v1';
      const format = 'purity-signet-wallet-frozen-funding-v1';
      const bytes = s => Uint8Array.from(s.match(/../g), pair => parseInt(pair, 16));
      const hex = value => Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join('');
      const suffix = wallet.id + '/' + hex(await crypto.subtle.digest('SHA-256', encoder.encode(canonicalJson([trade]))));
      const base = await crypto.subtle.importKey('raw', unlock, 'HKDF', false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: bytes(wallet.id), info: encoder.encode(domain + '/' + format)},
        base, {name: 'AES-GCM', length: 256}, false, ['encrypt']);
      const now = BigInt(Math.floor(Date.now() / 1000));
      const attemptId = 'a7'.repeat(32);
      const flags = {funds_authorized: false, broadcast_authorized: false};
      const tx = {txid: original.template.txid, wtxid: original.wtxid, fee_sat: original.template.fee_sat, vsize: original.vsize};
      const attempt = {...tx, chain, endpoint, tip_hash, tip_height, trade_id: trade, attempt_id: attemptId, blocks: '1',
        approved_at_utc: String(now - 2n), attempted_at_utc: String(now - 2n), approval_deadline_utc: String(now - 1n)};
      const records = broadcasted ? [] : [['funding-preflight/' + suffix + '/' + attemptId, attempt]];
      if (broadcasted) {
        const {blocks: _, ...originalAttempt} = attempt;
        records.push(['funding-broadcast/' + suffix + '/' + attemptId, {...originalAttempt, preflight_attempt_id: null}]);
        if (mode !== 'broadcasted-unknown') records.push(['funding-broadcast-result/' + suffix + '/' + attemptId, {
          status: 'accepted', observed_at_utc: String(now - 2n), outcome: {...tx, ...flags, endpoint, tip_hash, tip_height,
            source: 'signet_electrum_funding_submission', state: 'accepted'},
        }]);
      } else if (mode !== 'unknown') records.push(['funding-preflight-result/' + suffix + '/' + attemptId, {
        status: 'allowed', observed_at_utc: String(now - 2n), hint: {...tx, ...flags, source: 'signet_core_policy_hint',
          endpoint, tip_hash, tip_height, requested_blocks: '1', estimate: null, mempool_acceptance: 'allowed'},
      }]);
      if (mode === 'broadcast') records.push(['funding-broadcast/' + suffix + '/' + 'a8'.repeat(32),
        {...attempt, attempt_id: 'a8'.repeat(32), preflight_attempt_id: attemptId}]);
      const sealed = await Promise.all(records.map(async ([slot, value]) => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const aad = encoder.encode(JSON.stringify([domain, format, wallet.id, identity.bitcoin.activation_block_hash, identity.purity.activation_block_hash, slot]));
        return [slot, {iv: hex(iv), ciphertext: await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: aad}, key, encoder.encode(JSON.stringify(value)))}];
      }));
      const db = await new Promise((resolve, reject) => { const q = indexedDB.open('purity-signet-wallet-v1'); q.onsuccess = () => resolve(q.result); q.onerror = () => reject(q.error); });
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction('funding', 'readwrite');
          for (const [slot, row] of sealed) tx.objectStore('funding').add(row, slot);
          tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
        });
      } finally { db.close(); }
      states.bitcoin.onBlock = () => { throw Error('chain source unavailable'); };
      const failed = (await wallet.observeSwapWatch(trade, readers)).second.pause;
      states.bitcoin.onBlock = null;
      if (['broadcasted-confirmed', 'broadcasted-confirmed-output-changed'].includes(mode)) states[chain].confirmFunding = true;
      const blockedNotice = broadcasted && await wallet.stageSwapFundingNotice(trade, '120').catch(error => error.message);
      let spent = mode === 'spent', approval = null;
      const queried = [];
      let seenWtxid = mode === 'broadcasted-mismatch' ? 'ab'.repeat(32) : tx.wtxid;
      reader.getFundingMempoolHint = async (tip, url, txid) => ({...flags, source: 'signet_public_funding_mempool_hint',
        endpoint: url, txid, wtxid: seenWtxid, tip_hash: tip.tip_hash, tip_height: tip.height, mempool_sequence: null});
      let outputUnavailable = mode === 'broadcasted-output-unavailable';
      reader.getIndexedTransactionPosition = async (tip, script, txid, _signal, vout) => {
        reader.assertCurrentSnapshot(tip);
        if (script !== leg.script_pubkey || txid !== tx.txid) throw Error('unexpected Electrum transaction position query');
        if (broadcasted) {
          if (vout !== '0') throw Error('unexpected funding output index');
          const funding = states[chain].fundingTransaction;
          return states[chain].confirmFunding
            ? {height: String(funding.height), block_hash: funding.block_hash, mempool: false, available: !outputUnavailable}
            : {height: null, block_hash: null, mempool: true, available: !outputUnavailable};
        }
        return {height: mode === 'confirmed' ? tip.height : null, block_hash: mode === 'confirmed' ? tip.tip_hash : null,
          mempool: mode === 'present', available: false};
      };
      reader.getOutpointStatusHints = async (tip, txid, vout) => {
        queried.push([txid, vout]);
        const utxo = {amount_sat: String(BigInt(leg.amount_sat) + 101000n), script_pubkey: identity[chain].script_pubkey, confirmations: '2', coinbase: false};
        return tip.sources.map(endpoint => ({...flags, source: 'signet_public_outpoint_hint', endpoint, txid, vout,
          tip_hash: tip.tip_hash, tip_height: tip.height, mempool_sequence: null, chain_utxo: spent ? null : utxo,
          mempool_utxo: spent ? null : utxo, spending_txid: null}));
      };
      const originals = async () => (await journal()).filter(([slot]) => /^(funding-|signed\/)/.test(slot));
      const before = await originals();
      const ordinary = await wallet.resumeUnfundedSwapWatch(trade, readers, () => { throw Error('wrong approval'); }).catch(error => error.message);
      if (mode === 'prior-evidence') {
        const now = Date.now.bind(Date);
        Date.now = () => now() + 1_000;
      }
      const snapshotReads = {bitcoin: 0, purity: 0};
      const verifiedSnapshots = {};
      for (const [name, source] of Object.entries(readers)) {
        const read = source.getWatchSnapshot.bind(source);
        source.getWatchSnapshot = (...args) => { snapshotReads[name]++; return read(...args); };
        verifiedSnapshots[name] = source.getVerifiedSnapshot;
        source.getVerifiedSnapshot = () => { throw Error('unexpected historical Signet snapshot'); };
      }
      if (mode === 'tip-moved-before-approval') {
        const recheck = readers.bitcoin.recheckVerifiedTip.bind(readers.bitcoin);
        let checks = 0;
        readers.bitcoin.recheckVerifiedTip = (...args) => {
          if (++checks === 2) states.bitcoin.stale = true;
          return recheck(...args);
        };
      }
      let error;
      const resume = broadcasted ? wallet.resumeBroadcastedSwapWatch : wallet.resumePreflightedSwapWatch;
      const resumed = await resume.call(wallet, trade, readers, request => {
        approval = request;
        spent = mode === 'spent-after-approval';
        if (mode === 'broadcasted-lost-after-approval') seenWtxid = null;
        if (mode === 'broadcasted-confirmed-output-changed') outputUnavailable = true;
        if (mode === 'tip-moved-after-approval') states.bitcoin.stale = true;
        return mode !== 'broadcasted-decline';
      }).catch(cause => {error = cause.message; return null;});
      const pause = (await wallet.getSwapWatchObservations(trade)).second.pause;
      const evidence = (await wallet.getSwapWatchEvidence(trade)).second;
      const unchanged = JSON.stringify(await originals()) === JSON.stringify(before);
      let delivery, noticeTxid, receivedTxid;
      if (broadcasted && resumed) {
        for (const [name, source] of Object.entries(readers)) source.getVerifiedSnapshot = verifiedSnapshots[name];
        const notice = await wallet.stageSwapFundingNotice(trade, '120');
        noticeTxid = JSON.parse(notice.inner_event_json).payload.txid;
        delivery = (await wallet.publishSwapFundingNotice(trade, readers, relayUrl)).status;
        await wallets.taker.receiveSwapPeerFundingNotice(trade, relayUrl);
        receivedTxid = (await wallets.taker.getSwapPeerFundingNotice(trade))?.txid;
      }
      wallet.close();
      return {ordinary, error, failed, pause, resumed, approval, queried, unchanged, snapshotReads, delivery, noticeTxid, receivedTxid, blockedNotice,
        phase: evidence.records.at(-1).phase, endpoint, attemptId, tx};
    }, {mode, relayUrl: relay?.url}).finally(() => relay?.close());
    expect(result.ordinary).toContain('requires undisclosed funding');
    expect(result).toMatchObject({unchanged: true, failed: {reason: 'read_failed'}});
    if (shouldDeliver) {
      expect(result.blockedNotice).toContain('requires healthy dual-chain observations');
      expect(result.resumed).toMatchObject({watch_resumed: true, funds_authorized: false, broadcast_authorized: false});
      expect(result.approval).toMatchObject({operation: 'RESUME_BROADCASTED_SIGNET_WATCH', endpoint: result.endpoint,
        broadcast_attempt_id: result.attemptId, funding_txid: result.tx.txid, funding_wtxid: result.tx.wtxid});
      expect(result).toMatchObject({pause: null, phase: 'resumed', delivery: 'accepted', noticeTxid: result.tx.txid,
        receivedTxid: result.tx.txid, queried: []});
      expect(relay.events).toHaveLength(1);
    } else if (mode.startsWith('broadcasted-')) {
      if (mode !== 'broadcasted-decline') expect(result.error).toBeTruthy();
      expect(Boolean(result.approval)).toBe(['broadcasted-lost-after-approval', 'broadcasted-decline', 'broadcasted-confirmed-output-changed'].includes(mode));
      expect(result).toMatchObject({resumed: null, pause: result.failed, phase: 'observed'});
    } else if (mode === 'available' || mode === 'prior-evidence') {
      expect(result.resumed).toMatchObject({watch_resumed: true, funds_authorized: false, broadcast_authorized: false});
      expect(result.approval).toMatchObject({operation: 'RESUME_PREFLIGHTED_SIGNET_WATCH', endpoint: result.endpoint,
        preflight_attempt_ids: [result.attemptId], funding_txid: result.tx.txid, funding_wtxid: result.tx.wtxid});
      expect(result.queried).toEqual(Array.from({length: 2}, () => ['42'.repeat(32), '1']));
      expect(result.snapshotReads).toEqual({bitcoin: 1, purity: 1});
      expect(result.pause).toBeNull();
      expect(result.phase).toBe('resumed');
    } else {
      expect(result.error).toBeTruthy();
      expect(Boolean(result.approval)).toBe(['spent-after-approval', 'tip-moved-after-approval'].includes(mode));
      expect(result.resumed).toBeNull();
      expect(result.pause).toEqual(result.failed);
      expect(result.phase).toBe('observed');
    }
  });
}

for (const mode of ['approve', 'decline', 'tip-moved', 'peer-funding', 'still-failed']) {
  test(`undisclosed Signet watch resume ${mode} preserves the authenticated funding original and fault`, async ({page, browser}) => {
    await installWalletSettlement(page, {undisclosed: mode !== 'peer-funding'});
    const result = await page.evaluate(async mode => {
      const {wallet, trade, readers, states, W, unlock, provider, journal} = window.settlementHarness;
      const leg = 'second';
      const chain = 'bitcoin';
      const original = (await wallet.listSignedFunding())[0];
      states[chain].onBlock = () => { throw Error('chain source unavailable'); };
      const failed = await wallet.observeSwapWatch(trade, readers);
      states[chain].onBlock = null;
      if (mode === 'still-failed') {
        const reader = readers[chain], capture = reader.captureScriptEvidence.bind(reader);
        reader.captureScriptEvidence = (tip, script, anchor, stop) => capture(tip, script, anchor, stop, () => {
          throw Error('Signet negotiation exceeds the portable recovery limit');
        });
      }
      const prior = (await wallet.getSwapWatchEvidence(trade))[leg];
      const signedRows = async () => (await journal()).filter(([slot]) => slot.startsWith(`signed/${wallet.id}/`));
      const before = await signedRows();
      let prompts = 0, approval, error;
      if (typeof wallet.resumeUnfundedSwapWatch !== 'function') throw Error('missing undisclosed watch resume');
      const resumed = await wallet.resumeUnfundedSwapWatch(trade, readers, request => {
        prompts++;
        approval = request;
        if (mode === 'tip-moved') states[chain].stale = true;
        return mode !== 'decline';
      }).catch(cause => { error = String(cause); return null; });
      const unchanged = JSON.stringify(before) === JSON.stringify(await signedRows());
      const observed = (await wallet.getSwapWatchObservations(trade))[leg];
      const evidence = (await wallet.getSwapWatchEvidence(trade))[leg];
      const preserved = prior.records.every((row, index) => row.record_id === evidence.records[index].record_id);
      const backup = resumed && await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
      const id = wallet.id;
      wallet.close();
      const reopened = await W.open(id, unlock, provider);
      try {
        const cold = (await reopened.getSwapWatchObservations(trade))[leg];
        return {original, failed: failed[leg].pause, prompts, approval, error, resumed, cold, trade, backup,
          pause: observed.pause, preserved, unchanged, phases: evidence.records.map(row => row.phase),
          evidence, matches: evidence.current_state_matches};
      } finally { reopened.close(); }
    }, mode);
    expect(result.failed.reason).toBe('read_failed');
    expect(result).toMatchObject({unchanged: true, preserved: true, matches: true});
    expect(result.cold.pause).toEqual(result.pause);
    expect(result.prompts).toBe(['peer-funding', 'still-failed'].includes(mode) ? 0 : 1);
    expect(result.phases).toContain('fault');
    if (mode === 'approve') {
      expect(result.pause).toBeNull();
      expect(result.phases.at(-1)).toBe('resumed');
      expect(result.approval).toMatchObject({funding_txid: result.original.template.txid, funding_wtxid: result.original.wtxid});
      expect(result.resumed).toMatchObject({watch_resumed: true, funds_authorized: false, broadcast_authorized: false});
      const context = await browser.newContext();
      try {
        const target = await context.newPage();
        await loadTradingPage(target);
        await target.clock.setFixedTime(new Date(Number(evidenceNow) * 1000));
        const restored = await target.evaluate(async ({trade, backup}) => {
          const [{BrowserSignetWallet}, verifier] = await Promise.all([
            import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js'),
          ]);
          await verifier.default();
          const wallet = await BrowserSignetWallet.restoreRecoveryBackup(
            backup, new Uint8Array(32).fill(53), new Uint8Array(32).fill(63), verifier,
          );
          try {
            return {
              readOnly: wallet.recoveryOnly,
              evidence: (await wallet.getSwapWatchEvidence(trade)).second,
              funding: (await wallet.listSignedFunding())[0],
            };
          } finally { wallet.close(); }
        }, {trade: result.trade, backup: result.backup});
        expect(restored).toEqual({readOnly: true, evidence: result.evidence, funding: result.original});
      } finally { await context.close(); }
    } else {
      expect(result.pause).toEqual(result.failed);
      expect(result.resumed).toBeNull();
      expect(result.phases).not.toContain('resumed');
      if (mode !== 'decline') expect(result.error).toBeTruthy();
      if (mode === 'still-failed') expect(result.error).toBe('Error: Signet watch resume read failure (bitcoin: recovery capacity)');
    }
  });
}
