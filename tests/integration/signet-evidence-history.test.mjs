import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import * as m from '../../web/dist/signet-reader.js';
import {captureIndexedSignetScript,signetEvidenceFixture,evidenceNow as now} from '../helpers/signet-evidence-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const scripts={bitcoin:'00146f53c77e05e66869f55a5cac70dcb01d52af0bb8',purity:'0014c84acadd8fd3ff61729e832e30e8515589a05eec'};
async function archive(chain,height,at){return captureIndexedSignetScript(w,chain,height,scripts[chain],at);}
async function fixture(chain='purity'){
 const early=await archive(chain,327022,String(BigInt(now)-2n)),current=await archive(chain,chain==='purity'?327023:327022,now),a=JSON.parse(current),point=a.discovery.matches.find(v=>v.spend&&(chain!=='purity'||v.vout==='15'));
 assert(point);return {early,current,point:{txid:point.txid,vout:point.vout},spend:point.spend,history:{observations:[{evidence_json:early,observed_at_utc:String(BigInt(now)-2n)}],prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'}};
}
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized','history_completeness_proved','source_authenticated'];
test('archived Signet script history derives real spender anchors and an independently checked request commitment',async()=>{
 assert.equal(typeof m.reviewSignetEvidenceHistory,'function');for(const chain of ['bitcoin','purity']){const f=await fixture(chain),s=m.reviewSignetEvidenceHistory(f.current,f.point,f.history,w,now);assert.equal(s.chain,chain);assert.equal(s.funding_txid,f.point.txid);assert.equal(s.prior_tip_count,'2');assert.equal(s.path_count,chain==='purity'?'2':'1');assert.equal(s.anchor_count,chain==='purity'?'1':'2');assert.equal(s.block_count,'1');assert(s.anchors.every(a=>a.spending_wtxid===f.spend.wtxid));assert.equal(s.conservative_reorg_depth,'0');assert(Object.isFrozen(s)&&Object.isFrozen(s.anchors)&&Object.isFrozen(s.anchors[0].tip));for(const k of flags)assert.equal(s[k],false);assert(!JSON.stringify(s).includes('block_hex'));
  const observations=[...f.history.observations,{evidence_json:f.current,observed_at_utc:now}],prior_tips=observations.map(o=>{const t=JSON.parse(o.evidence_json).header.tip;return {tip_hash:t.tip_hash,tip_height:t.height,segment_work:t.segment_work,observed_at_utc:o.observed_at_utc};});
  const request={prior_tips,timeline:prior_tips,anchors:observations.flatMap((o,i)=>JSON.parse(o.evidence_json).discovery.matches.filter(v=>v.txid===f.point.txid&&v.vout===f.point.vout&&v.spend).map(v=>({spending_txid:v.spend.txid,spending_block:v.spend.block_hash,spending_height:v.spend.height,tip:prior_tips[i]}))),prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'};
  const body={chain:s.chain,funding_txid:s.funding_txid,funding_vout:s.funding_vout,tip_hash:s.tip_hash,tip_height:s.tip_height,tip_segment_work:s.tip_segment_work,observed_at_utc:s.observed_at_utc,expires_at_utc:s.expires_at_utc,history:request},tag=createHash('sha256').update('Purity/SignetHistoryRequest/v1').digest();assert.equal(s.request_id,createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).digest('hex'));
 }
});
test('archived Signet history preserves intermediate rollback and caller risk floors',async()=>{
 assert.equal(typeof m.reviewSignetEvidenceHistory,'function');const f=await fixture(),newer=await archive('purity',327023,String(BigInt(now)-3n)),h={...f.history,observations:[{evidence_json:newer,observed_at_utc:String(BigInt(now)-3n)},...f.history.observations]};let s=m.reviewSignetEvidenceHistory(f.current,f.point,h,w,now);assert.equal(s.path_reorg_depth,'1');assert.equal(s.conservative_reorg_depth,'1');const same=m.reviewSignetEvidenceHistory(f.current,f.point,{...f.history,observations:[{evidence_json:f.current,observed_at_utc:now},{evidence_json:f.early,observed_at_utc:now}]},w,now);assert.equal(same.prior_tip_count,'2');assert.equal(same.timeline_count,'3');assert.equal(same.path_reorg_depth,'1');s=m.reviewSignetEvidenceHistory(f.current,f.point,{...h,prior_reorg_depth:'4'},w,now);assert.equal(s.conservative_reorg_depth,'4');for(const extra of [{observation_fault:true},{unanchored_spend_count:'2'}]){s=m.reviewSignetEvidenceHistory(f.current,f.point,{...f.history,...extra},w,now);assert.equal(s.conservative_reorg_depth,'1');}
});
test('archived Signet history rejects cross-script cross-chain missing or malformed proofs and clocks',async()=>{
 assert.equal(typeof m.reviewSignetEvidenceHistory,'function');const f=await fixture(),other=await fixture('bitcoin');for(const change of [h=>h.observations=null,h=>h.extra=true,h=>h.prior_reorg_depth='4294967296',h=>h.unanchored_spend_count='01',h=>h.observation_fault=0,h=>h.observations[0].observed_at_utc=String(BigInt(now)+1n),h=>h.observations[0].evidence_json=other.early,h=>h.observations[0].evidence_json=' '+f.early,h=>h.observations[0].extra=true,h=>h.observations.push({evidence_json:f.early,observed_at_utc:String(BigInt(now)-3n)})]){const h=structuredClone(f.history);change(h);assert.throws(()=>m.reviewSignetEvidenceHistory(f.current,f.point,h,w,now));}
 const wrong=JSON.parse(f.early);wrong.script_pubkey='0014'+'00'.repeat(20);wrong.discovery.script_pubkey=wrong.script_pubkey;wrong.discovery.matches=[];assert.throws(()=>m.reviewSignetEvidenceHistory(f.current,f.point,{...f.history,observations:[{evidence_json:canonicalize(wrong),observed_at_utc:String(BigInt(now)-2n)}]},w,now));
 assert.throws(()=>m.reviewSignetEvidenceHistory(f.current,{...f.point,wtxid:'00'.repeat(32)},f.history,w,now));assert.throws(()=>m.reviewSignetEvidenceHistory(f.current,f.point,f.history,w,String(BigInt(now)-1n)));assert.throws(()=>m.reviewSignetEvidenceHistory(f.current,f.point,f.history,w,String(BigInt(now)+10000n)));assert.throws(()=>m.reviewSignetEvidenceHistory(f.current,f.point,f.history,{...w,BrowserSignetHeaderPath:class extends w.BrowserSignetHeaderPath{static from_electrum_window(...args){const p=super.from_electrum_window(...args);p.review_history=undefined;return p;}}},now));
});
test('a fresh Electrum capture can anchor history without a prior indexed capture',async()=>{
 const f=await fixture(), history={...f.history,observations:[]};
 const summary=m.reviewSignetEvidenceHistory(f.current,f.point,history,w,now);
 assert.equal(summary.prior_tip_count,'1');
 assert.equal(summary.anchor_count,'1');
 assert.equal(summary.anchors[0].spending_wtxid,f.spend.wtxid);
 assert.equal(summary.funds_authorized,false);
});
test('archived Signet history deduplicates exact observations without erasing distinct observation times',async()=>{
 assert.equal(typeof m.reviewSignetEvidenceHistory,'function');const f=await fixture('bitcoin'),h={...f.history,observations:[...f.history.observations,...f.history.observations,{...f.history.observations[0],observed_at_utc:String(BigInt(now)-1n)}]},s=m.reviewSignetEvidenceHistory(f.current,f.point,h,w,now);assert.equal(s.prior_tip_count,'3');assert.equal(s.path_count,'1');assert.equal(s.anchor_count,'3');assert.equal(s.block_count,'1');assert.equal(s.observed_at_utc,now);assert.equal(s.checked_at_utc,now);
});
test('archived Signet history releases every Native path and review on success and transaction failure',async()=>{
 assert.equal(typeof m.reviewSignetEvidenceHistory,'function');const f=await fixture(),live={paths:0,reviews:0},wrap=(v,k)=>{live[k]++;const free=v.free.bind(v);v.free=()=>{live[k]--;free();};return v;},verifier={...w,BrowserSignetHeaderPath:class extends w.BrowserSignetHeaderPath{static from_electrum_window(...args){const p=wrap(super.from_electrum_window(...args),'paths');const history=p.review_history.bind(p);p.review_history=(...a)=>wrap(history(...a),'reviews');return p;}}};
 m.reviewSignetEvidenceHistory(f.current,f.point,f.history,verifier,now);assert.deepEqual(live,{paths:0,reviews:0});const bad=JSON.parse(f.current);bad.transactions[0].tx_hex='00';assert.throws(()=>m.reviewSignetEvidenceHistory(canonicalize(bad),f.point,f.history,verifier,now));assert.deepEqual(live,{paths:0,reviews:0});
});

test('Native Signet history preserves same-second repeated tips through an explicit ordered timeline',()=>{
 const f=signetEvidenceFixture('purity',327023),paths=[1,2].map(count=>w.BrowserSignetHeaderPath.from_electrum_headers('purity',f.rows.slice(0,count).map(row=>row.header_hex).join('')));let h;
 try{const tip=path=>{const t=JSON.parse(path.tip());return {tip_hash:t.tip_hash,tip_height:t.height,segment_work:t.segment_work,observed_at_utc:now};},a=tip(paths[1]),b=tip(paths[0]),request={prior_tips:[a,b],anchors:[],prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0',timeline:[a,b,a]};
  h=new w.BrowserSignetHistoryReview(paths[1],'11'.repeat(32),'0',JSON.stringify(request),now,now,'7200');for(const path of paths)h.add_path(path);const s=JSON.parse(h.finish(now));assert.equal(s.timeline_count,'3');assert.equal(s.prior_tip_count,'2');assert.equal(s.path_reorg_depth,'1');for(const timeline of [[],[a],[a,{...b,tip_hash:'ff'.repeat(32)}],Array(257).fill(a),[a,{...b,observed_at_utc:String(BigInt(now)-1n)},a]])assert.throws(()=>new w.BrowserSignetHistoryReview(paths[1],'11'.repeat(32),'0',JSON.stringify({...request,timeline}),now,now,'7200'));
 }finally{h?.free();paths.forEach(p=>p.free());}
});
