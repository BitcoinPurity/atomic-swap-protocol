import test from 'node:test';
import assert from 'node:assert/strict';
import {watchApprovalFixture as fixture} from '../helpers/browser-watch-resume-approval.mjs';
import {recoveryWasm as wasm,recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {recoveryProof,invalidRecoveryProofs} from '../helpers/recovery-keys.mjs';
import {prepareBrowserWatchResumeApproval} from '../../web/dist/watch-resume-approval.js';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {readerConfig} from '../helpers/isolation-reader.mjs';

async function indexedDiscovery(e,record,age,delay=0n){
 let now=e.f.now;
 const reader=new BrowserChainBackend(readerConfig(e.f.legs.first,{max_age_seconds:age}),wasm,async(_url,options)=>{
  const query=JSON.parse(options.body),result=e.chainQuery(query,'first');
  if(query.op==='electrum_script_history')now=String(BigInt(now)+delay);
  return Response.json(result);
 },()=>now);
 const snapshot=await reader.getVerifiedSnapshot(undefined,[],'electrum');
 return reader.discoverConfirmedScript(snapshot,record.body.watch_review.preserved_watch.legs.first.script_pubkey,'1');
}

const record=async e=>{assert.equal(typeof wasm.validate_browser_watch_resume_authorization,'function');return (await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options)).record;};
const verify=(e,r,revision,epoch)=>wasm.validate_browser_watch_resume_authorization(e.saved().private_material.signed_context_json,e.saved().private_material.local_author_pubkey,JSON.stringify(r),revision??String(BigInt(r.body.watch_review.review.journal_revision)+1n),epoch??r.body.watch_review.review.writer_epoch);
function resign(r){r.context=recoveryDigest('Purity/LocalWatchResumeAuthorization/v1',r.body);r.key_proof=recoveryProof(r.body.keys,r.context);return r;}
test('Native watch authorization validates the independent signed domain and both scopes in sixteen configurations without action authority',async()=>{
 assert.equal(typeof wasm.validate_browser_watch_resume_authorization,'function');
 for(const scope of ['funded','locally-unfunded'])for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await fixture(scope,side,party,leg),before=await e.writer.read(),r=await record(e),v=JSON.parse(verify(e,r));
  assert.equal(v.format,'purity-browser-watch-resume-authorization-verified-v1');assert.equal(v.context,r.context);assert.equal(v.keys_verified,true);assert.equal(v.trade_id,before.snapshot.trade_id);assert.equal(v.agreement_id,before.snapshot.agreement_id);assert.equal(v.role,before.snapshot.state.role);assert.equal(v.scope,scope);
  for(const k of ['watch_reactivation_authorized','funds_authorized','broadcast_authorized','secret_exposure_authorized'])assert.equal(v[k],false);
  assert.deepEqual(await e.writer.read(),before);assert.equal(r.context,recoveryDigest('Purity/LocalWatchResumeAuthorization/v1',r.body));
 }
});
test('Native rejects structurally invalid signed watch bodies and inconsistent chain evidence even with fresh valid ownership signatures',async()=>{
 const e=await fixture(),r=await record(e);
 const changes=[
  b=>b.kind='browser-recovery-authorization-v1',b=>b.extra=true,b=>b.new_trades_allowed=true,b=>b.keys.first_pubkey=b.keys.second_pubkey,b=>b.deadlines_utc.first_funding_utc='1',b=>b.origin.source_revision='999999',
  b=>b.watch_review.scope='locally-unfunded',b=>b.watch_review.watch_reactivation_authorized=true,b=>b.watch_review.preserved_watch.paused=false,b=>b.watch_review.preserved_watch.local_author_pubkey='aa'.repeat(32),b=>b.watch_review.preserved_watch.legs.first.script_pubkey='00',b=>b.watch_review.pause_causes=[],b=>b.watch_review.pause_causes[0].reason='PEER_ABORT',b=>b.watch_review.pause_causes.push(structuredClone(b.watch_review.pause_causes[0])),
  b=>b.watch_review.review.trade_id='ab'.repeat(32),b=>b.watch_review.review.preserved_state.recovery_only=false,
  b=>b.risk.decision='safe',b=>b.risk.funds_authorized=true,b=>b.risk.policy.first.min_confirmations='0',b=>b.risk.policy.first.max_age='31',b=>b.risk.policy.first.min_chainwork_delta='18446744073709551616',b=>b.risk.policy.max_first_amount='0',b=>b.risk.policy.first.confirmation_budget='0',b=>b.risk.policy.first.extra=true,b=>b.risk.policy.first.fee_policy.max_sat_per_kvb='999',
  b=>b.risk.chains.first.required_seconds='0',b=>b.risk.chains.second.refund_locktime='1',b=>b.risk.chains.first.tip.tip_hash='ab'.repeat(32),b=>b.risk.chains.first.birthday.profile='ab'.repeat(32),b=>b.risk.chains.first.discovery.tip_chainwork='00'.repeat(32),b=>b.risk.chains.first.funding_proof=null,b=>b.risk.chains.first.funding_proof.confirmations='0',b=>b.risk.chains.first.funding_proof.outputs=[],b=>b.risk.chains.first.fee_hint.mempool_min_sat_per_kvb='10001',b=>b.risk.chains.first.fee_hint.tip_hash='ab'.repeat(32),b=>b.risk.chains.first.discovery.extra=true,
 ];
 for(const change of changes){const v=structuredClone(r);change(v.body);assert.throws(()=>verify(e,resign(v)));}
});
test('Native historical validation enforces exact source counters, UTC windows, deadlines and current proof ownership',async()=>{
 const e=await fixture(),r=await record(e);
 assert.throws(()=>verify(e,r,r.body.watch_review.review.journal_revision));assert.throws(()=>verify(e,r,undefined,'0'));assert.throws(()=>verify(e,r,'01'));assert.throws(()=>verify(e,r,'1048576'));
 for(const change of [b=>b.expires_at_utc=String(BigInt(b.reviewed_at_utc)+31n),b=>b.risk.checked_at_utc=String(BigInt(b.reviewed_at_utc)-1n),b=>b.risk.expires_at_utc='0',b=>b.risk.chains.first.tip.observed_at_utc='1',b=>b.risk.chains.first.tip.mtp=b.risk.chains.first.refund_locktime]){const v=structuredClone(r);change(v.body);assert.throws(()=>verify(e,resign(v)));}
 for(const p of invalidRecoveryProofs(r.body.keys,r.key_proof))assert.throws(()=>verify(e,{...r,key_proof:p}));
 assert.throws(()=>wasm.validate_browser_watch_resume_authorization(e.saved().private_material.signed_context_json,e.saved().private_material.local_author_pubkey,JSON.stringify(r).replace('"context":','"context":"bad","context":'),'99','1'));
 const ordinary=structuredClone(r);ordinary.context=recoveryDigest('Purity/LocalRecoveryAuthorization/v1',ordinary.body);ordinary.key_proof=recoveryProof(ordinary.body.keys,ordinary.context);assert.throws(()=>verify(e,ordinary));
});
test('Native rejects private fields throughout historical watch approval before it can become recovery history',async()=>{
 const e=await fixture(),r=await record(e);
 for(const key of ['secret_hex','raw','raw_hex','unsigned_tx_hex','signed_tx_hex','private_key','preimage']){const v=structuredClone(r);v.body.watch_review.preserved_watch.legs.first[key]='fixture-private-field';assert.throws(()=>verify(e,resign(v)));}
});
test('Native unfunded watch history cannot contain funding, confirmed script matches or a funded review',async()=>{
 const e=await fixture('locally-unfunded'),r=await record(e);
 for(const change of [b=>b.watch_review.review.format='purity-browser-recovery-review-v1',b=>b.risk.chains.first.funding_proof={},b=>b.risk.chains.first.discovery.matches=[{}],b=>b.watch_review.review.preserved_state.funding_released=true,b=>b.risk.chains.first.discovery.start_height='2']){const v=structuredClone(r);change(v.body);assert.throws(()=>verify(e,resign(v)));}
});
test('Native retains deduplicated prior output/spend history and reorg flags while refusing orphan or duplicate historical entries',async()=>{
 const e=await fixture(),r=await record(e),v=structuredClone(r),w=v.body.watch_review.preserved_watch.legs.first,c=v.body.watch_review.review.chains.first.contract;
 w.reorg_seen=true;w.known_outputs=[{txid:c.outpoint_txid,vout:c.outpoint_vout,amount_sat:e.f.context.accept.payload.settlement.first.amount,script_pubkey:w.script_pubkey,creation_height:c.funding.creation_height,creation_block_hash:c.funding.creation_block_hash,is_coinbase:false}];
 w.known_spends=[{outpoint_txid:c.outpoint_txid,outpoint_vout:c.outpoint_vout,txid:'ab'.repeat(32),block_hash:'cd'.repeat(32),height:c.funding.creation_height}];
 assert.equal(JSON.parse(verify(e,resign(v))).keys_verified,true);
 for(const mutate of [x=>x.known_outputs.push(structuredClone(x.known_outputs[0])),x=>x.known_spends.push(structuredClone(x.known_spends[0])),x=>x.known_spends[0].outpoint_txid='ef'.repeat(32)]){const bad=structuredClone(v);mutate(bad.body.watch_review.preserved_watch.legs.first);assert.throws(()=>verify(e,resign(bad)));}
});
test('Native accepts actual discovery expiry from a longer backend validity without extending watch consent',async()=>{
 const e=await fixture(),r=await record(e),d=await indexedDiscovery(e,r,'120');
 assert.equal(d.source,'electrum');
 assert.equal(d.expires_at_utc,String(BigInt(e.f.now)+120n));
 const v=structuredClone(r);v.body.risk.chains.first.discovery=d;v.body.watch_review.preserved_watch.legs.first.last=d;
 const verified=JSON.parse(verify(e,resign(v)));assert.equal(verified.keys_verified,true);assert.equal(verified.funds_authorized,false);
 assert.equal(v.body.expires_at_utc,String(BigInt(e.f.now)+30n));
});
test('Native accepts actual script discovery checked after its tip observation within the local risk age',async()=>{
 const e=await fixture(),r=await record(e),d=await indexedDiscovery(e,r,'30',1n);
 assert.equal(d.expires_at_utc,String(BigInt(e.f.now)+30n));
 assert.equal(d.checked_at_utc,String(BigInt(e.f.now)+1n));
 const v=structuredClone(r);v.body.risk.chains.first.discovery=d;
 assert.equal(JSON.parse(verify(e,resign(v))).keys_verified,true);
});
test('Native discovery timing rejects inconsistent chronology and backend age cannot bypass the narrower current risk policy',async()=>{
 const e=await fixture(),r=await record(e);assert.equal(JSON.parse(verify(e,r)).keys_verified,true);
 for(const mutate of [d=>d.checked_at_utc=String(BigInt(d.observed_at_utc)-1n),d=>d.expires_at_utc=d.observed_at_utc,d=>d.checked_at_utc=String(BigInt(d.expires_at_utc)+1n)]){
  for(const which of ['current','historical']){const v=structuredClone(r);if(which==='historical')v.body.watch_review.preserved_watch.legs.first.last=structuredClone(v.body.risk.chains.first.discovery);const d=which==='current'?v.body.risk.chains.first.discovery:v.body.watch_review.preserved_watch.legs.first.last;mutate(d);assert.throws(()=>verify(e,resign(v)));}
 }
 const v=structuredClone(r);v.body.risk.chains.first.discovery=await indexedDiscovery(e,r,'120',2n);
 assert.equal(JSON.parse(verify(e,resign(v))).keys_verified,true);
 v.body.risk.policy.first.max_age='1';assert.throws(()=>verify(e,resign(v)));
});

