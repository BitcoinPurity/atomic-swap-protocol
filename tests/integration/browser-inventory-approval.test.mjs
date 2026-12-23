import test from 'node:test';
import assert from 'node:assert/strict';
import {settledSourceEnvironment,settlementWasm as wasm} from '../helpers/browser-settlement-source.mjs';
import {recoveryProof,invalidRecoveryProofs} from '../helpers/recovery-keys.mjs';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
const modulePath='../../web/dist/inventory-approval.js';
async function fixture(side='SELL',party='maker',branch='redeem'){
 const e=await settledSourceEnvironment(side,party,party==='maker'?'first':'second',branch),c=e.f.context;
 let ledger=JSON.parse(wasm.prepare_browser_order_accept(wasm.create_browser_order_ledger(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,c.now_utc),JSON.stringify(c.take),JSON.stringify(c.accept),c.now_utc)).ledger_json;
 let revision='1',cold=false,dead=false,hook=()=>{};
 const order={read:async()=>{await hook();if(dead)throw Error('order closed');return {ledger_json:ledger,revision,recovery_only:cold,funds_authorized:false,outbox:[],transport:[]};}};
 const callbacks=[],options={first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,clock:()=>e.f.now,proof_provider:r=>{callbacks.push('proof');return JSON.stringify(recoveryProof(r.keys,r.context));},approve:()=>{callbacks.push('approve');return true;}};
 return {...e,order,options,callbacks,orderState:()=>({ledger,revision}),changeOrder:mode=>{if(mode==='revision')revision='2';if(mode==='cold')cold=true;if(mode==='closed')dead=true;if(mode==='ledger'){const x=JSON.parse(ledger);x.closed=true;ledger=JSON.stringify(x);}},onOrderRead:h=>hook=h};
}
test('inventory approval derives real predecessors and native ownership in all eight side/role/terminal combinations without mutation',async()=>{
 const {prepareBrowserInventoryApproval}=await import(modulePath);
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund']){
  const e=await fixture(side,party,branch),before=await e.writer.read(),order=e.orderState(),result=await prepareBrowserInventoryApproval(e.writer,e.order,wasm,e.options);
  assert(result);assert.equal(result.format,'purity-browser-inventory-approval-v1');assert.equal(result.record.body.resolution,branch==='redeem'?'Settled':'RefundConfirmed');
  assert.equal(result.record.context,recoveryDigest('Purity/BrowserInventoryResolution/v1',result.record.body));assert.equal(result.record.body.ledger_digest,recoveryDigest('Purity/BrowserMakerLedgerState/v1',JSON.parse(order.ledger)));
  assert.equal(result.record.body.binding.order_revision,order.revision);assert.equal(result.record.body.binding.swap_revision,before.revision);assert.equal(result.record.body.binding.writer_epoch,e.writer.epoch);assert.equal(result.record.body.binding.state_digest,recoveryDigest('Purity/LocalRecoveryState/v1',before.snapshot));
  assert.deepEqual(e.callbacks,['proof','approve']);assert(Object.isFrozen(result.record.body.review.first.spend));assert.deepEqual(await e.writer.read(),before);assert.deepEqual(e.orderState(),order);assert(e.calls.every(c=>!Object.hasOwn(c.q,'raw')&&!['broadcast','funding_preflight'].includes(c.q.op)));
  for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(result[flag],false);
 }
});
test('independent refusal, strict boolean decisions and invalid proofs never persist or request unchecked approval',async()=>{
 const {prepareBrowserInventoryApproval}=await import(modulePath);
 for(const answer of [false,'yes',1,null]){const e=await fixture(),before=await e.writer.read(),op=prepareBrowserInventoryApproval(e.writer,e.order,wasm,{...e.options,approve:()=>answer});if(answer===false)assert.equal(await op,null);else await assert.rejects(op);assert.deepEqual(await e.writer.read(),before);}
 const e=await fixture();let approved=false;await assert.rejects(prepareBrowserInventoryApproval(e.writer,e.order,wasm,{...e.options,proof_provider:r=>JSON.stringify(invalidRecoveryProofs(r.keys,recoveryProof(r.keys,r.context))[0]),approve:()=>{approved=true;return true;}}));assert.equal(approved,false);
});
test('order, swap, tip, clock and cancellation changes at either callback invalidate the complete approval scope',async()=>{
 const {prepareBrowserInventoryApproval}=await import(modulePath);
 for(const boundary of ['proof','approve'])for(const mode of ['order_revision','order_ledger','order_cold','order_closed','swap','epoch','tip','clock','rewind','cancel']){
  const e=await fixture(),stop=new AbortController(),change=async()=>{if(mode.startsWith('order_'))e.changeOrder(mode.slice(6));if(mode==='swap'){const s=await e.writer.read();await e.writer.commit(s.revision,s.snapshot);}if(mode==='epoch')e.writer.epoch='2';if(mode==='tip')mineFundingObservation(e.f,'first',{funding:false});if(mode==='clock')e.f.now=String(BigInt(e.f.now)+31n);if(mode==='rewind')e.f.now=String(BigInt(e.f.now)-1n);if(mode==='cancel')stop.abort();};
  await assert.rejects(prepareBrowserInventoryApproval(e.writer,e.order,wasm,{...e.options,signal:stop.signal,proof_provider:async r=>{if(boundary==='proof')await change();return JSON.stringify(recoveryProof(r.keys,r.context));},approve:async()=>{if(boundary==='approve')await change();return true;}}));
 }
});
test('forward UTC advances use fresh full source review but never renew the signed record deadline',async()=>{
 const {prepareBrowserInventoryApproval}=await import(modulePath),e=await fixture(),at=e.f.now;let displayed;
 const result=await prepareBrowserInventoryApproval(e.writer,e.order,wasm,{...e.options,proof_provider:r=>{assert.equal(r.body.keys,r.keys);assert(Object.isFrozen(r.body));e.f.now=String(BigInt(e.f.now)+1n);return JSON.stringify(recoveryProof(r.keys,r.context));},approve:r=>{displayed=r;e.f.now=String(BigInt(e.f.now)+1n);return true;}});
 assert(result);assert.equal(result.record.body.issued_at_utc,at);assert.equal(result.record.body.expires_at_utc,String(BigInt(at)+30n));assert.equal(displayed.operation,'APPROVE_INVENTORY_RESOLUTION');assert.equal(displayed.keys_verified,true);
 const next=await prepareBrowserInventoryApproval(e.writer,e.order,wasm,e.options);assert.notEqual(next.record.body.binding.nonce,result.record.body.binding.nonce);assert.notEqual(next.record.context,result.record.context);
});
test('captured backend, policy and approval callbacks cannot be replaced by the proof callback',async()=>{
 const {prepareBrowserInventoryApproval}=await import(modulePath),e=await fixture();let called=false;const options={...e.options,parameters:structuredClone(e.options.parameters),approve:()=>{called=true;return false;}};
 options.proof_provider=r=>{options.approve=()=>true;options.first_backend=options.second_backend;options.parameters.policy.first.max_age='0';return JSON.stringify(recoveryProof(r.keys,r.context));};assert.equal(await prepareBrowserInventoryApproval(e.writer,e.order,wasm,options),null);assert.equal(called,true);
});
test('initial source sampling consumes the original approval deadline instead of starting a new window',async()=>{
 const {prepareBrowserInventoryApproval}=await import(modulePath),e=await fixture(),at=e.f.now;let advanced=false;
 e.onRead(()=>{if(!advanced){advanced=true;e.f.now=String(BigInt(e.f.now)+1n);}});
 const result=await prepareBrowserInventoryApproval(e.writer,e.order,wasm,e.options);
 assert(advanced);assert(result);assert.equal(result.record.body.issued_at_utc,String(BigInt(at)+1n));assert.equal(result.record.body.expires_at_utc,String(BigInt(at)+30n));
 assert.equal(result.record.context,recoveryDigest('Purity/BrowserInventoryResolution/v1',result.record.body));
});
test('retained approval revalidates a stable ledger template across UTC and closes its permission scope',async()=>{
 const {prepareBrowserInventoryApprovalSession}=await import(modulePath),e=await fixture(),session=await prepareBrowserInventoryApprovalSession(e.writer,e.order,wasm,e.options);
 assert(session);try{const original=session.ledger_json;e.f.now=String(BigInt(e.f.now)+1n);assert.equal(await session.revalidate(),original);assert.equal(JSON.parse(original).reserved_amount,'0');}finally{session.close();}
 await assert.rejects(session.revalidate());assert.throws(()=>session.check());
});
test('cancellation settles a pending proof or approval without waiting for late consent',async()=>{
 const {prepareBrowserInventoryApproval}=await import(modulePath);
 for(const boundary of ['proof','approve']){
  const e=await fixture(),stop=new AbortController();let arrived,release,request;
  const entered=new Promise(resolve=>arrived=resolve),deferred=new Promise(resolve=>release=resolve);
  const callback=r=>{request=r;arrived();return deferred;},options={...e.options,signal:stop.signal,[boundary==='proof'?'proof_provider':'approve']:callback};
  const pending=prepareBrowserInventoryApproval(e.writer,e.order,wasm,options),outcome=pending.then(()=>false,()=>true);
  await entered;stop.abort();let timer;
  try{const rejected=await Promise.race([outcome,new Promise(resolve=>timer=setTimeout(()=>resolve(false),300))]);assert.equal(rejected,true,'abort must return before the callback resolves');}
  finally{clearTimeout(timer);release(boundary==='proof'?JSON.stringify(recoveryProof(request.keys,request.context)):true);await outcome;}
  assert.equal(e.callbacks.includes('approve'),false);
 }
});
test('retained synchronous approval checks enforce a shorter signed Native risk deadline',async()=>{
 const {prepareBrowserInventoryApprovalSession}=await import(modulePath),e=await fixture();
 e.parameters.policy.first.max_age='5';e.parameters.policy.second.max_age='5';
 const at=e.f.now,session=await prepareBrowserInventoryApprovalSession(e.writer,e.order,wasm,e.options);
 assert(session);try{
  assert.equal(session.evidence.record.body.expires_at_utc,String(BigInt(at)+5n));e.f.now=String(BigInt(at)+5n);session.check();
  e.f.now=String(BigInt(at)+6n);assert.throws(()=>session.check());await assert.rejects(session.revalidate());
 }finally{session.close();}
});


