import {test, expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {installFundingNoticeIntent} from '../helpers/signet-funding-notice-intent.mjs';

test.setTimeout(120000);

async function inspectWallets(page, trade) {
  return page.evaluate(async trade => {
    const {canonicalJson} = await import('/dist/canonical.js');
    const result = {};
    for (const [party, wallet] of Object.entries(window.compositeWallets)) {
      const records = {
        watch: await wallet.listSwapWatches(), observations: await wallet.getSwapWatchObservations(trade),
        ready: await wallet.getSwapReady(trade), peerReady: await wallet.getSwapPeerReady(trade),
        readyDeliveries: await wallet.getSwapReadyDeliveries(trade), funding: await wallet.listSignedFunding(),
        notice: await wallet.getSwapFundingNotice(trade), peerNotice: await wallet.getSwapPeerFundingNotice(trade),
        disclosures: await wallet.getSwapFundingDisclosures(trade), broadcasts: await wallet.getSwapFundingBroadcasts(trade),
        noticeDeliveries: await wallet.getSwapFundingNoticeDeliveries(trade), termination: await wallet.getSwapTermination(trade),
        abortDeliveries: await wallet.getSwapControlDeliveries(trade, 'ABORT'), ackDeliveries: await wallet.getSwapControlDeliveries(trade, 'ABORT_ACK'),
        ledger: party === 'maker' ? await wallet.getMakerLedger('a1'.repeat(32)) : null,
      };
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(records)));
      result[party] = {id:wallet.id, digest:Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join(''),
        role:records.watch[0].ownership.role, ownLeg:records.watch[0].ownership.local_leg, localFunding:records.funding.length,
        readyStatus:records.readyDeliveries.map(row => row.status), noticeStatus:records.noticeDeliveries.map(row => row.status),
        localNotice:records.notice.inner_event_id, peerNotice:records.peerNotice.event_id, paused:records.termination.paused,
        localAbort:records.termination.local_abort?.event_id ?? null, localAck:records.termination.local_ack?.event_id ?? null,
        peerControl:records.termination.peer_controls.map(row => [row.message_type,row.event_id]),
        abortDeliveries:records.abortDeliveries.map(row => [row.status,row.inner_event_id,row.event_id]).sort(),
        ackDeliveries:records.ackDeliveries.map(row => [row.status,row.inner_event_id,row.event_id]),
        observedLegs:Object.values(records.observations).filter(leg => leg?.latest).length,
        fundingTxid:records.funding[0]?.template.txid, fundingWtxid:records.funding[0]?.wtxid,
        disclosures:records.disclosures.map(({attempt_id, status, txid, wtxid, endpoint}) => ({attempt_id, status, txid, wtxid, endpoint})),
        broadcasts:records.broadcasts.map(({status, attempt_id, preflight_attempt_id, txid, wtxid, endpoint, outcome}) =>
          ({status, attempt_id, preflight_attempt_id, txid, wtxid, endpoint, outcome:outcome?.state ?? null}))};
    }
    return result;
  }, trade);
}

