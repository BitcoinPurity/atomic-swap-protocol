import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {deriveSignetWalletPublic,observeSignetWallet} from '../../web/dist/signet-wallet.js';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const pins=JSON.parse(readFileSync(new URL('../../specs/chain-profiles/signet-activation-coinbases.json',import.meta.url)));
const seed=new Uint8Array(32).fill(17);
const heights={bitcoin:'327022',purity:'327023'};

test('local Signet wallet derivation separates wallet keys and uses real pinned chain identities',()=>{
  const wallet=deriveSignetWalletPublic(seed,wasm);
  const old=JSON.parse(wasm.derive_browser_wallet_public('11'.repeat(32)));
  assert.deepEqual(wallet,deriveSignetWalletPublic(new Uint8Array(seed),wasm));
  assert.deepEqual(seed,new Uint8Array(32).fill(17));
  assert.equal(wallet.network,'signet');
  for(const chain of ['bitcoin','purity']){
    const key=wallet[chain];
    assert.equal(key.activation_block_hash,pins[chain].block_hash);
    assert.match(key.address,/^tb1q[0-9a-z]{38}$/);
    const sha=createHash('sha256').update(Buffer.from(key.pubkey,'hex')).digest();
    assert.equal(key.script_pubkey,'0014'+createHash('ripemd160').update(sha).digest('hex'));
    assert.notEqual(key.pubkey,old[chain].pubkey);
    assert(Object.isFrozen(key));
  }
  assert.notEqual(wallet.bitcoin.pubkey,wallet.purity.pubkey);
  assert.deepEqual([wallet.funds_authorized,wallet.signing_authorized,wallet.broadcast_authorized],[false,false,false]);
  assert(Object.isFrozen(wallet));
  assert.throws(()=>deriveSignetWalletPublic(new Uint8Array(31),wasm),/seed/);
  assert.throws(()=>wasm.derive_browser_signet_wallet_public(new Uint8Array(33)),/seed/);
});

function fixture(){
  const calls=[];
  const readers=Object.fromEntries(['bitcoin','purity'].map(chain=>{
    const tip={chain,network:'signet',activation_block_hash:pins[chain].block_hash,
      height:'327024',tip_hash:chain==='bitcoin'?'1'.repeat(64):'2'.repeat(64),funds_authorized:false};
    return [chain,{
      tip,
      async getVerifiedSnapshot(){return tip;},
      async discoverConfirmedScript(snapshot,script,start,signal){
        assert.equal(snapshot,tip);
        assert.equal(signal.aborted,false);
        calls.push({chain,script,start});
        return Object.freeze({chain,network:tip.network,tip_hash:tip.tip_hash,tip_height:tip.height,
          start_height:start,script_pubkey:script,matches:Object.freeze([]),
          utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false});
      },
    }];
  }));
  return {calls,readers};
}

test('wallet observation binds both scripts and fork identities and rejects foreign chain data',async()=>{
  const wallet=deriveSignetWalletPublic(seed,wasm);
  const {calls,readers}=fixture();
  const view=await observeSignetWallet(wallet,readers,heights);
  assert.deepEqual(calls,[
    {chain:'bitcoin',script:wallet.bitcoin.script_pubkey,start:heights.bitcoin},
    {chain:'purity',script:wallet.purity.script_pubkey,start:heights.purity},
  ]);
  assert.equal(view.bitcoin.script_pubkey,wallet.bitcoin.script_pubkey);
  assert.equal(view.purity.script_pubkey,wallet.purity.script_pubkey);
  assert.equal(view.funds_authorized,false);
  assert(Object.isFrozen(view));
  calls.length=0;
  readers.purity.tip.activation_block_hash=pins.bitcoin.block_hash;
  await assert.rejects(observeSignetWallet(wallet,readers,heights),/identity/);
  assert.deepEqual(calls,[]);
  readers.purity.tip.activation_block_hash=pins.purity.block_hash;
  const good=readers.purity.discoverConfirmedScript;
  readers.purity.discoverConfirmedScript=async(...args)=>({...await good(...args),script_pubkey:wallet.bitcoin.script_pubkey});
  await assert.rejects(observeSignetWallet(wallet,readers,heights),/binding/);
  await assert.rejects(observeSignetWallet(JSON.parse(wasm.derive_browser_wallet_public('11'.repeat(32))),readers,heights),/wallet/);
});

test('wallet script history queries the window at each requested starting height', async () => {
  const wallet = deriveSignetWalletPublic(seed, wasm);
  const {readers} = fixture();
  for (const [chain, reader] of Object.entries(readers)) {
    reader.getVerifiedSnapshot = async () => assert.fail('full Electrum header history requested');
    reader.getWatchSnapshot = async (height, signal) => {
      assert.equal(height, heights[chain]);
      assert.equal(signal.aborted, false);
      return reader.tip;
    };
  }
  const observation = await observeSignetWallet(wallet, readers, heights);
  assert.deepEqual([observation.bitcoin.start_height, observation.purity.start_height], Object.values(heights));
});

test('a failed wallet scan cancels its peer before returning and caller cancellation aborts both',async()=>{
  const wallet=deriveSignetWalletPublic(seed,wasm);
  for(const external of [false,true]){
    const {readers}=fixture();
    let cancelled=0;
    const untilAbort=async(_snapshot,_script,_start,signal)=>new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>{cancelled++;reject(Error('scan cancelled'));},{once:true});
    });
    readers.bitcoin.discoverConfirmedScript=untilAbort;
    readers.purity.discoverConfirmedScript=external?untilAbort:async()=>{throw Error('missing Bitcoin Purity block');};
    const controller=new AbortController();
    const read=observeSignetWallet(wallet,readers,heights,controller.signal);
    if(external){
      await new Promise(resolve=>setImmediate(resolve));
      controller.abort();
    }
    await assert.rejects(read,external?/cancelled/:/missing Bitcoin Purity block/);
    assert.equal(cancelled,external?2:1);
  }
});

test('wallet scan failures identify the chain and phase while retaining the original cause',async()=>{
  const wallet=deriveSignetWalletPublic(seed,wasm);
  for(const chain of ['bitcoin','purity'])for(const [method,phase] of [
    ['getVerifiedSnapshot','chain tip read'],['discoverConfirmedScript','script history read'],
  ]){
    const {readers}=fixture();
    const failure=Error('source unavailable',{cause:Error('Mempool HTTP response rejected (503)')});
    readers[chain][method]=async()=>{throw failure;};
    await assert.rejects(observeSignetWallet(wallet,readers,heights),error=>{
      assert.match(error.message,new RegExp((chain==='bitcoin'?'Bitcoin Core':'Bitcoin Purity')+' Signet '+phase+' failed'));
      assert.match(error.message,/source unavailable/);
      assert.match(error.message,/503/);
      assert.equal(error.cause,failure);
      return true;
    });
  }
});
