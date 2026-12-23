import test from 'node:test';
import assert from 'node:assert/strict';
import {publicReceiptEnvironment,w} from '../helpers/browser-public-receipt.mjs';
import {preparePeerReceiptProposal} from '../../web/dist/peer-receipt-proposal.js';
async function helper(){return (await import('../../web/dist/public-receipt-signature.js')).preparePublicReceiptSignatureSession;}
function options(e,extra={}){return {first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,lifetime_seconds:'300',clock:()=>e.f.now,approve:()=>true,signer:req=>w.sign_event(JSON.stringify(req.unsigned_event),e.hex(e.number),e.hex(83),req.unsigned_event.created_at),...extra};}
test('public signature session independently consents and signs in all local mappings without action, revalidates and reuses identical saved signature',async()=>{
 const prepare=await helper();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await publicReceiptEnvironment(side,party,leg),before=await e.writer.read();let approvals=0,signs=0;const opts=options(e,{approve:r=>{assert.equal(r.operation,'CONSENT_PUBLIC_RECEIPT_SIGNATURE');assert.equal(r.peer_proposal_id,e.peer.event_id);approvals++;return true;},signer:r=>{assert.equal(r.purpose,'public-receipt-signature');signs++;return options(e).signer(r);}}),s=await prepare(e.writer,w,opts);
  try{await s.revalidate();assert.deepEqual(s.next.outbox,before.snapshot.outbox);assert.deepEqual(s.next.state,before.snapshot.state);assert.deepEqual(s.next.runtime,before.snapshot.runtime);assert.equal(s.next.private_material.local_public_receipts.length,1);assert.equal(JSON.parse(s.record.event_json).message_type,'TRADE_RECEIPT');await e.writer.commit(before.revision,s.next);}finally{s.close();}
  const again=await prepare(e.writer,w,opts);try{assert.equal(again.reused,true);assert.equal(again.next,null);assert.equal(approvals,1);assert.equal(signs,1);}finally{again.close();}
 }
});
test('public signature denial nonboolean consent cancellation changed root and signer output never commit or grant publication',async()=>{
 const prepare=await helper();for(const mode of ['deny','truthy','withdraw','revision','signature']){
  const e=await publicReceiptEnvironment(),before=await e.writer.read(),a=new AbortController(),opts=options(e,{signal:a.signal});
  if(mode==='deny')opts.approve=()=>false;if(mode==='truthy')opts.approve=()=>({});if(mode==='withdraw')opts.approve=()=>{a.abort();return true;};if(mode==='revision')opts.approve=async()=>{await e.writer.commit(before.revision,before.snapshot);return true;};if(mode==='signature')opts.signer=r=>{const body=structuredClone(r.unsigned_event);body.nonce=e.hex(91);return options(e).signer({...r,unsigned_event:body});};
  if(mode==='deny')assert.equal(await prepare(e.writer,w,opts),null);else await assert.rejects(prepare(e.writer,w,opts));assert.deepEqual(e.saved(),before.snapshot);
 }
});
test('peer expiry after consent prevents public signer, while ordinary advancing UTC still verifies exact approved body and signature',async()=>{
 const prepare=await helper(),e=await publicReceiptEnvironment(),before=await e.writer.read(),peer=e.make(v=>v.expires_at=String(BigInt(e.f.now)+1n),801),delta=preparePeerReceiptProposal(before.snapshot,w,before.revision,'1',{outer_json:e.seal(peer,901),private_key:before.snapshot.private_material.negotiation_keys.encryption_key_hex,source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'expiry',cursor:'73:1'},now_utc:e.f.now});await e.writer.commit(before.revision,delta.next);let signed=false;
 await assert.rejects(prepare(e.writer,w,options(e,{approve:()=>{e.f.now=String(BigInt(e.f.now)+2n);return true;},signer:()=>{signed=true;throw Error('expired peer signer');}})));assert.equal(signed,false);
 const f=await publicReceiptEnvironment(),s=await prepare(f.writer,w,options(f,{approve:()=>{f.f.now=String(BigInt(f.f.now)+1n);return true;},signer:r=>{const raw=options(f).signer(r);f.f.now=String(BigInt(f.f.now)+1n);return raw;}}));try{await s.revalidate();assert(s.record.consented_at_utc);}finally{s.close();}
});
test('expired public signature same-body reuse needs current chain proof but no new peer validity consent signature or expiry renewal',async()=>{
 const prepare=await helper(),e=await publicReceiptEnvironment(),before=await e.writer.read(),peer=e.make(v=>v.expires_at=String(BigInt(e.f.now)+1n),1501),delta=preparePeerReceiptProposal(before.snapshot,w,before.revision,'1',{outer_json:e.seal(peer,1601),private_key:before.snapshot.private_material.negotiation_keys.encryption_key_hex,source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'reuse-expiry',cursor:'83:1'},now_utc:e.f.now});await e.writer.commit(before.revision,delta.next);const s=await prepare(e.writer,w,options(e,{lifetime_seconds:'1'}));let saved;
 try{saved=s.record;await e.writer.commit(s.original.revision,s.next);}finally{s.close();}e.f.now=String(BigInt(e.f.now)+2n);const again=await prepare(e.writer,w,options(e,{approve:()=>{throw Error('renewed consent');},signer:()=>{throw Error('renewed signing');}}));try{assert.equal(again.reused,true);assert.equal(again.next,null);assert.deepEqual(again.record,saved);}finally{again.close();}
});
test('latest peer with a different authentic settlement claim and chain tip changes reject public consent or signing',async()=>{
 const prepare=await helper(),e=await publicReceiptEnvironment(),before=await e.writer.read(),peer=e.make(v=>v.payload.receipt_body.first.redeem_txid='ab'.repeat(32),1101),delta=preparePeerReceiptProposal(before.snapshot,w,before.revision,'1',{outer_json:e.seal(peer,1201),private_key:before.snapshot.private_material.negotiation_keys.encryption_key_hex,source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'mismatch',cursor:'82:1'},now_utc:e.f.now});await e.writer.commit(before.revision,delta.next);let approvals=0;await assert.rejects(prepare(e.writer,w,options(e,{approve:()=>{approvals++;return true;}})));assert.equal(approvals,0);
 const f=await publicReceiptEnvironment(),{mineFundingObservation}=await import('../helpers/funding-observation.mjs');let signs=0;await assert.rejects(prepare(f.writer,w,options(f,{approve:()=>{mineFundingObservation(f.f,'first',{funding:false});return true;},signer:()=>{signs++;throw Error('changed tip signer');}})));assert.equal(signs,0);assert.equal(f.saved().private_material.local_public_receipts,undefined);
});
