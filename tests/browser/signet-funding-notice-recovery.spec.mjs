import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
const vectors=JSON.parse(readFileSync('test-vectors/local-wallet/signet-funding-notice-recovery-v1.json'));
for(const c of vectors.cases)test(`original notice Native verification ${c.side}/${c.initiator}/${c.party} preserves exact commitment without adopting PRIVATE`,async({page})=>{
 await loadTradingPage(page);
 const result=await page.evaluate(async c=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const seed=Uint8Array.from(c.seed_hex.match(/../g).map(h=>parseInt(h,16)));
  const verify=(unsigned=c.unsigned_event_json,event=c.inner_event_json,tx=c.signed_tx_hex,context=c.context_json)=>JSON.parse(w.verify_signet_local_funding_notice(seed,c.session_nonce,context,c.request_json,tx,unsigned,event));
  const value=verify(),failures=[];
  const changed=JSON.parse(c.inner_event_json);changed.signature='00'.repeat(64);
  const body=JSON.parse(c.unsigned_event_json);body.payload.txid='79'.repeat(32);
  const later=JSON.parse(c.context_json);later.now_utc=String(BigInt(later.now_utc)+5000n);
  for(const args of [[c.unsigned_event_json+' '],[c.unsigned_event_json,JSON.stringify(changed)],[JSON.stringify(body)],[c.unsigned_event_json,c.inner_event_json,c.signed_tx_hex.slice(0,-2)+'ff'],[c.unsigned_event_json,c.inner_event_json,c.signed_tx_hex,JSON.stringify(later)]]){
   try{verify(...args);failures.push(false);}catch{failures.push(true);}
  }
  seed.fill(0);return {value,failures};
 },c);
 expect(result.failures).toEqual(Array(5).fill(true));
 expect(result.value.format).toBe('purity-signet-local-funding-notice-verification-v1');
 expect(result.value.inner_event_json).toBe(c.inner_event_json);expect(result.value.funding_txid).toBe(c.funding_txid);expect(result.value.funding_wtxid).toBe(c.funding_wtxid);
 expect(result.value.signature_time).toBe('not_proved');expect(result.value.prior_propagation_possible).toBe(true);
 for(const name of ['signing_authorized','funds_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated','source_authenticated','history_completeness_proved'])expect(result.value[name]).toBe(false);
 for(const name of ['outer_event_json','seed','signed_tx_hex','secret_hex'])expect(result.value).not.toHaveProperty(name);
});
