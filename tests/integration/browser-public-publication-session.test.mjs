import test from 'node:test';
import assert from 'node:assert/strict';
import {publicPublicationEnvironment,w} from '../helpers/browser-public-publication.mjs';
async function helper(){return (await import('../../web/dist/public-receipt-publication.js')).preparePublicReceiptPublicationSession;}
function options(e,extra={}){return {first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,clock:()=>e.f.now,approve:()=>true,...extra};}
test('public queue session separately approves publication, preserves original signatures and all data and reuses the exact existing queued event',async()=>{
 const prepare=await helper();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await publicPublicationEnvironment(side,party,leg),before=await e.writer.read();let approvals=0;const opts=options(e,{approve:r=>{assert.equal(r.operation,'AUTHORIZE_PUBLIC_RECEIPT_PUBLICATION');assert.equal(r.event_json,e.signed.event_json);approvals++;return true;}}),s=await prepare(e.writer,w,opts);
  try{await s.revalidate();assert.deepEqual(s.next.private_material.local_public_receipts,before.snapshot.private_material.local_public_receipts);assert.deepEqual(s.next.state,before.snapshot.state);assert.deepEqual(s.next.runtime,before.snapshot.runtime);assert.equal(s.next.outbox.at(-1).action_id,e.event.event_id);await e.writer.commit(s.original.revision,s.next);}finally{s.close();}const again=await prepare(e.writer,w,opts);try{assert.equal(again.reused,true);assert.equal(again.next,null);assert.equal(approvals,1);}finally{again.close();}
 }
});
test('public queue consent denial nonboolean cancellation root changes tip changes and post-consent expiry prevent new action without signing',async()=>{
 const prepare=await helper();for(const mode of ['deny','truthy','withdraw','revision','tip','expiry']){
  const e=await publicPublicationEnvironment(),before=await e.writer.read(),abort=new AbortController(),opts=options(e,{signal:abort.signal});if(mode==='deny')opts.approve=()=>false;if(mode==='truthy')opts.approve=()=>({});if(mode==='withdraw')opts.approve=()=>{abort.abort();return true;};if(mode==='revision')opts.approve=async()=>{await e.writer.commit(before.revision,before.snapshot);return true;};if(mode==='tip'){const {mineFundingObservation}=await import('../helpers/funding-observation.mjs');opts.approve=()=>{mineFundingObservation(e.f,'first',{funding:false});return true;};}if(mode==='expiry')opts.approve=()=>{e.f.now=e.event.expires_at;return true;};
  if(mode==='deny')assert.equal(await prepare(e.writer,w,opts),null);else await assert.rejects(prepare(e.writer,w,opts));assert.deepEqual(e.saved(),before.snapshot);
 }
});
test('public queue original proof window cannot be renewed by post-encryption fresh observations at the same tips',async()=>{
 const prepare=await helper(),e=await publicPublicationEnvironment(),parameters=structuredClone(e.parameters);parameters.policy.first.max_age='1';parameters.policy.second.max_age='1';const s=await prepare(e.writer,w,options(e,{parameters}));try{e.f.now=String(BigInt(e.f.now)+2n);await assert.rejects(s.revalidate());assert.equal(e.saved().private_material.public_receipt_publications,undefined);}finally{s.close();}
});
test('public queue consent binds its original proof window before any post-consent observation',async()=>{
 const prepare=await helper(),e=await publicPublicationEnvironment(),parameters=structuredClone(e.parameters);parameters.policy.first.max_age='1';parameters.policy.second.max_age='1';const before=await e.writer.read();await assert.rejects(prepare(e.writer,w,options(e,{parameters,approve:()=>{e.f.now=String(BigInt(e.f.now)+2n);return true;}})));assert.deepEqual(e.saved(),before.snapshot);
});

test('public queue performs one fresh dual-chain scan at each consent and encryption boundary',async()=>{
 const prepare=await helper(),e=await publicPublicationEnvironment(),before=await e.writer.read();
 const counts={first:0,second:0};
 for(const leg of ['first','second']){
  const reader=e.readers[leg],getSnapshot=reader.getVerifiedSnapshot;
  reader.getVerifiedSnapshot=function(...args){counts[leg]++;return getSnapshot.apply(this,args);};
 }
 let approved=0;
 const s=await prepare(e.writer,w,options(e,{approve:()=>{approved++;assert.deepEqual(counts,{first:1,second:1});return true;}}));
 try{
  assert.deepEqual(counts,{first:2,second:2});
  await s.revalidate();
  assert.deepEqual(counts,{first:3,second:3});
  assert.equal(approved,1);
  assert.equal(s.next.outbox.at(-1).action_id,e.event.event_id);
  const {mineFundingObservation}=await import('../helpers/funding-observation.mjs');
  mineFundingObservation(e.f,'second',{funding:false});
  await assert.rejects(s.revalidate());
  assert.deepEqual(e.saved(),before.snapshot);
 }finally{s.close();}
});
