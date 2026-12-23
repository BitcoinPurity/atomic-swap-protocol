import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {matureRefund,refundRequest,refundReview} from '../helpers/refund-review.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {hash,profileId} from '../helpers/browser-chain.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fees={fee_sat:'1000',local_fee_cap:'2000',local_min_net_amount:'90000'};
let current,mode,sequence;const servers=[],endpoints={},calls=[];
test.beforeAll(async()=>{
 for(const name of ['first','second']){
  const server=createServer(async(req,res)=>{
   let body='';for await(const chunk of req)body+=chunk;res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-headers','content-type');if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
   const q=JSON.parse(body),branch=current.f.legs[name];
   calls.push({name,op:q.op});
   let envelope;
   if(q.op==='electrum_refund_broadcast'){
    const record=current.pendingRecord??current.record;
    expect(q).toEqual({op:'electrum_refund_broadcast',raw:record.signed_tx_hex,txid:record.txid,
      wtxid:record.wtxid,fee_sat:record.fee_sat,expected_tip_hash:hash(branch.headers.at(-1))});
    current.durable=await current.beforeSend();
    const result=mode==='rejected'?{state:'rejected',txid:record.txid,code:-26}:
      {state:mode==='unknown'?'unknown':'accepted',txid:record.txid};
    envelope={version:'experimental-1',profile:profileId(branch.profile),network:'regtest',result};
   }else{
    const record=current.record;
    const pending=['mempool','mempool-witness-conflict'].includes(mode)&&record&&name===current.leg?
      [{txid:record.txid,wtxid:record.wtxid,tx_hex:record.signed_tx_hex}]:[];
    if(pending.length&&mode==='mempool-witness-conflict'){
     const signature=JSON.parse(record.request_json).signature_hex;
     const offset=record.signed_tx_hex.indexOf(signature)+12;
     expect(offset).toBeGreaterThan(12);
     const byte=(Number.parseInt(record.signed_tx_hex.slice(offset,offset+2),16)^1).toString(16).padStart(2,'0');
     const raw=record.signed_tx_hex.slice(0,offset)+byte+record.signed_tx_hex.slice(offset+2);
     pending[0]={...pending[0],wtxid:hash(raw),tx_hex:raw};
    }
    envelope=recoveryIndex(wasm,branch,current.f.now,pending,q);
    if(!envelope){res.writeHead(400);res.end();return;}
    if(q.op==='electrum_outpoint'){
     if(sequence!==1)envelope.result.tip.hash='aa'.repeat(32);
     if(mode==='unavailable')envelope.result.available=false;
    }
    if(q.op==='electrum_fee'&&mode==='expensive')envelope.result.estimate={blocks:q.blocks,sat_per_kvb:'10000'};
   }
   res.setHeader('content-type','application/json');res.end(JSON.stringify(envelope));
  });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;
 }
});
test.afterAll(async()=>{for(const server of servers)await new Promise(resolve=>server.close(resolve));});
async function setup(page,{side='SELL',role='maker',leg='first'}={}){
 const e=environment(side,role,leg),w=e.watcher(),stop=new AbortController();
 await w.run(async()=>{await e.stage(w);matureRefund(e.f,leg);stop.abort();},stop.signal);
 current={f:e.f,source:e.saved(),leg};mode='normal';sequence=1;calls.length=0;
 await page.goto('/');
 await page.exposeFunction('emergencySign',request=>{
  expect(JSON.stringify(request)).not.toMatch(/"(?:secret_hex|private_key|preimage)"/);
  const built=JSON.parse(wasm.build_swap_spend(request.context_json,request.spend_request_json));
  for(const k of ['unsigned_tx_hex','signing_pubkey','sighash','secret_hash'])expect(request[k]).toBe(built[k]);
  const scalar=n=>{const b=Buffer.alloc(32);b[31]=n;return b;};
  const n=Array.from({length:40},(_,i)=>i+1).find(n=>Buffer.from(secp256k1.getPublicKey(scalar(n),true)).toString('hex')===built.signing_pubkey);
  const signature=Buffer.from(secp256k1.sign(Buffer.from(built.sighash,'hex'),scalar(n),{prehash:false,format:'der'})).toString('hex')+'01';
  if(current.replacement){const p=JSON.parse(request.spend_request_json);const review=refundReview(current.f,leg,{fee_sat:p.fee_sat,local_fee_cap:p.local_fee_cap,local_min_net_amount:p.local_min_net_amount,signature_hex:signature});try{current.pendingRecord=JSON.parse(review.finish(current.f.now));}finally{review.free();}}
  return signature;
 });
 await page.exposeFunction('emergencySequenceChange',()=>{sequence++;});
 const configs=Object.fromEntries(['first','second'].map(n=>[n,readerConfig(e.f.legs[n],{endpoint:endpoints[n]})]));
 await page.evaluate(async({source,configs,now,fees,leg})=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
  const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join(''),key=new Uint8Array(32).fill(19),initial=structuredClone(source);
  initial.state={role:source.state.role,ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false};initial.private_material={signed_context_json:source.private_material.signed_context_json,local_author_pubkey:source.private_material.local_author_pubkey};initial.runtime={};initial.outbox=[];
  const journal=await BrowserSwapJournal.create(id,key,initial,wasm);
  window.e={wasm,journal,id,key,fees,now,leg,source,readers:{},denied:async f=>{try{await f();return false;}catch{return true;}}};
  e.readers=Object.fromEntries(Object.entries(configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,undefined,()=>e.now)]));
  await journal.withWriter(async w=>{let v=await w.read();await w.commit(v.revision,source);v=await w.read();v.snapshot.state.recovery_only=true;await w.commit(v.revision,v.snapshot);});
  e.options=()=>({backend:e.readers[leg],parameters_json:JSON.stringify(e.fees),clock:()=>e.now,approve:()=>true,signer:request=>window.emergencySign(request)});
 },{source:current.source,configs,now:e.f.now,fees,leg});
}
test('ordinary isolated emergency refund locally approves the original before an Electrum broadcast',async({page})=>{
 await setup(page);
 const candidate=await page.evaluate(async()=>e.journal.withWriter(w=>w.stageEmergencyRefund(e.options())));
 current.record=candidate.body.record;mode='unknown';
 expect(candidate.body.review.node_hint.source).toBe('electrum_outpoint_hint');
 expect(calls.some(call=>call.op.includes('broadcast'))).toBe(false);
 await page.evaluate(()=>{e.readStored=()=>new Promise((resolve,reject)=>{
  const open=indexedDB.open('purity-swap-browser-v1');
  open.onerror=reject;
  open.onsuccess=()=>{
   const db=open.result,read=db.transaction('journals').objectStore('journals').get(e.id);
   read.onerror=reject;
   read.onsuccess=()=>{db.close();resolve(JSON.stringify(read.result));};
  };
 });});
 current.beforeSend=()=>page.evaluate(()=>e.readStored());
 const outcome=await page.evaluate(async()=>e.journal.withWriter(w=>w.dispatchEmergencyRefund({backend:e.readers.first,
  fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},max_fee_sat:'2000',
  approve:async request=>{e.beforeApproval=await e.readStored();return request.operation==='BROADCAST_EMERGENCY_REFUND';},clock:()=>e.now})));
 expect(outcome).toEqual({state:'unknown',txid:candidate.txid});
 expect(current.durable).not.toBe(await page.evaluate(()=>e.beforeApproval));
 const cold=await page.evaluate(async()=>{
  const {BrowserSwapJournal}=await import('/dist/journal.js');
  e.journal.close();
  const journal=await BrowserSwapJournal.open(e.id,e.key,e.wasm);
  try{return await journal.withWriter(w=>w.dispatchEmergencyRefund({backend:e.readers.first,
    fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},max_fee_sat:'2000',
    approve:()=>{throw Error('an attempt with unknown response must only be observed');},clock:()=>e.now}));}
  finally{journal.close();}
 });
 expect(cold).toEqual({state:'unavailable',funds_authorized:false,broadcast_authorized:false});
 expect(calls.filter(call=>call.op==='electrum_refund_broadcast')).toHaveLength(1);
 expect(calls.every(call=>call.name==='first'&&['tip','electrum_positions','electrum_outpoint','electrum_fee','electrum_refund_broadcast'].includes(call.op))).toBe(true);
});
for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second'])test(`dedicated ${side} ${role} ${leg} recovery freshly signs and reopens without activating outbox`,async({page})=>{
 await setup(page,{side,role,leg});
 const result=await page.evaluate(async()=>{
  let approves=0,signs=0;const before=await e.journal.withWriter(w=>w.read());
  const candidate=await e.journal.withWriter(async w=>{
   if(typeof w.stageEmergencyRefund!=='function')throw Error('dedicated emergency staging API absent');
   const options=e.options();options.approve=r=>{approves++;if(r.operation!=='STAGE_EMERGENCY_REFUND'||r.review.origin.state_digest!==before.snapshot.private_material.recovery_origin.state_digest||!Object.isFrozen(r.review)||JSON.stringify(r).includes('signature_hex'))throw Error('approval binding');return true;};options.signer=async r=>{signs++;return window.emergencySign(r);};return w.stageEmergencyRefund(options);
  });
  const saved=await e.journal.withWriter(w=>w.read());
  const catalogue=await e.journal.withWriter(async w=>{const {BrowserSwapWatcher}=await import('/dist/watcher.js');return new BrowserSwapWatcher(w,e.source.private_material.signed_context_json,e.source.private_material.local_author_pubkey,e.wasm,e.readers,{clock:()=>e.now}).getRecoveryCandidateCatalogue();});
  if(catalogue[e.leg].candidates.length!==2||catalogue[e.leg].candidates[1].raw_hex!==candidate.raw_hex||catalogue.recovery_reactivated!==false)throw Error('incomplete emergency recovery catalogue');
  const ordinaryDenied=await e.journal.withWriter(async w=>{const v=await w.read();v.snapshot.private_material.emergency_refunds.push(candidate);return e.denied(()=>w.commit(v.revision,v.snapshot));});
  e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js'),reopened=await BrowserSwapJournal.open(e.id,e.key,e.wasm);
  const after=await reopened.withWriter(w=>w.read());reopened.close();
  return {approves,signs,ordinaryDenied,candidate,unchangedState:JSON.stringify(saved.snapshot.state)===JSON.stringify(before.snapshot.state),unchangedOutbox:JSON.stringify(saved.snapshot.outbox)===JSON.stringify(before.snapshot.outbox),isolated:after.snapshot.state.recovery_only,retained:JSON.stringify(after.snapshot.private_material)===JSON.stringify(saved.snapshot.private_material),count:saved.snapshot.private_material.emergency_refunds.length};
 });
 expect(result).toMatchObject({approves:1,signs:1,ordinaryDenied:true,unchangedState:true,unchangedOutbox:true,isolated:true,retained:true,count:1});expect(Object.keys(result.candidate).sort()).toEqual(['body','context','raw_hex','txid']);
 expect(calls.filter(c=>c.name!==leg)).toEqual([]);expect(calls.every(c=>['tip','electrum_positions','electrum_outpoint','electrum_fee'].includes(c.op))).toBe(true);
});
for(const change of ['deny','nonboolean','clock','sequence','revision','signer','wrongsignature','signer-clock','signer-sequence','cancel','closed'])test(`emergency stage refuses ${change} without a candidate or broadcast`,async({page})=>{
 await setup(page);
 const result=await page.evaluate(async change=>e.journal.withWriter(async w=>{
  const before=await w.read();const raw=()=>new Promise((resolve,reject)=>{const q=indexedDB.open('purity-swap-browser-v1');q.onsuccess=()=>{const db=q.result,tx=db.transaction('journals'),r=tx.objectStore('journals').get(e.id);tx.oncomplete=()=>{db.close();resolve(JSON.stringify(r.result));};tx.onabort=reject;};q.onerror=reject;});const beforeRaw=await raw();let signs=0,approves=0;const options=e.options(),stop=new AbortController();options.signal=stop.signal;
  options.approve=async()=>{approves++;if(change==='deny')return false;if(change==='nonboolean')return 'yes';if(change==='clock')e.now=String(BigInt(e.now)+31n);if(change==='sequence')await window.emergencySequenceChange();if(change==='revision'){const v=await w.read();await w.commit(v.revision,v.snapshot);}if(change==='cancel')stop.abort();if(change==='closed')e.journal.close();return true;};
  options.signer=async r=>{signs++;if(change==='signer')return '00';const signature=await window.emergencySign(r);if(change==='signer-sequence')await window.emergencySequenceChange();if(change==='signer-clock')e.now=String(BigInt(e.now)+31n);if(change==='wrongsignature')return signature.slice(0,20)+(signature.slice(20,22)==='00'?'01':'00')+signature.slice(22);return signature;};
  if(typeof w.stageEmergencyRefund!=='function')throw Error('dedicated emergency staging API absent');
  const denied=await e.denied(()=>w.stageEmergencyRefund(options)),after=change==='closed'?before:await w.read();return {denied,approves,signs,candidateAbsent:after.snapshot.private_material.emergency_refunds===undefined,historyUnchanged:change==='closed'?beforeRaw===await raw():JSON.stringify(after.snapshot)===JSON.stringify(before.snapshot)};
 }),change);
 expect(result).toMatchObject({denied:true,approves:1,signs:['signer','wrongsignature','signer-clock','signer-sequence'].includes(change)?1:0,candidateAbsent:true,historyUnchanged:true});expect(calls.some(c=>c.op==='electrum_refund_broadcast')).toBe(false);
});
test('positive Electrum availability and genuine backend are required before approval',async({page})=>{
 await setup(page);mode='unavailable';
 const r=await page.evaluate(async()=>e.journal.withWriter(async w=>{
  if(typeof w.stageEmergencyRefund!=='function')throw Error('dedicated emergency staging API absent');
  let grants=0,signs=0;const options=e.options();options.approve=()=>{grants++;return true;};options.signer=()=>{signs++;return '00';};
  const missing=await e.denied(()=>w.stageEmergencyRefund(options));options.backend={};const fake=await e.denied(()=>w.stageEmergencyRefund(options));options.backend=e.readers.second;const wrong=await e.denied(()=>w.stageEmergencyRefund(options));return {missing,fake,wrong,grants,signs};
 }));expect(r).toEqual({missing:true,fake:true,wrong:true,grants:0,signs:0});expect(calls.filter(c=>c.name==='second')).toEqual([]);
});

