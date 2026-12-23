import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetHistoryFixture,historyNow as now} from '../helpers/signet-history-fixture.mjs';
const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function data(chain,retreat){const f=signetHistoryFixture(native,chain,{retreat});try{return {chain,retreat,windows:f.windows,script:f.script,observations:f.observations,request:f.request,point:f.point,block_hash:f.block_hash,raw:f.raw,spend_wtxid:f.spend_wtxid};}finally{f.free();}}
const fixtures=['bitcoin','purity'].flatMap(chain=>[false,true].map(retreat=>data(chain,retreat)));
test('Signet Native history binds indexed transaction witnesses and preserves an intermediate path rollback',async({page})=>{
 await loadTradingPage(page);const results=await page.evaluate(async({fixtures,now})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const output=[];
  for(const f of fixtures){const paths=f.windows.map((raw,i)=>w.BrowserSignetHeaderPath.from_electrum_window(f.chain,String(327022+i),raw));const h=new w.BrowserSignetHistoryReview(paths[2],f.point.txid,f.point.vout,JSON.stringify(f.request),now,now,'7200');
   try{let missing=false;try{h.finish(now);}catch{missing=true;}if(!missing)throw Error('missing proofs treated as empty history');for(const hash of new Set(f.request.prior_tips.map(t=>t.tip_hash)))h.add_path(paths.find(p=>JSON.parse(p.tip()).tip_hash===hash));h.add_indexed_spender(f.block_hash,f.raw);const s=JSON.parse(h.finish(now));if(s.anchors[0].spending_wtxid!==f.spend_wtxid||JSON.stringify(s).includes(f.raw))throw Error('witness identity or privacy mismatch');output.push({chain:f.chain,retreat:f.retreat,summary:s});}
   finally{h.free();paths.forEach(p=>p.free());}
  }return output;
 },{fixtures,now});
 expect(results).toHaveLength(4);for(const {chain,retreat,summary:s}of results){expect(s.chain).toBe(chain);expect(s.path_reorg_depth).toBe(retreat?'2':'0');expect(s.conservative_reorg_depth).toBe(retreat?'2':'0');expect(s.declared_proofs_complete).toBe(true);expect(s.history_completeness_proved).toBe(false);expect(s.source_authenticated).toBe(false);for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(s[k]).toBe(false);}
});
test('Signet confirmed-spend history inherits its fixed snapshot and cannot certify copied or incomplete declarations',async({page})=>{
 await loadTradingPage(page);const result=await page.evaluate(async({f,now})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const paths=f.windows.map((raw,i)=>w.BrowserSignetHeaderPath.from_electrum_window(f.chain,String(327022+i),raw)),p=paths[0];const scan=p.start_script_scan(f.script,'327022','7200',now);let proof,h;
  try{scan.load_electrum_history(JSON.stringify(f.observations));const m=JSON.parse(scan.finish(now)).matches.find(m=>m.txid===f.point.txid&&m.vout===f.point.vout);proof=scan.confirmed_spend(m.txid,m.vout,m.wtxid,f.raw,now);const original=JSON.parse(proof.finish(now));h=proof.review_history(JSON.stringify(f.request),now);let missing=false;try{h.finish(now);}catch{missing=true;}for(const hash of new Set(f.request.prior_tips.map(t=>t.tip_hash)))h.add_path(paths.find(p=>JSON.parse(p.tip()).tip_hash===hash));h.add_indexed_spender(f.block_hash,f.raw);const s=JSON.parse(h.finish(now));let copied=false,expired=false;try{Object.assign(Object.create(w.BrowserSignetHistoryReview.prototype),s).finish(now);}catch{copied=true;}try{h.finish(String(BigInt(s.expires_at_utc)+1n));}catch{expired=true;}return {missing,copied,expired,samePoint:s.funding_txid===original.funding_txid,sameTip:s.tip_hash===original.tip_hash,sameExpiry:s.expires_at_utc===original.expires_at_utc,depth:s.path_reorg_depth,release:s.inventory_release_authorized,source:s.source_authenticated};}
  finally{h?.free();proof?.free();scan.free();paths.forEach(p=>p.free());}
 },{f:fixtures.find(f=>f.chain==='purity'&&!f.retreat),now});
 expect(result).toEqual({missing:true,copied:true,expired:true,samePoint:true,sameTip:true,sameExpiry:true,depth:'1',release:false,source:false});
});
