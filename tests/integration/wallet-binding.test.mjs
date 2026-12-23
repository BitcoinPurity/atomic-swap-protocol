import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {signerCase} from '../helpers/wallet-signer.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const tagged=(tag,b)=>{const t=createHash('sha256').update(tag).digest();return createHash('sha256').update(Buffer.concat([t,t,b])).digest('hex');};
test('wallet binding independently commits signed transcript and local limits, checks both profiles/owned branches and remains stable after time advances',()=>{
 assert.equal(typeof w.validate_wallet_swap_binding,'function');
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){const f=signerCase(side,initiator);for(const p of Object.values(f.cases)){const call=(ctx=f.context,profiles=f.profiles)=>JSON.parse(w.validate_wallet_swap_binding(p.seed,p.nonce,JSON.stringify(p.material),JSON.stringify(profiles),JSON.stringify(ctx)));const v=call(),context=structuredClone(f.context);delete context.now_utc;const expected=tagged('Purity/LocalWalletBinding/v1',Buffer.from(canonicalize({bitcoin_profile:v.bitcoin_profile,purity_profile:v.purity_profile,signed_context:context})));assert.equal(v.binding_id,expected);assert.equal(v.trade_id,f.context.accept.payload.trade_id);assert.equal(v.agreement_id,f.context.accept.payload.agreement_id);assert.equal(v.role,p.material.role);assert.equal(v.identity_pubkey,p.pub.identity_pubkey);assert.equal(call({...f.context,now_utc:String(BigInt(f.context.now_utc)+2000n)}).binding_id,expected);assert.equal(v.funds_authorized,false);assert.equal(v.broadcast_authorized,false);assert.equal(v.signing_authorized,false);assert.throws(()=>call(f.context,{...f.profiles,purity:f.profiles.bitcoin}));}}
});
test('wallet binding rejects foreign wallet branches/identity and unknown context fields',()=>{
 assert.equal(typeof w.validate_wallet_swap_binding,'function');const f=signerCase(),p=f.cases.maker,call=(seed=p.seed,nonce=p.nonce,material=p.material,ctx=f.context)=>w.validate_wallet_swap_binding(seed,nonce,JSON.stringify(material),JSON.stringify(f.profiles),JSON.stringify(ctx));for(const action of [()=>call('19'.repeat(32)),()=>call(p.seed,'ff'.repeat(32)),()=>call(p.seed,p.nonce,{...p.material,identity_key_hex:'00'.repeat(31)+'03'}),()=>call(p.seed,p.nonce,p.material,{...f.context,other:'x'})])assert.throws(action);
});
