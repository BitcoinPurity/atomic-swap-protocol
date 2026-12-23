import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {checkpointHeaderWindow,signetEvidenceFixture} from '../helpers/signet-evidence-fixture.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const hash=hex=>createHash('sha256').update(createHash('sha256').update(Buffer.from(hex,'hex')).digest()).digest().reverse().toString('hex');

test('Electrum Signet snapshots recognize the selected chain and retain exact positions and times',()=>{
 for(const [chain,wrong] of [['bitcoin','purity'],['purity','bitcoin']]){
  const {rows,hashes}=signetEvidenceFixture(chain);
  const prefix=[...checkpointHeaderWindow,...rows.slice(0,2).map(row=>row.header_hex)];
  const current=prefix.slice(-12).join('');
  const path=wasm.BrowserSignetHeaderPath.from_electrum_window(chain,'327023',current);
  const fork=path.fork();
  try{
   assert.throws(()=>wasm.BrowserSignetHeaderPath.from_electrum_window(wrong,'327023',current));
   const tip=JSON.parse(path.tip());
   assert.equal(tip.tip_hash,hashes[1]);
   assert.equal(tip.height,'327023');
   assert.equal(tip.chain,chain);
   assert.equal(path.verified_block_hash('327022'),hashes[0]);
   assert.equal(path.verified_block_hash('327023'),hashes[1]);
   assert.equal(path.parent_mtp('327023'),String(prefix.slice(-12,-1).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68)).sort((a,b)=>a-b)[5]));
   assert.equal(path.work_from('327022'),tip.segment_work);
   assert.deepEqual(JSON.parse(fork.tip()),tip);
   assert.throws(()=>path.add_electrum_positions(JSON.stringify([{height:'327023',block_hash:'ab'.repeat(32)}])));
   for (const bad of [current.slice(0,-2),current+'00',current.toUpperCase()])
    assert.throws(()=>wasm.BrowserSignetHeaderPath.from_electrum_window(chain,'327023',bad));
  }finally{fork.free();path.free();}
 }
});

test('retained Electrum headers are observations without local proof of work or parent linkage checks',()=>{
 const {rows}=signetEvidenceFixture('purity');
 const second=Buffer.from(rows[1].header_hex,'hex');
 second.fill(0,4,36);
 second.writeUInt32LE(1,76);
 const raw=second.toString('hex');
 const path=wasm.BrowserSignetHeaderPath.from_electrum_headers('purity',rows[0].header_hex+raw);
 try{
  assert.equal(JSON.parse(path.tip()).tip_hash,hash(raw));
  assert.equal(path.verified_block_hash('327023'),hash(raw));
 }finally{path.free();}
});

test('the Signet WASM API exposes only Electrum construction and excludes raw block verification',()=>{
 assert.throws(()=>new wasm.BrowserSignetHeaderPath('purity').tip());
 for(const method of ['extend','verify_full_block','verified_transaction'])
  assert.equal(wasm.BrowserSignetHeaderPath.prototype[method],undefined);
 assert.equal(wasm.BrowserSignetScriptScan.prototype.advance,undefined);
 assert.equal(wasm.verify_public_signet_coinbase,undefined);
});