test('a cold order may independently approve inventory evidence without activating trading or funds authority',async()=>{
 const {prepareBrowserInventoryApproval}=await import(modulePath),e=await fixture();e.changeOrder('cold');const before=await e.writer.read(),order=await e.order.read();
 const result=await prepareBrowserInventoryApproval(e.writer,e.order,wasm,e.options);
 assert(result);assert.deepEqual(e.callbacks,['proof','approve']);assert.deepEqual(await e.writer.read(),before);assert.deepEqual(await e.order.read(),order);
 for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(result[flag],false);
});


test('inventory source ownership flags require exact booleans and never carry funds authority',async()=>{
 const {prepareBrowserInventoryApproval}=await import(modulePath);
 for(const flags of [{recovery_only:undefined},{recovery_only:0},{recovery_only:'false'},{recovery_only:null},{recovery_only:true,funds_authorized:true}]){
  const e=await fixture(),read=e.order.read;e.order.read=async()=>({...await read(),...flags});
  await assert.rejects(prepareBrowserInventoryApproval(e.writer,e.order,wasm,e.options));assert.deepEqual(e.callbacks,[]);
 }
});
test('cold inventory source mode cannot become warm during either independent callback',async()=>{
 const {prepareBrowserInventoryApproval}=await import(modulePath);
 for(const boundary of ['proof','approve']){
  const e=await fixture(),read=e.order.read;let cold=true;e.order.read=async()=>({...await read(),recovery_only:cold});
  await assert.rejects(prepareBrowserInventoryApproval(e.writer,e.order,wasm,{...e.options,proof_provider:r=>{if(boundary==='proof')cold=false;return JSON.stringify(recoveryProof(r.keys,r.context));},approve:()=>{if(boundary==='approve')cold=false;return true;}}));
 }
});
test('inventory caller deadline bounds the exact signed body without renewing the original operation',async()=>{const {prepareBrowserInventoryApproval}=await import(modulePath),e=await fixture(),deadline=String(BigInt(e.f.now)+2n);const result=await prepareBrowserInventoryApproval(e.writer,e.order,wasm,{...e.options,deadline_utc:deadline});assert.equal(result.record.body.expires_at_utc,deadline);const past=await fixture();await assert.rejects(prepareBrowserInventoryApproval(past.writer,past.order,wasm,{...past.options,deadline_utc:past.f.now}));});