test('authenticated recovery candidate malformed hints and signature/history substitutions fail before writer takeover',async({page})=>{
 await setup(page);
 const r=await page.evaluate(async()=>{
  await e.journal.withWriter(w=>w.stageEmergencyRefund(e.options()));e.journal.close();
  const {BrowserSwapJournal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js');
  const db=await new Promise((resolve,reject)=>{const q=indexedDB.open(BROWSER_JOURNAL_DB);q.onsuccess=()=>resolve(q.result);q.onerror=reject;});
  const read=()=>new Promise((resolve,reject)=>{const q=db.transaction('journals').objectStore('journals').get(e.id);q.onsuccess=()=>resolve(q.result);q.onerror=reject;});
  const write=value=>new Promise((resolve,reject)=>{const tx=db.transaction('journals','readwrite');tx.objectStore('journals').put(value,e.id);tx.oncomplete=resolve;tx.onabort=reject;});
  const original=await read(),fromHex=v=>Uint8Array.from(v.match(/../g),x=>parseInt(x,16)),toHex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join(''),enc=new TextEncoder();
  const aad=enc.encode(JSON.stringify(['Purity/BrowserJournal/v2',e.id,original.epoch,original.revision])),key=await crypto.subtle.importKey('raw',e.key,'AES-GCM',false,['encrypt','decrypt']);
  const plain=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:fromHex(original.iv),additionalData:aad,tagLength:128},key,fromHex(original.ciphertext))));
  const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
  const mutations=[v=>v.body.review.node_hint.funds_authorized=true,v=>v.body.review.node_hint.source='forged',v=>v.body.review.node_hint.extra='forbidden',v=>v.raw_hex='00',v=>v.body.record.unsigned_tx_hex='00',v=>v.body.review.journal_revision='0',v=>v.body.review.origin.state_digest='00'.repeat(32),v=>v.body.review.expires_at_utc=String(BigInt(v.body.review.expires_at_utc)+1n),v=>v.body.record.request_json=JSON.stringify({...JSON.parse(v.body.record.request_json),signature_hex:'00'})];
  let refused=0,unchanged=0;
  for(const mutate of mutations){
   const changed=structuredClone(plain),candidate=changed.private_material.emergency_refunds[0];mutate(candidate);
   const tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Purity/BrowserEmergencyRefund/v1'))),bytes=enc.encode(JSON.stringify(sorted(candidate.body.review))),input=new Uint8Array(64+bytes.length);input.set(tag);input.set(tag,32);input.set(bytes,64);candidate.context=toHex(await crypto.subtle.digest('SHA-256',input));
   const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=toHex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad,tagLength:128},key,enc.encode(JSON.stringify(changed)))),record={...original,iv:toHex(iv),ciphertext};await write(record);
   const j=await BrowserSwapJournal.open(e.id,e.key,e.wasm);if(await e.denied(()=>j.withWriter(()=>{})))refused++;j.close();if(JSON.stringify(await read())===JSON.stringify(record))unchanged++;
  }
  await write(original);db.close();const j=await BrowserSwapJournal.open(e.id,e.key,e.wasm);const valid=await j.withWriter(w=>w.read());j.close();return {refused,unchanged,count:valid.snapshot.private_material.emergency_refunds.length};
 });expect(r).toEqual({refused:9,unchanged:9,count:1});
});

