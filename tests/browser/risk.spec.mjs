import { test,expect } from '@playwright/test';
import { riskFixture } from '../helpers/reveal-risk.mjs';
const fixtures=['SELL','BUY'].flatMap(side=>['maker','taker'].map(role=>riskFixture(side,role)));
test('Chrome assesses exact signed-notice HTLC paths and refuses exposure authority and weak/unknown risk inputs',async({page})=>{
  await page.goto('/');
  const result=await page.evaluate(async fixtures=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
    const results=[];
    for(const fixture of fixtures){
      const pair=['first','second'].map(name=>{
        const l=fixture.legs[name];
        return wasm.BrowserOutpointScan.from_electrum_unspent(JSON.stringify(l.profile),
          JSON.stringify(l.indexedEvidence),fixture.context.now_utc,'30',JSON.stringify(l.indexedRequest));
      });
      try{
        const review=JSON.parse(wasm.assess_swap_reveal(JSON.stringify(fixture.context),JSON.stringify(fixture.request),...pair));
        const refused=[];
        for(const field of ['require_mempool','require_replacement']){const q=structuredClone(fixture.request);q.policy.first[field]=true;try{wasm.assess_swap_reveal(JSON.stringify(fixture.context),JSON.stringify(q),...pair);refused.push(false);}catch{refused.push(true);}}
        const q=structuredClone(fixture.request);q.policy.first.mtp_advance='0';
        try{wasm.assess_swap_reveal(JSON.stringify(fixture.context),JSON.stringify(q),...pair);refused.push(false);}catch{refused.push(true);}
        results.push({review,refused});
      }finally{pair.forEach(scan=>scan.free());}
    }
    return results;
  },fixtures);
  expect(result).toHaveLength(4);
  for(const [i,r] of result.entries()){
    expect(r.review.trade_id).toBe(fixtures[i].context.accept.payload.settlement.trade_id);
    expect(r.review.first.funding_txid).toBe(fixtures[i].legs.first.request.txid);
    expect(r.review.second.funding_txid).toBe(fixtures[i].legs.second.request.txid);
    expect(r.review.funds_authorized).toBe(false);expect(r.review.secret_exposure_authorized).toBe(false);
    expect(r.review.utc_upper).toBe('1800000002');expect(r.refused).toEqual([true,true,true]);
  }
});
