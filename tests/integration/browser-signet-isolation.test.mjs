import assert from 'node:assert/strict';
import test from 'node:test';
import {BrowserSignetReader} from '../../web/dist/signet-reader.js';
import {inputTransferFixture} from '../helpers/signet-input-transfer.mjs';

test('Signet isolation uses indexed coinbases and ancestry transactions at both selected tips',async()=>{
  const {readers,requests,verified,setMode,locator,policy}=inputTransferFixture(BrowserSignetReader);
  const a=await readers.purity.getVerifiedSnapshot(),b=await readers.bitcoin.getVerifiedSnapshot();
  const check=(input=locator,opposite=b,limits=policy)=>readers.purity.verifyIsolatedInput(a,readers.bitcoin,opposite,input,limits);
  const root=Number(locator.root_height),spend=Number(locator.ancestry[0].height);
  const hash=n=>n.toString(16).padStart(64,'0');
  try{
    requests.length=0;
    await assert.rejects(check(locator,{...b}),/snapshot/);
    await assert.rejects(check({...locator,root_height:String(root-1)}),/root/);
    await assert.rejects(check(locator,b,{...policy,opposite_min_depth:'900'}),/depth/);
    assert.deepEqual(requests,[]);
    const result=await check();
    assert.equal(result.outpoint_txid,locator.outpoint_txid);
    assert.equal(result.funds_authorized,false);
    assert.equal(result.utxo_status,'unknown');
    assert(Object.isFrozen(result));
    assert.deepEqual(requests.map(({url,body})=>[url,body]),[
      ['/electrum/signet/coinbase',{chain:'purity',height:root}],
      ['/electrum/signet/coinbase',{chain:'bitcoin',height:root}],
      ['/electrum/signet/transaction',{chain:'purity',height:spend,txid:hash(8)}],
      ['/electrum/signet/transaction',{chain:'purity',height:spend,txid:hash(9)}],
      ['/electrum/signet/headers',{chain:'purity',known_tip:a.tip_hash,known_height:Number(a.height),tip_only:true}],
      ['/electrum/signet/headers',{chain:'bitcoin',known_tip:b.tip_hash,known_height:Number(b.height),tip_only:true}],
    ]);
    const {ancestry,...request}=verified[0];
    assert.deepEqual(ancestry,locator.ancestry.map((step,i)=>({...step,tx_hex:step.txid,position:String(i+1)})));
    assert.deepEqual(request,{root_height:locator.root_height,root_vout:'0',outpoint_txid:hash(9),outpoint_vout:'1',...policy,
      intended_coinbase:hash(2),opposite_coinbase:hash(3),intended_max_age_seconds:'40',opposite_max_age_seconds:'70'});
    setMode('wrong-result');
    await assert.rejects(check(),/binding/);
    setMode('missing');
    await assert.rejects(check(),/Electrum coinbase/);
    assert.equal(verified.length,2);
  }finally{readers.bitcoin.close();readers.purity.close();}
});

test('Signet isolation cannot substitute the other chain’s Electrum service',()=>{
  const {readers,verifier,requests}=inputTransferFixture(BrowserSignetReader);
  try{
    assert.throws(()=>new BrowserSignetReader({chain:'purity',endpoints:[readers.bitcoin.electrumEndpoint],max_tip_age_seconds:'40'},
      verifier,()=>assert.fail('foreign Electrum service received an isolation read')),/selected Electrum/);
    assert.deepEqual(requests,[]);
  }finally{readers.bitcoin.close();readers.purity.close();}
});
