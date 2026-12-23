import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { BrowserChainBackend } from '../../web/dist/chain-backend.js';
import { config } from '../helpers/browser-chain.mjs';
import { scanFixture } from '../helpers/outpoint-scan.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const script='0014'+'11'.repeat(20);
test.beforeEach(()=>assert.equal(typeof BrowserChainBackend.prototype.discoverConfirmedScript,'function'));

function reader(f,transform=value=>value,verifier=wasm,clock=()=>f.now,source=f.indexedEnvelope){
  const calls=[];
  const fetcher=async(_url,options)=>{const request=JSON.parse(options.body);calls.push(request);return new Response(JSON.stringify(transform(source(request),request)),{headers:{'content-type':'application/json'}});};
  return {backend:new BrowserChainBackend(config(),verifier,fetcher,clock),calls};
}
test('legacy script snapshots are rejected after querying only the chain tip',async()=>{
  const f=scanFixture(4),{backend,calls}=reader(f,value=>value,wasm,()=>f.now,f.envelope);
  await assert.rejects(()=>backend.getVerifiedSnapshot(),/requires Electrum/);
  assert.deepEqual(calls,[{op:"tip"}]);
});
test('reader discovers a spent output without requesting a txid or funding notice',async()=>{
  const f=scanFixture(4),{backend,calls}=reader(f),snapshot=await backend.getVerifiedSnapshot();calls.length=0;
  const result=await backend.discoverConfirmedScript(snapshot,script,'1');
  assert.equal(result.start_height,'1');assert.equal(result.funds_authorized,false);assert.equal(result.utxo_status,'unknown');
  const output=result.matches.find(o=>o.txid===f.request.txid&&o.vout==='0');
  assert.equal(output.spend.txid,f.spend_txid);assert.equal(output.creation_height,'2');
  assert.deepEqual(calls,[{op:'electrum_script_history',script_pubkey:script,from_height:'1',expected_tip_hash:f.hashes[4]},{op:'tip'}]);
  assert(Object.isFrozen(result)&&Object.isFrozen(result.matches)&&Object.isFrozen(output)&&Object.isFrozen(output.spend));
});
test('snapshot block points bind local birthdays and reorg ancestry without trusting service height claims',async()=>{
  const f=scanFixture(),{backend,calls}=reader(f),snapshot=await backend.getVerifiedSnapshot(undefined,['1']);calls.length=0;
  const point=backend.getSnapshotBlock(snapshot,'1');
  assert.deepEqual(point,{profile:snapshot.tip.profile,height:'1',block_hash:f.hashes[1]});assert(Object.isFrozen(point));
  for(const [snap,height] of [[{...snapshot},'1'],[snapshot,'01'],[snapshot,'99']])assert.throws(()=>backend.getSnapshotBlock(snap,height));
  assert.equal(calls.length,0);
  const expired=reader(f,value=>value,wasm,()=>f.now);const old=await expired.backend.getVerifiedSnapshot(undefined,['1']);
  f.now=String(BigInt(f.now)+31n);assert.throws(()=>expired.backend.getSnapshotBlock(old,'1'));
});
test('foreign snapshots and malformed script birthdays reject before reading any block',async()=>{
  const f=scanFixture(),{backend,calls}=reader(f),snapshot=await backend.getVerifiedSnapshot();calls.length=0;
  for(const [snap,target,birthday] of [[{...snapshot},script,'1'],[snapshot,script,'0'],[snapshot,script,'5'],[snapshot,script,'01'],[snapshot,'AB','1'],[snapshot,'','1']])await assert.rejects(()=>backend.discoverConfirmedScript(snap,target,birthday));
  assert.equal(calls.length,0);
});
test('malformed indexed transactions and cancellation cannot return a partial observation',async()=>{
  for(const mode of ['malformed','cancel']){
    const f=scanFixture(),abort=new AbortController();
    const {backend,calls}=reader(f,(value,request)=>{
      if(request.op==='electrum_script_history'){
        if(mode==='cancel')abort.abort();
        else value.result.transactions[0].tx_hex+='00';
      }
      return value;
    });
    const snapshot=await backend.getVerifiedSnapshot();
    calls.length=0;
    await assert.rejects(()=>backend.discoverConfirmedScript(snapshot,script,'1',abort.signal));
    assert.deepEqual(calls.map(q=>q.op),['electrum_script_history']);
  }
});
test('a changed terminal service tip or expired local observation cannot finish discovery',async()=>{
  for(const mode of ['tip','expired']){
    const f=scanFixture();let scanned=false,now=f.now;
    const {backend}=reader(f,(value,request)=>{
      if(request.op==='electrum_script_history'){scanned=true;if(mode==='expired')now=String(BigInt(f.now)+31n);}
      return scanned&&mode==='tip'&&request.op==='tip'?{...value,result:{...value.result,bestblockhash:f.hashes[3],blocks:3}}:value;
    },wasm,()=>now);
    const snapshot=await backend.getVerifiedSnapshot();await assert.rejects(()=>backend.discoverConfirmedScript(snapshot,script,'1'));
  }
});
