import {test,expect} from '@playwright/test';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {firstRevealHistory} from '../helpers/native-first-reveal-history.mjs';

for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const mode of ['full','marker'])test(`Native private reveal history Chrome ${side} ${party} ${mode}`,async({page})=>{
 const h=await firstRevealHistory(side,party,mode==='marker'?0:2,{markerOnly:mode==='marker'});
 h.snapshot.private_material.note={'10':'ten','2':'two','💧':'pair','\uE000':'bmp'};
 const input={snapshot:h.snapshot,journal_revision:h.revision,writer_epoch:h.epoch},tag=createHash('sha256').update('Purity/BrowserFirstRevealHistory/v1').digest(),digest=createHash('sha256').update(tag).update(tag).update(canonicalize(input)).digest('hex');
 await page.goto('/');const result=await page.evaluate(async data=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const before=JSON.stringify(data.snapshot),check=wasm.validate_browser_first_reveal_history;
  const summary=JSON.parse(check(before,data.journal_revision,data.writer_epoch)),bad=structuredClone(data.snapshot);bad.private_material.first_reveal_exposure.record.marked_at_utc=String(BigInt(bad.private_material.first_reveal_exposure.record.marked_at_utc)+1n);
  let rejected=false;try{check(JSON.stringify(bad),data.journal_revision,data.writer_epoch);}catch{rejected=true;}
  const {canonicalJson}=await import('/dist/canonical.js'),enc=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Purity/BrowserFirstRevealHistory/v1'))),body=enc.encode(canonicalJson(data)),bytes=new Uint8Array(64+body.length);bytes.set(tag);bytes.set(tag,32);bytes.set(body,64);
  const browserDigest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  return {summary,rejected,unchanged:JSON.stringify(data.snapshot)===before,browserDigest};
 },input);
 expect(result.summary.format).toBe('purity-browser-native-first-reveal-history-v1');expect(result.summary.role).toBe(h.snapshot.state.role);expect(result.summary.trade_id).toBe(h.snapshot.trade_id);expect(result.summary.agreement_id).toBe(h.snapshot.agreement_id);expect(result.summary.local_author_pubkey).toBe(h.snapshot.private_material.local_author_pubkey);
 expect(result.summary.journal_revision).toBe(h.revision);expect(result.summary.writer_epoch).toBe(h.epoch);expect(result.summary.history_digest).toBe(digest);expect(result.browserDigest).toBe(digest);expect(result.rejected).toBe(true);expect(result.unchanged).toBe(true);
 expect(result.summary.marker_count).toBe('1');expect(result.summary.candidate_count).toBe(mode==='marker'?'0':'1');for(const k of ['attempt_count','delivery_count'])expect(result.summary[k]).toBe(mode==='marker'?'0':'2');
 for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(result.summary[k]).toBe(false);
 expect(JSON.stringify(result.summary)).not.toContain('signed_tx_hex');expect(JSON.stringify(result.summary)).not.toContain('secret_hex');
});
