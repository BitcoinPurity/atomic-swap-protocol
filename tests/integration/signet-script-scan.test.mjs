import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {BrowserSignetReader} from '../../web/dist/signet-reader.js';
import {fixtureTransactions,indexedSignetScript} from '../helpers/signet-indexed-fixture.mjs';
import {checkpointHeaderWindow} from '../helpers/signet-evidence-fixture.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const profile=name=>JSON.parse(readFileSync(new URL('../../specs/chain-profiles/'+name+'.json',import.meta.url)));
const activation=profile('signet-activation-coinbases').purity;
const successor=profile('signet-header-successors').purity.successors[0];
const rows=[activation,successor].map(({block_hash,...row})=>row);
const block=height=>readFileSync(new URL('../fixtures/purity-signet-'+height+'.bin',import.meta.url)).toString('hex');
const blocks={'327022':block('327022'),'327023':block('327023')};
const script='0014c84acadd8fd3ff61729e832e30e8515589a05eec';
const outpoint='1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5';
const outpointWitness='4ffd4289cf7ef12628cd81d4e979e29de231650ade9cf5a545bedf2518eac0f8';
const spend='61b6fa1a909f1b9aff4673693abebd51ef10faccc8d7014da0a77b4b213fe34e';
const spendWitness='1401fcfc04bc0fa7bcbbfb1b9b5878c6f1e9ae55e106aa5e1df29803d96f3706';
const coinbaseScript='00143797cef77e10ebb8ffe8baf5d02604850f4c1967';
const sameBlockScript='00146f53c77e05e66869f55a5cac70dcb01d52af0bb8';
const now='1792404000',age='7200';
const doubleSha=raw=>createHash('sha256').update(createHash('sha256').update(raw).digest()).digest();

function indexedFundingBytes() {
  return fixtureTransactions(blocks['327022'],327022).find(row=>row.txid===outpoint).tx_hex;
}

test('Signet WASM binds a single indexed observation to its fixed tip and preserves exact witnesses',()=>{
  const fromHeaders=proofs=>wasm.BrowserSignetHeaderPath.from_electrum_headers('purity',proofs.map(row=>row.header_hex).join(''));
  const observations=(proofs,script)=>indexedSignetScript({chain:'purity',proofs,blocks,script,startHeight:'327022'})
    .transactions.map(row=>({...row,height:String(row.height)}));
  const earlier=fromHeaders(rows.slice(0,1)),path=fromHeaders(rows);
  const previous=earlier.start_script_scan(sameBlockScript,'327022',age),scan=path.start_script_scan(script,'327022',age);
  try{
    assert.throws(()=>path.start_script_scan(script,'327021',age),/discovery height/);
    const raw=indexedFundingBytes();
    assert.equal(doubleSha(Buffer.from(raw,'hex')).reverse().toString('hex'),outpointWitness);
    previous.load_electrum_history(JSON.stringify(observations(rows.slice(0,1),sameBlockScript)));
    const single=JSON.parse(previous.finish(now));
    assert.equal(single.tip_hash,activation.block_hash);
    assert.equal(single.matches.find(match=>match.amount_sat==='21716004').spend.height,'327022');
    assert.throws(()=>scan.finish(now),/incomplete/);
    const indexed=observations(rows,script);
    for (const change of [row=>row.block_hash='11'.repeat(32),row=>row.txid='22'.repeat(32),row=>row.tx_hex='00']) {
      const invalid=structuredClone(indexed);
      change(invalid[0]);
      assert.throws(()=>scan.load_electrum_history(JSON.stringify(invalid)));
      assert.throws(()=>scan.finish(now),/incomplete/);
    }
    scan.load_electrum_history(JSON.stringify(indexed));
    assert.throws(()=>scan.load_electrum_history(JSON.stringify(indexed)),/already loaded/);
    const observation=JSON.parse(scan.finish(now));
    assert.deepEqual(observation.matches.find(match=>match.txid===outpoint&&match.vout==='15'),{
      txid:outpoint,wtxid:outpointWitness,vout:'15',amount_sat:'100006052',script_pubkey:script,
      creation_height:'327022',creation_block_hash:activation.block_hash,is_coinbase:false,
      confirmations:'2',chain_status:'spent',spend:{
        txid:spend,wtxid:spendWitness,block_hash:successor.block_hash,height:'327023',confirmations:'1',
      },
    });
    assert.equal(observation.tip_hash,successor.block_hash);
    assert.equal(observation.tip_height,'327023');
    assert.equal(observation.funds_authorized,false);
    assert.equal(observation.utxo_status,'unknown');
    assert.equal(observation.mempool_status,'unknown');
    assert.throws(()=>scan.finish('1792500000'),/stale/);
  }finally{previous.free();scan.free();earlier.free();path.free();}
});