test('expired callback scope cannot leave a signer or append alive after the writer returns',async({page})=>{
 await setup(page);
 const r=await page.evaluate(async()=>{
  let grants=0,signs=0;
  await e.journal.withWriter(w=>{const options=e.options();options.approve=()=>{grants++;return true;};options.signer=()=>{signs++;return '00';};e.pending=w.stageEmergencyRefund(options);e.pending.catch(()=>{});});
  const denied=await e.denied(()=>e.pending),after=await e.journal.withWriter(w=>w.read());return {denied,grants,signs,absent:after.snapshot.private_material.emergency_refunds===undefined};
 });expect(r).toEqual({denied:true,grants:0,signs:0,absent:true});
});

for(const change of ['initial-skew','reader-expired'])test(`independent UTC clocks refuse ${change} before calling signer`,async({page})=>{
 await setup(page);
 const r=await page.evaluate(async change=>e.journal.withWriter(async w=>{
  const original=e.now,options=e.options();let grants=0,signs=0;
  options.clock=()=>change==='initial-skew'?String(BigInt(original)-1n):original;
  options.approve=()=>{grants++;if(change==='reader-expired')e.now=String(BigInt(original)+31n);return true;};
  options.signer=async request=>{signs++;return window.emergencySign(request);};
  const denied=await e.denied(()=>w.stageEmergencyRefund(options));return {denied,grants,signs,absent:(await w.read()).snapshot.private_material.emergency_refunds===undefined};
 }),change);expect(r).toEqual({denied:true,grants:change==='initial-skew'?0:1,signs:0,absent:true});
});

