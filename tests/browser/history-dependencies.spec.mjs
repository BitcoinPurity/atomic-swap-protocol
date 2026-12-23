import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
const cases=JSON.parse(readFileSync('test-vectors/history-dependencies.json')).cases;
for(const c of cases)test(`populated history dependency ${c.id}`,async({page})=>{
 await page.goto('/');const result=await page.evaluate(async c=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const s=structuredClone(c.snapshot_without_demo_hpke_key);s.private_material.negotiation_keys={encryption_key_hex:c.local_demo_hpke_key_number.toString(16).padStart(64,'0')};
  const raw=JSON.stringify(s),duplicate='{"trade_id":'+JSON.stringify(s.trade_id)+','+raw.slice(1),values={},again={},rejected={};
  for(const name of Object.keys(c.summaries)){values[name]=w[name](raw,c.revision,c.epoch);try{w[name](duplicate,c.revision,c.epoch);rejected[name]=false;}catch{rejected[name]=true;}again[name]=w[name](raw,c.revision,c.epoch);}
  return {values,again,rejected};
 },c);expect(result).toEqual({values:c.summaries,again:c.summaries,rejected:Object.fromEntries(Object.keys(c.summaries).map(n=>[n,true]))});
});
