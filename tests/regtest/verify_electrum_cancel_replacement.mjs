import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyCancel,verifyElectrumCancelChain} from './verify_emergency_funding_cancel.mjs';
import {verifyRefund} from './verify_emergency_refund.mjs';

const sha = value => createHash('sha256').update(value).digest();
const digest = (tag, value) => {
  const hash = sha(tag);
  return sha(Buffer.concat([hash, hash, Buffer.from(canonicalize(value))])).toString('hex');
};
const wtxid = record => sha(sha(Buffer.from(record.raw_hex,'hex'))).reverse().toString('hex');
const assertConfirmation = (position,record) => {
  assert(Number.isSafeInteger(position.height) && position.height>0);
  assert.match(position.block_hash,/^[a-f0-9]{64}$/);
  assert.equal(position.txid,record.txid);
  assert.equal(position.wtxid,wtxid(record));
};

const reports = [];
assert(process.argv.length>2);
for (const path of process.argv.slice(2)) {
  const report = JSON.parse(readFileSync(path));
  assert.equal(report.source,'electrum');
  assert.equal(report.peer_electrum_requests_after_isolation,0);
  const {order,take,accept,leg} = report;
  const terms = accept.payload.settlement;
  const state = report.user_cli ? report.saved : report.records;
  assert(state.recovery_only && state.pending===0);
  for (const event of [order,take,accept,state.abort]) {
    const {event_id,signature,...body} = event;
    assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
    assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
  }
  assert.equal(take.payload.order_id,order.event_id);
  assert.equal(accept.payload.take_id,take.event_id);
  assert.equal(accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
  const records = [state.candidate,...state.replacements];
  assert.deepEqual(records.map(record=>record.fee_sat),['6000','9000','11000','13000']);
  assert.deepEqual(report.staged_rows.map(row=>row.record),records.slice(1));
  assert.equal(records[0].min_fee_increment_sat,'2000');
  assert.equal(state.replacement_approvals.length,3);
  const wrongFunding = structuredClone(state.frozen);
  wrongFunding.prevouts[0].amount_sat = String(BigInt(wrongFunding.prevouts[0].amount_sat)+1n);
  for (const [index,record] of records.entries()) {
    const unsigned = verifyCancel(record,state.frozen);
    assert.throws(()=>verifyCancel(record,wrongFunding),/BIP143/);
    const previous = records[index-1];
    const approval = previous ? state.replacement_approvals[index-1] : state.approval;
    if (previous) {
      assert.equal(approval.txid,record.txid);
      assert.equal(record.previous_txid,previous.txid);
      assert.deepEqual(approval.body.replacement,{previous_txid:previous.txid,previous_fee_sat:previous.fee_sat,
        previous_min_fee_increment_sat:previous.min_fee_increment_sat});
      const increase = BigInt(record.fee_sat)-BigInt(previous.fee_sat);
      assert(increase>=BigInt(previous.min_fee_increment_sat));
      assert(increase>=BigInt(record.min_fee_increment_sat));
    }
    if (approval) {
      const {body,context} = approval;
      const kind = previous ? 'regtest-emergency-funding-cancel-replacement-v1' : 'regtest-emergency-funding-cancel-v1';
      assert.equal(body.kind,kind);
      assert.equal(context,digest(previous?'Purity/LocalEmergencyFundingCancelReplacement/v1':
        'Purity/LocalEmergencyFundingCancel/v1',body));
      assert.equal(body.unsigned_tx,unsigned);
      assert.equal(body.funding_txid,state.frozen.txid);
      assert.equal(body.cancel_request.abort_event_id,state.abort.event_id);
      assert.equal(body.leg,leg);
      assert.equal(body.agreement_id,accept.payload.agreement_id);
      assert.equal(body.other_chain_checked,false);
      assert.equal(body.new_trades_allowed,false);
      verifyElectrumCancelChain(body.chain,state.frozen);
    } else {
      assert.equal(index,0);
      assert.equal(report.initial.ordinary_import,true);
    }
  }
  const latest = records.at(-1);
  if (report.user_cli) {
    const contexts = new Set();
    for (const result of [...report.dispatch_rejections,report.sent]) {
      const {review,context} = result.review;
      assert.equal(review.operation,'emergency_funding_cancel_replacement_dispatch');
      assert.match(review.approval_nonce,/^[a-f0-9]{64}$/);
      assert.equal(context,digest('Purity/LocalEmergencyFundingCancelReplacementDispatch/v1',review));
      assert(!contexts.has(context));
      contexts.add(context);
      assert.equal(review.candidate.txid,latest.txid);
      assert.equal(review.candidate.wtxid,wtxid(latest));
      assert(!JSON.stringify(review).includes(latest.raw_hex));
    }
    assert.equal(report.imports.length,2);
    for (const entry of report.imports) {
      assert(entry.encrypted_package && entry.imported.recovery_only && entry.imported.pending_count===0);
      assert.equal(entry.imported.emergency_funding_cancel_replacement_count,3);
    }
    assert.deepEqual(report.sent.result.dispatch.outcome,{state:'accepted',txid:latest.txid});
    assert.equal(report.older_observation.dispatch.status.status.txid,records[0].txid);
    assert.equal(report.unknown_observation.result.dispatch.status.status.state,'unknown_spend');
    assert.equal(report.confirmed.dispatch.status.status.state,'cancel_confirmed');
    assert.deepEqual(report.final,state);
  } else {
    assert.deepEqual(report.dispatched.result.outcome,{state:'accepted',txid:latest.txid});
    assert.equal(report.older_observation.result.status.status.txid,records[0].txid);
    assert.equal(report.unknown_observation.result.status.status.state,'unknown_spend');
    assert.equal(report.confirmed.result.status.status.state,'cancel_confirmed');
    assert.equal(report.mutations.length,Object.keys(state.replacement_approvals.at(-1).body).length+1);
    assert(report.mutations.every(result=>result.rejected && result.state_preserved));
    assert(report.staged_rows.every(row=>row.imported.recovery_only && row.imported.pending===0));
  }
  assert.equal((report.user_cli?report.absent:report.absent.result).status.submission,'accepted');
  assertConfirmation(report.cancel_confirmation,latest);
  assertConfirmation(report.late_funding_confirmation,state.frozen);
  assert.notEqual(report.cancel_confirmation.block_hash,report.late_funding_confirmation.block_hash);
  assertConfirmation(report.refund_confirmation,report.refund_record);
  assert.equal(report.refund_record.body.outpoint.split(':')[0],state.frozen.txid);
  verifyRefund(report.refund_record,terms[leg],terms.secret_hash);
  assert.equal(report.refund_confirmed.result.status.state,'confirmed_spend');
  assert.equal(report.refund_confirmed.result.status.refund,true);
  reports.push({path,leg,reverse:report.reverse,cli:report.user_cli,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:4*reports.length,cancellation_signatures:4*reports.length,
  refund_signatures:reports.length,tampered_amount_rejections:4*reports.length}));
