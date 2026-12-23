import test from 'node:test';
import assert from 'node:assert/strict';
import {wasm} from '../helpers/initiator-reader.mjs';
import {publicRedeemHistory as history} from '../helpers/public-redeem-history.mjs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
const taggedHash=(domain,value)=>{const tag=createHash('sha256').update(domain).digest();return createHash('sha256').update(tag).update(tag).update(canonicalize(value)).digest('hex');};

function native(role){const fn=wasm[`validate_browser_${role.toLowerCase()}_redeem_history`];assert.equal(typeof fn,'function','fixed-role Native history ABI required');return fn;}

async function rehash(h){
 const m=h.s.private_material,c=m[h.prefix+'_redeems'][0],old=c.context;
 c.context=taggedHash(`Purity/Browser${h.s.state.role}RedeemStage/v1`,c.review);
 for(const a of m[h.prefix+'_redeem_attempts']??[]){const previous=a.context;if(a.body.candidate_context===old)a.body.candidate_context=c.context;a.context=taggedHash(`Purity/Browser${h.s.state.role}RedeemDispatch/v1`,a.body);for(const d of m[h.prefix+'_redeem_deliveries']??[])if(d.attempt_context===previous)d.attempt_context=a.context;}
}

test('Native independently verifies both fixed roles across side, party and public source with secret-free results',async()=>{
 for(const role of ['Initiator','Participant']){const check=native(role);for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const kind of ['mempool','confirmed']){
  const h=await history(role,side,party,kind),before=JSON.stringify(h.s),r=JSON.parse(check(before,h.revision,'1'));
  assert.equal(r.format,'purity-browser-native-public-redeem-history-v1');assert.equal(r.role,role);assert.equal(r.trade_id,h.s.trade_id);assert.equal(r.agreement_id,h.s.agreement_id);assert.equal(r.local_author_pubkey,h.s.private_material.local_author_pubkey);
  assert.equal(r.journal_revision,h.revision);assert.equal(r.writer_epoch,'1');assert.equal(r.candidate_count,'1');assert.equal(r.attempt_count,'1');assert.equal(r.delivery_count,'1');
  assert.equal(r.history_digest,await taggedHash('Purity/BrowserPublicRedeemHistory/v1',{role,snapshot:h.s,journal_revision:h.revision,writer_epoch:'1'}));
  for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(r[k],false);
  assert(!JSON.stringify(r).includes('07'.repeat(32)));assert(!JSON.stringify(r).includes('signed_tx_hex'));assert.equal(JSON.stringify(h.s),before);
 }}
});
test('Native rejects rehashed wrong target, quote, revision and signed spend rather than trusting JS summary',async()=>{
 const check=native('Initiator'),h=await history();
 for(const mutate of [c=>c.review.assessment.node_hint.node_version='1',c=>c.review.assessment.fee_hint.mempool_min_sat_per_kvb='1000000',c=>c.review.journal_revision='0',c=>c.record.signature_hex='00',c=>c.record.plan.target.chain_profile='00'.repeat(32)]){
  const bad=structuredClone(h);mutate(bad.s.private_material.initiator_redeems[0]);for(const a of bad.s.private_material.initiator_redeem_attempts)mutate({review:a.body,record:a.body.record});await rehash(bad);assert.throws(()=>check(JSON.stringify(bad.s),bad.revision,'1'));
 }
});
test('Native rejects orphan, replayed and changed delivery histories and strict ambiguous source',async()=>{
 const check=native('Initiator'),h=await history();
 for(const mutate of [s=>delete s.private_material.initiator_redeems,s=>s.private_material.initiator_redeem_attempts.push(s.private_material.initiator_redeem_attempts[0]),s=>s.private_material.initiator_redeem_deliveries[0].result.txid='00'.repeat(32),s=>s.private_material.initiator_redeem_unknown=[],s=>{s.private_material.private_peer_funding_notice.inner_event_json=s.private_material.private_peer_funding_notice.inner_event_json.replace('{','{"protocol_version":"1",');}]){
  const s=structuredClone(h.s);mutate(s);assert.throws(()=>check(JSON.stringify(s),h.revision,'1'));
 }
 const raw=JSON.stringify(h.s).replace('{','{"trade_id":"'+h.s.trade_id+'",');assert.throws(()=>check(raw,h.revision,'1'));
});
test('Native binds original public knowledge, role and durable exposure even in consistently changed controls',async()=>{
 const check=native('Initiator'),h=await history();
 for(const mutate of [s=>{s.state.secret_exposure_possible=false;s.runtime.control.state.secret_exposure_possible=false;},s=>delete s.runtime.public_mempool_preimage_observed,s=>delete s.private_material.observed_mempool_preimage,s=>s.state.role='Participant',s=>s.runtime.peer_ready_json=s.runtime.local_ready_json]){
  const s=structuredClone(h.s);mutate(s);assert.throws(()=>check(JSON.stringify(s),h.revision,'1'));
 }
});

