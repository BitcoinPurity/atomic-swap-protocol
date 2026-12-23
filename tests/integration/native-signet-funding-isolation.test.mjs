import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {signetEvidenceFixture,evidenceNow} from '../helpers/signet-evidence-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const v=JSON.parse(readFileSync('test-vectors/local-wallet/signet-contract-semantics-v1.json'));
const now=v.context.now_utc,policy={min_input_depth:'3',intended_min_depth:'100',opposite_min_depth:'6',max_tip_age_seconds:'300'};
const request=c=>({chain:c.chain,context_json:JSON.stringify(v.context),actor:c.actor,binding:c.frozen,policy});
test('JSON and JavaScript shells cannot create a valid Native Signet input isolation',()=>{
 assert.equal(typeof w.BrowserSignetInputIsolation,'function');assert.equal(typeof w.BrowserSignetHeaderPath.prototype.review_input_isolation,'function');for(const shell of [new w.BrowserSignetInputIsolation(),new w.BrowserSignetInputIsolation('{}')])assert.throws(()=>shell.finish(now));
});
test('Native funding isolation binds actual complete signatures and exposes a stable independent request commitment',()=>{
 assert.equal(typeof w.BrowserSignetFundingIsolationReview,'function');
 for(const c of v.cases){const r=request(c),review=new w.BrowserSignetFundingIsolationReview(JSON.stringify(r),now);try{const body={request:r,created_at_utc:now},tag=createHash('sha256').update('Purity/SignetFundingIsolation/v1').digest();assert.equal(review.request_id(),createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).digest('hex'));assert.throws(()=>review.finish(now));for(const invalid of [null,undefined,{},new w.BrowserSignetInputIsolation(),Object.create(w.BrowserSignetInputIsolation.prototype)]){assert.throws(()=>review.add_input(invalid,now));assert.equal(review.request_id(),createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).digest('hex'));}assert.throws(()=>review.finish(now));}finally{review.free();}}
});
test('Native funding isolation rejects weak malformed or substituted signed contexts and notice-only sources',()=>{
 assert.equal(typeof w.BrowserSignetFundingIsolationReview,'function');
 const base=request(v.cases[0]);for(const mutate of [r=>r.extra=true,r=>r.chain='litecoin',r=>r.actor='ff'.repeat(32),r=>r.binding=v.cases[0].notice,r=>r.binding.signed_tx_hex=r.binding.signed_tx_hex.slice(0,-2)+'01',r=>r.binding.wallet_pubkey=v.cases[1].actor,r=>r.policy.min_input_depth='0',r=>r.policy.min_input_depth='4294967296',r=>r.policy.max_tip_age_seconds='01',r=>r.policy.opposite_min_depth='18446744073709551616']){const r=structuredClone(base);mutate(r);assert.throws(()=>new w.BrowserSignetFundingIsolationReview(JSON.stringify(r),now));}
 assert.throws(()=>new w.BrowserSignetFundingIsolationReview(JSON.stringify(base),String(BigInt(now)-1n)));
});
test('Native isolation factory preserves the existing public header fork and maturity rejection boundary',()=>{
 assert.equal(typeof w.BrowserSignetHeaderPath.prototype.review_input_isolation,'function');
 const aRows=signetEvidenceFixture('purity').rows,bRows=signetEvidenceFixture('bitcoin').rows;
 const a=w.BrowserSignetHeaderPath.from_electrum_headers('purity',aRows.map(row=>row.header_hex).join('')),
  b=w.BrowserSignetHeaderPath.from_electrum_headers('bitcoin',bRows.map(row=>row.header_hex).join(''));
 try{const request={root_height:'327022',root_vout:'0',intended_coinbase:aRows[0].coinbase_hex,opposite_coinbase:bRows[0].coinbase_hex,ancestry:[],outpoint_txid:'42'.repeat(32),outpoint_vout:'0',intended_min_depth:'1',opposite_min_depth:'1',intended_max_age_seconds:'7200',opposite_max_age_seconds:'7200'};
  for(const value of [request,{...request,root_height:'327023'},{...request,extra:false},{...request,intended_root_block_hex:'00'},{...request,root_vout:'4294967296'}]){assert.throws(()=>a.verify_input_isolation(b,evidenceNow,JSON.stringify(value)));assert.throws(()=>a.review_input_isolation(b,evidenceNow,evidenceNow,JSON.stringify(value)));}
 }finally{a.free();b.free();}
});
