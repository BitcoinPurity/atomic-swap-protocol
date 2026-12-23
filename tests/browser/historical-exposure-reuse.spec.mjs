import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {historicalExposureSource} from '../helpers/historical-exposure-source.mjs';
const vectors=JSON.parse(readFileSync('test-vectors/historical-exposures.json'));

for(const c of vectors.cases)test(`Native historical exposure ${c.id}`,async({page})=>{
  const [side,party,clock]=c.id.split('/'),h=await historicalExposureSource(side,party,clock==='later-marker');
  await page.goto('/');
  const result=await page.evaluate(async({c,h})=>{
    const w=await import('/wasm/purity_wasm.js');await w.default();
    const check=x=>w.validate_browser_first_reveal_history(JSON.stringify(x.snapshot),x.revision,x.epoch);
    const before=JSON.stringify(h),marker=check(h.marker),queued=check(h.queued),again=check(h.queued);
    const e=h.queued.snapshot.private_material.first_reveal_exposure,r=h.queued.snapshot.private_material.queued_first_redeem.record;
    const raw=w.validate_browser_first_redeem(e.context_json,e.record.frozen_request_json,h.queued.snapshot.private_material.local_author_pubkey,e.record.frozen_at_utc,JSON.stringify(e.record),JSON.stringify(r));
    const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))),sha=[...bytes].map(v=>v.toString(16).padStart(2,'0')).join('');
    const bad=structuredClone(h.queued);bad.snapshot.private_material.first_reveal_exposure.preparation.signature.signature_hex='00';let rejected=false;try{check(bad);}catch{rejected=true;}
    const prep=h.marker.snapshot.private_material.first_reveal_exposure.preparation.signature;
    const clocks=[String(BigInt(prep.prepared_at_utc)-1n),String(BigInt(prep.risk.utc_upper)+1n),'0'+prep.signature_checked_at_utc,Number(prep.signature_checked_at_utc)];
    const clockRejections=clocks.map(at=>{const bad=structuredClone(h.marker),p=bad.snapshot.private_material.first_reveal_exposure.preparation;p.signature.signature_checked_at_utc=at;p.checked_at_utc=at;try{check(bad);return false;}catch{return true;}});
    return {marker,queued,again,sha,rejected,clockRejections,unchanged:JSON.stringify(h)===before};
  },{c,h:{marker:h.marker,queued:h.queued}});
  expect(result).toEqual({marker:c.marker_summary_json,queued:c.queued_summary_json,again:c.queued_summary_json,sha:c.redeem_sha256,rejected:true,clockRejections:[true,true,true,true],unchanged:true});
});
