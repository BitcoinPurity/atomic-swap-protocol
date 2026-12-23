import {test,expect} from '@playwright/test';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {fundingFeeState} from '../helpers/browser-funding-fee-dispatch.mjs';
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])for(const kind of ['CPFP','CANCEL'])test(`Native funding fee history Chrome ${side} ${party} ${leg} ${kind}`,async({page})=>{
 const e=await fundingFeeState(kind,side,party,leg);await e.run();await e.run();
 e.snapshot.private_material.note={'10':'ten','2':'two','💧':'pair','\uE000':'bmp'};
 const data={snapshot:e.snapshot,journal_revision:e.revision(),writer_epoch:e.epoch},tag=createHash('sha256').update('Purity/BrowserFundingFeeHistory/v1').digest(),digest=createHash('sha256').update(tag).update(tag).update(canonicalize(data)).digest('hex');
 await page.goto('/');const result=await page.evaluate(async data=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const before=JSON.stringify(data.snapshot),fn=wasm.validate_browser_funding_fee_history;
  const summary=JSON.parse(fn(before,data.journal_revision,data.writer_epoch)),bad=structuredClone(data.snapshot);bad.private_material.funding_fee_candidates[0].signatures[0].signature_hex='00';
  let rejected=false;try{fn(JSON.stringify(bad),data.journal_revision,data.writer_epoch);}catch{rejected=true;}
  const {canonicalJson}=await import('/dist/canonical.js'),enc=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Purity/BrowserFundingFeeHistory/v1'))),body=enc.encode(canonicalJson(data)),bytes=new Uint8Array(64+body.length);bytes.set(tag);bytes.set(tag,32);bytes.set(body,64);
  return {summary,rejected,unchanged:JSON.stringify(data.snapshot)===before,browserDigest:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')};
 },data);
 expect(result.summary.format).toBe('purity-browser-native-funding-fee-history-v1');expect(result.summary.role).toBe(e.snapshot.state.role);expect(result.summary.leg).toBe(leg);expect(result.summary.trade_id).toBe(e.snapshot.trade_id);expect(result.summary.agreement_id).toBe(e.snapshot.agreement_id);expect(result.summary.local_author_pubkey).toBe(e.snapshot.private_material.local_author_pubkey);expect(result.summary.journal_revision).toBe(e.revision());expect(result.summary.writer_epoch).toBe(e.epoch);
 expect(result.summary.history_digest).toBe(digest);expect(result.browserDigest).toBe(digest);expect(result.rejected).toBe(true);expect(result.unchanged).toBe(true);expect(result.summary.candidate_count).toBe('1');expect(result.summary.attempt_count).toBe('2');expect(result.summary.delivery_count).toBe('2');
 for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(result.summary[k]).toBe(false);
 expect(JSON.stringify(result.summary)).not.toContain('signed_tx_hex');expect(JSON.stringify(result.summary)).not.toContain('signature_hex');
});