for (const side of ['BUY', 'SELL']) for (const initiator of ['maker', 'taker']) {
  test(`both Signet wallets recover mixed READY funding and terminal histories ${side}/${initiator}`, async ({page, browser, browserName}, testInfo) => {
    const participant = initiator === 'maker' ? 'taker' : 'maker';
    const source = await installFundingNoticeIntent(page, {side,initiator,party:participant, submitFirstFunding:true});
    const live = await page.evaluate(async () => {
      const h = window.fundingHarness;
      window.compositeWallets = h.wallets;
      const first = h.wallets[h.initiator], second = h.wallet;
      const primary = 'ws://127.0.0.1:18877/ws', secondary = 'ws://127.0.0.1:18878/ws';
      const ready = [];
      for (const [wallet, relay] of [[first,primary], [second,secondary]]) {
        ready.push((await wallet.publishSwapReady(h.trade,h.readers,relay)).status);
      }
      await h.stageNotice();
      const firstNotice = await first.publishSwapFundingNotice(h.trade,h.readers,primary);
      const secondNotice = await second.publishSwapFundingNotice(h.trade,h.readers,secondary);
      await first.receiveSwapPeerFundingNotice(h.trade,secondary);
      const secondFunding = (await second.listSignedFunding())[0];
      const secondEndpoint = 'https://'+secondFunding.template.chain+'.example/query';
      const secondPreflight = await second.preflightSwapFunding(h.trade,h.readers,secondEndpoint,'2',h.policy,() => true);
      if (secondPreflight?.status !== 'allowed') throw Error('missing second funding preflight');
      h.mode.broadcast = 'unknown';
      const secondBroadcast = await second.broadcastSwapFunding(h.trade,h.readers,secondEndpoint,secondPreflight.attempt_id,h.policy,() => true);
      if (secondBroadcast?.status !== 'unknown') throw Error('missing unknown second funding broadcast');
      const abort = await first.stageSwapAbort(h.trade,'USER_ABORT','300',() => true);
      const OriginalSocket = globalThis.WebSocket;
      let lost;
      try {
        globalThis.WebSocket = class extends OriginalSocket {
          send(raw) { super.send(raw); if (JSON.parse(raw)[0]==='EVENT') this.close(); }
        };
        lost = await first.sendSwapAbort(h.trade,[primary],() => true);
      } finally { globalThis.WebSocket = OriginalSocket; }
      await first.sendSwapAbort(h.trade,[primary],() => true);
      await second.receiveSwapPeerControl(h.trade,primary);
      const ack = await second.stageSwapAbortAck(h.trade,abort.event_id,'300',() => true);
      await second.sendSwapAbortAck(h.trade,[secondary],() => true);
      await first.receiveSwapPeerControl(h.trade,secondary);
      const events = [abort.event_json, ack.event_json];
      for (const wallet of [first,second]) {
        events.push((await wallet.getSwapReady(h.trade)).event_json, (await wallet.getSwapFundingNotice(h.trade)).inner_event_json);
      }
      h.setNoticeNow(h.noticeNow()+400);
      const packets = {};
      for (const [party,wallet] of Object.entries(h.wallets)) packets[party] = await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
      return {ready, notice:[firstNotice.status,secondNotice.status], abort:abort.event_id, abortEnvelope:abort.outer_event_id,
        ack:ack.event_id, ackEnvelope:ack.outer_event_id, lost:lost.outcomes[0].status, packets, now:h.noticeNow(),
        expired:events.every(raw => Number(JSON.parse(raw).expires_at) < h.noticeNow()), preflight:h.calls.preflight, broadcasts:h.calls.broadcast};
    });
    expect(live).toMatchObject({ready:['accepted','accepted'], notice:['accepted','accepted'], lost:'unknown', expired:true, preflight:2, broadcasts:2});
    const original = await inspectWallets(page,source.trade);
    await page.evaluate(() => window.fundingHarness.cleanupNotice());
    const first = original[initiator], second = original[participant];
    expect(first).toMatchObject({role:'Initiator', ownLeg:'first', localFunding:1, observedLegs:2, paused:true,
      readyStatus:['accepted'], noticeStatus:['accepted'], localAbort:live.abort, localAck:null,
      peerControl:[['ABORT_ACK',live.ack]], abortDeliveries:[['accepted',live.abort,live.abortEnvelope],['unknown',live.abort,live.abortEnvelope]], ackDeliveries:[]});
    expect(second).toMatchObject({role:'Participant', ownLeg:'second', localFunding:1, observedLegs:2, paused:true,
      readyStatus:['accepted'], noticeStatus:['accepted'], localAbort:null, localAck:live.ack,
      peerControl:[['ABORT',live.abort]], abortDeliveries:[], ackDeliveries:[['accepted',live.ack,live.ackEnvelope]]});
    expect(first.localNotice).toBe(second.peerNotice);
    expect(second.localNotice).toBe(first.peerNotice);

    for (const [record, status] of [[first,'accepted'], [second,'unknown']]) {
      const identity = {txid:record.fundingTxid, wtxid:record.fundingWtxid};
      expect(record.disclosures).toHaveLength(1);
      expect(record.disclosures[0]).toMatchObject({...identity, status:'allowed'});
      expect(record.broadcasts).toEqual([{
        ...identity, status, endpoint:record.disclosures[0].endpoint,
        preflight_attempt_id:record.disclosures[0].attempt_id, attempt_id:expect.stringMatching(/^[0-9a-f]{64}$/),
        outcome:status === 'accepted' ? 'accepted' : null,
      }]);
      expect(record.broadcasts[0].attempt_id).not.toBe(record.disclosures[0].attempt_id);
    }

    let packets = live.packets;
    const restoredGenerations = [];
    const fundingHistoryViews = [];
    for (const generation of [0,1]) {
      const context = await browser.newContext();
      try {
        const target = await context.newPage();
        await loadTradingPage(target);
        if (generation === 1) {
          const panel = target.locator('#signet-wallet-panel > summary');
          const walletStatus = target.getByRole('status',{name:'Signet Wallet Status',exact:true});
          const select = target.getByLabel('Local Signet Wallet',{exact:true});
          const unlock = target.getByLabel('Signet Unlock Key',{exact:true});
          await panel.press('Enter');
          await expect(select.locator('option')).toHaveCount(1);
          for (const party of ['maker','taker']) {
            await target.getByLabel('Signet trade recovery bundle',{exact:true}).setInputFiles({
              name: 'recovery-successor.json', mimeType: 'application/json',
              buffer: Buffer.from(JSON.stringify(packets[party])),
            });
            await unlock.fill('38'.repeat(32));
            await target.getByLabel('Signet Backup Key',{exact:true}).fill('37'.repeat(32));
            await target.getByLabel('I have stored these Signet keys separately',{exact:true}).check();
            await target.getByRole('button',{name:'Restore Signet transaction log',exact:true}).press('Enter');
            await expect(walletStatus).toContainText('Signet transaction log restored');
            await expect(walletStatus).toBeFocused();
            await target.getByRole('button',{name:'Lock Signet Wallet',exact:true}).click();
          }
          await target.reload();
          await panel.press('Enter');
          for (const party of ['maker','taker']) {
            await select.selectOption(packets[party].id);
            await unlock.fill('38'.repeat(32));
            await target.getByRole('button',{name:'Unlock Signet Wallet',exact:true}).press('Enter');
            await expect(walletStatus).toContainText('This recovery copy can read records and check on-chain status');
            await target.getByRole('button',{name:'Read Signet Funding Exchange List',exact:true}).press('Enter');
            await target.locator('#signet-funding-trades').selectOption(source.trade);
            const read = target.getByRole('button',{name:'Read Signet funding history',exact:true});
            await read.press('Enter');
            const status = target.getByRole('status',{name:'Signet Funding Operation Status',exact:true});
            const overview = target.locator('#signet-funding-overview');
            const unknown = party === participant;
            const phrase = unknown ? 'Broadcast was attempted and the result is unknown' : 'Node reported receiving funding.';
            await expect(status).toContainText(phrase);
            await expect(status).toContainText('continue to observe the original funds and refunds');
            await expect(overview).toContainText('Read-only restored copy');
            await expect(overview).toContainText(phrase);
            await expect(overview).not.toContainText(unknown ? 'Node reported receiving funding.' : 'Broadcast was attempted and the result is unknown');
            for (const action of ['prepare','preflight','broadcast','notice-send']) {
              await expect(target.locator('#signet-funding-'+action)).toBeDisabled();
            }
            await expect(read).toBeFocused();
            await expect(status).toHaveAttribute('aria-live','polite');
            expect(await status.ariaSnapshot()).toContain(phrase);
            const summary = target.getByText('Verification of original funding, notification and submission records',{exact:true});
            const history = target.getByRole('region',{name:'Signet Funding Broadcast History',exact:true});
            const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
            for (const width of [320,1280]) {
              await target.setViewportSize({width,height:width === 320 ? 568 : 900});
              await expect(history).toHaveCount(0);
              await read.focus();
              await expect(read).toBeFocused();
              await status.scrollIntoViewIfNeeded();
              await expect(status).toBeInViewport({ratio:1});
              expect(await status.evaluate(element =>
                document.documentElement.scrollWidth <= innerWidth && element.scrollWidth <= element.clientWidth,
              )).toBe(true);
              if (side === 'BUY' && initiator === 'maker') {
                const screenshot = await target.screenshot();
                await testInfo.attach(`funding-status-${party}-${width}`,{body:screenshot,contentType:'image/png'});
              }
              await summary.press('Enter');
              await expect(summary).toBeFocused();
              for (let stop = 0; stop < 5; stop++) await target.keyboard.press(tab);
              await expect(history).toBeFocused();
              expect(await history.ariaSnapshot()).toContain(original[party].broadcasts[0].attempt_id);
              expect(await history.evaluate(element => {
                const style = getComputedStyle(element);
                return element.matches(':focus-visible') && style.outlineStyle !== 'none' &&
                  parseFloat(style.outlineWidth) >= 3 && element.scrollWidth <= element.clientWidth + 1;
              })).toBe(true);
              for (let stop = 0; stop < 5; stop++) await target.keyboard.press('Shift+'+tab);
              await expect(summary).toBeFocused();
              await summary.press('Enter');
              await expect(history).toHaveCount(0);
              fundingHistoryViews.push({party,width,status:original[party].broadcasts[0].status});
            }
            const broadcasts = JSON.parse(await target.locator('#signet-funding-broadcasts').textContent());
            expect(broadcasts).toHaveLength(1);
            expect(broadcasts[0]).toMatchObject({
              attempt_id:original[party].broadcasts[0].attempt_id,
              preflight_attempt_id:original[party].broadcasts[0].preflight_attempt_id,
              status:original[party].broadcasts[0].status,
            });
            await target.getByRole('button',{name:'Lock Signet Wallet',exact:true}).click();
            await expect(overview).toBeEmpty();
          }
        }
        await target.evaluate(async ({packets,now,generation}) => {
          const [{BrowserSignetWallet:Wallet}, wasm] = await Promise.all([import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js')]);
          await wasm.default();
          Date.now = () => now * 1000;
          const backup = new Uint8Array(32).fill(53+generation*2), unlock = new Uint8Array(32).fill(54+generation*2);
          window.compositeWallets = {};
          for (const [party,packet] of Object.entries(packets)) {
            if (generation === 0) {
              const installed = await Wallet.restoreRecoveryBackup(packet,backup,unlock,wasm);
              installed.close();
            }
            window.compositeWallets[party] = await Wallet.open(packet.id,unlock,wasm);
          }
        }, {packets,now:live.now,generation});
        const cold = await inspectWallets(target,source.trade);
        expect(cold).toEqual(original);
        const restored = await target.evaluate(async ({trade,generation}) => {
          const packets = {}, protectedWallets = [];
          for (const [party,wallet] of Object.entries(window.compositeWallets)) {
            const relay = 'ws://127.0.0.1:18877/ws';
            const approve = () => { throw Error('readonly wallet requested transport approval'); };
            const operations = [() => wallet.publishSwapReady(trade,{},relay), () => wallet.publishSwapFundingNotice(trade,{},relay),
              () => wallet.sendSwapAbort(trade,[relay],approve), () => wallet.sendSwapAbortAck(trade,[relay],approve)];
            const disclosure = (await wallet.getSwapFundingDisclosures(trade))[0];
            operations.push(
              () => wallet.preflightSwapFunding(trade,{},disclosure.endpoint,disclosure.blocks,{},approve),
              () => wallet.broadcastSwapFunding(trade,{},disclosure.endpoint,disclosure.attempt_id,{},approve),
            );
            const blocked = await Promise.all(operations.map(run => run().then(() => false, error => /read-only recovery/.test(String(error)))));
            protectedWallets.push(wallet.recoveryOnly && blocked.every(Boolean));
            if (generation === 0) packets[party] = await wallet.exportRecoveryBackup(new Uint8Array(32).fill(55));
            wallet.close();
          }
          return {packets,protectedWallets};
        }, {trade:source.trade,generation});
        expect(restored.protectedWallets).toEqual([true,true]);
        restoredGenerations.push({
          generation, readonlyWallets:restored.protectedWallets.length, rejectedActions:restored.protectedWallets.length*6,
          histories:Object.fromEntries(Object.entries(cold).map(([party,record]) => [party,{
            role:record.role, leg:record.ownLeg, digest:record.digest, preflight:record.disclosures[0].status,
            broadcast:record.broadcasts[0].status, linkedPreflight:record.broadcasts[0].preflight_attempt_id===record.disclosures[0].attempt_id,
          }])),
        });
        packets = restored.packets;
      } finally { await context.close(); }
    }
    await testInfo.attach('signet-composite-funding-recovery', {
      body:JSON.stringify({side, initiator, preflights:live.preflight, broadcasts:live.broadcasts, restoredGenerations,fundingHistoryViews}),
      contentType:'application/json',
    });
  });
}
