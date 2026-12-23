import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHmac,createHash} from 'node:crypto';
import {secp256k1} from '@noble/curves/secp256k1.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const order=0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
function expected(seed,slot){
 let digest=createHmac('sha512','Bitcoin seed').update(seed).digest(),scalar=BigInt('0x'+digest.subarray(0,32).toString('hex')),chain=digest.subarray(32);
 for(const n of [707552,1,0,slot]){const key=Buffer.from(scalar.toString(16).padStart(64,'0'),'hex'),index=Buffer.alloc(4);index.writeUInt32BE(n+0x80000000);digest=createHmac('sha512',chain).update(Buffer.concat([Buffer.of(0),key,index])).digest();scalar=(scalar+BigInt('0x'+digest.subarray(0,32).toString('hex')))%order;chain=digest.subarray(32);}
 const pub=Buffer.from(secp256k1.getPublicKey(Buffer.from(scalar.toString(16).padStart(64,'0'),'hex'),true));
 return {pubkey:pub.toString('hex'),script_pubkey:'0014'+createHash('ripemd160').update(createHash('sha256').update(pub).digest()).digest('hex')};
}
test('actual WASM BIP32 public wallet matches independent hardened derivation and chain-separated scripts',()=>{
 assert.equal(typeof wasm.derive_browser_wallet_public,'function');
 const seed=Buffer.from(Array.from({length:32},(_,i)=>i)),value=JSON.parse(wasm.derive_browser_wallet_public(seed.toString('hex')));
 for(const [asset,slot] of [['bitcoin',2],['purity',3]]){const wanted=expected(seed,slot);assert.equal(value[asset].pubkey,wanted.pubkey);assert.equal(value[asset].script_pubkey,wanted.script_pubkey);assert.match(value[asset].address,/^bcrt1q/);}
 assert.notEqual(value.bitcoin.address,value.purity.address);assert.equal(value.funds_authorized,false);assert.equal(value.signing_authorized,false);assert.equal(value.broadcast_authorized,false);assert.ok(!JSON.stringify(value).includes(seed.toString('hex')));
});
test('wallet public derivation rejects noncanonical seed encodings and exact size mismatches',()=>{
 assert.equal(typeof wasm.derive_browser_wallet_public,'function');
 for(const bad of ['', '11'.repeat(16),'11'.repeat(31),'11'.repeat(33),'AB'.repeat(32),'zz'.repeat(32)])assert.throws(()=>wasm.derive_browser_wallet_public(bad));
});
