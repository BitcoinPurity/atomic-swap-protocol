import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {settledSourceEnvironment} from '../helpers/browser-settlement-source.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const originals=JSON.parse(readFileSync('test-vectors/history-snapshot-parsing.json')).cases;
const sources=JSON.parse(readFileSync('test-vectors/historical-exposures.json')).cases;

test('independent public histories preserve all original summaries after repeat, invalid and whitespace calls',()=>{
 for(const c of originals){const s=sources.find(s=>s.id===c.id),raw=s.marker_snapshot_json,bad=JSON.parse(raw);bad.state.role='Participant';
  for(const [name,expected]of Object.entries(c.summaries)){
   assert.equal(w[name](raw,s.revision,s.epoch),expected);
   assert.throws(()=>w[name](JSON.stringify(bad),s.revision,s.epoch));
   assert.equal(w[name](' \n'+raw+'\t',s.revision,s.epoch),expected);
   assert.equal(w[name](raw,s.revision,s.epoch),expected);
  }
 }
});

test('public history parsers retain duplicate-key, trailing-data and exact 8 MiB framing rules',()=>{
 const c=originals[0],s=sources.find(s=>s.id===c.id),raw=s.marker_snapshot_json,body=JSON.parse(raw);
 const duplicate='{'+JSON.stringify('trade_id')+':'+JSON.stringify(body.trade_id)+','+raw.slice(1);
 const nested=raw.replace('"state":{','"state":{"role":'+JSON.stringify(body.state.role)+',');
 assert.notEqual(nested,raw);
 const limit=8_388_608,padded=raw+' '.repeat(limit-Buffer.byteLength(raw));assert.equal(Buffer.byteLength(padded),limit);
 for(const [name,expected]of Object.entries(c.summaries)){
  assert.equal(w[name](padded,s.revision,s.epoch),expected);
  for(const invalid of [duplicate,nested,raw+'\n{}',padded+' '])assert.throws(()=>w[name](invalid,s.revision,s.epoch),name);
  assert.equal(w[name](raw,s.revision,s.epoch),expected);
 }
});

test('whole Native settlement source independently rejects duplicate root bytes in both outcomes and roles',async()=>{
 for(const branch of ['redeem','refund'])for(const leg of ['first','second']){
  const e=await settledSourceEnvironment('SELL','maker',leg,branch,'1790000000');
  const source=await e.watcher().getSettlementSourceCatalogue();
  await e.watcher().withSettlementReview(e.parameters,review=>{
   const snapshot=e.saved(),raw=JSON.stringify(snapshot),sourceRaw=JSON.stringify(source),checked=review.verify_journal_source(raw,sourceRaw,e.f.now);
   const duplicate='{"trade_id":'+JSON.stringify(snapshot.trade_id)+','+raw.slice(1);
   assert.throws(()=>review.verify_journal_source(duplicate,sourceRaw,e.f.now));
   assert.equal(review.verify_journal_source(raw,sourceRaw,e.f.now),checked);
  },undefined,source);
 }
});

test('public receipt history outputs retain original digests across independent invalid and repeated calls',()=>{
 for(const c of originals){const s=sources.find(s=>s.id===c.id),raw=s.marker_snapshot_json,duplicate='{"trade_id":'+JSON.stringify(JSON.parse(raw).trade_id)+','+raw.slice(1);
  for(const [name,expected]of Object.entries(c.receipt_summaries)){
   assert.equal(w[name](raw,s.revision,s.epoch),expected);
   assert.throws(()=>w[name](duplicate,s.revision,s.epoch));
   assert.equal(w[name]('\n'+raw+' ',s.revision,s.epoch),expected);
  }
 }
});
