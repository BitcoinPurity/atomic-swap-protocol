import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {createRequire} from 'node:module';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {firstRevealInputs} from '../helpers/first-reveal.mjs';
import {recoveryIndexFixture} from '../helpers/recovery-index.mjs';
import {electrumEvidence,hash} from '../helpers/browser-chain.mjs';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof BrowserSwapWatcher.prototype.getRecoveryReview,'function'));
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const stateDigest=v=>{const tag=createHash('sha256').update('Purity/LocalRecoveryState/v1').digest();return createHash('sha256').update(tag).update(tag).update(JSON.stringify(canonical(v))).digest('hex');};
async function initial(side='SELL',party='maker',leg='first'){
 const e=environment(side,party,leg),w=e.watcher(),stop=new AbortController();await w.run(async()=>{await e.stage(w);stop.abort();},stop.signal);
 const peer=leg==='first'?'second':'first',notice=firstRevealInputs(e.f).risk[peer+'_notice'];
 if(leg==='first')mineFundingObservation(e.f,'first');mineFundingObservation(e.f,'second');
 const indexed=recoveryIndexFixture(wasm,e);e.calls.length=0;
 return {...e,...indexed,peer,notice,review:signal=>e.watcher().getRecoveryReview(JSON.stringify(notice),signal)};
}
test('joint recovery rechecks both Electrum scopes and carries no node claims or broadcast permission',async()=>{
 const e=await initial(),before=await e.writer.read();
 const model=Object.fromEntries(['first','second'].map(name=>{
  const b=e.f.legs[name],hashes=b.headers.map(hash),verified=JSON.parse(wasm.verify_browser_chain(
   JSON.stringify(b.profile),JSON.stringify(electrumEvidence(b.headers,e.f.now,[])),e.f.now,'30'));
  const funding=e.f.candidates[name].final,at=b.transactions.findIndex(row=>row.includes(funding.signed_tx_hex))+1;
  const tip={hash:verified.tip_hash,height:verified.height,chainwork:verified.chainwork,mtp:verified.mtp,
   block_time:verified.block_time,observed_at_utc:e.f.now};
  const row={txid:funding.txid,wtxid:funding.wtxid,tx_hex:funding.signed_tx_hex,
   location:{status:'confirmed',height:String(at),block_hash:hashes[at],confirmations:String(b.tipHeight-at+1)}};
  return [name,{profile:verified.profile,tip,hashes,row}];
 }));
 let invalid=false,firstPoolReads=0;
 e.onQuery((q,name)=>{
  const {profile,tip,hashes,row}=model[name];let result;
  if(q.op==='tip')result={chain:'regtest',source:'electrum',blocks:Number(tip.height),bestblockhash:tip.hash};
  else if(q.op==='electrum_positions')result={tip,tip_hash:tip.hash,tip_height:tip.height,
   positions:q.heights.map(height=>({height,block_hash:hashes[Number(height)]}))};
  else if(q.op==='electrum_script_history')result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:q.script_pubkey,
   from_height:q.from_height,next_height:String(Number(tip.height)+1),transactions:[{txid:row.txid,tx_hex:row.tx_hex,height:row.location.height,block_hash:row.location.block_hash}]};
  else if(q.op==='electrum_outpoint')result={format:'regtest-electrum-outpoint-v1',tip,txid:q.txid,vout:q.vout,script_pubkey:q.script_pubkey,
   available:true,funding:row,spender:null,spend_parent_mtp:null};
  else if(q.op==='electrum_script_transaction')result={format:'regtest-electrum-script-transaction-v1',tip,script_pubkey:q.script_pubkey,txid:q.txid,transaction:row};
  else if(q.op==='electrum_script_mempool'){
   if(name==='first')firstPoolReads++;
   result={format:'regtest-electrum-script-mempool-v1',tip:invalid&&name==='first'&&firstPoolReads>=4?{...tip,mtp:'0'}:tip,
    script_pubkey:q.script_pubkey,transactions:[]};
  }
  else assert.fail(`unexpected ${q.op}`);
  return {version:'experimental-1',network:'regtest',profile,result};
 });
 const review=await e.review();
 for(const name of ['first','second']){
  const chain=review.chains[name];assert.equal(chain.tip.source,'electrum');
  assert.equal(chain.contract.status,'confirmed_no_confirmed_spend');
  assert.deepEqual([chain.pool.node_version,chain.pool.mempool_sequence,chain.pool.rbf],[null,null,'unknown']);
 }
 assert.equal(review.broadcast_authorized,false);
 assert.deepEqual(await e.writer.read(),before);
 assert.equal(firstPoolReads,4);
 firstPoolReads=0;invalid=true;
 await assert.rejects(e.review,/Electrum recovery mempool binding mismatch/);
 assert.equal(firstPoolReads,4);
 assert.deepEqual(await e.writer.read(),before);
 assert(e.calls.every(({q})=>!('raw' in q)));
});
test('one joint review binds complete authenticated candidates, both contracts and journal without raw or effects',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await initial(side,party,leg),before=await e.writer.read(),w=e.watcher(),r=await w.getRecoveryReview(JSON.stringify(e.notice));
  assert.equal(r.format,'purity-browser-recovery-review-v1');assert.equal(r.journal_revision,before.revision);assert.equal(r.writer_epoch,'1');assert.equal(r.role,before.snapshot.state.role);assert.equal(r.state_digest,stateDigest(before.snapshot));assert.deepEqual(r.preserved_state,before.snapshot.state);
  for(const name of ['first','second']){
   const c=r.chains[name],tip=c.tip;
   assert.equal(c.contract.status,'confirmed_no_confirmed_spend');
   assert.equal(c.contract.outpoint_txid,e.f.candidates[name].final.txid);
   assert.equal(c.pool_contract.pool_transactions_supplied,'0');
   assert.equal(c.candidate_scan.candidates.length,name===leg?1:0);
   const {order,take,accept,asset_limits,now_utc}=e.f.context;
   const agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(order),JSON.stringify(take),JSON.stringify(accept),JSON.stringify(asset_limits),now_utc));
   const pool={source:'electrum_script_mempool',script_pubkey:agreement[name].script_pubkey,
    tip_hash:tip.tip_hash,tip_height:tip.height,tip_mtp:tip.mtp,tip_chainwork:tip.chainwork,node_version:null,mempool_sequence:null,
    rbf:'unknown',txids:[],wtxids:[],funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false};
   assert.deepEqual([c.pool.node_version,c.pool.mempool_sequence,c.pool.rbf],[null,null,'unknown']);
   assert.equal(c.pool.digest,createHash('sha256').update(JSON.stringify(canonical(pool))).digest('hex'));
   assert(Object.isFrozen(c.contract));
  }
  const serialized=JSON.stringify(r);assert(!serialized.includes('raw_hex'));assert(!serialized.includes('signed_tx_hex'));assert(!serialized.includes(e.f.candidates[leg].final.signed_tx_hex));assert.equal(r.new_trades_allowed,false);assert.equal(r.recovery_reactivated,false);assert(Object.isFrozen(r));assert.deepEqual(await e.writer.read(),before);assert.deepEqual(e.broadcasts.length,1);assert(e.calls.every(({q})=>!['broadcast','funding_preflight'].includes(q.op)));await assert.rejects(w.getRecoveryReview(JSON.stringify(e.notice)));
  const secondFinish=e.calls.findIndex(({name,q})=>name==='second'&&q.op==='electrum_script_history');assert(e.calls.slice(secondFinish+1).some(({name,q})=>name==='first'&&q.op==='electrum_script_mempool'));
 }
});
test('first-chain tip or pool changes while reading the second chain invalidate the combined review',async()=>{
 for(const mode of ['tip','pool']){const e=await initial();let changed=false;e.onRead((q,name)=>{if(name==='second'&&q.op==='electrum_script_history'&&!changed){changed=true;if(mode==='tip')mineFundingObservation(e.f,'first',{funding:false});else e.changePool();}});await assert.rejects(e.review());}
});
test('journal revision, plaintext state or writer takeover changes cannot escape as a review',async()=>{
 for(const mode of ['revision','state','epoch','writer']){
  const e=await initial();let changed=false;e.onRead(async(q,name)=>{if(name==='second'&&q.op==='electrum_script_history'&&!changed){changed=true;if(mode==='revision'){const v=await e.writer.read();await e.writer.commit(v.revision,v.snapshot);}if(mode==='state'){const s=e.saved();s.runtime.extra='changed';e.replace(s);}if(mode==='epoch')e.writer.epoch='2';if(mode==='writer')e.writer.check=()=>{throw Error('fenced');};}});await assert.rejects(e.review());
 }
});
test('UTC expiry, rollback and caller cancellation fail the whole window without state changes',async()=>{
 for(const mode of ['expiry','rollback','cancel']){
  const e=await initial(),before=await e.writer.read(),stop=new AbortController();let changed=false;e.onRead((q,name)=>{if(name==='second'&&q.op==='electrum_script_history'&&!changed){changed=true;if(mode==='expiry')e.f.now=String(BigInt(e.f.now)+31n);if(mode==='rollback')e.f.now=String(BigInt(e.f.now)-1n);if(mode==='cancel')stop.abort();}});await assert.rejects(e.review(stop.signal));assert.deepEqual(await e.writer.read(),before);
 }
});
test('bad or duplicate peer notice, changed READY or unbound history fail before chain queries',async()=>{
 for(const mode of ['signature','duplicate','ready','history']){
  const e=await initial();let raw=JSON.stringify(e.notice);if(mode==='signature'){e.notice.signature='00'.repeat(64);raw=JSON.stringify(e.notice);}if(mode==='duplicate')raw=raw.replace('"signature":','"signature":"bad","signature":');if(mode==='ready'){const changed=signRiskEvent(e.notice.payload.ready_events[1],b=>b.nonce='77'.repeat(32),2);e.notice=signRiskEvent(e.notice,b=>b.payload.ready_events[1]=changed,2);raw=JSON.stringify(e.notice);}if(mode==='history'){const s=e.saved();s.private_material.queued_cancel={};e.replace(s);}await assert.rejects(e.watcher().getRecoveryReview(raw));assert.deepEqual(e.calls,[]);
 }
});
test('an unmarked tip cannot fall back to local chain verification',async()=>{
 const e=await initial();
 e.onQuery((q,leg)=>{const result=e.chainQuery(q,leg);if(leg==='second'&&q.op==='tip')delete result.result.source;return result;});
 await assert.rejects(e.review(),/Electrum/);
 assert(e.calls.every(({q})=>q.op==='tip'||q.op==='electrum_positions'));
});
test('a journal change during final asynchronous pool hashing invalidates the returned state binding',async()=>{
 const e=await initial(),original=crypto.subtle.digest;let changed=false;
 crypto.subtle.digest=async function(...args){const result=await original.apply(this,args);if(!changed&&new TextDecoder().decode(args[1]).startsWith('{')&&new TextDecoder().decode(args[1]).includes('electrum_script_mempool')){changed=true;const v=await e.writer.read();await e.writer.commit(v.revision,v.snapshot);}return result;};
 try{await assert.rejects(e.review());assert.equal(changed,true);}finally{crypto.subtle.digest=original;}
});
test('initial or catalogue clock failure releases every native control before returning an error',async()=>{
 for(const failAt of [1,4]){
  const e=await initial(),s=e.saved();let created=0,freed=0,ticks=0;const verifier={...wasm,BrowserSwapState:class extends wasm.BrowserSwapState{constructor(...a){super(...a);created++;}free(){freed++;super.free();}}};
  const w=new BrowserSwapWatcher(e.writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,verifier,e.readers,{clock:()=>{if(++ticks===failAt)throw Error('clock failed');return e.f.now;}});
  await assert.rejects(w.getRecoveryReview(JSON.stringify(e.notice)));assert.equal(created,failAt===1?1:2);assert.equal(freed,created);assert.deepEqual(e.calls,[]);
 }
});

