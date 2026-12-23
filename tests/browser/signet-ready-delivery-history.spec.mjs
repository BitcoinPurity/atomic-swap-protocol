import {test, expect} from '@playwright/test';
import {installReadyPrivateIntent} from '../helpers/signet-ready-private-intent.mjs';
import {installReadyPrivateContinuation} from '../helpers/signet-ready-private-continuation.mjs';

test.setTimeout(60000);

for (const source of ['original', 'continuation', 'legacy']) {
  test(`READY delivery history requires the exact ${source} envelope and its attempt`, async ({page}) => {
    await (source === 'continuation' ? installReadyPrivateContinuation : installReadyPrivateIntent)(page);
    const result = await page.evaluate(async source => {
      const h = window.fundingHarness;
      const continued = source === 'continuation';
      const relay = 'ws://127.0.0.1:18877/ws';
      const publish = () => h.wallet.publishSwapReady(h.trade, h.readers, relay);
      const read = () => h.wallet.getSwapReadyDeliveries(h.trade);
      const rejects = operation => operation().then(() => false, () => true);
      const getRow = async slot => h.readyAccess.decode(...(await h.readyAccess.rows()).find(([key]) => key === slot));
      try {
        if (continued) await h.continueReady();
        if (source === 'legacy') await h.readyAccess.write(h.privateSlot, await h.preparePrivate());
        const sent = await publish();
        const before = await read();
        const suffix = h.readySlot.slice('ready/'.length);
        const attemptSlot = `ready-send/${suffix}/${sent.request_id}`;
        const attempt = await getRow(attemptSlot);
        const outer = JSON.parse(attempt.outer_event_json);
        await h.readyAccess.write(attemptSlot, {...attempt, outer_event_json: JSON.stringify({...outer, signature: '00'.repeat(64)})});
        const badEnvelope = await rejects(read);
        const falseAck = await rejects(publish);
        await h.readyAccess.write(attemptSlot, undefined);
        const orphanResult = await rejects(read);
        await h.readyAccess.write(attemptSlot, attempt);
        const envelopeSlot = continued ? h.contSlot : h.privateSlot;
        const envelope = await getRow(envelopeSlot);
        await h.readyAccess.write(envelopeSlot, undefined);
        const orphanAttempt = await rejects(read);
        await h.readyAccess.write(envelopeSlot, envelope);
        const ready = await getRow(h.readySlot);
        await h.readyAccess.write(h.readySlot, undefined);
        const orphanReady = await rejects(read);
        await h.readyAccess.write(h.readySlot, ready);
        await (continued ? h.coldContinuation : h.coldPrivate)();
        const after = await read();
        const duplicate = await publish();
        h.setReadyNow(Number(JSON.parse(h.localReady.event_json).expires_at) + 1);
        const expired = await read();
        const expiredSend = await rejects(publish);
        return {sent, before, after, expired, expiredSend, duplicate, badEnvelope, falseAck, orphanResult, orphanAttempt, orphanReady,
          signs: h.readySigns, seals: continued ? h.contSeals : h.privateSeals};
      } finally { (continued ? h.cleanupContinuation : h.cleanupPrivate)(); }
    }, source);
    expect(result.sent.status).toBe('accepted');
    expect(result.before).toHaveLength(1);
    expect(result.before[0]).toMatchObject({status:'accepted', request_id:result.sent.request_id, event_id:result.sent.event_id});
    expect(result).toMatchObject({after:result.before, expired:result.before, expiredSend:true, duplicate:{status:'already_acknowledged'}, badEnvelope:true,
      falseAck:true, orphanResult:true, orphanAttempt:true, orphanReady:true, signs:1, seals:1});
  });
}

test('a missing READY acknowledgement blocks concurrent automatic retries after reopening the wallet', async ({page}) => {
  await installReadyPrivateIntent(page);
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness, relay = 'ws://127.0.0.1:18877/ws';
    const publish = (firstAttemptOnly) => h.wallet.publishSwapReady(h.trade, h.readers, relay, {firstAttemptOnly});
    try {
      const sent = await publish(true);
      const suffix = h.readySlot.slice('ready/'.length);
      await h.readyAccess.write(`ready-delivery/${suffix}/${sent.request_id}`, undefined);
      await h.coldPrivate();
      const retries = await Promise.allSettled([publish(true), publish(true)]);
      const history = await h.wallet.getSwapReadyDeliveries(h.trade);
      const explicit = await publish(false);
      return {sent, errors: retries.map(r => r.reason?.message), history, explicit};
    } finally {h.cleanupPrivate();}
  });
  expect(result.sent.status).toBe('accepted');
  expect(result.errors).toEqual(Array(2).fill('Signet READY delivery already attempted'));
  expect(result.history).toHaveLength(1);
  expect(result.history[0]).toMatchObject({status: 'unknown', request_id: result.sent.request_id});
  expect(result.explicit).toMatchObject({status: 'accepted', event_id: result.sent.event_id});
});
