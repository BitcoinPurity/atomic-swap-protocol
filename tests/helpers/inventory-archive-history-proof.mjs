import assert from 'node:assert/strict';
import {verifyWholeArchiveHistory} from './funded-archive-history-proof.mjs';
export function verifyInventoryArchiveHistory(proof){
 verifyWholeArchiveHistory(proof);
 const {expected}=proof,inventory=expected.inventory,slot='inventory-resolution/'+expected.wallet_id+'/'+inventory.parent_session_id+'/'+inventory.trade_id;
 for(const {report}of [proof.warm,proof.cold]){
  const selected=report.sessions.find(s=>s.session_id===expected.target_session_id),terminal=selected.terminal_history,resolution=terminal.inventory_resolution;
  assert.deepEqual(terminal.inventory_signatures.map(s=>s.status).sort(),[...inventory.signature_statuses].sort());
  assert(terminal.inventory_signatures.every(s=>s.unresolved===(s.status!=='signed')));
  assert.deepEqual(terminal.inventory_attempts.map(a=>a.status).sort(),[...inventory.attempt_statuses].sort());assert.equal(terminal.inventory_retries.length,inventory.retry_count);
  for(const retry of terminal.inventory_retries)assert(terminal.inventory_attempts.some(a=>a.context===retry.previous_context)||resolution.context===retry.previous_context);
  if(terminal.inventory_attempts.length){const leaves=terminal.inventory_attempts.filter(a=>!terminal.inventory_attempts.some(next=>next.previous_context===a.context));assert.equal(leaves.length,1);assert.equal(leaves[0].context,resolution.context);}
  assert.equal(resolution.slot,slot);assert.equal(resolution.status,inventory.resolution_status);assert.equal(resolution.unresolved,inventory.resolution_status!=='completed');
  assert(terminal.inventory_signatures.some(s=>s.context===resolution.context&&s.nonce===resolution.nonce&&s.status==='signed'));
  assert.equal(terminal.unresolved_count,inventory.unresolved_count);assert.equal(selected.terminal_pending,inventory.unresolved_count);
  const rows=report.session_rows.filter(r=>r.kind==='inventory-resolution'&&r.key===slot);assert.equal(rows.length,1);assert.equal(rows[0].session_id,inventory.parent_session_id);
  const order=report.orders.find(o=>o.parent_session_id===inventory.parent_session_id);assert(order);assert.equal(order.inventory_pending,inventory.resolution_status==='prepared');assert.equal(order.reserved_amount,inventory.reserved_amount);assert.equal(order.remaining_amount,inventory.remaining_amount);
 }
}
