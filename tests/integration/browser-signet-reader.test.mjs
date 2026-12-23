import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {BrowserSignetReader} from '../../web/dist/signet-reader.js';
import {signetEvidenceFixture} from '../helpers/signet-evidence-fixture.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

test('Signet follows a selected Electrum rollback and invalidates the original snapshot', async()=>{
  const {config,state,hashes,fetcher}=signetEvidenceFixture('purity',327024);
  const reader=new BrowserSignetReader(config,wasm,fetcher,()=>state.clock);
  try{
    const original=await reader.getVerifiedSnapshot();
    assert.equal(original.tip_hash,hashes[2]);
    state.height=327022;
    await assert.rejects(reader.recheckVerifiedTip(original),/Electrum tip moved|invalid Electrum header observation/);
    assert.equal(state.requests.length,2);
    assert.equal(state.requests[1].query.tip_only,true);
    const next=await reader.getVerifiedSnapshot();
    assert.equal(next.tip_hash,hashes[0]);
    assert.equal(next.height,'327022');
    assert.equal(next.funds_authorized,false);
    assert(Object.isFrozen(next)&&Object.isFrozen(next.sources));
    assert.deepEqual(next.sources,[reader.electrumEndpoint]);
    assert.throws(()=>reader.assertCurrentSnapshot(original),/snapshot/);
    assert.deepEqual(state.requests.map(request=>request.url),['/electrum/signet/window','/electrum/signet/headers','/electrum/signet/window']);
  }finally{reader.close();}
});

test('renewing a signing snapshot only rereads the tip and preserves ownership on movement',async()=>{
  const {config,state,fetcher}=signetEvidenceFixture('purity',327023);
  const reader=new BrowserSignetReader(config,wasm,fetcher,()=>state.clock);
  try{
    const original=await reader.getVerifiedSnapshot();
    state.clock=String(BigInt(state.clock)+1n);
    const renewed=await reader.getVerifiedSnapshot(undefined,original);
    assert.equal(renewed.observed_at_utc,state.clock);
    assert.equal(renewed.segment_work,original.segment_work);
    assert.equal(renewed.tip_hash,original.tip_hash);
    assert.equal(state.requests[1].query.tip_only,true);
    assert.throws(()=>reader.assertCurrentSnapshot(original),/current Signet snapshot/);
    state.height=327024;
    await assert.rejects(reader.getVerifiedSnapshot(undefined,renewed),/Electrum tip moved/);
    assert.equal(state.requests.length,3);
    assert.equal(state.requests[2].query.tip_only,true);
    reader.assertCurrentSnapshot(renewed);
  }finally{reader.close();}
});

test('malformed Electrum header observations cannot replace the currently owned Signet snapshot', async()=>{
  const {config,state,fetcher}=signetEvidenceFixture();
  let mutate;
  const reader=new BrowserSignetReader(config,wasm,async(url,init)=>{
    const response=await fetcher(url,init);
    if(!mutate)return response;
    const data=await response.json();
    mutate(data);
    return Response.json(data);
  },()=>state.clock);
  try{
    const snapshot=await reader.getVerifiedSnapshot();
    state.height=327024;
    for(const change of [
      data=>{data.chain='bitcoin';},data=>{data.tip_hash='00'.repeat(32);},
      data=>{data.activation_block_hash='00'.repeat(32);},data=>{data.headers_hex='00';},
      data=>{data.tip_height=327023;},
    ]){
      mutate=change;
      await assert.rejects(reader.getVerifiedSnapshot(),/Electrum (tip )?window/);
      reader.assertCurrentSnapshot(snapshot);
    }
    mutate=undefined;
    assert.equal((await reader.getVerifiedSnapshot()).height,'327024');
  }finally{reader.close();}
});

test('Signet rejects a stale Electrum tip and releases the reader on close', async()=>{
  const {config,fetcher}=signetEvidenceFixture();
  const reader=new BrowserSignetReader(config,wasm,fetcher,()=> '1792500000');
  try{await assert.rejects(reader.getVerifiedSnapshot(),/stale Signet tip/);}
  finally{reader.close();}
  await assert.rejects(reader.getVerifiedSnapshot(),/reader unavailable/);
});
