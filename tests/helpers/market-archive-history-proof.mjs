import assert from 'node:assert/strict';
import {verifyArchiveEnvelopeHistory} from './funded-archive-history-proof.mjs';
export function verifyMarketArchiveHistory(proof){
 verifyArchiveEnvelopeHistory(proof);
 for(const {report}of [proof.warm,proof.cold]){
  const selected=report.sessions.find(s=>s.session_id===proof.expected.target_session_id);
  assert.equal(selected.origin_status,null);assert.equal(selected.sdk_namespace,null);assert.equal(selected.sdk_status,'not-applicable');
  const byKey=(a,b)=>a.key<b.key?-1:a.key>b.key?1:0;
  assert.deepEqual([...selected.market_history].sort(byKey),[...proof.expected.market_records].sort(byKey));
  assert.equal(selected.market_pending,selected.market_history.filter(r=>r.unresolved).length);
 }
}
