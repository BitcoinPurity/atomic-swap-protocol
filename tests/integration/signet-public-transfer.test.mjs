import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('Signet public signature private transport has restricted ownership and peer authentication entry points',()=>{
 for(const k of ['seal_signet_public_receipt','inspect_signet_peer_public_receipt'])assert.equal(typeof w[k],'function');
});
import {readFileSync} from 'node:fs';import {createHash,createHmac} from 'node:crypto';import canonicalize from 'canonicalize';import {secp256k1} from '@noble/curves/secp256k1.js';
import {independentlyOpen} from '../helpers/private-envelope.mjs';import {signetInventoryFixture} from '../helpers/signet-inventory.mjs';
const v=JSON.parse(readFileSync('test-vectors/local-wallet/signet-public-transfer-model-v1.json'));
for(const [i,c]of v.cases.entries())test(`public transfer model ${i} independently opens exact original public signature`,async()=>{const r=c.result,inner=await independentlyOpen(JSON.parse(r.outer_event_json),(i===0?22:21).toString(16).padStart(64,'0'));assert.equal(canonicalize(inner),r.inner_event_json);assert.equal(inner.message_type,'TRADE_RECEIPT');assert.equal(inner.payload.wallet_id,undefined);assert.equal(r.publication_authorized,false);});
function derive(seed,nonce,slot){let key=createHmac('sha512','Bitcoin seed').update(seed).digest();for(const i of [707552,1,3,...Array.from({length:11},(_,n)=>parseInt(nonce.slice(n*6,n*6+6),16)),slot]){const b=Buffer.alloc(37);key.copy(b,1,0,32);b.writeUInt32BE(i+0x80000000,33);const next=createHmac('sha512',key.subarray(32)).update(b).digest(),n=(BigInt('0x'+next.subarray(0,32).toString('hex'))+BigInt('0x'+key.subarray(0,32).toString('hex')))%secp256k1.Point.Fn.ORDER;next.set(Buffer.from(n.toString(16).padStart(64,'0'),'hex'));key.fill(0);key=next;}const out=key.subarray(0,32).toString('hex');key.fill(0);return out;}
function digest(body){const t=createHash('sha256').update('Purity/Receipt/v1').digest();return createHash('sha256').update(Buffer.concat([t,t,Buffer.from(canonicalize(body))])).digest('hex');}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`public signature transport ${side}/${initiator} authenticates both parties and safely dispatches mixed mailboxes`,async()=>{
 const f=signetInventoryFixture(side,initiator),a=JSON.parse(f.context),b=structuredClone(a);delete b.maker_identity_nonce;
 for(const [c,receiver,seed,other,nonce,otherNonce,idNonce]of [[a,b,f.maker,f.taker,f.fillNonce,f.takeNonce,f.orderNonce],[b,a,f.taker,f.maker,f.takeNonce,f.fillNonce,f.takeNonce]]){
  const t=c.accept.payload.settlement,body=JSON.parse(v.cases[0].result.inner_event_json).payload.receipt_body,base=t.first.chain_profile===t.context.base_chain_profile,actor=c===a?c.order.author_pubkey:c.take.author_pubkey;
  Object.assign(body,{trade_id:t.trade_id,order_id:c.order.event_id,agreement_id:c.accept.payload.agreement_id,maker_pubkey:t.maker_pubkey,taker_pubkey:t.taker_pubkey,context:t.context,base_amount:t[base?'first':'second'].amount,quote_amount:t[base?'second':'first'].amount,price:c.order.payload.price});
  const u={protocol:'purity-order',protocol_version:'1',message_type:'TRADE_RECEIPT',network_context:c.order.network_context,author_pubkey:actor,created_at:'1800000001',expires_at:'1800000601',nonce:'51'.repeat(32),extensions:[],payload:{receipt_id:digest(body),receipt_body:body}},key=derive(Buffer.from(seed),idNonce,1),raw=canonicalize(JSON.parse(w.sign_event(canonicalize(u),key,'42'.repeat(32),'1800000001')));
  const r=JSON.parse(w.seal_signet_public_receipt(new Uint8Array(seed),nonce,f.walletId,canonicalize(c),raw,new Uint8Array(96).fill(42),'1800000002'));
  const opened=JSON.parse(w.inspect_signet_peer_public_receipt(new Uint8Array(other),otherNonce,canonicalize(receiver),r.outer_event_json,'1800000002'));assert.equal(opened.event_json,raw);assert.equal(opened.settlement_verified,false);assert.equal(opened.publication_authorized,false);
  assert.equal(w.inspect_signet_peer_receipt_proposal(new Uint8Array(other),otherNonce,canonicalize(receiver),r.outer_event_json,'1800000002'),'null');
  const otherIdentity=receiver.maker_identity_nonce??otherNonce;assert.equal(canonicalize(await independentlyOpen(JSON.parse(r.outer_event_json),derive(Buffer.from(other),otherIdentity,9))),raw);
  const bad=JSON.parse(raw);bad.signature='00'.repeat(64);assert.throws(()=>w.seal_signet_public_receipt(new Uint8Array(seed),nonce,f.walletId,canonicalize(c),canonicalize(bad),new Uint8Array(96).fill(42),'1800000002'));
  assert.throws(()=>w.inspect_signet_peer_public_receipt(new Uint8Array(other),otherNonce,canonicalize(receiver),r.outer_event_json,'1800000601'));
  const privateU={...u,protocol:'purity-swap',message_type:'RECEIPT_PROPOSE',payload:{trade_id:t.trade_id,agreement_id:c.accept.payload.agreement_id,...u.payload}},p=canonicalize(JSON.parse(w.sign_event(canonicalize(privateU),key,'42'.repeat(32),'1800000001'))),recipient=c===a?c.take:c.order,outer=w.seal_event(p,canonicalize(recipient),key,canonicalize({nonce:'61'.repeat(32),entropy:'62'.repeat(32),aux:'63'.repeat(32)}),'1800000001');
  assert.equal(w.inspect_signet_peer_public_receipt(new Uint8Array(other),otherNonce,canonicalize(receiver),outer,'1800000002'),'null');
 }
});
