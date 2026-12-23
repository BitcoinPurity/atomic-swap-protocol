import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('Signet private receipt signing uses a restricted owner and live Native proof',()=>{
 assert.equal(typeof w.BrowserSignetReceiptSigner,'function');
 for(const key of ['receipt_proposal_request','sign_receipt_proposal'])assert.equal(typeof w.BrowserSignetIsolatedSettlementReview.prototype[key],'function');
 for(const key of ['validate_signet_receipt_proposal_claim','inspect_signet_peer_receipt_proposal'])assert.equal(typeof w[key],'function');
});
import {readFileSync} from 'node:fs';
import {createHmac,createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {independentlyOpen} from '../helpers/private-envelope.mjs';
import {signetInventoryFixture} from '../helpers/signet-inventory.mjs';
const v=JSON.parse(readFileSync('test-vectors/local-wallet/signet-receipt-proposal-model-v1.json'));
for(const [i,c] of v.cases.entries())test(`Native proposal model party ${i} independently decrypts and preserves historical claims without chain authority`,async()=>{
 const r=c.result,inner=JSON.parse(r.inner_event_json),outer=JSON.parse(r.outer_event_json);
 assert.deepEqual(await independentlyOpen(outer,(i===0?22:21).toString(16).padStart(64,'0')),inner);
 const claim=JSON.parse(w.validate_signet_receipt_proposal_claim(c.context_json,inner.author_pubkey,r.inner_event_json,String(BigInt(v.now_utc)+1000n)));
 assert.equal(claim.receipt_id,c.request.proof.receipt_id);assert.equal(claim.settlement_verified,false);assert.equal(claim.receipt_authorized,false);
 assert.throws(()=>w.validate_signet_receipt_proposal_claim(c.context_json,'aa'.repeat(32),r.inner_event_json,v.now_utc));
 const bad=structuredClone(inner);bad.signature='00'.repeat(64);assert.throws(()=>w.validate_signet_receipt_proposal_claim(c.context_json,inner.author_pubkey,canonicalize(bad),v.now_utc));
});
function identity(seed,nonce){let key=createHmac('sha512','Bitcoin seed').update(seed).digest();for(const i of [707552,1,3,...Array.from({length:11},(_,n)=>parseInt(nonce.slice(n*6,n*6+6),16)),1]){const b=Buffer.alloc(37);key.copy(b,1,0,32);b.writeUInt32BE(i+0x80000000,33);const next=createHmac('sha512',key.subarray(32)).update(b).digest(),n=(BigInt('0x'+next.subarray(0,32).toString('hex'))+BigInt('0x'+key.subarray(0,32).toString('hex')))%secp256k1.Point.Fn.ORDER;next.set(Buffer.from(n.toString(16).padStart(64,'0'),'hex'));key.fill(0);key=next;}const out=key.subarray(0,32).toString('hex');key.fill(0);return out;}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`owned receipt signer ${side}/${initiator} authenticates both parties and decrypts peer claims`,()=>{
 const f=signetInventoryFixture(side,initiator),maker=JSON.parse(f.context),taker=structuredClone(maker);delete taker.maker_identity_nonce;
 for(const [party,context,nonce,seed,peerNonce,peerSeed,own] of [
  ['maker',maker,f.fillNonce,f.maker,f.takeNonce,f.taker,maker.order],
  ['taker',taker,f.takeNonce,f.taker,f.orderNonce,f.maker,taker.take]]){
  const raw=canonicalize(context),key=identity(Buffer.from(peerSeed),peerNonce),author=JSON.parse(party==='maker'?canonicalize(maker.take):canonicalize(maker.order)).author_pubkey;
  const signer=new w.BrowserSignetReceiptSigner(raw,f.walletId,nonce,new Uint8Array(seed));
  assert.deepEqual(Object.getOwnPropertyNames(w.BrowserSignetReceiptSigner.prototype).filter(k=>!['constructor','__destroy_into_raw','free'].includes(k)),[]);signer.free();
  assert.throws(()=>new w.BrowserSignetReceiptSigner(raw,f.walletId,nonce,new Uint8Array(32).fill(99)));
  assert.throws(()=>new w.BrowserSignetReceiptSigner(raw,f.walletId,'12'.repeat(32),new Uint8Array(seed)));
  const terms=context.accept.payload.settlement,body=structuredClone(v.cases[0].request.proof.receipt_body),base=terms.first.chain_profile===terms.context.base_chain_profile;
  Object.assign(body,{trade_id:terms.trade_id,order_id:context.order.event_id,agreement_id:context.accept.payload.agreement_id,maker_pubkey:terms.maker_pubkey,taker_pubkey:terms.taker_pubkey,context:terms.context,base_amount:terms[base?'first':'second'].amount,quote_amount:terms[base?'second':'first'].amount,price:context.order.payload.price});
  const payload={trade_id:body.trade_id,agreement_id:body.agreement_id,receipt_id:(()=>{const tag=createHash('sha256').update('Purity/Receipt/v1').digest();return createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).digest('hex');})(),receipt_body:body};
  const unsigned={protocol:'purity-swap',protocol_version:'1',message_type:'RECEIPT_PROPOSE',network_context:context.order.network_context,author_pubkey:author,created_at:'1800000001',expires_at:'1800000301',nonce:'44'.repeat(32),extensions:[],payload};
  const inner=canonicalize(JSON.parse(w.sign_event(canonicalize(unsigned),key,'42'.repeat(32),'1800000001'))),outer=w.seal_event(inner,canonicalize(own),key,canonicalize({nonce:'45'.repeat(32),entropy:'46'.repeat(32),aux:'47'.repeat(32)}),'1800000001');
  const claim=JSON.parse(w.inspect_signet_peer_receipt_proposal(new Uint8Array(seed),nonce,raw,outer,'1800000002'));assert.equal(claim.inner_event_json,inner);assert.equal(claim.settlement_verified,false);
  assert.throws(()=>w.inspect_signet_peer_receipt_proposal(new Uint8Array(seed),nonce,raw,outer,'1800000301'));
  assert.throws(()=>w.inspect_signet_peer_receipt_proposal(new Uint8Array(32).fill(99),nonce,raw,outer,'1800000002'));
 }
});
