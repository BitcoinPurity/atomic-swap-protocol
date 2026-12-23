import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash,createHmac} from 'node:crypto';
import {secp256k1,schnorr} from '@noble/curves/secp256k1.js';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const seed='11'.repeat(32),nonce='ab'.repeat(32),material={format:'purity-wallet-signer-material-v1',identity_key_hex:'00'.repeat(31)+'01',role:'Initiator',secret_hash:'22'.repeat(32)};
const n=0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
function pub(slot,id=nonce){let raw=createHmac('sha512','Bitcoin seed').update(Buffer.from(seed,'hex')).digest(),k=BigInt('0x'+raw.subarray(0,32).toString('hex')),chain=raw.subarray(32);const path=[707552,1,1];for(let i=0;i<32;i+=3)path.push(parseInt(id.slice(i*2,Math.min(i+3,32)*2),16));path.push(slot);for(const c of path){const idx=Buffer.alloc(4);idx.writeUInt32BE(c+0x80000000);raw=createHmac('sha512',chain).update(Buffer.concat([Buffer.of(0),Buffer.from(k.toString(16).padStart(64,'0'),'hex'),idx])).digest();k=(k+BigInt('0x'+raw.subarray(0,32).toString('hex')))%n;chain=raw.subarray(32);}return Buffer.from(secp256k1.getPublicKey(Buffer.from(k.toString(16).padStart(64,'0'),'hex'),true)).toString('hex');}
test('wallet signer branches use complete nonce bits and independent hardened paths; metadata contains no private material',()=>{
 assert.equal(typeof w.derive_wallet_signer_public,'function');const v=JSON.parse(w.derive_wallet_signer_public(seed,nonce,JSON.stringify(material)));
 assert.equal(v.identity_pubkey,Buffer.from(schnorr.getPublicKey(Buffer.from(material.identity_key_hex,'hex'))).toString('hex'));
 for(const [a,r,f] of [['bitcoin',4,5],['purity',6,7]]){assert.equal(v[a].redeem_pubkey,pub(r));assert.equal(v[a].refund_pubkey,pub(f));}
 const other=JSON.parse(w.derive_wallet_signer_public(seed,'2b'+nonce.slice(2),JSON.stringify(material)));assert.notEqual(v.bitcoin.refund_pubkey,other.bitcoin.refund_pubkey);
 assert.equal(v.funds_authorized,false);assert.equal(v.broadcast_authorized,false);assert.equal(v.signing_authorized,false);for(const key of ['identity_key_hex','seed_hex','secret_hex'])assert.ok(!JSON.stringify(v).includes(key));
});
test('signer material refuses preimages, unknown roles and noncanonical identities/nonces',()=>{
 assert.equal(typeof w.derive_wallet_signer_public,'function');for(const bad of [{...material,secret_hex:'07'.repeat(32)},{...material,role:'Maker'},{...material,identity_key_hex:'00'.repeat(32)},{...material,secret_hash:null}])assert.throws(()=>w.derive_wallet_signer_public(seed,nonce,JSON.stringify(bad)));
 assert.throws(()=>w.derive_wallet_signer_public(seed,'AB'.repeat(32),JSON.stringify(material)));
});
import {signerCase} from '../helpers/wallet-signer.mjs';
test('wallet-native signer checks owned roles, branches, scripts and ceilings and repeats the complete transaction template',()=>{
 assert.equal(typeof w.sign_wallet_swap_funding,'function');assert.equal(typeof w.sign_wallet_swap_spend,'function');
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){
  const f=signerCase(side,initiator),ctx=JSON.stringify(f.context),profiles=JSON.stringify(f.profiles);
  for(const p of Object.values(f.cases)){
   const call=(request=p.request,unsigned=p.built.unsigned_tx_hex,mat=p.material,cap='1000',now=f.context.now_utc)=>JSON.parse(w.sign_wallet_swap_funding(p.seed,p.nonce,JSON.stringify(mat),profiles,ctx,JSON.stringify(request),unsigned,cap,now));
   assert.throws(()=>call(p.request,p.built.unsigned_tx_hex,p.material,'1000',String(BigInt(f.context.now_utc)+1000n)));
   const signed=call();assert.equal(signed.signatures.length,p.request.inputs.length);assert.equal(signed.signatures[0].pubkey,p.pub[p.asset].pubkey);
   const finalized=JSON.parse(w.finalize_swap_funding(ctx,JSON.stringify(p.request),p.built.unsigned_tx_hex,JSON.stringify(signed.signatures),p.pub[p.asset].pubkey));assert.match(finalized.signed_tx_hex,/^020000000001/);
   assert.throws(()=>call({...p.request,fee_sat:'1001'}));assert.throws(()=>call(p.request,p.built.unsigned_tx_hex, {...p.material,identity_key_hex:'00'.repeat(31)+'03'}));assert.throws(()=>call({...p.request,change_script:f.cases[p===f.cases.maker?'taker':'maker'].pub[p.asset].script_pubkey}));assert.throws(()=>call(p.request,'00'+p.built.unsigned_tx_hex.slice(2)));assert.throws(()=>call(p.request,p.built.unsigned_tx_hex,p.material,'999'));
   for(const leg of ['first','second']){
    const refund=(leg==='first')===(p.material.role==='Initiator'),request={leg,branch:refund?'refund':'redeem',funding_txid:'44'.repeat(32),funding_vout:'0',fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'1'},built=JSON.parse(w.build_swap_spend(ctx,JSON.stringify(request)));
    const spend=JSON.parse(w.sign_wallet_swap_spend(p.seed,p.nonce,JSON.stringify(p.material),profiles,ctx,JSON.stringify(request),built.unsigned_tx_hex,'1000'));assert.equal(spend.signing_pubkey,built.signing_pubkey);const parsed=secp256k1.Signature.fromBytes(Buffer.from(spend.signature_hex.slice(0,-2),'hex'),'der');assert.ok(secp256k1.verify(parsed.toBytes(),Buffer.from(built.sighash,'hex'),Buffer.from(spend.signing_pubkey,'hex'),{prehash:false,lowS:true}));
    assert.throws(()=>w.sign_wallet_swap_spend(p.seed,p.nonce,JSON.stringify(p.material),profiles,ctx,JSON.stringify({...request,secret_hex:'07'.repeat(32)}),built.unsigned_tx_hex,'1000'));
   }
  }
 }
});

test('Participant signer material explicitly commits null secret_hash rather than omitting the field',()=>{
 const participant={...material,role:'Participant',secret_hash:null};assert.equal(JSON.parse(w.derive_wallet_signer_public(seed,nonce,JSON.stringify(participant))).secret_hash,null);delete participant.secret_hash;assert.throws(()=>w.derive_wallet_signer_public(seed,nonce,JSON.stringify(participant)));
});
