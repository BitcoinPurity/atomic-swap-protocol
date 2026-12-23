import test from 'node:test';
import assert from 'node:assert/strict';
import {settledSourceEnvironment,settlementWasm as w} from '../helpers/browser-settlement-source.mjs';
const key=n=>n.toString(16).padStart(64,'0');
async function helper(){return (await import('../../web/dist/local-receipt-proposal.js')).prepareLocalReceiptProposalSession;}
function options(e,hooks={}){return {first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,lifetime_seconds:'300',clock:()=>e.f.now,approve:()=>true,signer:req=>w.sign_event(JSON.stringify(req.unsigned_event),key(req.unsigned_event.author_pubkey===e.f.context.order.author_pubkey?1:2),key(76),req.unsigned_event.created_at),...hooks};}
test('local proposal session rechecks chain after approval and signature, returns exact protected delta and reuses saved body without callbacks',async()=>{
 const prepare=await helper();for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){
  const e=await settledSourceEnvironment(side,party),before=await e.writer.read();let approvals=0,signs=0;
  const opts=options(e,{approve:()=>{approvals++;return true;},signer:req=>{signs++;return options(e).signer(req);}}),session=await prepare(e.writer,w,opts);try{assert.equal(approvals,1);assert.equal(signs,1);await session.revalidate();assert.equal(session.next.private_material.local_receipt_proposals.length,1);assert.deepEqual(session.next.state,before.snapshot.state);assert.deepEqual(session.next.runtime,before.snapshot.runtime);assert.equal(session.next.outbox.at(-1).kind,'RECEIPT_PROPOSE');assert.equal(session.next.outbox.at(-1).acknowledged,false);w.validate_browser_local_receipt_history(JSON.stringify(session.next),String(BigInt(before.revision)+1n),e.writer.epoch);await e.writer.commit(before.revision,session.next);}finally{session.close();}
  const reused=await prepare(e.writer,w,opts);try{assert.equal(reused.next,null);assert.equal(reused.reused,true);assert.equal(approvals,1);assert.equal(signs,1);}finally{reused.close();}
 }
});
test('local proposal refuses non-boolean approval, changed revision, withdrawal and signer rewriting without storage or automatic send',async()=>{
 const prepare=await helper();for(const mode of ['deny','truthy','revision','withdraw','signer']){
  const e=await settledSourceEnvironment(),before=await e.writer.read(),signal=new AbortController(),broadcasts=e.broadcasts.length,opts=options(e,{signal:signal.signal});
  if(mode==='deny')opts.approve=()=>false;if(mode==='truthy')opts.approve=()=>({});if(mode==='revision')opts.approve=async()=>{await e.writer.commit(before.revision,before.snapshot);return true;};if(mode==='withdraw')opts.approve=()=>{signal.abort();return true;};if(mode==='signer')opts.signer=req=>{const b=structuredClone(req.unsigned_event);b.nonce='fe'.repeat(32);return options(e).signer({...req,unsigned_event:b});};
  if(mode==='deny')assert.equal(await prepare(e.writer,w,opts),null);else await assert.rejects(prepare(e.writer,w,opts));assert.deepEqual(e.saved(),before.snapshot);assert.equal(e.broadcasts.length,broadcasts);
 }
});
test('local proposal fresh check allows advancing UTC but rejects chain tip change during approval',async()=>{
 const prepare=await helper();const e=await settledSourceEnvironment(),before=await e.writer.read(),s=await prepare(e.writer,w,options(e,{approve:()=>{e.f.now=String(BigInt(e.f.now)+1n);return true;},signer:r=>{const raw=options(e).signer(r);e.f.now=String(BigInt(e.f.now)+1n);return raw;}}));try{await s.revalidate();assert.equal(s.record.approved_at_utc,String(BigInt(before.snapshot.runtime.watch.checked_at_utc)+1n));}finally{s.close();}
 const f=await settledSourceEnvironment(),{mineFundingObservation}=await import('../helpers/funding-observation.mjs');await assert.rejects(prepare(f.writer,w,options(f,{approve:()=>{mineFundingObservation(f.f,'first',{funding:false});return true;}})));assert.equal(f.saved().private_material.local_receipt_proposals,undefined);
});
test('expired latest same-body local proposal is retained and reused without approval, signing, renewed expiry or new outbox',async()=>{
 const prepare=await helper(),e=await settledSourceEnvironment();let calls=0;const opts=options(e,{lifetime_seconds:'1',approve:()=>{calls++;return true;}}),session=await prepare(e.writer,w,opts);let original;
 try{original=JSON.parse(session.record.event_json);await e.writer.commit(session.original.revision,session.next);}finally{session.close();}
 e.f.now=String(BigInt(e.f.now)+2n);const before=await e.writer.read(),again=await prepare(e.writer,w,{...opts,approve:()=>{throw Error('renewed approval');},signer:()=>{throw Error('renewed signature');}});
 try{assert.equal(again.reused,true);assert.equal(again.next,null);assert.deepEqual(JSON.parse(again.record.event_json),original);await again.revalidate();assert.equal(calls,1);assert.deepEqual(await e.writer.read(),before);}finally{again.close();}
});