for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second'])test(`isolated ${side} ${role} ${leg} dispatch persists a fresh approved attempt before HTTP and reopens without sending`,async({page})=>{
 await setup(page,{side,role,leg});
 const candidate=await page.evaluate(async()=>{e.candidate=await e.journal.withWriter(w=>w.stageEmergencyRefund(e.options()));return e.candidate;});current.record=candidate.body.record;
 current.beforeSend=()=>page.evaluate(async()=>{
  const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-swap-browser-v1');q.onsuccess=()=>resolve(q.result);q.onerror=reject;});
  const row=await new Promise((resolve,reject)=>{const q=db.transaction('journals').objectStore('journals').get(e.id);q.onsuccess=()=>resolve(q.result);q.onerror=reject;});db.close();
  const fromHex=h=>Uint8Array.from(h.match(/../g),x=>parseInt(x,16)),key=await crypto.subtle.importKey('raw',e.key,'AES-GCM',false,['decrypt']);
  const saved=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:fromHex(row.iv),additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserJournal/v2',e.id,row.epoch,row.revision])),tagLength:128},key,fromHex(row.ciphertext))));
  return {attempts:saved.private_material.emergency_refund_attempts.length,deliveries:saved.private_material.emergency_refund_deliveries?.length??0,context:saved.private_material.emergency_refund_attempts[0].body.candidate_context,isolated:saved.state.recovery_only,approved:e.dispatchApproved===true,raw:saved.private_material.emergency_refund_attempts[0].body.assessment.record.signed_tx_hex};
 });
 mode=side==='SELL'?(role==='maker'?'unknown':'rejected'):'normal';
 const r=await page.evaluate(async()=>e.journal.withWriter(async w=>{
  if(typeof w.dispatchEmergencyRefund!=='function')throw Error('dedicated emergency dispatch absent');
  const before=await w.read();e.dispatchApproved=false;let grants=0;const options={backend:e.readers[e.leg],fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},max_fee_sat:'1500',clock:()=>e.now,approve:r=>{grants++;if(r.operation!=='BROADCAST_EMERGENCY_REFUND'||r.review.candidate_context!==e.candidate.context||!Object.isFrozen(r.review)||r.context===e.candidate.context)throw Error('staging reused as broadcast');e.dispatchApproved=true;return true;}};
  const result=await w.dispatchEmergencyRefund(options),after=await w.read(),injection=structuredClone(after.snapshot);injection.private_material.emergency_refund_attempts.push(injection.private_material.emergency_refund_attempts[0]);
  const injectionDenied=await e.denied(()=>w.commit(after.revision,injection));e.saved=after.snapshot;return {before:before.snapshot,after:after.snapshot,result,grants,injectionDenied};
 }));
 expect(r.grants).toBe(1);expect(r.injectionDenied).toBe(true);expect(r.result.state).toBe(mode==='normal'?'accepted':mode);expect(current.durable).toEqual({attempts:1,deliveries:0,context:candidate.context,isolated:true,approved:true,raw:current.record.signed_tx_hex});
 expect(r.after.state).toEqual(r.before.state);expect(r.after.runtime).toEqual(r.before.runtime);expect(r.after.outbox).toEqual(r.before.outbox);expect(r.after.private_material.emergency_refunds).toEqual(r.before.private_material.emergency_refunds);expect(r.after.private_material.emergency_refund_deliveries[0].result).toEqual(r.result);
 const reloaded=await page.evaluate(async()=>{e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js');e.journal=await BrowserSwapJournal.open(e.id,e.key,e.wasm);const v=await e.journal.withWriter(w=>w.read());return {before:e.saved,after:v.snapshot};});expect(reloaded.after).toEqual(reloaded.before);
 expect(calls.filter(c=>c.op==='electrum_refund_broadcast')).toEqual([{name:leg,op:'electrum_refund_broadcast'}]);expect(calls.filter(c=>c.name!==leg)).toEqual([]);
});

for(const change of ['deny','nonboolean','clock','reader-clock','sequence','revision','storage','cancel','closed'])test(`isolated dispatch rejects ${change} without a network send`,async({page})=>{
 await setup(page);current.record=(await page.evaluate(()=>e.journal.withWriter(w=>w.stageEmergencyRefund(e.options())))).body.record;
 const r=await page.evaluate(async change=>e.journal.withWriter(async w=>{
  if(typeof w.dispatchEmergencyRefund!=='function')throw Error('dedicated emergency dispatch absent');
  const before=await w.read(),original=e.now;let grants=0;const stop=new AbortController(),encrypt=crypto.subtle.encrypt.bind(crypto.subtle);
  const options={backend:e.readers[e.leg],fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},max_fee_sat:'1500',clock:()=>change==='reader-clock'?original:e.now,signal:stop.signal,approve:async()=>{grants++;if(change==='deny')return false;if(change==='nonboolean')return 'yes';if(change==='clock'||change==='reader-clock')e.now=String(BigInt(e.now)+31n);if(change==='sequence')await window.emergencySequenceChange();if(change==='revision'){const v=await w.read();await w.commit(v.revision,v.snapshot);}if(change==='storage')crypto.subtle.encrypt=()=>Promise.reject(Error('actual crypto storage failure'));if(change==='cancel')stop.abort();if(change==='closed')e.journal.close();return true;}};
  try{const denied=await e.denied(()=>w.dispatchEmergencyRefund(options));return {denied,grants,attemptAbsent:change==='closed'||(await w.read()).snapshot.private_material.emergency_refund_attempts===undefined};}finally{crypto.subtle.encrypt=encrypt;}
 }),change);expect(r).toEqual({denied:true,grants:1,attemptAbsent:true});expect(calls.some(c=>c.op==='electrum_refund_broadcast')).toBe(false);
});