test('recovery state commitment uses JCS even for nested numeric-string and UTF-16 keys',async()=>{
 const e=await initial(),s=e.saved();s.private_material.note={'2':'two','10':'ten',nested:[{'\uE000':'bmp','💧':'pair','\n':'lf'}]};e.replace(s);
 const before=await e.writer.read(),r=await e.review(),tag=createHash('sha256').update('Purity/LocalRecoveryState/v1').digest();
 const expected=createHash('sha256').update(tag).update(tag).update(canonicalize(before.snapshot)).digest('hex');
 assert.equal(r.state_digest,expected);assert.deepEqual(await e.writer.read(),before);
});

test('joint recovery overlaps the independent snapshots and scans before rechecking both chains',async()=>{
 const e=await initial(),before=await e.writer.read(),events=[];
 for(const [leg,reader] of Object.entries(e.readers)){
  for(const method of ['getVerifiedSnapshot','getRecoveryContractObservation','getElectrumRecoveryMempoolSnapshot']){
   const original=reader[method].bind(reader);
   reader[method]=async(...args)=>{
    events.push(leg+':'+method+':start');
    const result=await original(...args);
    events.push(leg+':'+method+':end');
    return result;
   };
  }
 }
 const result=await e.review();
 const position=(leg,method,phase)=>events.indexOf(leg+':'+method+':'+phase);
 const snapshot='getVerifiedSnapshot',scan='getRecoveryContractObservation',pool='getElectrumRecoveryMempoolSnapshot';
 for(const method of [snapshot,scan]){
  assert(position('second',method,'start')<position('first',method,'end'),method+' must overlap');
 }
 assert(Math.max(position('first',snapshot,'end'),position('second',snapshot,'end'))<position('first',scan,'start'));
 const lastScan=Math.max(position('first',scan,'end'),position('second',scan,'end'));
 for(const leg of ['first','second']){
  assert(events.lastIndexOf(leg+':'+snapshot+':start')>lastScan);
  assert(position(leg,pool,'start')>lastScan);
 }
 assert.equal(result.recovery_reactivated,false);
 assert.deepEqual(await e.writer.read(),before);
});

test('a failed leg cancels the other snapshot or scan and prevents a final recovery review',async()=>{
 for(const method of ['getVerifiedSnapshot','getRecoveryContractObservation']){
  const e=await initial(),before=await e.writer.read(),ready=Promise.withResolvers(),stop=Promise.withResolvers();
  const first=e.readers.first,second=e.readers.second;
  first[method]=async()=>{
   await Promise.race([ready.promise,new Promise(resolve=>setImmediate(resolve))]);
   throw Error('first leg failed');
  };
  let siblingSignal;
  second[method]=async(...args)=>{
   siblingSignal=method==='getVerifiedSnapshot'?args[0]:args.at(-1);
   ready.resolve();
   if(!siblingSignal.aborted){
    await new Promise(resolve=>siblingSignal.addEventListener('abort',resolve,{once:true}));
   }
   stop.resolve();
   throw Error('second leg stopped');
  };
  await assert.rejects(e.review(),/first leg failed/);
  assert.equal(siblingSignal?.aborted,true,method+' must cancel the sibling');
  await stop.promise;
  assert.deepEqual(await e.writer.read(),before);
  assert.equal(e.calls.some(({q})=>q.op==='broadcast'||q.op==='funding_preflight'),false);
 }
});
