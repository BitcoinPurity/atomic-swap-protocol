import {test,expect} from '@playwright/test';
import {cancellationReviewFixture} from '../helpers/cancellation-review.mjs';

test('Chrome cancellation handles verify four local maker contracts without releasing inventory or funds',async({page})=>{
 const fixtures=[];for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])fixtures.push(await cancellationReviewFixture(side,initiator,side==='SELL'&&initiator==='maker'?20000:0));
 await page.goto('/');const summaries=await page.evaluate(async fixtures=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();return fixtures.map(f=>{const r=new w.BrowserCancellationReview(...[f.request,f.profile,f.evidence,f.inclusion,f.policy].map(JSON.stringify),f.now);try{return JSON.parse(r.summary(f.now));}finally{r.free();}});
 },fixtures);
 expect(summaries).toHaveLength(4);for(const [i,s] of summaries.entries()){expect(s.leg).toBe(fixtures[i].leg);expect(s.cancel_txid).toBe(fixtures[i].request.candidate.txid);expect(s.cancel_wtxid).toBe(fixtures[i].request.candidate.wtxid);for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(s[flag]).toBe(false);expect(s).not.toHaveProperty('signed_tx_hex');expect(s).not.toHaveProperty('secret_hex');}
});
test('Chrome cancellation review rejects unsigned conflict, absent block and unsatisfied current risk policy',async({page})=>{
 const fixture=await cancellationReviewFixture();await page.goto('/');const result=await page.evaluate(async f=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const create=d=>new w.BrowserCancellationReview(...[d.request,d.profile,d.evidence,d.inclusion,d.policy].map(JSON.stringify),d.now);
  return [d=>d.request.candidate.signed_tx_hex=d.request.candidate.unsigned_tx_hex,d=>d.inclusion={height:d.inclusion.height,missing:true},d=>d.policy.chain.min_confirmations='2',d=>d.policy.recent_reorg_depth='1'].map(change=>{const d=structuredClone(f);change(d);try{const r=create(d);r.free();return false;}catch{return true;}});
 },fixture);expect(result).toEqual([true,true,true,true]);
});
test('Chrome copied summary or later reads cannot renew the fixed captured cancellation evidence',async({page})=>{
 const fixture=await cancellationReviewFixture();await page.goto('/');const result=await page.evaluate(async f=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const r=new w.BrowserCancellationReview(...[f.request,f.profile,f.evidence,f.inclusion,f.policy].map(JSON.stringify),f.now);
  try{const first=JSON.parse(r.summary(f.now)),later=JSON.parse(r.summary(String(BigInt(f.now)+10n)));let expired=false,rewound=false;try{r.summary(String(BigInt(f.now)+31n));}catch{expired=true;}try{r.summary(String(BigInt(f.now)-1n));}catch{rewound=true;}return {same:first.expires_at_utc===later.expires_at_utc,expired,rewound};}finally{r.free();}
 },fixture);expect(result).toEqual({same:true,expired:true,rewound:true});
});
