import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {walletSigningPlan,validateWalletSigningResult} from '../../web/dist/wallet-signing.js';
import {feeCase} from '../helpers/wallet-funding-fee.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('protected fee public plan and original finalizer validate every owned role and complete transaction',()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const owner of ['maker','taker'])for(const kind of ['CANCEL','CPFP']){
  const f=feeCase(side,party,owner,kind),binding=JSON.parse(w.validate_wallet_swap_binding(f.p.seed,f.p.nonce,f.material,f.profiles,f.ctx)),request=JSON.stringify({frozen_request_json:f.source,frozen_at_utc:f.now,parameters_json:f.parameters}),template=JSON.parse(w.build_browser_funding_fee(f.ctx,f.source,f.p.pub.identity_pubkey,f.now,f.parameters)),body={operation:'SIGN_FUNDING_FEE',request_json:request,unsigned_tx_hex:template.unsigned_tx_hex,max_fee_sat:'10000'},plan=walletSigningPlan(w,binding,f.p.pub,f.ctx,body.operation,request,body.unsigned_tx_hex,body.max_fee_sat);
  assert.deepEqual(plan.template,template);assert.equal(plan.asset,f.p.asset);const result=w.sign_wallet_funding_fee(f.p.seed,f.p.nonce,f.material,f.profiles,f.ctx,f.source,f.now,f.parameters,body.unsigned_tx_hex,'10000',f.now);validateWalletSigningResult(w,binding,f.p.pub,f.ctx,body,result);
  for(const bad of [{...JSON.parse(result),fee_sat:'1'},{...JSON.parse(result),broadcast_authorized:true},{...JSON.parse(result),signatures:[]}])assert.throws(()=>validateWalletSigningResult(w,binding,f.p.pub,f.ctx,body,JSON.stringify(bad)));
 }
});
test('fee plan rejects extra fields, foreign input/change, cap and unsigned mismatch before approval',()=>{const f=feeCase(),binding=JSON.parse(w.validate_wallet_swap_binding(f.p.seed,f.p.nonce,f.material,f.profiles,f.ctx)),r={frozen_request_json:f.source,frozen_at_utc:f.now,parameters_json:f.parameters},tx=JSON.parse(w.build_browser_funding_fee(f.ctx,f.source,f.p.pub.identity_pubkey,f.now,f.parameters)).unsigned_tx_hex,call=(request,cap='10000',unsigned=tx)=>walletSigningPlan(w,binding,f.p.pub,f.ctx,'SIGN_FUNDING_FEE',JSON.stringify(request),unsigned,cap);assert.throws(()=>call({...r,secret_hex:'07'.repeat(32)}));assert.throws(()=>call(r,'999'));assert.throws(()=>call(r,'10000','00'+tx.slice(2)));const source=JSON.parse(f.source);source.candidate.change_pubkey=f.f.cases.taker.pub[f.p.asset].pubkey;assert.throws(()=>call({...r,frozen_request_json:JSON.stringify(source)}));});
