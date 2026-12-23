import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { BrowserChainBackend } from "../../web/dist/chain-backend.js";
import { config } from "../helpers/browser-chain.mjs";
import { scanFixture } from "../helpers/outpoint-scan.mjs";

const wasm = createRequire(import.meta.url)("../../target/wasm-node/purity_wasm.js");
function reader(f, transform = value => value, clock = () => f.now, verifier = wasm, provide = f.indexedEnvelope) {
  const calls = [];
  const fetcher = async (_url, options) => {
    const q = JSON.parse(options.body);
    calls.push(q);
    return Response.json(transform(provide(q), q));
  };
  return {backend:new BrowserChainBackend(config(), verifier, fetcher, clock), calls};
}

test("Electrum reports a confirmed output and its spend by exact positions without reading a block", async () => {
  const f = scanFixture(3);
  let mode = "unspent";
  const {backend, calls}=reader(f,(value,q)=>{
    if(q.op!=="electrum_outpoint")return value;
    const out=value.result;
    if(mode==="unspent"){out.spender=null;out.available=true;out.spend_parent_mtp=null;}
    if(mode==="pending"){out.spender.location={status:"mempool"};out.spend_parent_mtp=null;}
    if(mode==="wrong")out.spender.wtxid="00".repeat(32);
    return value;
  });
  const snapshot=await backend.getVerifiedSnapshot();
  const read=()=>backend.scanConfirmedOutpoint(snapshot,f.request.txid,"0","2");
  const unspent=await read();
  assert.equal(unspent.chain_status,"no_confirmed_spend");
  assert.equal(unspent.amount_sat,"1000");
  assert.equal(unspent.spend,null);
  assert.equal(unspent.mempool_status,"unknown");
  assert(Object.isFrozen(unspent));
  mode="pending";assert.equal((await read()).chain_status,"no_confirmed_spend");
  mode="spent";const result=await read();
  assert.equal(result.chain_status,"spent");
  assert.deepEqual(result.spend,{txid:f.spend_txid,block_hash:f.hashes[3],height:"3",confirmations:"2"});
  assert.equal(result.funds_authorized,false);
  mode="wrong";await assert.rejects(read);
  assert(calls.every(q=>["tip","electrum_positions","electrum_transaction","electrum_outpoint"].includes(q.op)));
});

test("indexed output reports immutable positive spends in creation and later blocks", async () => {
  for(const at of [2,4]){
    const f=scanFixture(at),{backend}=reader(f),snapshot=await backend.getVerifiedSnapshot();
    const result=await backend.scanConfirmedOutpoint(snapshot,f.request.txid,"0","2");
    assert.equal(result.chain_status,"spent");
    assert.equal(result.spend.txid,f.spend_txid);
    assert.equal(result.spend.height,String(at));
    assert(Object.isFrozen(result.spend));
  }
});

test("regtest outpoint reader validates locators and rejects inaccurate indexed observations", async () => {
  const f=scanFixture(),{backend,calls}=reader(f),snapshot=await backend.getVerifiedSnapshot(),before=calls.length;
  for(const args of [
    [structuredClone(snapshot),f.request.txid,"0","2"],[snapshot,f.request.txid,"01","2"],
    [snapshot,f.request.txid,"4294967296","2"],[snapshot,f.request.txid,"0","0"],[snapshot,f.request.txid,"0","5"],
  ])await assert.rejects(backend.scanConfirmedOutpoint(...args));
  assert.equal(calls.length,before);
  for(const alter of [
    value=>{value.funding.location.block_hash=f.hashes[3];},
    value=>{value.funding.tx_hex="";},
  ]){
    const {backend:bad}=reader(f,(value,q)=>{if(q.op==="electrum_outpoint")alter(value.result);return value;});
    const tip=await bad.getVerifiedSnapshot();
    await assert.rejects(bad.scanConfirmedOutpoint(tip,f.request.txid,"0","2"));
  }
});

test("indexed outpoint rejects stale or changing tips and microtask cancellation at final return", async () => {
  const f=scanFixture();let now=f.now,changed=false;
  const {backend,calls}=reader(f,(v,q)=>changed&&q.op==="tip"?{...v,result:{...v.result,bestblockhash:f.hashes[3],blocks:3}}:v,()=>now);
  const snapshot=await backend.getVerifiedSnapshot(),before=calls.length;
  now=String(BigInt(f.now)+31n);
  await assert.rejects(backend.scanConfirmedOutpoint(snapshot,f.request.txid,"0","2"));
  assert.equal(calls.length,before);
  now=f.now;changed=true;
  await assert.rejects(backend.scanConfirmedOutpoint(snapshot,f.request.txid,"0","2"));

  const stop=new AbortController();let called=false;
  const {backend:cancelled}=reader(f,undefined,undefined,{
    ...wasm,
    BrowserOutpointScan:class {constructor(){assert.fail("legacy full-block scanner constructed");}},
    verify_browser_electrum_outpoint(...args){
      const result=wasm.verify_browser_electrum_outpoint(...args);called=true;
      queueMicrotask(()=>stop.abort());
      return result;
    },
  });
  const next=await cancelled.getVerifiedSnapshot();
  await assert.rejects(cancelled.scanConfirmedOutpoint(next,f.request.txid,"0","2",stop.signal));
  assert.equal(called,true);
});

test("SDK outpoint observation requires Electrum before any block request",async()=>{
  const f=scanFixture(),{backend,calls}=reader(f,undefined,undefined,undefined,f.envelope);
  await assert.rejects(backend.getVerifiedSnapshot(),/requires Electrum/);
  assert.deepEqual(calls,[{op:"tip"}]);
});
