import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {fundingNotice} from '../helpers/funding-notice.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),key=n=>n.toString(16).padStart(64,'0');
const seal=(c,n,recipient,nonce=91)=>wasm.seal_event(JSON.stringify(n),JSON.stringify(recipient),key(n.author_pubkey===c.order.author_pubkey?1:2),JSON.stringify({nonce:key(nonce),entropy:key(nonce+1),aux:key(nonce+2)}),c.now_utc);
test('Native notice validation and private opening bind both roles in four markets/role configurations without funds authority',()=>{
 assert.equal(typeof wasm.validate_browser_funding_notice,'function');assert.equal(typeof wasm.open_browser_peer_funding_notice,'function');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){
  const f=fundingReviewFixture(side,party),c=f.context,raw=JSON.stringify(c);
  for(const leg of ['first','second']){
   const n=fundingNotice(f,leg),own=c[n.author_pubkey===c.order.author_pubkey?'take':'order'],scalar=own===c.order?21:22;
   const local=JSON.parse(wasm.validate_browser_funding_notice(raw,n.author_pubkey,JSON.stringify(n),f.now));
   const peer=JSON.parse(wasm.open_browser_peer_funding_notice(raw,own.author_pubkey,seal(c,n,own),key(scalar),f.now));
   assert.equal(local.inner_event_id,n.event_id);assert.equal(peer.txid,n.payload.txid);assert.equal(peer.leg,leg);assert.equal(peer.sender_pubkey,n.author_pubkey);assert.deepEqual(JSON.parse(peer.inner_event_json),n);
   for(const v of [local,peer]){assert.equal(v.funds_authorized,false);assert.equal(v.secret_exposure_authorized,false);}
  }
 }
});
test('Native notice rejects forged bindings even with valid signatures, wrong peer key, wrong author, expiry and malformed JSON',()=>{
 assert.equal(typeof wasm.validate_browser_funding_notice,'function');const f=fundingReviewFixture(),c=f.context,n=fundingNotice(f,'first'),raw=JSON.stringify(c);
 assert.equal(JSON.parse(wasm.validate_browser_funding_notice(raw,c.order.author_pubkey,JSON.stringify(n),f.now)).inner_event_id,n.event_id);
 for(const change of [e=>e.payload.leg='second',e=>e.payload.amount='1',e=>e.payload.script_hash='ab'.repeat(32),e=>e.payload.trade_id='ab'.repeat(32),e=>e.payload.agreement_id='ab'.repeat(32),e=>e.payload.ready_events.reverse(),e=>e.network_context='ab'.repeat(32),e=>e.created_at=c.accept.payload.settlement.deadlines.first_funding_utc]){
  const bad=signRiskEvent(n,change,1);assert.throws(()=>wasm.validate_browser_funding_notice(raw,c.order.author_pubkey,JSON.stringify(bad),f.now));
 }
 assert.throws(()=>wasm.validate_browser_funding_notice(raw,'ab'.repeat(32),JSON.stringify(n),f.now));
 assert.throws(()=>wasm.validate_browser_funding_notice(raw,c.order.author_pubkey,JSON.stringify(n),n.expires_at));
 assert.throws(()=>wasm.validate_browser_funding_notice(raw,c.order.author_pubkey,JSON.stringify(n).replace('"vout":"0"','"vout":"0","vout":"0"'),f.now));
 assert.throws(()=>wasm.open_browser_peer_funding_notice(raw,c.take.author_pubkey,seal(c,n,c.take),key(21),f.now));
 assert.throws(()=>wasm.open_browser_peer_funding_notice(raw,c.order.author_pubkey,seal(c,n,c.order),key(21),f.now));
});
test('authenticated funding notices for another complete trade are demultiplexed while conflicting claims for this trade remain candidates',()=>{
 const f=fundingReviewFixture(),other=fundingReviewFixture('BUY','maker'),c=f.context,n=fundingNotice(other,'second'),raw=JSON.stringify(c);
 const classify=x=>JSON.parse(wasm.browser_swap_private_disposition(raw,c.order.author_pubkey,seal(c,x,c.order),key(21),f.now));
 assert.equal(classify(n).disposition,'unrelated');
 const local=fundingNotice(f,'second'),changed=signRiskEvent(local,e=>e.payload.txid='ab'.repeat(32),2);assert.equal(classify(changed).disposition,'candidate');
});
