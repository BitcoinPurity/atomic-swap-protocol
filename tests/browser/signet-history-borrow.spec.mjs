import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {historyBorrowFixture,borrowNow as now} from '../helpers/signet-history-borrow-fixture.mjs';
const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixtures=await Promise.all(['bitcoin','purity'].map(chain=>historyBorrowFixture(native,chain)));

async function scenario({fixtures,now,mode}){
 const r=await import('/dist/signet-reader.js'),w=await import('/wasm/purity_wasm.js');await w.default();
 if(typeof r.withSignetEvidenceHistory!=='function')throw Error('missing scoped Native history capability');
 const counts={created:0,freed:0};
 const verifier={...w,BrowserSignetHeaderPath:class extends w.BrowserSignetHeaderPath{
  static from_electrum_window(...args){
   const path=super.from_electrum_window(...args),review=path.review_history.bind(path);
   path.review_history=(...args)=>{const h=review(...args),free=h.free.bind(h);counts.created++;h.free=()=>{counts.freed++;free();};return h;};
   return path;
  }
 }};
 const call=(f,clock,consume,signal)=>r.withSignetEvidenceHistory(f.current,f.point,f.history,verifier,clock,consume,signal);
 const dead=p=>{try{p.finish(now);return false;}catch{return true;}};
 if(mode==='nested'){
  const handles=[],signals=[],summaries=[];
  const result=await call(fixtures[0],()=>now,async(a,s,signal)=>{
   handles.push(a);signals.push(signal);summaries.push(s);
   return call(fixtures[1],()=>now,async(b,t,otherSignal)=>{
    handles.push(b);signals.push(otherSignal);summaries.push(t);await new Promise(resolve=>setTimeout(resolve,0));
    if(counts.freed!==0||signal.aborted||otherSignal.aborted)throw Error('premature release');
    if(!(a instanceof w.BrowserSignetHistoryReview)||!(b instanceof w.BrowserSignetHistoryReview))throw Error('not Native proofs');
    if(JSON.parse(a.finish(now)).chain!=='bitcoin'||JSON.parse(b.finish(now)).chain!=='purity')throw Error('wrong chain');return 'combined';
   },signal);
  });
  return {result,counts,allDead:handles.every(dead),aborted:signals.every(s=>s.aborted),frozen:summaries.every(s=>Object.isFrozen(s)&&Object.isFrozen(s.anchors)),same:summaries.every((s,i)=>JSON.stringify(s)===JSON.stringify(r.reviewSignetEvidenceHistory(fixtures[i].current,fixtures[i].point,fixtures[i].history,w,now))),flags:summaries.every(s=>['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized','source_authenticated','history_completeness_proved'].every(k=>s[k]===false))};
 }
 const outcomes=[];
 for(const type of mode==='cancel'?['pre','pending','throw']:['rollback','deadline','expired','invalid']){
  const stop=new AbortController();let clock=type==='expired'?String(BigInt(JSON.parse(fixtures[1].current).header.tip.mtp)+7199n):now,p,called=false,enter,resume,done;
  const entered=new Promise(r=>enter=r),pending=new Promise(r=>resume=r),finished=new Promise(r=>done=r);
  if(type==='pre')stop.abort();
  const f=structuredClone(fixtures[1]);if(type==='invalid')f.history.observations[0].observed_at_utc=String(BigInt(now)+1n);
  const result=call(f,()=>clock,async proof=>{
   called=true;p=proof;enter();
   if(type==='pending'){await pending;try{if(!dead(p))throw Error('late Native handle still usable');return 'late';}finally{done();}}
   await Promise.resolve();if(type==='throw')throw Error('consumer stopped');clock=String(BigInt(clock)+(type==='rollback'?-1n:type==='deadline'?30n:2n));return 'must not escape';
  },stop.signal);
  if(type==='pending'){await entered;stop.abort();}
  let rejected=false;try{await result;}catch{rejected=true;}
  if(type==='pending'){resume();await finished;}
  outcomes.push({type,rejected,called,dead:p?dead(p):true});
 }
 return {counts,outcomes};
}
test('browser retains both Native history proofs across nested awaits and releases the scoped handles',async({page})=>{
 await loadTradingPage(page);expect(await page.evaluate(scenario,{fixtures,now,mode:'nested'})).toEqual({result:'combined',counts:{created:2,freed:2},allDead:true,aborted:true,frozen:true,same:true,flags:true});
});
test('browser aborts pending history lending and rejects late results and callback exceptions',async({page})=>{
 await loadTradingPage(page);expect(await page.evaluate(scenario,{fixtures,now,mode:'cancel'})).toEqual({counts:{created:2,freed:2},outcomes:[{type:'pre',rejected:true,called:false,dead:true},{type:'pending',rejected:true,called:true,dead:true},{type:'throw',rejected:true,called:true,dead:true}]});
});
test('browser refuses clock rollback deadline expiry and invalid historical declarations',async({page})=>{
 await loadTradingPage(page);expect(await page.evaluate(scenario,{fixtures,now,mode:'invalid'})).toEqual({counts:{created:3,freed:3},outcomes:[{type:'rollback',rejected:true,called:true,dead:true},{type:'deadline',rejected:true,called:true,dead:true},{type:'expired',rejected:true,called:true,dead:true},{type:'invalid',rejected:true,called:false,dead:true}]});
});
