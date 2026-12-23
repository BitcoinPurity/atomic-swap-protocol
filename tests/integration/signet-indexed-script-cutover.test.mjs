import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {BrowserSignetReader} from '../../web/dist/signet-reader.js';
import {indexedSignetScript} from '../helpers/signet-indexed-fixture.mjs';
import {checkpointHeaderWindow} from '../helpers/signet-evidence-fixture.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const readProfile=name=>JSON.parse(readFileSync(new URL('../../specs/chain-profiles/'+name+'.json',import.meta.url)));
const chain='purity', now='1792404000', startHeight='327022';
const script='0014c84acadd8fd3ff61729e832e30e8515589a05eec';
const proofs=[readProfile('signet-activation-coinbases')[chain],
  readProfile('signet-header-successors')[chain].successors[0]].map(({block_hash,...proof})=>proof);
const window=[...checkpointHeaderWindow,...proofs.map(proof=>proof.header_hex)].slice(-12).join('');
const blocks=Object.fromEntries([327022,327023].map(height=>[height,readFileSync(
  new URL('../fixtures/purity-signet-'+height+'.bin',import.meta.url)).toString('hex')]));

test('public Signet transactions can feed a fixture index without the application block validator',()=>{
 const index=indexedSignetScript({chain,proofs,blocks,script,startHeight});
 assert.equal(index.transactions.find(row=>row.txid==='61b6fa1a909f1b9aff4673693abebd51ef10faccc8d7014da0a77b4b213fe34e').height,327023);
 assert.equal(index.transactions.find(row=>row.txid==='1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5').height,327022);
});
test('aborting an Electrum tip read releases the reader before a late response',async()=>{
  const index=indexedSignetScript({chain,proofs,blocks,script,startHeight});
  const headers=Response.json({
    chain, activation_block_hash:index.activation_block_hash, tip_height:index.tip_height, tip_hash:index.tip_hash,
    headers_hex:window,
  });
  const late=Promise.withResolvers();
  const stop=new AbortController();
  let calls=0;
  const reader=new BrowserSignetReader({chain,electrum:true,max_tip_age_seconds:'7200'},wasm,async()=>{
    return ++calls===1 ? late.promise : headers.clone();
  },()=>now);
  try{
    const first=reader.getVerifiedSnapshot(stop.signal);
    stop.abort();
    await assert.rejects(Promise.race([
      first, new Promise((_,reject)=>setTimeout(()=>reject(Error('reader stayed busy')),100)),
    ]),/cancelled or timed out/);
    assert.equal((await reader.getVerifiedSnapshot()).tip_hash,index.tip_hash);
    late.resolve(headers);
  }finally{reader.close();}
});

test('a Signet snapshot discovers an exact spend exclusively from the Electrum index',async()=>{
  const index=indexedSignetScript({chain,proofs,blocks,script,startHeight});
  const reads=[];
  const reader=new BrowserSignetReader({chain,max_tip_age_seconds:'7200'},wasm,async(url,request)=>{
    const body=JSON.parse(request.body);
    if(url==='/electrum/signet/window')return Response.json({
      chain,activation_block_hash:index.activation_block_hash,tip_hash:index.tip_hash,tip_height:index.tip_height,
      headers_hex:window,
    });
    if(url==='/electrum/signet/headers'&&body.tip_only)return Response.json({
      chain,activation_block_hash:index.activation_block_hash,tip_hash:index.tip_hash,tip_height:index.tip_height,
    });
    reads.push({url,body});
    if(url!=='/electrum/signet/history')throw Error('whole-block reads are unavailable');
    assert.deepEqual(body,{chain,scripthash:index.scripthash,height:Number(startHeight)});
    return Response.json(index);
  },()=>now);
  try{
    const snapshot=await reader.getVerifiedSnapshot();
    const report=await reader.discoverConfirmedScript(snapshot,script,startHeight);
    const match=report.matches.find(item=>item.vout==='15');
    assert.equal(match.wtxid,'4ffd4289cf7ef12628cd81d4e979e29de231650ade9cf5a545bedf2518eac0f8');
    assert.equal(match.spend.txid,'61b6fa1a909f1b9aff4673693abebd51ef10faccc8d7014da0a77b4b213fe34e');
    assert.equal(report.funds_authorized,false);
    assert.equal(reads.length,1);
    const retained=JSON.parse(await reader.captureScriptEvidence(snapshot,script,startHeight));
    assert.equal(retained.format,'purity-signet-electrum-script-evidence-v1');
    assert.equal(retained.transactions.length,index.transactions.length);
    assert.equal(retained.blocks,undefined);
  }finally{reader.close();}
});
