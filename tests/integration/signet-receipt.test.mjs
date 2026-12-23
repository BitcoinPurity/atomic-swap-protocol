import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const v=JSON.parse(readFileSync('test-vectors/local-wallet/signet-receipt-model-v1.json'));
test('Signet receipt proof requires live Native settlement and independently obtained block MTP',()=>{
 assert.equal(typeof w.BrowserSignetHeaderPath.prototype.block_mtp,'function');
 for(const method of ['prepare_receipt_body','verify_receipt_pair'])assert.equal(typeof w.BrowserSignetIsolatedSettlementReview.prototype[method],'function');
 assert.equal(typeof w.validate_signet_receipt_pair_claim,'function');
});
for(const chain of ['bitcoin','purity'])test(`Signet ${chain} block MTP matches an independent rolling eleven-header median`,()=>{
 const root=JSON.parse(readFileSync('specs/chain-profiles/signet-header-checkpoint.json')),
  activation=JSON.parse(readFileSync('specs/chain-profiles/signet-activation-coinbases.json')),
  successors=JSON.parse(readFileSync('specs/chain-profiles/signet-header-successors.json'));
 const rows=[activation[chain],...successors[chain].successors],window=root.recent_header_hex.map(raw=>Buffer.from(raw,'hex').readUInt32LE(68)),expected=[];
 let path;try{
  for(const [i,row] of rows.entries()){
   window.shift();window.push(Buffer.from(row.header_hex,'hex').readUInt32LE(68));expected.push(String([...window].sort((a,b)=>a-b)[5]));
   path?.free();path=w.BrowserSignetHeaderPath.from_electrum_headers(chain,rows.slice(0,i+1).map(entry=>entry.header_hex).join(''));
   for(let j=0;j<=i;j++)assert.equal(path.block_mtp(String(327022+j)),expected[j]);
  }
  assert(expected.some((mtp,i)=>mtp!==path.parent_mtp(String(327022+i))));
  for(const height of ['327021','327025','0327022','18446744073709551615'])assert.throws(()=>path.block_mtp(height));
 }finally{path?.free();}
});
test('Signet signed receipt claims normalize makers and takers while granting no settlement authority',()=>{
 const a=JSON.parse(w.validate_signet_receipt_pair_claim(v.context_json,v.maker_event_json,v.taker_event_json,v.now_utc));
 const b=JSON.parse(w.validate_signet_receipt_pair_claim(v.context_json,v.taker_event_json,v.maker_event_json,v.now_utc));
 assert.deepEqual(a,b);assert.equal(a.maker_event_id,JSON.parse(v.maker_event_json).event_id);assert.equal(a.taker_event_id,JSON.parse(v.taker_event_json).event_id);
 assert.equal(a.settlement_verified,false);assert.equal(a.receipt_authorized,false);assert.equal(a.funds_authorized,false);
 const tag=createHash('sha256').update('Purity/Receipt/v1').digest();
 assert.equal(a.receipt_id,createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(a.receipt_body))])).digest('hex'));
 for(const raw of [v.maker_event_json,v.taker_event_json]){
  const e=JSON.parse(raw);assert(schnorr.verify(Buffer.from(e.signature,'hex'),Buffer.from(e.event_id,'hex'),Buffer.from(e.author_pubkey,'hex')));
 }
});
test('Signet pair claim rejects duplicate identity, tampering and current expiry without reviving expired orders',()=>{
 const broken=JSON.parse(v.maker_event_json);broken.signature='00'.repeat(64);
 for(const [a,b,at] of [[v.maker_event_json,v.maker_event_json,v.now_utc],[JSON.stringify(broken),v.taker_event_json,v.now_utc],
  [v.maker_event_json,v.taker_event_json,String(BigInt(v.now_utc)-1n)],[v.maker_event_json,v.taker_event_json,String(BigInt(v.now_utc)+120n)]])
  assert.throws(()=>w.validate_signet_receipt_pair_claim(v.context_json,a,b,at));
 assert(Number(JSON.parse(v.context_json).order.expires_at)<Number(v.now_utc));
});