test('isolated dispatch rejects fee cap, fee quote and unavailable Electrum output before approval',async({page})=>{
 await setup(page);current.record=(await page.evaluate(()=>e.journal.withWriter(w=>w.stageEmergencyRefund(e.options())))).body.record;
 const run=cap=>page.evaluate(async cap=>e.journal.withWriter(async w=>{if(typeof w.dispatchEmergencyRefund!=='function')throw Error('dedicated emergency dispatch absent');let grants=0;const denied=await e.denied(()=>w.dispatchEmergencyRefund({backend:e.readers.first,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},max_fee_sat:cap,clock:()=>e.now,approve:()=>{grants++;return true;}}));return {denied,grants};}),cap);
 expect(await run('999')).toEqual({denied:true,grants:0});mode='expensive';expect(await run('1500')).toEqual({denied:true,grants:0});mode='unavailable';expect(await run('1500')).toEqual({denied:true,grants:0});expect(calls.some(c=>c.op==='electrum_refund_broadcast')).toBe(false);
});

for(const observed of ['mempool','confirmed'])test(`isolated ${observed} refund only returns an observation without approval or send`,async({page})=>{
 await setup(page);current.record=(await page.evaluate(()=>e.journal.withWriter(w=>w.stageEmergencyRefund(e.options())))).body.record;
 if(observed==='mempool')mode='mempool';else mineFundingObservation(current.f,'first',{funding:false,spend:{raw:current.record.signed_tx_hex,txid:current.record.txid}});
 calls.length=0;
 const r=await page.evaluate(async()=>e.journal.withWriter(async w=>{let grants=0;const result=await w.dispatchEmergencyRefund({backend:e.readers.first,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},max_fee_sat:'1500',clock:()=>e.now,approve:()=>{grants++;return true;}});return {result,grants,absent:(await w.read()).snapshot.private_material.emergency_refund_attempts===undefined};}));
 expect(r).toEqual({result:{state:'observed_spend',txid:current.record.txid,source:observed==='mempool'?'mempool_hint':'confirmed_proof',funds_authorized:false,broadcast_authorized:false},grants:0,absent:true});
 expect(calls.filter(c=>c.op==='electrum_outpoint')).toHaveLength(1);
 expect(calls.every(c=>c.name==='first'&&['tip','electrum_positions','electrum_outpoint'].includes(c.op))).toBe(true);
});

test('a pending refund with the original txid and another witness leaves approval and broadcast disabled',async({page})=>{
 await setup(page);current.record=(await page.evaluate(()=>e.journal.withWriter(w=>w.stageEmergencyRefund(e.options())))).body.record;
 mode='mempool-witness-conflict';
 const result=await page.evaluate(async()=>e.journal.withWriter(async w=>{
  let grants=0;
  const result=await w.dispatchEmergencyRefund({backend:e.readers.first,
   fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},
   max_fee_sat:'1500',clock:()=>e.now,approve:()=>{grants++;return true;}});
  return {result,grants,attempts:(await w.read()).snapshot.private_material.emergency_refund_attempts??[]};
 }));
 expect(result).toEqual({result:{state:'unavailable',funds_authorized:false,broadcast_authorized:false},grants:0,attempts:[]});
 expect(calls.filter(c=>c.op==='electrum_refund_broadcast')).toEqual([]);
});

test('post-send storage failure retains one unresolved attempt and cold open does not send again',async({page})=>{
 await setup(page);current.record=(await page.evaluate(()=>e.journal.withWriter(w=>w.stageEmergencyRefund(e.options())))).body.record;mode='unknown';current.beforeSend=()=>true;
 await page.exposeFunction('emergencyConfirmPending',()=>{mode='mempool';});
 const r=await page.evaluate(async()=>{
  let grants=0;const contexts=[],options={backend:e.readers.first,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},max_fee_sat:'1500',clock:()=>e.now,approve:r=>{grants++;contexts.push(r.context);return true;}};
  const failed=await e.journal.withWriter(async w=>{let calls=0;const original=crypto.subtle.encrypt.bind(crypto.subtle);crypto.subtle.encrypt=(...args)=>++calls===2?Promise.reject(Error('post-send crypto failure')):original(...args);try{return {denied:await e.denied(()=>w.dispatchEmergencyRefund(options)),snapshot:(await w.read()).snapshot};}finally{crypto.subtle.encrypt=original;}});
  e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js');e.journal=await BrowserSwapJournal.open(e.id,e.key,e.wasm);const reopened=await e.journal.withWriter(w=>w.read());
  const reconciled=await e.journal.withWriter(w=>w.dispatchEmergencyRefund(options));await window.emergencyConfirmPending();const observed=await e.journal.withWriter(w=>w.dispatchEmergencyRefund(options));const final=await e.journal.withWriter(w=>w.read());return {failed,reopened,final,grants,contexts,reconciled,observed};
 });
 expect(r.failed.denied).toBe(true);
 expect(r.failed.snapshot.private_material.emergency_refund_attempts).toHaveLength(1);
 expect(r.failed.snapshot.private_material.emergency_refund_deliveries).toBeUndefined();
 expect(r.reopened.snapshot).toEqual(r.failed.snapshot);
 expect(r.reconciled).toEqual({state:'unavailable',funds_authorized:false,broadcast_authorized:false});
 expect(r.observed).toEqual({state:'observed_spend',txid:current.record.txid,source:'mempool_hint',funds_authorized:false,broadcast_authorized:false});
 expect(r.grants).toBe(1);expect(r.contexts).toHaveLength(1);
 expect(r.final.snapshot).toEqual(r.reopened.snapshot);
 expect(calls.filter(c=>c.op==='electrum_refund_broadcast')).toHaveLength(1);
});

