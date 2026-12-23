import {test,expect} from '@playwright/test';
import {publicRedeemHistory} from '../helpers/public-redeem-history.mjs';
import canonicalize from 'canonicalize';
import {createHash} from 'node:crypto';
for(const role of ['Initiator','Participant'])for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const kind of ['mempool','confirmed'])test(`Native history Chrome ${role} ${side} ${party} ${kind}`,async({page})=>{
 const h=await publicRedeemHistory(role,side,party,kind);h.s.private_material.note={'2':'two','10':'ten','💧':'pair','\uE000':'bmp'};
 const input={role,snapshot:h.s,journal_revision:h.revision,writer_epoch:'1'},tag=createHash('sha256').update('Purity/BrowserPublicRedeemHistory/v1').digest(),digest=createHash('sha256').update(tag).update(tag).update(canonicalize(input)).digest('hex');
 await page.goto('/');const result=await page.evaluate(async data=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {canonicalJson}=await import('/dist/canonical.js');
  const check=wasm[`validate_browser_${data.role.toLowerCase()}_redeem_history`],summary=JSON.parse(check(JSON.stringify(data.snapshot),data.journal_revision,data.writer_epoch));
  const enc=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Purity/BrowserPublicRedeemHistory/v1'))),body=enc.encode(canonicalJson(data)),bytes=new Uint8Array(64+body.length);bytes.set(tag);bytes.set(tag,32);bytes.set(body,64);
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  const wrong=structuredClone(data.snapshot),prefix=data.role.toLowerCase();wrong.private_material[prefix+'_redeem_deliveries'][0].result.txid='00'.repeat(32);let rejected=false;try{check(JSON.stringify(wrong),data.journal_revision,data.writer_epoch);}catch{rejected=true;}
  return {summary,digest,rejected};
 },input);
 expect(result.summary.role).toBe(role);expect(result.summary.history_digest).toBe(digest);expect(result.digest).toBe(digest);expect(result.rejected).toBe(true);
 for(const key of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(result.summary[key]).toBe(false);
 expect(result.summary.candidate_count).toBe('1');expect(result.summary.attempt_count).toBe('1');expect(result.summary.delivery_count).toBe('1');expect(JSON.stringify(result.summary)).not.toContain('07'.repeat(32));
});
