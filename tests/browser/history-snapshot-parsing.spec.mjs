import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
const references=JSON.parse(readFileSync('test-vectors/history-snapshot-parsing.json')).cases;
const sources=JSON.parse(readFileSync('test-vectors/historical-exposures.json')).cases;
for(const c of references)test(`Native parsed history ${c.id}`,async({page})=>{
 const source=sources.find(s=>s.id===c.id);await page.goto('/');
 const result=await page.evaluate(async({source,names})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const raw=source.marker_snapshot_json,body=JSON.parse(raw),duplicate='{"trade_id":'+JSON.stringify(body.trade_id)+','+raw.slice(1),values={},again={},rejected={};
  for(const name of names){values[name]=w[name](raw,source.revision,source.epoch);try{w[name](duplicate,source.revision,source.epoch);rejected[name]=false;}catch{rejected[name]=true;}again[name]=w[name]('\n'+raw+' ',source.revision,source.epoch);}
  return {values,again,rejected};
 },{source,names:Object.keys({...c.summaries,...c.receipt_summaries})});
 const expected={...c.summaries,...c.receipt_summaries};
 expect(result).toEqual({values:expected,again:expected,rejected:Object.fromEntries(Object.keys(expected).map(n=>[n,true]))});
});
test('Native history input keeps exact 8 MiB public framing',async({page})=>{
 const source=sources[0],c=references.find(c=>c.id===source.id);await page.goto('/');
 const result=await page.evaluate(async source=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const raw=source.marker_snapshot_json,padded=raw+' '.repeat(8_388_608-new TextEncoder().encode(raw).length),run=s=>w.validate_browser_control_history(s,source.revision,source.epoch);
  const exact=run(padded);let rejected=false;try{run(padded+' ');}catch{rejected=true;}return {exact,rejected,again:run(raw)};
 },source);
 expect(result).toEqual({exact:c.summaries.validate_browser_control_history,rejected:true,again:c.summaries.validate_browser_control_history});
});