test('an unawaited dispatch cannot request approval or send after the writer callback ends',async({page})=>{
 await setup(page);current.record=(await page.evaluate(()=>e.journal.withWriter(w=>w.stageEmergencyRefund(e.options())))).body.record;
 const r=await page.evaluate(async()=>{let grants=0;await e.journal.withWriter(w=>{e.pending=w.dispatchEmergencyRefund({backend:e.readers.first,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},max_fee_sat:'1500',clock:()=>e.now,approve:()=>{grants++;return true;}});e.pending.catch(()=>{});});return {denied:await e.denied(()=>e.pending),grants,absent:(await e.journal.withWriter(w=>w.read())).snapshot.private_material.emergency_refund_attempts===undefined};});expect(r).toEqual({denied:true,grants:0,absent:true});expect(calls.some(c=>c.op==='electrum_refund_broadcast')).toBe(false);
});

test('authenticated dispatch attempts and delivery modifications fail before cold writer takeover',async({page})=>{
 await setup(page);current.record=(await page.evaluate(()=>e.journal.withWriter(w=>w.stageEmergencyRefund(e.options())))).body.record;mode='unknown';current.beforeSend=()=>true;
 const r=await page.evaluate(async()=>{
  await e.journal.withWriter(w=>w.dispatchEmergencyRefund({backend:e.readers.first,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},max_fee_sat:'1500',clock:()=>e.now,approve:()=>true}));e.journal.close();
  const {BrowserSwapJournal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js'),db=await new Promise((resolve,reject)=>{const q=indexedDB.open(BROWSER_JOURNAL_DB);q.onsuccess=()=>resolve(q.result);q.onerror=reject;});
  const read=()=>new Promise((resolve,reject)=>{const q=db.transaction('journals').objectStore('journals').get(e.id);q.onsuccess=()=>resolve(q.result);q.onerror=reject;}),write=v=>new Promise((resolve,reject)=>{const t=db.transaction('journals','readwrite');t.objectStore('journals').put(v,e.id);t.oncomplete=resolve;t.onabort=reject;});
  const original=await read(),fromHex=v=>Uint8Array.from(v.match(/../g),x=>parseInt(x,16)),toHex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join(''),enc=new TextEncoder(),aad=enc.encode(JSON.stringify(['Purity/BrowserJournal/v2',e.id,original.epoch,original.revision])),key=await crypto.subtle.importKey('raw',e.key,'AES-GCM',false,['encrypt','decrypt']);
  const plain=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:fromHex(original.iv),additionalData:aad,tagLength:128},key,fromHex(original.ciphertext))));
  const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
  const mutations=[(a,d)=>a.body.assessment.node_hint.funds_authorized=true,(a,d)=>a.body.node_hint.broadcast_authorized=true,(a,d)=>a.body.max_fee_sat='999',(a,d)=>a.body.assessment.required_fee_sat='0',(a,d)=>a.body.journal_revision='0',(a,d)=>a.body.candidate_context='00'.repeat(32),(a,d)=>a.body.expires_at_utc=String(BigInt(a.body.expires_at_utc)+1n),(a,d)=>a.body.assessment.record.signed_tx_hex='00',(a,d)=>d.result.txid='00'.repeat(32),(a,d)=>a.body.extra='forbidden'];
  let refused=0,unchanged=0;
  for(const mutate of mutations){const changed=structuredClone(plain),a=changed.private_material.emergency_refund_attempts[0],d=changed.private_material.emergency_refund_deliveries[0];mutate(a,d);const tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Purity/BrowserEmergencyRefundDispatch/v1'))),bytes=enc.encode(JSON.stringify(sorted(a.body))),input=new Uint8Array(64+bytes.length);input.set(tag);input.set(tag,32);input.set(bytes,64);a.context=toHex(await crypto.subtle.digest('SHA-256',input));d.attempt_context=a.context;
   const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=toHex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad,tagLength:128},key,enc.encode(JSON.stringify(changed)))),row={...original,iv:toHex(iv),ciphertext};await write(row);const journal=await BrowserSwapJournal.open(e.id,e.key,e.wasm);if(await e.denied(()=>journal.withWriter(()=>{})))refused++;journal.close();if(JSON.stringify(await read())===JSON.stringify(row))unchanged++;}
  await write(original);db.close();const journal=await BrowserSwapJournal.open(e.id,e.key,e.wasm);const valid=await journal.withWriter(w=>w.read());journal.close();return {refused,unchanged,attempts:valid.snapshot.private_material.emergency_refund_attempts.length};
 });expect(r).toEqual({refused:10,unchanged:10,attempts:1});expect(calls.filter(c=>c.op==='electrum_refund_broadcast')).toHaveLength(1);
});