test('browser script scans retain one verified tip and keep wallet scripts off the transport',async()=>{
  const reads=[];
  const scripts=new Map([script,coinbaseScript].map(script=>[
    createHash('sha256').update(Buffer.from(script,'hex')).digest().reverse().toString('hex'),script,
  ]));
  const tip_hash=successor.block_hash;
  let mode='stable',onPending,resume,clock=()=>now;
  const reader=new BrowserSignetReader({chain:'purity',max_tip_age_seconds:age},wasm,
    async (endpoint,init)=>{
      const body=JSON.parse(init.body);
      if(endpoint==='/electrum/signet/transaction'){
        assert.deepEqual(body,{chain:'purity',height:327022,txid:outpoint});
        reads.push([endpoint,'327022']);
        if(mode==='hold')await new Promise(resolve=>{resume=resolve;onPending();});
        return Response.json({chain:'purity',activation_block_hash:activation.block_hash,tip_hash,tip_height:327023,
          height:327022,block_hash:activation.block_hash,txid:outpoint,tx_hex:indexedFundingBytes(),position:1});
      }
      if(endpoint==='/electrum/signet/history'){
        const script=scripts.get(body.scripthash);
        assert(script);
        assert.deepEqual(body,{chain:'purity',scripthash:body.scripthash,height:body.height});
        reads.push([endpoint,String(body.height)]);
        if(mode==='abort'){onPending();return new Promise(()=>{});}
        if(mode==='missing')return new Response(null,{status:502});
        return Response.json(indexedSignetScript({
          chain:'purity',proofs:rows,blocks,script,startHeight:String(body.height),
        }));
      }
      if(endpoint==='/electrum/signet/window'){
        return Response.json({chain:'purity',activation_block_hash:activation.block_hash,tip_hash,tip_height:327023,
          headers_hex:[...checkpointHeaderWindow,...rows.map(row=>row.header_hex)].slice(-12).join('')});
      }
      assert.fail('unexpected script observation request');
    },()=>clock());
  try{
    const tip=await reader.getVerifiedSnapshot();
    await assert.rejects(reader.discoverConfirmedScript({...tip},script,'327022'),/snapshot/);
    await assert.rejects(reader.discoverConfirmedScript(tip,'','327022'),/script/);
    await assert.rejects(reader.discoverConfirmedScript(tip,script,'327021'),/height/);
    assert.equal(reads.length,0);
    mode='missing';
    await assert.rejects(reader.discoverConfirmedScript(tip,script,'327022'),/Electrum history unavailable/);
    mode='abort';
    const controller=new AbortController();
    const pending=new Promise(resolve=>{onPending=resolve;});
    const cancelled=reader.discoverConfirmedScript(tip,script,'327022',controller.signal);
    await pending;
    controller.abort();
    await assert.rejects(cancelled,/cancelled/);
    reads.length=0;
    mode='stable';
    const found=await reader.discoverConfirmedScript(tip,script,'327022');
    assert.deepEqual(reads,[['/electrum/signet/history','327022']]);
    assert.equal(found.chain,'purity');
    assert.equal(found.network,'signet');
    assert.equal(found.tip_hash,tip_hash);
    assert.equal(found.start_height,'327022');
    const matched=found.matches.find(match=>match.txid===outpoint&&match.vout==='15');
    assert.equal(matched.wtxid,outpointWitness);
    assert.equal(matched.spend.txid,spend);
    assert.equal(matched.spend.wtxid,spendWitness);
    assert(found.matches.every(match=>match.script_pubkey===script));
    assert(Object.isFrozen(found)&&Object.isFrozen(found.matches)&&Object.isFrozen(matched)&&Object.isFrozen(matched.spend));
    const afterCreation=await reader.discoverConfirmedScript(tip,script,'327023');
    assert(!afterCreation.matches.some(match=>match.txid===outpoint));
    const coinbase=await reader.discoverConfirmedScript(tip,coinbaseScript,'327022');
    assert.equal(coinbase.matches.filter(match=>match.is_coinbase&&match.chain_status==='no_confirmed_spend').length,2);
    const checked=await reader.getConfirmedOutpoint(tip,script,'327022',outpoint,'15');
    assert.deepEqual(checked.output,matched);
    assert.equal(checked.utxo_status,'unknown');
    assert.equal(checked.funds_authorized,false);
    reads.length=0;
    const proof=await reader.getVerifiedTransaction(tip,matched.creation_height,matched.txid,matched.wtxid);
    assert.deepEqual(reads,[['/electrum/signet/transaction','327022']]);
    assert.deepEqual({...proof,tx_hex:undefined},{network:'signet',chain:'purity',height:'327022',
      block_hash:activation.block_hash,tip_hash,tip_height:'327023',txid:outpoint,wtxid:outpointWitness,
      tx_hex:undefined,funds_authorized:false});
    assert.equal(doubleSha(Buffer.from(proof.tx_hex,'hex')).reverse().toString('hex'),outpointWitness);
    assert(Object.isFrozen(proof));
    await assert.rejects(reader.getVerifiedTransaction(tip,'327022',outpoint,outpoint),/witness/);
    await assert.rejects(reader.getVerifiedTransaction({...tip},'327022',outpoint,outpointWitness),/snapshot/);
    const unspent=await reader.getConfirmedOutpoint(tip,coinbase.script_pubkey,'327022',
      '35453173b38a5f533be32e4552740949340255aaa88d3bed2ed513f0e3472155','0');
    assert.equal(unspent.output.chain_status,'no_confirmed_spend');
    assert.equal(unspent.output.is_coinbase,true);
    await assert.rejects(reader.getConfirmedOutpoint(tip,script,'327023',outpoint,'15'),/outpoint/);
    mode='hold';
    const held=new Promise(resolve=>{onPending=resolve;});
    const cancel=new AbortController();
    const cancelledProof=assert.rejects(reader.getVerifiedTransaction(tip,'327022',outpoint,outpointWitness,cancel.signal),/cancelled/);
    await held;
    await assert.rejects(reader.getVerifiedSnapshot(),/reader unavailable/);
    cancel.abort();
    await cancelledProof;
    mode='stable';
    const current=await reader.getVerifiedSnapshot();
    resume();
    await assert.rejects(reader.getVerifiedTransaction(tip,'327022',outpoint,outpointWitness),/snapshot/);
    let timeChecks=0;
    clock=()=>++timeChecks===1?now:String(BigInt(current.mtp)+7201n);
    await assert.rejects(reader.getVerifiedTransaction(current,'327022',outpoint,outpointWitness),/stale Signet tip/);
  }finally{reader.close();}
});
