import {test, expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {installFundingNoticeIntent} from '../helpers/signet-funding-notice-intent.mjs';
import {installRecoveredFundingNoticePrivate} from '../helpers/signet-funding-notice-private.mjs';

test.setTimeout(90000);

for (const recovered of [false, true]) {
  test(`FUNDING_NOTICE ${recovered ? 'recovered' : 'ordinary'} history rejects orphan records through cold open and backup`, async ({page, browser}) => {
    await (recovered ? installRecoveredFundingNoticePrivate : installFundingNoticeIntent)(page);
    const live = await page.evaluate(async recovered => {
      const h = window.fundingHarness;
      const relay = 'ws://127.0.0.1:18877/ws';
      const publish = () => h.wallet.publishSwapFundingNotice(h.trade, h.readers, relay);
      const read = () => h.wallet.getSwapFundingNoticeDeliveries(h.trade);
      const rejects = operation => operation().then(() => false, () => true);
      const getRow = async slot => h.intentAccess.decode(...(await h.intentAccess.rows()).find(([key]) => key === slot));
      try {
        if (recovered) await h.preparePrivate(); else await h.stageNotice();
        const sent = await publish();
        const before = await read();
        const suffix = h.noticeSlot.slice('local-funding-notice/'.length);
        const attemptSlot = `funding-notice-send/${suffix}/${sent.request_id}`;
        const outcomeSlot = `funding-notice-delivery/${suffix}/${sent.request_id}`;
        const attempt = await getRow(attemptSlot);
        const outcome = await getRow(outcomeSlot);
        await h.intentAccess.write(outcomeSlot, undefined);
        const unknown = await read();
        await h.intentAccess.write(outcomeSlot, outcome);
        await h.intentAccess.write(attemptSlot, undefined);
        const orphanResult = await rejects(read);
        const sendWithOrphanResult = await rejects(publish);
        const broken = await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
        const outcomeSlots = (await h.intentAccess.rows()).filter(([key]) => key.startsWith(`funding-notice-delivery/${suffix}/`));
        await h.intentAccess.write(attemptSlot, attempt);
        const sourceSlot = recovered ? h.privateSlot : h.noticeSlot;
        const original = await getRow(sourceSlot);
        await h.intentAccess.write(sourceSlot, undefined);
        const orphanAttempt = await rejects(read);
        const restage = recovered ? null : await rejects(() => h.stageNotice());
        await h.intentAccess.write(sourceSlot, original);
        const readySlot = `ready/${suffix}`;
        const ready = await getRow(readySlot);
        await h.intentAccess.write(readySlot, undefined);
        const orphanReady = await rejects(read);
        await h.intentAccess.write(readySlot, ready);
        await (recovered ? h.coldPrivate : h.coldNotice)();
        const cold = await read();
        const duplicate = await publish();
        const valid = await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
        return {sent, before, unknown, cold, duplicate, broken, valid, trade: h.trade, now: h.noticeNow(), outcomeCount: outcomeSlots.length,
          orphanResult, sendWithOrphanResult, orphanAttempt, restage, orphanReady, noticeSigns: h.noticeSigns, preflight: h.calls.preflight, broadcasts: h.calls.broadcast};
      } finally { (recovered ? h.cleanupPrivate : h.cleanupNotice)(); }
    }, recovered);
    expect(live.sent.status).toBe('accepted');
    expect(live.before).toHaveLength(1);
    expect(live.before[0]).toMatchObject({status:'accepted', event_id:live.sent.event_id, request_id:live.sent.request_id});
    expect(live.unknown).toEqual([{...live.before[0], status:'unknown', code:'TransportUnknown', observed_at_utc:live.before[0].started_at_utc}]);
    expect(live).toMatchObject({cold:live.before, duplicate:{status:'already_acknowledged'}, outcomeCount:1,
      orphanResult:true, sendWithOrphanResult:true, orphanAttempt:true, restage:recovered ? null : true,
      orphanReady:true, noticeSigns:1, preflight:0, broadcasts:0});
    for (const broken of [false, true]) {
      const context = await browser.newContext();
      try {
        const restored = await context.newPage();
        await loadTradingPage(restored);
        const outcome = await restored.evaluate(async ({packet, trade, now}) => {
          const [{BrowserSignetWallet:Wallet}, wasm] = await Promise.all([import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js')]);
          await wasm.default();
          Date.now = () => now * 1000;
          const wallet = await Wallet.restoreRecoveryBackup(packet, new Uint8Array(32).fill(53), new Uint8Array(32).fill(54), wasm);
          try {
            const history = await wallet.getSwapFundingNoticeDeliveries(trade).then(value => ({value}), () => ({rejected:true}));
            return {readonly:wallet.recoveryOnly, history};
          } finally { wallet.close(); }
        }, {packet:broken ? live.broken : live.valid, trade:live.trade, now:live.now});
        expect(outcome).toEqual({readonly:true, history:broken ? {rejected:true} : {value:live.before}});
      } finally { await context.close(); }
    }
  });
}
