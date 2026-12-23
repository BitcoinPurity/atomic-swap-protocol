import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {config,hash} from '../helpers/browser-chain.mjs';
import {scanFixture} from '../helpers/outpoint-scan.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const script='0014'+'11'.repeat(20);
const raw='0200000001'+'22'.repeat(32)+'0000000000fdffffff01e80300000000000016'+script+'00000000';
const txid=hash(raw);
async function setup(change=e=>e,{clock,timeout=30000,legacy=false}={}){
 const f=scanFixture(4),calls=[];
 const indexed=f.indexedEnvelope({op:'electrum_outpoint',txid:f.request.txid,vout:'0',script_pubkey:script,expected_tip_hash:f.hashes[4]}).result;
 const branch={profile:f.profile,headers:f.proof.headers,transactions:[[],[null,f.transaction],[],[null,indexed.spender.tx_hex]]};
 const fetcher=async(_u,o)=>{
  const q=JSON.parse(o.body);calls.push(q);
  const e=await change(legacy?f.envelope(q):recoveryIndex(wasm,branch,f.now,[{txid,wtxid:txid,tx_hex:raw}],q),q,calls);
  return new Response(typeof e==='string'?e:JSON.stringify(e),{headers:{'content-type':'application/json'}});
 };
 const b=new BrowserChainBackend({...config(),timeout_ms:timeout},wasm,fetcher,clock??(()=>f.now)),s=await b.getVerifiedSnapshot();
 calls.length=0;return {f,b,s,calls};
}
test('recovery rejects a legacy gateway before requesting any indexed data',async()=>{
 const calls=[];
 await assert.rejects(()=>setup((value,q)=>{calls.push(q);return value;},{legacy:true}),/requires Electrum/);
 assert.deepEqual(calls,[{op:'tip'}]);
});
test('recovery brackets complete confirmed script discovery and every pool transaction in one observation',async()=>{
 const r=await setup(),v=await r.b.getRecoveryScriptObservation(r.s,script,'1');
 const confirmed=v.confirmed.matches.find(m=>m.txid===r.f.request.txid);
 assert.equal(confirmed.spend.txid,r.f.spend_txid);
 assert.deepEqual(v.mempool_matches,[{txid,wtxid:txid,vout:'0',amount_sat:'1000',script_pubkey:script}]);
 assert.equal(v.mempool.transactions.length,1);assert.equal(v.mempool.transactions[0].raw_hex,raw);
 for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'])assert.equal(v[k],false);
 for(const x of [v,v.confirmed,v.confirmed.matches,confirmed,confirmed.spend,v.mempool,v.mempool.transactions,v.mempool_matches,v.mempool_matches[0]])assert(Object.isFrozen(x));
 assert.deepEqual(r.calls.map(q=>q.op),['electrum_script_mempool','electrum_script_history','electrum_script_mempool','tip']);
 assert(r.calls.filter(q=>q.op!=='tip').every(q=>q.script_pubkey===script&&q.expected_tip_hash===r.s.tip.tip_hash));
});
test('changes to script mempool membership invalidate the entire observation',async()=>{
 const r=await setup((e,q,calls)=>{
  if(q.op==='electrum_script_mempool'&&calls.filter(q=>q.op==='electrum_script_mempool').length===2)e.result.transactions=[];
  return e;
 });
 await assert.rejects(()=>r.b.getRecoveryScriptObservation(r.s,script,'1'),/observation changed/);
});
test('malformed indexed history or cancelled read returns no recovery observation',async()=>{
 for(const mode of ['malformed','cancel']){
  const abort=new AbortController(),r=await setup((e,q)=>{
   if(q.op==='electrum_script_history'){if(mode==='cancel')abort.abort();else e.result.transactions[0].tx_hex+='00';}
   return e;
  });
  await assert.rejects(()=>r.b.getRecoveryScriptObservation(r.s,script,'1',abort.signal));
  assert.equal(r.calls.filter(q=>q.op==='electrum_script_mempool').length,1);
 }
});
test('foreign snapshot and invalid scan request fail before querying a source',async()=>{
 const r=await setup();
 for(const [s,target,start] of [[{...r.s},script,'1'],[r.s,'AB','1'],[r.s,script,'0'],[r.s,script,'01'],[r.s,script,'5']])
  await assert.rejects(()=>r.b.getRecoveryScriptObservation(s,target,start));
 assert.equal(r.calls.length,0);
});
for(const warmed of [false,true])test(`indexed history and pool reads share the cumulative streamed byte quota (warm=${warmed})`,async()=>{
 let padded=false;
 const r=await setup((e,q)=>!padded?e:q.op==='electrum_script_mempool'?JSON.stringify(e).padEnd(15_800_000,' '):
  q.op==='electrum_script_history'?JSON.stringify(e).padEnd(2_000_000,' '):e);
 if(warmed)await r.b.getRecoveryScriptObservation(r.s,script,'1');
 r.calls.length=0;padded=true;
 await assert.rejects(()=>r.b.getRecoveryScriptObservation(r.s,script,'1'),/cumulative recovery read budget/);
 assert.deepEqual(r.calls.map(q=>q.op),['electrum_script_mempool','electrum_script_history','electrum_script_mempool']);
});
test('empty script retains explicit non-authority and omits unrelated mempool transactions',async()=>{
 const r=await setup(),v=await r.b.getRecoveryScriptObservation(r.s,'0014'+'aa'.repeat(20),'1');
 assert.deepEqual(v.confirmed.matches,[]);assert.deepEqual(v.mempool_matches,[]);assert.deepEqual(v.mempool.transactions,[]);
 assert.equal(v.recovery_reactivated,false);assert.equal(v.confirmed.utxo_status,'unknown');
});
test('tip changes after pool decoding and UTC rewinds during history reads cannot produce a review',async()=>{
 const r=await setup((e,q,calls)=>{if(q.op==='tip'&&calls.some(x=>x.op==='electrum_script_history'))e.result.bestblockhash='11'.repeat(32);return e;});
 await assert.rejects(()=>r.b.getRecoveryScriptObservation(r.s,script,'1'),/tip changed/);
 const f=scanFixture();let now=f.now;
 const c=await setup((e,q)=>{if(q.op==='electrum_script_history')now=String(BigInt(f.now)-1n);return e;},{clock:()=>now});
 await assert.rejects(()=>c.b.getRecoveryScriptObservation(c.s,script,'1'),/clock/);
});
test('indexed history and pool reads use one deadline rather than resetting per operation',async()=>{
 const r=await setup(async(e,q)=>{if(q.op!=='tip'&&q.op!=='electrum_positions')await new Promise(resolve=>setTimeout(resolve,80));return e;},{timeout:200});
 await assert.rejects(()=>r.b.getRecoveryScriptObservation(r.s,script,'1'),/cancelled or timed out/);
 assert.equal(r.calls.filter(q=>q.op==='tip').length,0);
});
