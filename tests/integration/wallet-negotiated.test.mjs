import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {walletNegotiatedFixture as fixture} from '../helpers/wallet-negotiated.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const scalar=n=>n.toString(16).padStart(64,'0');
test('owned wallet constructs original negotiated snapshot in all eight asset/party configurations without READY or funds authority',()=>{
 assert.equal(typeof w.prepare_wallet_negotiated_swap,'function');
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker']){
  const f=fixture(side,initiator,party),result=JSON.parse(f.call()),s=JSON.parse(result.snapshot_json);
  assert.equal(result.format,'purity-wallet-negotiated-swap-v1');assert.equal(result.binding.trade_id,f.context.accept.payload.trade_id);assert.equal(s.trade_id,result.binding.trade_id);assert.equal(s.agreement_id,result.binding.agreement_id);assert.equal(s.state.role,f.p.material.role);assert.ok(Object.entries(s.state).every(([k,v])=>k==='role'||v===false));assert.deepEqual(s.runtime,{});assert.deepEqual(s.outbox,[]);
  assert.equal(s.private_material.negotiation_binding.source_json,f.source);assert.equal(s.private_material.local_secret?.secret_hex,party===initiator?'07'.repeat(32):undefined);assert.equal(JSON.parse(w.validate_browser_negotiated_binding(result.snapshot_json)).funds_authorized,false);
  for(const [i,name] of ['first','second'].entries()){
   const k=s.private_material.negotiation_keys.swap_keys[i],leg=f.context.accept.payload.settlement[name];assert.equal(k.chain_profile,leg.chain_profile);assert.equal(Buffer.from(secp256k1.getPublicKey(Buffer.from(k.key_hex,'hex'))).toString('hex'),leg[k.purpose+'_pubkey']);
  }
  assert.equal(result.binding.binding_id,JSON.parse(w.validate_wallet_swap_binding(f.p.seed,f.p.nonce,JSON.stringify(f.p.material),JSON.stringify(f.profiles),JSON.stringify(f.context))).binding_id);assert.equal(f.call().includes(f.p.seed),false);
 }
});
test('owned negotiated construction rejects wrong seed, nonce, profiles, identity, secret, contact and missing accepted source',()=>{
 assert.equal(typeof w.prepare_wallet_negotiated_swap,'function');
 for(const party of ['maker','taker']){
  const f=fixture('SELL',party,party),pending=JSON.parse(f.source);if(party==='maker'){pending.entries=[];pending.reserved_amount='0';pending.available_amount='100000000';}else pending.replies=[];
  for(const change of [{seed:'19'.repeat(32)},{nonce:'ff'.repeat(32)},{profiles:{...f.profiles,purity:f.profiles.bitcoin}},{material:{...f.material,identity_key_hex:scalar(9)}},{material:{...f.material,encryption_key_hex:scalar(9)}},{material:{...f.material,secret_hex:'08'.repeat(32)}},{material:{...f.material,secret_hex:null}},{material:{...f.material,other:true}},{kind:'unknown'},{source:JSON.stringify(pending)},{now:f.context.accept.payload.reservation_deadline}])assert.throws(()=>f.call(change));
 }
 const f=fixture('BUY','maker','taker');assert.throws(()=>f.call({material:{...f.material,secret_hex:'07'.repeat(32)}}));
});
test('negotiation source and bound signed transcript cannot disagree even when both are valid',()=>{
 assert.equal(typeof w.prepare_wallet_negotiated_swap,'function');
 const a=fixture('BUY','maker','maker'),b=fixture('SELL','maker','maker');assert.throws(()=>a.call({source:b.source}));
 const altered=structuredClone(a.context);altered.asset_limits.base_max_money='1';assert.throws(()=>a.call({context:altered}));
 const validLimits=structuredClone(a.context);validLimits.asset_limits.base_max_money='2099999999999999';assert.doesNotThrow(()=>w.validate_wallet_swap_binding(a.p.seed,a.p.nonce,JSON.stringify(a.p.material),JSON.stringify(a.profiles),JSON.stringify(validLimits)));assert.throws(()=>a.call({context:validLimits}));
 const hash=createHash('sha256').update('07'.repeat(32),'hex').digest('hex');assert.equal(a.p.material.secret_hash,hash);
});
