import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {config,hash} from '../helpers/browser-chain.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const input='11'.repeat(32)+'0000000000fdffffff';
const raw='0200000001'+input+'02e8030000000000000151d007000000000000015200000000';
const txid=hash(raw),tx={txid,hash:txid,hex:raw};
test('the SDK exposes only script-scoped recovery transaction reads',()=>{
 assert.equal(typeof BrowserChainBackend.prototype.getMempoolTransactionsHint,'undefined');
 assert.equal(typeof BrowserChainBackend.prototype.getRecoveryScriptObservation,'function');
});
test('strict recovery transaction parser rejects ambiguous raw, wrong IDs, confirmed data and invalid structure',async()=>{
 const e={version:'experimental-1',network:'regtest',profile:config().expected_profile_id,result:tx};
 const parse=v=>wasm.validate_browser_mempool_transaction_response(config().profile_json,typeof v==='string'?v:JSON.stringify(v),txid);
 assert.equal(JSON.parse(parse(e)).result.txid,txid);
 const changes=[v=>{v.result.hash='22'.repeat(32);return v;},v=>{v.result.hex+='00';return v;},v=>{v.result.hex=raw.toUpperCase();return v;},v=>{v.result.blockhash='22'.repeat(32);return v;},v=>{v.result.confirmations=1;return v;},v=>{v.extra=true;return v;},v=>{v.result.extra='unknown';return v;},v=>JSON.stringify(v).replace('"hex":','"txid":"'+txid+'","hex":')];
 for(const change of changes)assert.throws(()=>parse(change(structuredClone(e))));
 const over=Buffer.from(raw,'hex');over.writeBigUInt64LE(2100000000000000n,47);
 for(const badRaw of [over.toString('hex'),'0200000000'+raw.slice(10+input.length),'0200000002'+input+input+raw.slice(10+input.length),'0200000001'+'00'.repeat(32)+'ffffffff00fdffffff'+raw.slice(10+input.length)]){
  const bad={...e,result:{txid:hash(badRaw),hash:hash(badRaw),hex:badRaw}};assert.throws(()=>wasm.validate_browser_mempool_transaction_response(config().profile_json,JSON.stringify(bad),bad.result.txid));
 }
});
test('Core verbose numeric metadata is not accepted as protocol transaction evidence',()=>{
 const e={version:'experimental-1',network:'regtest',profile:config().expected_profile_id,result:{...tx,version:2,vout:[{value:0.00001}]}};
 assert.throws(()=>wasm.validate_browser_mempool_transaction_response(config().profile_json,JSON.stringify(e),txid));
});
