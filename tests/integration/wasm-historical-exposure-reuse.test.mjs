import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {historicalExposureSource} from '../helpers/historical-exposure-source.mjs';

const wasm = createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const vectors = JSON.parse(readFileSync('test-vectors/historical-exposures.json'));
const check = h => wasm.validate_browser_first_reveal_history(JSON.stringify(h.snapshot), h.revision, h.epoch);
const redeem = h => {
  const e=h.snapshot.private_material.first_reveal_exposure;
  return wasm.validate_browser_first_redeem(e.context_json,e.record.frozen_request_json,h.snapshot.private_material.local_author_pubkey,e.record.frozen_at_utc,JSON.stringify(e.record),JSON.stringify(h.snapshot.private_material.queued_first_redeem.record));
};

test('Native marker and queue histories preserve all original results with equal and distinct preparation clocks', async () => {
  for (const c of vectors.cases) {
    const [side,party,clock]=c.id.split('/'),h=await historicalExposureSource(side,party,clock==='later-marker');
    assert.equal(JSON.stringify(h.marker.snapshot),c.marker_snapshot_json);
    assert.equal(check(h.marker),c.marker_summary_json);
    assert.equal(check(h.queued),c.queued_summary_json);
    const raw=redeem(h.queued);
    assert.equal(createHash('sha256').update(raw).digest('hex'),c.redeem_sha256);
    assert.equal(redeem(h.queued),raw);
    const e=h.marker.snapshot.private_material.first_reveal_exposure;
    assert.equal(BigInt(e.record.marked_at_utc)-BigInt(e.preparation.signature.signature_checked_at_utc),clock==='later-marker'?1n:0n);
  }
});

test('Native independent entries reject changed marker, preparation, base context and early assembly after a valid call', async () => {
  const {marker,queued}=await historicalExposureSource('SELL','maker',true);
  check(marker);check(queued);redeem(queued);
  const mutations=[
    s=>s.private_material.first_reveal_exposure.record.marked_at_utc=String(BigInt(s.private_material.first_reveal_exposure.record.marked_at_utc)+1n),
    s=>s.private_material.first_reveal_exposure.record.signature_record.signature_hex='00',
    s=>{const c=JSON.parse(s.private_material.signed_context_json);c.now_utc=String(BigInt(c.now_utc)+1n);s.private_material.signed_context_json=JSON.stringify(c);},
    s=>{const e=s.private_material.first_reveal_exposure,at=String(BigInt(e.record.marked_at_utc)+1n);e.preparation.signature.signature_checked_at_utc=at;e.preparation.checked_at_utc=at;},
    s=>s.private_material.first_reveal_exposure.preparation.signature.risk_request_json='{}',
    s=>s.private_material.queued_first_redeem.record.assembled_at_utc=String(BigInt(s.private_material.first_reveal_exposure.record.marked_at_utc)-1n),
    s=>s.private_material.queued_first_redeem.record.signed_tx_hex='00',
  ];
  for(const mutate of mutations){const bad=structuredClone(queued);mutate(bad.snapshot);assert.throws(()=>check(bad));}
  const early=structuredClone(queued);early.snapshot.private_material.queued_first_redeem.record.assembled_at_utc=String(BigInt(early.snapshot.private_material.first_reveal_exposure.record.marked_at_utc)-1n);assert.throws(()=>redeem(early));
  const bad=structuredClone(queued);bad.snapshot.private_material.first_reveal_exposure.record.signature_record.signature_hex='00';assert.throws(()=>redeem(bad));
  assert.equal(check(marker),vectors.cases.find(c=>c.id==='SELL/maker/later-marker').marker_summary_json);
});

test('public exposure vectors contain no private material or preimage-bearing transaction', () => {
  for(const c of vectors.cases){const s=JSON.parse(c.marker_snapshot_json);assert.equal(Object.hasOwn(s.private_material,'local_secret'),false);assert.equal(Object.hasOwn(s.private_material,'queued_first_redeem'),false);assert.equal(s.outbox.some(a=>a.kind==='BROADCAST_REDEEM'),false);assert.equal(c.marker_snapshot_json.includes('"secret_hex"'),false);assert.equal(c.marker_snapshot_json.includes('07'.repeat(32)),false);}
});


test('initial preparation rejects clocks outside original windows and mismatched signature inputs', () => {
  for (const c of vectors.cases) {
    const h={snapshot:JSON.parse(c.marker_snapshot_json),revision:c.revision,epoch:c.epoch};
    assert.equal(check(h),c.marker_summary_json);
    const e=h.snapshot.private_material.first_reveal_exposure,s=e.preparation.signature;
    const lower=[s.prepared_at_utc,s.risk.utc_lower,e.record.frozen_at_utc].map(BigInt);
    const upper=[s.risk.utc_upper,s.risk.expires_at_utc].map(BigInt);
    const clocks=[...lower.map(n=>String(n-1n)),...upper.map(n=>String(n+1n)),'0'+s.signature_checked_at_utc,Number(s.signature_checked_at_utc),null];
    for(const at of clocks){const bad=structuredClone(h),prep=bad.snapshot.private_material.first_reveal_exposure.preparation;prep.signature.signature_checked_at_utc=at;prep.checked_at_utc=at;assert.throws(()=>check(bad),`${c.id}: clock ${String(at)}`);}
    const changes=[s=>s.template.unsigned_tx_hex='00',s=>s.signature_hex='00',s=>s.risk.utc_upper=String(BigInt(s.risk.utc_upper)+1n),s=>{const context=JSON.parse(s.signed_context_json);context.now_utc=String(BigInt(context.now_utc)+1n);s.signed_context_json=JSON.stringify(context);},s=>s.spend_request_json='{}',s=>s.extra=false];
    for(const mutate of changes){const bad=structuredClone(h);mutate(bad.snapshot.private_material.first_reveal_exposure.preparation.signature);assert.throws(()=>check(bad),c.id);}
    assert.equal(check(h),c.marker_summary_json);
  }
});