for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second'])test(`replacement ${side} ${role} ${leg} retains predecessor and durably dispatches with new approval`,async({page})=>{
 await setup(page,{side,role,leg});
 const initial=await page.evaluate(()=>{e.fees.fee_sat='500';return e.journal.withWriter(w=>w.stageEmergencyRefund(e.options()));});current.record=initial.body.record;current.replacement=true;
 current.beforeSend=()=>page.evaluate(async()=>{const db=await new Promise(resolve=>{const q=indexedDB.open('purity-swap-browser-v1');q.onsuccess=()=>resolve(q.result);});const row=await new Promise(resolve=>{const q=db.transaction('journals').objectStore('journals').get(e.id);q.onsuccess=()=>resolve(q.result);});db.close();const hex=h=>Uint8Array.from(h.match(/../g),x=>parseInt(x,16)),key=await crypto.subtle.importKey('raw',e.key,'AES-GCM',false,['decrypt']),saved=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:hex(row.iv),additionalData:new TextEncoder().encode(JSON.stringify(['Purity/BrowserJournal/v2',e.id,row.epoch,row.revision])),tagLength:128},key,hex(row.ciphertext))));return {candidates:saved.private_material.emergency_refunds.length,attempts:saved.private_material.emergency_refund_attempts.length,isolated:saved.state.recovery_only};});
 const result=await page.evaluate(async()=>{
  let stages=0,sends=0,signs=0;const policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};
  const next=await e.journal.withWriter(async w=>{
   if(typeof w.stageRefundReplacement!=='function')throw Error('refund replacement API absent');
   const o=e.options();o.parameters_json=JSON.stringify({...e.fees,fee_sat:'1000'});o.min_fee_increment_sat='100';o.fee_policy=policy;
   o.approve=r=>{stages++;if(r.operation!=='STAGE_REFUND_REPLACEMENT'||!Object.isFrozen(r.review)||r.review.package_hint!==null||r.review.node_hint.source!=='electrum_outpoint_hint')throw Error('replacement approval');return true;};o.signer=async r=>{signs++;return window.emergencySign(r);};return w.stageRefundReplacement(o);
  });
  const outcome=await e.journal.withWriter(w=>w.dispatchEmergencyRefund({backend:e.readers[e.leg],fee_policy:policy,max_fee_sat:'1000',clock:()=>e.now,approve:r=>{sends++;if(r.operation!=='BROADCAST_REFUND_REPLACEMENT')throw Error('separate broadcast approval');return true;}}));
  const saved=await e.journal.withWriter(w=>w.read());e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js'),j=await BrowserSwapJournal.open(e.id,e.key,e.wasm),cold=await j.withWriter(w=>w.read());j.close();
  return {stages,sends,signs,outcome,next,retained:JSON.stringify(saved.snapshot)===JSON.stringify(cold.snapshot),isolated:cold.snapshot.state.recovery_only,count:cold.snapshot.private_material.emergency_refunds.length,acked:cold.snapshot.outbox.some(a=>a.acknowledged)};
 });
 expect(result).toMatchObject({stages:1,sends:1,signs:1,outcome:{state:'accepted'},retained:true,isolated:true,count:2,acked:false});expect(result.next.body.review.predecessor.txid).toBe(initial.txid);expect(result.next.txid).not.toBe(initial.txid);expect(current.durable).toEqual({candidates:2,attempts:1,isolated:true});expect(calls.filter(c=>c.op==='electrum_refund_broadcast')).toHaveLength(1);expect(calls.filter(c=>c.name!==leg)).toEqual([]);
});
for(const fault of ['pending-predecessor','fee-too-small','tip-changed','clock','decline','cancel','signer-tip','signer-fee','fee-quote','unknown-spender'])test(`replacement rejects ${fault} without losing prior history`,async({page})=>{
 await setup(page);const old=await page.evaluate(()=>{e.fees.fee_sat='500';return e.journal.withWriter(w=>w.stageEmergencyRefund(e.options()));});current.record=old.body.record;current.replacement=true;
 if(fault==='pending-predecessor')mode='mempool';
 if(fault==='unknown-spender'){
  const spending=refundReview(current.f,'first',refundRequest(current.f,'first',{fee_sat:'750'}).request);
  try{current.record=JSON.parse(spending.finish(current.f.now));}finally{spending.free();}
  mode='mempool';
 }
 await page.exposeFunction('replacementFault',()=>{
  if(fault==='tip-changed'||fault==='signer-tip')sequence++;
  if(fault==='signer-fee')mode='expensive';
 });
 const r=await page.evaluate(async fault=>e.journal.withWriter(async w=>{
  if(typeof w.stageRefundReplacement!=='function')throw Error('refund replacement API absent');const before=await w.read();let approvals=0,signs=0;const c=new AbortController(),o=e.options();o.signal=c.signal;o.parameters_json=JSON.stringify({...e.fees,fee_sat:fault==='fee-too-small'?'599':'1000'});o.min_fee_increment_sat='100';o.fee_policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:fault==='fee-quote'};
  o.approve=async()=>{approvals++;if(fault==='tip-changed')await window.replacementFault();if(fault==='clock')e.now=String(BigInt(e.now)+31n);if(fault==='cancel')c.abort();return fault!=='decline';};
  o.signer=async request=>{signs++;const sig=await window.emergencySign(request);if(['signer-tip','signer-fee'].includes(fault))await window.replacementFault();return sig;};
  const denied=await e.denied(()=>w.stageRefundReplacement(o));return {denied,approvals,signs,same:JSON.stringify((await w.read()).snapshot)===JSON.stringify(before.snapshot)};
 }),fault);expect(r.denied).toBe(true);expect(r.same).toBe(true);expect(calls.filter(c=>c.op==='electrum_refund_broadcast')).toEqual([]);
});

for(const fault of ['fee-quote','sequence','clock','cancel','decline'])test(`replacement broadcast refuses ${fault} after staging without a send`,async({page})=>{
 await setup(page);const old=await page.evaluate(()=>{e.fees.fee_sat='500';return e.journal.withWriter(w=>w.stageEmergencyRefund(e.options()));});current.record=old.body.record;current.replacement=true;
 await page.evaluate(()=>e.journal.withWriter(w=>w.stageRefundReplacement({...e.options(),parameters_json:JSON.stringify({...e.fees,fee_sat:'1000'}),min_fee_increment_sat:'100',fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}})));
 await page.exposeFunction('dispatchReplacementFault',()=>{if(fault==='fee-quote')mode='expensive';if(fault==='sequence')sequence++;});
 const r=await page.evaluate(async fault=>e.journal.withWriter(async w=>{const before=await w.read(),stop=new AbortController();let grants=0;const denied=await e.denied(()=>w.dispatchEmergencyRefund({backend:e.readers[e.leg],max_fee_sat:'1000',fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},clock:()=>e.now,signal:stop.signal,approve:async()=>{grants++;await window.dispatchReplacementFault();if(fault==='clock')e.now=String(BigInt(e.now)+31n);if(fault==='cancel')stop.abort();return fault!=='decline';}}));return {denied,grants,same:JSON.stringify(before.snapshot)===JSON.stringify((await w.read()).snapshot)};}),fault);
 expect(r).toEqual({denied:true,grants:1,same:true});expect(calls.filter(c=>c.op==='electrum_refund_broadcast')).toEqual([]);
});

