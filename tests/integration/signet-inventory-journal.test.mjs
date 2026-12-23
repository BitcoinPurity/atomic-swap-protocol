import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {validateSignetInventoryResolution,signetInventoryReserve,signetInventoryFlags} from '../../web/dist/signet-inventory-journal.js';
import {replaySignetMakerLedger} from '../../web/dist/signet-order-journal.js';
import canonicalize from 'canonicalize';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const vectors=JSON.parse(readFileSync('test-vectors/local-wallet/signet-inventory-model-v1.json'));
function fixture(v){
 const record=JSON.parse(v.record_json),body=record.body,context=JSON.parse(body.context_json),before=JSON.parse(v.ledger_json),after=structuredClone(before);
 after.entries.push({kind:'Resolution',record_json:v.record_json,recorded_at_utc:v.recorded_at_utc});
 after.reserved_amount='0';after.remaining_amount=v.branch==='redeem'?'0':'100000000';after.available_amount=after.remaining_amount;
 const row={format:'purity-signet-wallet-inventory-resolution-v1',wallet_id:body.binding.wallet_id,trade_id:body.trade_id,order_nonce:body.binding.order_nonce,
  sequence:'1',operation_nonce:body.binding.operation_nonce,context_json:body.context_json,record_json:v.record_json,ledger_before_json:v.ledger_json,
  ledger_candidate_json:JSON.stringify(after),status:'completed',created_at_utc:body.issued_at_utc,approval_deadline_utc:body.expires_at_utc,
  signed_at_utc:v.recorded_at_utc,resolution_approved_at_utc:v.recorded_at_utc,completed_at_utc:String(BigInt(v.recorded_at_utc)+1n),completion_reserve:'',...signetInventoryFlags};
 const root=w.create_browser_order_ledger(JSON.stringify(context.order),JSON.stringify(context.asset_limits),context.order.author_pubkey,context.now_utc);
 const accept={format:'purity-signet-maker-accept-v1',order_nonce:row.order_nonce,session_nonce:body.binding.fill_nonce,sequence:'1',status:'signed',ledger_before_json:root,ledger_after_json:v.ledger_json};
 const order={status:'signed',event_json:JSON.stringify(context.order),event_id:context.order.event_id};
 const stored=ledger=>({format:'purity-signet-order-ledger-v1',wallet_id:row.wallet_id,order_nonce:row.order_nonce,ledger_json:ledger,funds_authorized:false,broadcast_authorized:false});
 return {row,stored,accept,order};
}
for(const v of vectors.cases)test(`Signet ${v.branch} signed inventory history and mixed ledger replay retain Native proof checks`,()=>{
 const f=fixture(v),r=f.row,now='1792405000';
 assert.equal(validateSignetInventoryResolution(r.wallet_id,r.trade_id,r,w,now).status,'completed');
 const ledger=replaySignetMakerLedger(r.wallet_id,r.order_nonce,f.order,[f.accept],f.stored(r.ledger_candidate_json),w,[],[r]);
 assert.equal(ledger.completed_resolutions,1);assert.equal(ledger.pending_resolution_trade_id,null);
 assert.equal(JSON.parse(ledger.ledger_json).reserved_amount,'0');
 for(const status of ['signing_prepared','signed','resolution_prepared']){
  const row={...r,status,completed_at_utc:null};
  if(status!=='resolution_prepared')row.resolution_approved_at_utc=null;
  if(status==='signing_prepared'){
   const record=JSON.parse(row.record_json);record.key_proof=null;row.record_json=canonicalize(record);
   row.ledger_candidate_json=null;row.signed_at_utc=null;row.completion_reserve=signetInventoryReserve(row.record_json,row.ledger_before_json);
  }
  validateSignetInventoryResolution(row.wallet_id,row.trade_id,row,w,now);
  const view=replaySignetMakerLedger(row.wallet_id,row.order_nonce,f.order,[f.accept],f.stored(row.ledger_before_json),w,[],[row]);
  assert.equal(view.pending_resolution_trade_id,row.trade_id);assert.equal(view.completed_resolutions,0);assert.equal(view.ledger_json,row.ledger_before_json);
 }
});
test('Signet inventory journal refuses mutated identity, proof, amount, timestamp, reserve or disconnected prefix',()=>{
 const f=fixture(vectors.cases[0]),r=f.row,now='1792405000';
 for(const change of [x=>x.wallet_id='99'.repeat(32),x=>x.trade_id='99'.repeat(32),x=>x.sequence='0',x=>x.operation_nonce='99'.repeat(32),x=>x.funds_authorized=true,
  x=>x.signed_at_utc=x.approval_deadline_utc,x=>x.completed_at_utc=x.created_at_utc,x=>x.completion_reserve='0',x=>x.extra=false,
  x=>{const l=JSON.parse(x.ledger_candidate_json);l.available_amount='1';x.ledger_candidate_json=JSON.stringify(l);},
  x=>{const record=JSON.parse(x.record_json);record.key_proof.first_signature='00';x.record_json=canonicalize(record);}]){
  const copy=structuredClone(r);change(copy);assert.throws(()=>validateSignetInventoryResolution(r.wallet_id,r.trade_id,copy,w,now));
 }
 const duplicate={...r,trade_id:'99'.repeat(32)};
 assert.throws(()=>replaySignetMakerLedger(r.wallet_id,r.order_nonce,f.order,[f.accept],f.stored(r.ledger_candidate_json),w,[],[r,duplicate]));
});
