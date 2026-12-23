import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const v=JSON.parse(readFileSync('test-vectors/local-wallet/signet-contract-semantics-v1.json'));
test('isolated settlement commitment matches independent JCS and tagged SHA256 bytes',()=>{
 const v=JSON.parse(readFileSync('test-vectors/local-wallet/signet-isolated-settlement-digest-v1.json'));
 assert.equal(canonicalize(v.body),v.canonical_utf8);
 const tag=createHash('sha256').update(v.tag).digest();
 assert.equal(createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(v.body))])).digest('hex'),v.expected_request_id);
});
test('Native isolated settlement refuses JSON and empty JavaScript shells',()=>{
 assert.equal(typeof w.BrowserSignetIsolatedSettlementReview,'function');
 for(const value of [null,undefined,{},Object.create(w.BrowserSignetSettlementReview.prototype)])
  assert.throws(()=>new w.BrowserSignetIsolatedSettlementReview(value,null,v.context.now_utc));
 for(const value of [null,undefined,{},Object.create(w.BrowserSignetFundingIsolationReview.prototype)])
  assert.throws(()=>new w.BrowserSignetIsolatedSettlementReview(null,value,v.context.now_utc));
});
test('Native isolated settlement consumes valid funding handles even when composition rejects',()=>{
 assert.equal(typeof w.BrowserSignetIsolatedSettlementReview,'function');
 for(const c of v.cases){const r={chain:c.chain,context_json:JSON.stringify(v.context),actor:c.actor,binding:c.frozen,
   policy:{min_input_depth:'3',intended_min_depth:'100',opposite_min_depth:'6',max_tip_age_seconds:'300'}};
  for(const first of [null,undefined,Object.create(w.BrowserSignetSettlementReview.prototype)]){
   const funding=new w.BrowserSignetFundingIsolationReview(JSON.stringify(r),v.context.now_utc);
   assert.throws(()=>new w.BrowserSignetIsolatedSettlementReview(first,funding,v.context.now_utc));
   assert.throws(()=>funding.request_id());
  }
 }
});
