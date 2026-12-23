import {test,expect} from '@playwright/test';
import {walletNegotiatedFixture} from '../helpers/wallet-negotiated.mjs';
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])test(`owned negotiated Native snapshot ${side}/${initiator}/${party} retains original binding with all action flags false`,async({page})=>{
 const f=walletNegotiatedFixture(side,initiator,party);
 await page.goto('/');
 const input={seed:f.p.seed,nonce:f.p.nonce,profiles:JSON.stringify(f.profiles),context:JSON.stringify(f.context),kind:f.kind,source:f.source,material:JSON.stringify(f.material),now:f.context.now_utc};
 const r=await page.evaluate(async x=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const prepare=(seed=x.seed)=>JSON.parse(w.prepare_wallet_negotiated_swap(seed,x.nonce,x.profiles,x.context,x.kind,x.source,x.material,x.now));
  const result=prepare(),s=JSON.parse(result.snapshot_json),proof=JSON.parse(w.validate_browser_negotiated_binding(result.snapshot_json));let foreignRejected=false;
  try{prepare('19'.repeat(32));}catch{foreignRejected=true;}
  return {format:result.format,trade:s.trade_id,agreement:s.agreement_id,binding:result.binding.binding_id,role:s.state.role,flags:Object.entries(s.state).filter(([k])=>k!=='role').map(([,v])=>v),runtime:Object.keys(s.runtime),outbox:s.outbox,proof,foreignRejected,sourceSame:s.private_material.negotiation_binding.source_json===x.source,secretPresent:s.private_material.local_secret!==undefined};
 },input);
 expect(r.format).toBe('purity-wallet-negotiated-swap-v1');expect(r.trade).toBe(f.context.accept.payload.trade_id);expect(r.agreement).toBe(f.context.accept.payload.agreement_id);expect(r.binding).toMatch(/^[0-9a-f]{64}$/);expect(r.role).toBe(f.p.material.role);expect(r.flags.every(x=>x===false)).toBe(true);expect(r.runtime).toEqual([]);expect(r.outbox).toEqual([]);expect(r.proof.funds_authorized).toBe(false);expect(r.proof.secret_exposure_authorized).toBe(false);expect(r.foreignRejected&&r.sourceSame).toBe(true);expect(r.secretPresent).toBe(party===initiator);
});
