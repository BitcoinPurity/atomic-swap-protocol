import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {config} from '../helpers/browser-chain.mjs';
import {scanFixture} from '../helpers/outpoint-scan.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const script='0014'+'11'.repeat(20);

function reader(f,{transform=value=>value,clock=()=>f.now,inspect=wasm.inspect_electrum_script_history}={}){
  const calls=[];
  const backend=new BrowserChainBackend(config(),{...wasm,inspect_electrum_script_history:inspect},async(_url,options)=>{
    const q=JSON.parse(options.body);calls.push(q);
    return Response.json(transform(f.indexedEnvelope(q),q));
  },clock);
  return {backend,calls};
}

test('repeated discovery reads current history and tip each time',async()=>{
  const f=scanFixture(4),{backend,calls}=reader(f),snapshot=await backend.getVerifiedSnapshot();
  const first=await backend.discoverConfirmedScript(snapshot,script,'1');
  calls.length=0;
  const second=await backend.discoverConfirmedScript(snapshot,script,'1');
  assert.deepEqual(second,first);
  assert.deepEqual(calls,[{op:'electrum_script_history',script_pubkey:script,from_height:'1',expected_tip_hash:f.hashes[4]},{op:'tip'}]);
});

test('different scripts and different readers retain distinct discovery scope',async()=>{
  const f=scanFixture(4),one=reader(f),two=reader(f),snapshot=await one.backend.getVerifiedSnapshot();
  const result=await one.backend.discoverConfirmedScript(snapshot,script,'1');
  assert.equal(result.matches[0].spend.txid,f.spend_txid);
  const different=await one.backend.discoverConfirmedScript(snapshot,'0014'+'22'.repeat(20),'1');
  assert.deepEqual(different.matches,[]);
  await assert.rejects(()=>two.backend.discoverConfirmedScript(snapshot,script,'1'));
  assert.deepEqual(two.calls,[]);
});

test('malformed index responses are rejected and a subsequent fresh query can succeed',async()=>{
  const f=scanFixture();let malformed=true;
  const {backend,calls}=reader(f,{transform:(value,q)=>{
    if(malformed&&q.op==='electrum_script_history')value.result.next_height='4';
    return value;
  }});
  const snapshot=await backend.getVerifiedSnapshot();
  await assert.rejects(()=>backend.discoverConfirmedScript(snapshot,script,'1'));
  malformed=false;
  await backend.discoverConfirmedScript(snapshot,script,'1');
  assert.equal(calls.filter(q=>q.op==='electrum_script_history').length,2);
});

test('prior discovery cannot bypass endpoint availability, expiry, or cancellation',async()=>{
  for(const mode of ['offline','age','cancel']){
    const f=scanFixture();let offline=false,now=f.now;
    const {backend,calls}=reader(f,{clock:()=>now,transform:(value,q)=>{
      if(offline&&q.op==='electrum_script_history')throw Error('index unavailable');
      return value;
    }});
    const snapshot=await backend.getVerifiedSnapshot();
    await backend.discoverConfirmedScript(snapshot,script,'1');calls.length=0;
    const stop=new AbortController();offline=mode==='offline';
    if(mode==='age')now=String(BigInt(now)+31n);
    if(mode==='cancel')stop.abort();
    await assert.rejects(()=>backend.discoverConfirmedScript(snapshot,script,'1',stop.signal));
    assert.deepEqual(calls.map(q=>q.op),offline?['electrum_script_history']:[]);
  }
});

test('indexed transaction inspection consumes the same monotonic deadline',async(t)=>{
  const f=scanFixture();let elapsed=0;
  const {backend,calls}=reader(f,{inspect:(...args)=>{
    const result=wasm.inspect_electrum_script_history(...args);elapsed=30001;return result;
  }});
  const snapshot=await backend.getVerifiedSnapshot();calls.length=0;
  const mock=t.mock.method(performance,'now',()=>elapsed);
  try{
    await assert.rejects(()=>backend.discoverConfirmedScript(snapshot,script,'1'),/timed out/);
    assert.deepEqual(calls.map(q=>q.op),['electrum_script_history']);
  }finally{mock.mock.restore();}
});

test('reorg discovery refreshes the spend against the new indexed tip',async()=>{
  const f=scanFixture(4),{backend,calls}=reader(f),old=await backend.getVerifiedSnapshot();
  assert.equal((await backend.discoverConfirmedScript(old,script,'1')).matches[0].spend.txid,f.spend_txid);
  Object.assign(f,scanFixture());
  const current=await backend.getVerifiedSnapshot();
  assert.notEqual(current.tip.tip_hash,old.tip.tip_hash);
  await assert.rejects(()=>backend.discoverConfirmedScript(old,script,'1'));
  calls.length=0;
  assert.equal((await backend.discoverConfirmedScript(current,script,'1')).matches[0].spend,null);
  assert.equal(calls[0].expected_tip_hash,current.tip.tip_hash);
});

test('indexed transaction count remains bounded before native inspection',async()=>{
  const f=scanFixture();
  const {backend}=reader(f,{transform:(value,q)=>{
    if(q.op==='electrum_script_history')value.result.transactions=Array(16385).fill(value.result.transactions[0]);
    return value;
  },inspect:()=>assert.fail('oversized history reached the inspector')});
  const snapshot=await backend.getVerifiedSnapshot();
  await assert.rejects(()=>backend.discoverConfirmedScript(snapshot,script,'1'),/too large/);
});
