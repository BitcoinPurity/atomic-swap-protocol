import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {checkpointHeaderWindow,indexedSignetEvidenceFixture,signetEvidenceFixture,evidenceNow as now} from '../helpers/signet-evidence-fixture.mjs';
const fixtures=[['bitcoin',327022],['purity',327023]].map(([chain,height])=>{
 const {rows,hashes}=signetEvidenceFixture(chain,height);
 const script=chain==='bitcoin'?'00146f53c77e05e66869f55a5cac70dcb01d52af0bb8':'0014c84acadd8fd3ff61729e832e30e8515589a05eec';
 return {chain,height,rows,hashes,script,index:indexedSignetEvidenceFixture(chain,height,script).index};
});
test('Signet evidence captures indexed witnesses and replays offline after closing both source readers',async({page})=>{
 await loadTradingPage(page);const results=await page.evaluate(async({fixtures,now,checkpointHeaderWindow})=>{
  const [m,w]=await Promise.all([import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js')]);await w.default();const results=[];
  for(const f of fixtures){
   const {chain,height,script,index}=f,queries=[];
   const fetcher=async(url,init)=>{
    const q=JSON.parse(init.body);queries.push(q);
    if(url==='/electrum/signet/history'){
     if(q.scripthash!==index.scripthash||q.height!==index.height)throw Error('incorrect Electrum history selection');
     return Response.json(index);
    }
    const frame={chain,activation_block_hash:index.activation_block_hash,tip_height:height,tip_hash:index.tip_hash};
    if(url==='/electrum/signet/window')return Response.json({...frame,
      headers_hex:[...checkpointHeaderWindow,...f.rows.slice(0,height-327021).map(row=>row.header_hex)].slice(-12).join('')});
    if(url==='/electrum/signet/headers'&&q.tip_only===true)return Response.json({...frame,headers_start:null,headers_hex:null});
    throw Error('unexpected Electrum query');
   };
   const r=new m.BrowserSignetReader({chain,electrum:true,max_tip_age_seconds:'7200'},w,fetcher,()=>now);let raw;
   try{raw=await r.captureScriptEvidence(await r.getVerifiedSnapshot(),script,'327022');}finally{r.close();}
   const before=queries.length,s=m.inspectSignetScriptEvidence(raw,w);
   if(queries.length!==before||JSON.stringify(queries).includes(script))throw Error('offline replay or query privacy violated');
   const changed=JSON.parse(raw);changed.transactions.pop();
   let truncated=false;try{m.inspectSignetScriptEvidence(JSON.stringify(changed),w);}catch{truncated=true;}
   results.push({chain,s,truncated,rawReturned:Object.hasOwn(s,'blocks')});
  }return results;
 },{fixtures,now,checkpointHeaderWindow});
 expect(results).toHaveLength(2);for(const {chain,s,truncated,rawReturned}of results){expect(s.header.tip.chain).toBe(chain);expect(s.discovery.matches.some(m=>m.spend)).toBe(true);expect(Object.hasOwn(s.header,'proof_batches')).toBe(false);expect(s.source_authenticated).toBe(false);expect(truncated).toBe(true);expect(rawReturned).toBe(false);for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(s[k]).toBe(false);}
});
test('Signet evidence retains bounded Electrum windows and rejects copied snapshots without refreshing old archives',async({page})=>{
 await loadTradingPage(page);const result=await page.evaluate(async({f,now,checkpointHeaderWindow})=>{
  const [m,w]=await Promise.all([import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js')]);await w.default();
  let height=327023;
  const fetcher=async(url,init)=>{
   const q=JSON.parse(init.body),tip_hash=f.hashes[height-327022];
   const frame={chain:'purity',activation_block_hash:f.hashes[0],tip_height:height,tip_hash};
   if(url==='/electrum/signet/window')return Response.json({...frame,
     headers_hex:[...checkpointHeaderWindow,...f.rows.slice(0,height-327021).map(row=>row.header_hex)].slice(-12).join('')});
   if(url==='/electrum/signet/headers'&&q.tip_only===true)return Response.json({...frame,headers_start:null,headers_hex:null});
   throw Error('unexpected Electrum header request');
  };
  const r=new m.BrowserSignetReader({chain:'purity',max_tip_age_seconds:'7200'},w,fetcher,()=>now);
  try{
   const old=await r.getVerifiedSnapshot(),oldRaw=await r.captureHeaderEvidence(old);height=327024;
   const current=await r.getVerifiedSnapshot(),raw=await r.captureHeaderEvidence(current);
   let copied=false,stale=false;
   try{await r.captureHeaderEvidence({...current});}catch{copied=true;}
   try{await r.captureHeaderEvidence(old);}catch{stale=true;}
   return {current:m.inspectSignetHeaderEvidence(raw,w).tip.height,old:m.inspectSignetHeaderEvidence(oldRaw,w).tip.height,
    headers:JSON.parse(raw).headers_hex.length/160,copied,stale};
  }finally{r.close();}
 },{f:fixtures.find(f=>f.chain==='purity'),now,checkpointHeaderWindow});
 expect(result).toEqual({current:'327024',old:'327023',headers:12,copied:true,stale:true});
});
test('Signet evidence retention keeps verified old-path facts when final currentness or the local callback fails',async({page})=>{
 await loadTradingPage(page);const results=await page.evaluate(async({f,now,checkpointHeaderWindow})=>{
  const [m,w]=await Promise.all([import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js')]);await w.default();const results=[];
  for(const mode of ['changed','throw']){
   let moved=false,retained=0,saved;
   const {index}=f;
   const fetcher=async(url,init)=>{
    const q=JSON.parse(init.body);
    if(url==='/electrum/signet/history')return Response.json(index);
    const tip_height=moved?327022:index.tip_height,tip_hash=moved?index.activation_block_hash:index.tip_hash;
    const frame={chain:'purity',activation_block_hash:index.activation_block_hash,tip_height,tip_hash};
    if(url==='/electrum/signet/window')return Response.json({...frame,
      headers_hex:[...checkpointHeaderWindow,...f.rows.slice(0,tip_height-327021).map(row=>row.header_hex)].slice(-12).join('')});
    if(url==='/electrum/signet/headers'&&q.tip_only===true)return Response.json({...frame,headers_start:null,headers_hex:null});
    throw Error('unexpected Electrum query');
   };
   const r=new m.BrowserSignetReader({chain:'purity',electrum:true,max_tip_age_seconds:'7200'},w,fetcher,()=>now);let rejected=false;
   try{const tip=await r.getVerifiedSnapshot();try{await r.captureScriptEvidence(tip,'0014c84acadd8fd3ff61729e832e30e8515589a05eec','327022',undefined,(raw,signal)=>{if(signal.aborted)throw Error('callback started cancelled');retained++;saved=raw;if(mode==='changed')moved=true;else throw Error('local retention failure');});}catch{rejected=true;}const s=m.inspectSignetScriptEvidence(saved,w);results.push({mode,rejected,retained,height:s.header.tip.height,source:s.source_authenticated,release:s.inventory_release_authorized,spend:s.discovery.matches.some(m=>m.spend)});}finally{r.close();}
  }return results;
 },{f:fixtures.find(f=>f.chain==='purity'),now,checkpointHeaderWindow});
 expect(results).toEqual(['changed','throw'].map(mode=>({mode,rejected:true,retained:1,height:'327023',source:false,release:false,spend:true})));
});
