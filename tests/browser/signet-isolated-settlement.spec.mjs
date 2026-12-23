import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
const vectors=JSON.parse(readFileSync('test-vectors/local-wallet/signet-contract-semantics-v1.json'));
test('browser isolated settlement rejects JSON shells and consumes transferred funding without money authority',async({page})=>{
 await loadTradingPage(page);const r=await page.evaluate(async v=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  if(typeof w.BrowserSignetIsolatedSettlementReview!=='function')throw Error('missing Native isolated settlement');
  let json=false;try{new w.BrowserSignetIsolatedSettlementReview({},null,v.context.now_utc);}catch{json=true;}
  const rows=[];for(const c of v.cases){const request={chain:c.chain,context_json:JSON.stringify(v.context),actor:c.actor,binding:c.frozen,policy:{min_input_depth:'3',intended_min_depth:'100',opposite_min_depth:'6',max_tip_age_seconds:'300'}},funding=new w.BrowserSignetFundingIsolationReview(JSON.stringify(request),v.context.now_utc);
   let rejected=false,moved=false;try{new w.BrowserSignetIsolatedSettlementReview(null,funding,v.context.now_utc);}catch{rejected=true;}
   try{funding.request_id();}catch{moved=true;}rows.push({rejected,moved});
  }return {json,rows};
 },vectors);expect(r).toEqual({json:true,rows:[{rejected:true,moved:true},{rejected:true,moved:true}]});
});