test('Native retains rejected RPC integer codes while refusing unsafe numbers and orphan epochs',async()=>{
 const check=native('Initiator'),h=await history();
 for(const code of [-26,0,9007199254740991,-9007199254740991]){const s=structuredClone(h.s),d=s.private_material.initiator_redeem_deliveries[0];d.result={state:'rejected',txid:d.result.txid,code};assert.equal(JSON.parse(check(JSON.stringify(s),h.revision,'1')).delivery_count,'1');}
 for(const code of [1.5,9007199254740992]){const s=structuredClone(h.s),d=s.private_material.initiator_redeem_deliveries[0];d.result={state:'rejected',txid:d.result.txid,code};assert.throws(()=>check(JSON.stringify(s),h.revision,'1'));}
 for(const [revision,epoch] of [['0','1'],[h.revision,'0'],['1048576','1'],[h.revision,'1048576']])assert.throws(()=>check(JSON.stringify(h.s),revision,epoch));
});

test('Native preserves optional pending histories and newer journal counters without inventing outcomes',async()=>{
 const check=native('Initiator'),h=await history(),stage=structuredClone(h.s);
 delete stage.private_material.initiator_redeem_attempts;delete stage.private_material.initiator_redeem_deliveries;
 const a=JSON.parse(check(JSON.stringify(stage),'4','1'));assert.equal(a.candidate_count,'1');assert.equal(a.attempt_count,'0');assert.equal(a.delivery_count,'0');
 const pending=structuredClone(h.s);delete pending.private_material.initiator_redeem_deliveries;assert.equal(JSON.parse(check(JSON.stringify(pending),h.revision,'1')).delivery_count,'0');
 const unknown=structuredClone(h.s);unknown.private_material.initiator_redeem_deliveries[0].result.state='unknown';assert.equal(JSON.parse(check(JSON.stringify(unknown),'100','2')).delivery_count,'1');
 for(const mutate of [s=>s.private_material.initiator_redeems=[],s=>s.private_material.initiator_redeem_attempts=[],s=>s.private_material.initiator_redeem_deliveries=[],s=>s.private_material.participant_redeems=[]]){const s=structuredClone(h.s);mutate(s);assert.throws(()=>check(JSON.stringify(s),h.revision,'1'));}
});
test('Native checks independently rehashed dispatch fee and time bounds and commits opaque Unicode metadata',async()=>{
 const check=native('Initiator'),h=await history();
 for(const mutate of [a=>a.body.max_fee_sat='999',a=>a.body.writer_epoch='0',a=>a.body.reviewed_at_utc=String(BigInt(a.body.reviewed_at_utc)+1n),a=>a.body.assessment.node_hint.chain_utxo.coinbase=true]){
  const bad=structuredClone(h);mutate(bad.s.private_material.initiator_redeem_attempts[0]);await rehash(bad);assert.throws(()=>check(JSON.stringify(bad.s),bad.revision,'1'));
 }
 const s=structuredClone(h.s);s.private_material.misc={'💧':'a','\uE000':'b','2':'two','10':'ten',message:'Recover'};
 assert.equal(JSON.parse(check(JSON.stringify(s),h.revision,'1')).history_digest,taggedHash('Purity/BrowserPublicRedeemHistory/v1',{role:'Initiator',snapshot:s,journal_revision:h.revision,writer_epoch:'1'}));
});
