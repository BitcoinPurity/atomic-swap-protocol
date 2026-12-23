import {test,expect} from '@playwright/test';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {controlHistory} from '../helpers/browser-control-history.mjs';
for(const scope of ['funded','locally-unfunded'])for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])test(`Native control history Chrome ${scope} ${side} ${party} ${leg}`,async({page})=>{
 const h=await controlHistory(scope,side,party,leg);h.snapshot.private_material.note={'10':'ten','2':'two','💧':'pair','\uE000':'bmp'};
 const data={snapshot:h.snapshot,journal_revision:h.revision,writer_epoch:h.epoch},tag=createHash('sha256').update('Purity/BrowserControlHistory/v1').digest(),digest=createHash('sha256').update(tag).update(tag).update(canonicalize(data)).digest('hex');
 await page.goto('/');const r=await page.evaluate(async data=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const before=JSON.stringify(data.snapshot),fn=wasm.validate_browser_control_history,summary=JSON.parse(fn(before,data.journal_revision,data.writer_epoch)),bad=structuredClone(data.snapshot);bad.private_material.recovery_authorizations.reverse();let rejected=false;try{fn(JSON.stringify(bad),data.journal_revision,data.writer_epoch);}catch{rejected=true;}
  const {canonicalJson}=await import('/dist/canonical.js'),enc=new TextEncoder(),tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Purity/BrowserControlHistory/v1'))),body=enc.encode(canonicalJson(data)),bytes=new Uint8Array(64+body.length);bytes.set(tag);bytes.set(tag,32);bytes.set(body,64);
  return {summary,rejected,unchanged:JSON.stringify(data.snapshot)===before,browserDigest:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')};
 },data);
 expect(r.summary.format).toBe('purity-browser-native-control-history-v1');expect(r.summary.role).toBe(h.snapshot.state.role);expect(r.summary.trade_id).toBe(h.snapshot.trade_id);expect(r.summary.agreement_id).toBe(h.snapshot.agreement_id);expect(r.summary.local_author_pubkey).toBe(h.snapshot.private_material.local_author_pubkey);expect(r.summary.journal_revision).toBe(h.revision);expect(r.summary.writer_epoch).toBe(h.epoch);expect(r.summary.history_digest).toBe(digest);expect(r.browserDigest).toBe(digest);expect(r.rejected).toBe(true);expect(r.unchanged).toBe(true);
 expect(r.summary.authorization_count).toBe('2');expect(r.summary.watch_authorization_count).toBe('1');expect(r.summary.origin_present).toBe(true);expect(r.summary.watch_resume_context).toBe(h.watch.context);for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(r.summary[k]).toBe(false);expect(JSON.stringify(r.summary)).not.toContain('key_proof');
});
