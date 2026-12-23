import assert from 'node:assert/strict';
import {setup} from './browser-first-redeem-runtime.mjs';
import {fundingReviewFixture} from './funding-review.mjs';

export async function firstRevealRestoreSource(side='SELL', party='maker', mode='accepted', legacyMarket=false) {
  const fixture = legacyMarket ? fundingReviewFixture(side, party, 1, 1790000000, true) : undefined;
  const x = setup(side, party, 1790000000, fixture), stop = new AbortController();
  let rounds = 0;
  await x.w.run(async () => {
    if (++rounds === 1) {await x.stage(); return;}
    await x.queue();
    if (mode === 'pending') {
      x.e.fail(snapshot => Boolean(snapshot.runtime.first_redeem_deliveries?.length));
      await assert.rejects(x.dispatch());
    } else if (mode !== 'queued') {
      x.mode(mode);
      await x.dispatch();
    }
    stop.abort();
  }, stop.signal);
  x.e.fail(() => false);
  x.e.calls.length = 0;
  return x;
}