test('Native signed preserved-watch history accepts optional first tips without stripping signed data',async()=>{
 const e=await fixture(),r=await record(e),v=structuredClone(r),watch=v.body.watch_review.preserved_watch,w=watch.legs.first,c=v.body.watch_review.review.chains.first.contract,t=v.body.risk.chains.first.tip;
 w.known_outputs=[{txid:c.outpoint_txid,vout:c.outpoint_vout,amount_sat:e.f.context.accept.payload.settlement.first.amount,script_pubkey:w.script_pubkey,creation_height:c.funding.creation_height,creation_block_hash:c.funding.creation_block_hash,is_coinbase:false}];
 w.known_spends=[{outpoint_txid:c.outpoint_txid,outpoint_vout:c.outpoint_vout,txid:'ab'.repeat(32),block_hash:'cd'.repeat(32),height:c.funding.creation_height,first_tip:{tip_hash:t.tip_hash,tip_height:t.height,tip_chainwork:t.chainwork,observed_at_utc:watch.checked_at_utc}}];
 resign(v);const before=JSON.stringify(v),checked=JSON.parse(verify(e,v));assert.equal(checked.keys_verified,true);assert.equal(checked.watch_reactivation_authorized,false);assert.equal(JSON.stringify(v),before);
 for(const change of [x=>x.tip_hash='aa',x=>x.tip_chainwork='AB'.repeat(32),x=>x.tip_height='0',x=>x.tip_height='01',x=>x.tip_height='18446744073709551616',x=>x.observed_at_utc=String(BigInt(watch.checked_at_utc)+1n),x=>x.observed_at_utc=1,x=>x.extra=true]){
  const bad=structuredClone(v);change(bad.body.watch_review.preserved_watch.legs.first.known_spends[0].first_tip);assert.throws(()=>verify(e,resign(bad)));
 }
 const removed=structuredClone(v);delete removed.body.watch_review.preserved_watch.legs.first.known_spends[0].first_tip;assert.throws(()=>verify(e,removed));assert.equal(JSON.parse(verify(e,resign(removed))).keys_verified,true);
});