test('cold replacement history rejects changed predecessor, package, increment and policy even after authenticated re-encryption and rehash',async({page})=>{
 await setup(page);const old=await page.evaluate(()=>{e.fees.fee_sat='500';return e.journal.withWriter(w=>w.stageEmergencyRefund(e.options()));});current.record=old.body.record;current.replacement=true;
 await page.evaluate(()=>e.journal.withWriter(w=>w.stageRefundReplacement({...e.options(),parameters_json:JSON.stringify({...e.fees,fee_sat:'1000'}),min_fee_increment_sat:'100',fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}})));
 const r=await page.evaluate(async()=>{
  e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js'),db=await new Promise(resolve=>{const q=indexedDB.open('purity-swap-browser-v1');q.onsuccess=()=>resolve(q.result);});
  const read=()=>new Promise(resolve=>{const q=db.transaction('journals').objectStore('journals').get(e.id);q.onsuccess=()=>resolve(q.result);}),write=v=>new Promise((resolve,reject)=>{const t=db.transaction('journals','readwrite');t.objectStore('journals').put(v,e.id);t.oncomplete=resolve;t.onabort=reject;});
  const row=await read(),hex=h=>Uint8Array.from(h.match(/../g),x=>parseInt(x,16)),out=v=>Array.from(new Uint8Array(v),x=>x.toString(16).padStart(2,'0')).join(''),enc=new TextEncoder(),aad=enc.encode(JSON.stringify(['Purity/BrowserJournal/v2',e.id,row.epoch,row.revision])),key=await crypto.subtle.importKey('raw',e.key,'AES-GCM',false,['encrypt','decrypt']),plain=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:hex(row.iv),additionalData:aad,tagLength:128},key,hex(row.ciphertext))));
  const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
  const changes=[v=>v.predecessor.txid='aa'.repeat(32),v=>v.predecessor.raw_hex='00',v=>v.predecessor.fee_sat='1',v=>v.predecessor.extra='bad',v=>v.package_hint={source:'core_mempool_package_hint'},v=>v.node_hint.source='core_outpoint_hint',v=>v.node_hint.node_version='310100',v=>v.node_hint.chain_utxo.confirmations='0',v=>v.node_hint.tip_hash='aa'.repeat(32),v=>v.node_hint.funds_authorized=true,v=>v.min_fee_increment_sat='0',v=>v.min_fee_increment_sat='501',v=>v.fee_policy.extra='bad',v=>{v.fee_policy.min_sat_per_kvb='10000';v.fee_policy.max_sat_per_kvb='20000';}];
  let refused=0,unchanged=0;
  for(const change of changes){const p=structuredClone(plain),c=p.private_material.emergency_refunds[1];change(c.body.review);const tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Purity/BrowserRefundReplacement/v1'))),bytes=enc.encode(JSON.stringify(sorted(c.body.review))),input=new Uint8Array(64+bytes.length);input.set(tag);input.set(tag,32);input.set(bytes,64);c.context=out(await crypto.subtle.digest('SHA-256',input));const iv=crypto.getRandomValues(new Uint8Array(12)),changed={...row,iv:out(iv),ciphertext:out(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad,tagLength:128},key,enc.encode(JSON.stringify(p))))};await write(changed);const j=await BrowserSwapJournal.open(e.id,e.key,e.wasm);if(await e.denied(()=>j.withWriter(()=>{})))refused++;j.close();if(JSON.stringify(changed)===JSON.stringify(await read()))unchanged++;}
  await write(row);db.close();return {refused,unchanged,count:changes.length};
 });expect(r.refused).toBe(r.count);expect(r.unchanged).toBe(r.count);expect(calls.filter(c=>c.op==='electrum_refund_broadcast')).toEqual([]);
});

test('ordinary queued native refund is an exact protected replacement root without emergency predecessor',async({page})=>{
 await setup(page);const old=await page.evaluate(()=>{e.fees.fee_sat='500';return e.journal.withWriter(w=>w.stageEmergencyRefund(e.options()));});current.record=old.body.record;current.replacement=true;
 const r=await page.evaluate(async record=>{
  e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js'),id='ab'.repeat(32),initial=structuredClone(e.source);initial.state={role:e.source.state.role,ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false};initial.private_material={signed_context_json:e.source.private_material.signed_context_json,local_author_pubkey:e.source.private_material.local_author_pubkey};initial.runtime={};initial.outbox=[];
  const j=await BrowserSwapJournal.create(id,e.key,initial,e.wasm),candidate=await j.withWriter(async w=>{let v=await w.read();const source=structuredClone(e.source);source.private_material.queued_refund={format:'purity-browser-refund-queue-v1',writer_epoch:w.epoch,queued_at_utc:e.now,record};source.outbox.push({action_id:'refund:'+record.txid,kind:'BROADCAST_REFUND',payload:{type:'BROADCAST_REFUND',txid:record.txid,raw_hex:record.signed_tx_hex},acknowledged:false});await w.commit(v.revision,source);v=await w.read();v.snapshot.state.recovery_only=true;await w.commit(v.revision,v.snapshot);return w.stageRefundReplacement({...e.options(),parameters_json:JSON.stringify({...e.fees,fee_sat:'1000'}),min_fee_increment_sat:'100',fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}});});const saved=await j.withWriter(w=>w.read());j.close();const cold=await BrowserSwapJournal.open(id,e.key,e.wasm),after=await cold.withWriter(w=>w.read());cold.close();return {candidate,count:after.snapshot.private_material.emergency_refunds.length,queued:JSON.stringify(after.snapshot.private_material.queued_refund.record)===JSON.stringify(record),retained:JSON.stringify(after.snapshot)===JSON.stringify(saved.snapshot),isolated:after.snapshot.state.recovery_only};
 },old.body.record);expect(r).toMatchObject({count:1,queued:true,retained:true,isolated:true});expect(r.candidate.body.review.predecessor).toMatchObject({kind:'ordinary',txid:old.txid,raw_hex:old.raw_hex});expect(calls.filter(c=>c.op==='electrum_refund_broadcast')).toEqual([]);
});

test('emergency staging source guard refuses owner change after encryption before refund checkpoint',async({page})=>{await setup(page);const result=await page.evaluate(async()=>e.journal.withWriter(async writer=>{const before=await writer.read(),encrypt=crypto.subtle.encrypt;let changed=false,refreshes=0,denied=false;crypto.subtle.encrypt=async function(algorithm,...args){const value=await encrypt.call(this,algorithm,...args);if(new TextDecoder().decode(algorithm.additionalData??new Uint8Array()).startsWith('["Purity/BrowserJournal/v2"'))changed=true;return value;};try{await writer.stageEmergencyRefund(e.options(),{check:()=>{if(changed)throw Error('owner changed');},refresh:async()=>{refreshes++;if(changed)throw Error('owner changed');}});}catch{denied=true;}finally{crypto.subtle.encrypt=encrypt;}return {changed,refreshed:refreshes>0,denied,unchanged:JSON.stringify(await writer.read())===JSON.stringify(before)};}));expect(result).toEqual({changed:true,refreshed:true,denied:true,unchanged:true});});
