import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
const vectors=JSON.parse(readFileSync('test-vectors/local-wallet/signet-contract-semantics-v1.json'));
test('browser has opaque Native isolation objects and full signed funding binding without JSON promotion',async({page})=>{
 await loadTradingPage(page);const r=await page.evaluate(async v=>{const w=await import('/wasm/purity_wasm.js');await w.default();if(typeof w.BrowserSignetInputIsolation!=='function'||typeof w.BrowserSignetFundingIsolationReview!=='function')throw Error('missing Native funding isolation capability');let constructed=false;try{new w.BrowserSignetInputIsolation().finish(v.context.now_utc);constructed=true;}catch{}const output=[];
  for(const c of v.cases){const request={chain:c.chain,context_json:JSON.stringify(v.context),actor:c.actor,binding:c.frozen,policy:{min_input_depth:'3',intended_min_depth:'100',opposite_min_depth:'6',max_tip_age_seconds:'300'}},review=new w.BrowserSignetFundingIsolationReview(JSON.stringify(request),v.context.now_utc);try{let incomplete=false,copied=false;try{review.finish(v.context.now_utc);}catch{incomplete=true;}try{review.add_input(Object.assign(Object.create(w.BrowserSignetInputIsolation.prototype),{proof:{outpoint_txid:'42'.repeat(32)}}),v.context.now_utc);}catch{copied=true;}output.push({id:review.request_id(),incomplete,copied});}finally{review.free();}}
  return {constructed,output,headerFactory:typeof w.BrowserSignetHeaderPath.prototype.review_input_isolation};
 },vectors);expect(r.constructed).toBe(false);expect(r.headerFactory).toBe('function');expect(r.output).toHaveLength(2);for(const row of r.output){expect(row.id).toMatch(/^[0-9a-f]{64}$/);expect(row.incomplete&&row.copied).toBe(true);}expect(r.output[0].id).not.toBe(r.output[1].id);
});
