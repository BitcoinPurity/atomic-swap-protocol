import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {scanFixture} from '../helpers/outpoint-scan.mjs';
import {hash} from '../helpers/browser-chain.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const targetScript='0014'+'11'.repeat(20);
function row(f,tx_hex,height){
 return {txid:hash(tx_hex),height:String(height),block_hash:f.hashes[height],tx_hex};
}
function coinbaseRows(f){
 const end=f.blocks[0].length;
 return f.blocks.map((block,index)=>row(f,block.slice(162,end),index+1));
}
function history(f,script_pubkey=targetScript,from_height='1'){
 return f.indexedEnvelope({op:'electrum_script_history',expected_tip_hash:f.hashes[4],script_pubkey,from_height}).result.transactions;
}
function inspect(records,script=targetScript,start='1',tip='4'){
 return JSON.parse(wasm.inspect_electrum_script_history(script,start,tip,JSON.stringify(records)));
}

test('whole-block script discovery is absent from the WASM SDK',()=>{
 assert.equal(wasm.BrowserScriptScan,undefined);
});
test('Electrum script history discovers exact outputs without a funding notice',()=>{
 const f=scanFixture();
 const result=inspect(history(f));
 const output=result.find(o=>o.txid===f.request.txid&&o.vout==='0');
 assert(output);
 assert.equal(output.amount_sat,'1000');assert.equal(output.script_pubkey,targetScript);
 assert.equal(output.creation_height,'2');assert.equal(output.creation_block_hash,f.hashes[2]);
 assert.equal(output.is_coinbase,false);assert.equal(output.confirmations,'3');
 assert.equal(output.chain_status,'no_confirmed_spend');assert.equal(output.spend,null);
 assert(result.every(o=>!o.is_coinbase));
 const coinbases=inspect(coinbaseRows(f),'51');
 assert.equal(coinbases.length,4);assert(coinbases.every(o=>o.is_coinbase));
});
test('indexed same-block and later spends retain original output identity',()=>{
 for(const at of [2,3,4]){
  const f=scanFixture(at);
  const output=inspect(history(f)).find(o=>o.txid===f.request.txid);
  assert.equal(output.chain_status,'spent');assert.equal(output.spend.txid,f.spend_txid);
  assert.equal(output.spend.height,String(at));assert.equal(output.spend.block_hash,f.hashes[at]);
  assert.equal(output.creation_height,'2');
 }
});
test('malformed histories cannot assert another transaction, noncanonical height or a spend before creation',()=>{
 const f=scanFixture(4),records=history(f);
 for(const mutate of [
  rows=>rows[0].tx_hex+='00',
  rows=>rows[0].tx_hex=rows[1].tx_hex,
  rows=>rows[0].extra=true,
  rows=>rows[1].height='04',
  rows=>rows[1].height='5',
  rows=>rows[1].height='1',
  rows=>rows[1].block_hash='ff',
 ]){
  const bad=structuredClone(records);mutate(bad);assert.throws(()=>inspect(bad));
 }
 assert.equal(inspect(records)[0].chain_status,'spent');
});
test('absence and canonical scope bounds use only the returned script index',()=>{
 const f=scanFixture(),script='0014'+'ab'.repeat(20);
 assert.deepEqual(inspect(history(f,script),script),[]);
 for(const [scope,start,tip] of [
  ['51','0','4'],['51','5','4'],['51','01','4'],['51','1','04'],
  ['','1','4'],['a','1','4'],['AB','1','4'],['51'.repeat(10001),'1','4'],
 ])assert.throws(()=>inspect([],scope,start,tip));
});
test('duplicate transaction creation is refused even across heights',()=>{
 const f=scanFixture(),[original]=history(f);
 assert.throws(()=>inspect([original,{...original,height:'4',block_hash:f.hashes[4]}]));
});
test('indexed history rejects output quota overflow',()=>{
 const f=scanFixture(),coinbases=coinbaseRows(f),coinbase=Buffer.from(coinbases.at(-1).tx_hex,'hex');
 const output=Buffer.concat([Buffer.from('0100000000000000','hex'),Buffer.from([1,0x51])]);
 const crowded=Buffer.concat([coinbase.subarray(0,48),Buffer.from([0xfd,0xfe,0x3f]),...Array(16382).fill(output),Buffer.alloc(4)]);
 assert.throws(()=>inspect([...coinbases.slice(0,3),row(f,crowded.toString('hex'),4)],'51'),/too large/);
});
