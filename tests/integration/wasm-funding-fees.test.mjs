import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
function request(f,leg){const {built,final,...r}=f.candidates[leg];return JSON.stringify(r);}
const cpfp={kind:'CPFP',fee_sat:'2000',fee_cap:'5000',min_net_amount:'546'};
const cancel=f=>({kind:'CANCEL',fee_sat:'3000',fee_cap:'5000',min_fee_increment_sat:'1000',return_script:f.funding.inputs[0].script_pubkey});
function build(f,leg,p){return JSON.parse(w.build_browser_funding_fee(JSON.stringify(f.context),request(f,leg),f.actor(leg),f.now,JSON.stringify(p)));}
function finalize(f,leg,p,b,sigs,raw=b.unsigned_tx_hex){return JSON.parse(w.finalize_browser_funding_fee(JSON.stringify(f.context),request(f,leg),f.actor(leg),f.now,JSON.stringify(p),raw,JSON.stringify(sigs)));}
function signatures(b,key){const scalar=Buffer.alloc(32);scalar[31]=key;return b.sign_requests.map(r=>({pubkey:r.pubkey,signature_hex:Buffer.from(secp256k1.sign(Buffer.from(r.sighash_hex,'hex'),scalar,{prehash:false,format:'der'})).toString('hex')+'01'}));}
function referenceHash(b,index,amount,script){
 const tx=Buffer.from(b.unsigned_tx_hex,'hex'),n=tx[4],inputs=Array.from({length:n},(_,i)=>tx.subarray(5+i*41,5+(i+1)*41));
 const outs=tx.subarray(5+n*41+1,-4),value=Buffer.alloc(8);value.writeBigUInt64LE(BigInt(amount));
 const scriptCode=Buffer.from('1976a914'+script.slice(4)+'88ac','hex');
 return double(Buffer.concat([tx.subarray(0,4),double(Buffer.concat(inputs.map(i=>i.subarray(0,36)))),double(Buffer.concat(inputs.map(i=>i.subarray(37,41)))),inputs[index].subarray(0,36),scriptCode,value,inputs[index].subarray(37,41),double(outs),tx.subarray(-4),Buffer.from('01000000','hex')])).toString('hex');
}
test('fee plans bind original fee/size and a conservative complete native P2WPKH witness bound',()=>{
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){
  const f=fundingReviewFixture(side,initiator,2);
  for(const leg of ['first','second'])for(const p of [cancel(f.candidates[leg]),cpfp]){
   const b=build(f,leg,p),key=f.legs[leg].profile.chain==='bitcoin'?10:13;
   const bound=Math.ceil((b.unsigned_tx_hex.length/2*4+2+109*b.sign_requests.length)/4);
   assert.equal(b.frozen_funding_fee_sat,f.candidates[leg].funding.fee_sat);
   assert.equal(b.frozen_funding_vsize,f.candidates[leg].final.vsize);
   assert.equal(b.max_vsize,String(bound));assert(BigInt(finalize(f,leg,p,b,signatures(b,key)).vsize)<=BigInt(b.max_vsize));
  }
 }
});
test('fee templates and external signatures preserve both roles, sides, legs and every native input',()=>{
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){
  const f=fundingReviewFixture(side,initiator,2);
  for(const leg of ['first','second'])for(const p of [cancel(f.candidates[leg]),cpfp]){
   const b=build(f,leg,p),key=f.legs[leg].profile.chain==='bitcoin'?10:13;
   assert.equal(b.format,'purity-browser-funding-fee-template-v1');assert.equal(b.leg,leg);assert.equal(b.chain_profile,f.context.accept.payload.settlement[leg].chain_profile);assert.equal(b.frozen_funding_txid,f.candidates[leg].final.txid);
   assert.equal(b.sign_requests.length,p.kind==='CANCEL'?2:1);
   b.sign_requests.forEach((r,i)=>{
    const parent=f.candidates[leg];const amount=p.kind==='CANCEL'?parent.funding.inputs[i].amount:parent.final.change_amount;
    const script=p.kind==='CANCEL'?parent.funding.inputs[i].script_pubkey:parent.funding.change_script;
    assert.equal(r.sighash_hex,referenceHash(b,i,amount,script));assert.equal(r.sighash_type,'ALL');assert.equal(r.prevout.amount_sat,amount);
   });
   const final=finalize(f,leg,p,b,signatures(b,key));assert.equal(final.txid,b.txid);assert.notEqual(final.wtxid,final.txid);assert(final.signed_tx_hex.length>b.unsigned_tx_hex.length);
   for(const v of [b,final])for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'])assert.equal(v[flag],false);
   assert(!Object.hasOwn(b,'secret_hex'));assert(!Object.hasOwn(b,'private_key'));
  }
 }
});
test('fee constraints, unknown schemas, noncanonical amounts and unowned return fail before signing',()=>{
 assert.equal(typeof w.build_browser_funding_fee,'function');
 const f=fundingReviewFixture(),leg='first',p=cancel(f.candidates[leg]);
 for(const bad of [{...p,fee_sat:'1000'},{...p,fee_sat:'5001'},{...p,min_fee_increment_sat:'0'},{...p,return_script:'51'},{...p,return_script:'0014'+'55'.repeat(20)},{...p,fee_sat:'03000'},{...p,fee_sat:3000},{...p,secret_hex:'00'.repeat(32)},{...p,kind:'OTHER'},{...cpfp,min_net_amount:'0'},{...cpfp,fee_sat:'0'},{...cpfp,fee_cap:'0'},{...cpfp,fee_sat:'1000000000000',fee_cap:'1000000000000'}])assert.throws(()=>build(f,leg,bad));
 assert.throws(()=>w.build_browser_funding_fee(JSON.stringify(f.context),request(f,leg),f.actor(leg),f.now,JSON.stringify(p).replace('"kind":','"kind":"CPFP","kind":')));
});
test('finalization cannot change destination, input sequence, locktime or signature ownership',()=>{
 const f=fundingReviewFixture(),leg='first';
 for(const p of [cancel(f.candidates[leg]),cpfp]){
  const b=build(f,leg,p),key=f.legs[leg].profile.chain==='bitcoin'?10:13,s=signatures(b,key);
  assert.throws(()=>finalize(f,leg,p,b,s,b.unsigned_tx_hex.slice(0,-8)+'01000000'));
  assert.throws(()=>finalize(f,leg,p,b,s,b.unsigned_tx_hex+'00'));
  assert.throws(()=>finalize(f,leg,p,b,[]));
  assert.throws(()=>finalize(f,leg,p,b,signatures(b,key===10?13:10)));
  assert.throws(()=>finalize(f,leg,p,b,s.map(r=>({...r,signature_hex:r.signature_hex.slice(0,-2)+'02'}))));
  assert.throws(()=>finalize(f,leg,p,b,s.map(r=>({...r,pubkey:'02'+'00'.repeat(32)}))));
 }
});
test('historical parent must still be authenticated to the correct funder and exact witness',()=>{
 assert.equal(typeof w.build_browser_funding_fee,'function');
 const f=fundingReviewFixture(),raw=JSON.parse(request(f,'first'));
 assert.throws(()=>w.build_browser_funding_fee(JSON.stringify(f.context),JSON.stringify(raw),f.actor('second'),f.now,JSON.stringify(cpfp)));
 raw.candidate.signed_tx_hex=raw.candidate.signed_tx_hex.slice(0,-8)+'01000000';
 assert.throws(()=>w.build_browser_funding_fee(JSON.stringify(f.context),JSON.stringify(raw),f.actor('first'),f.now,JSON.stringify(cpfp)));
});
