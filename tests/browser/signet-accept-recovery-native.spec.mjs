import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetAcceptRecovery} from '../helpers/signet-accept-recovery.mjs';
test.setTimeout(60000);
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Native ACCEPT recovery ${side}/${initiator} keeps separate evaluation and adoption clocks`,async({page})=>{
 const fixture=signetAcceptRecovery(side,initiator);await loadTradingPage(page);const result=await page.evaluate(async f=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();if(typeof w.recover_signet_accept_signature!=='function')throw Error('missing Native ACCEPT recovery');
  const late='1800001001',r=JSON.parse(w.recover_signet_accept_signature(new Uint8Array(f.seed),f.parent,f.child,f.ledger,f.take,JSON.stringify(f.draft),f.prepared,f.event,late)),ledger=JSON.parse(r.ledger_after_json),entry=ledger.entries[0];
  const flags=Object.fromEntries(['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized','source_authenticated','history_completeness_proved'].map(k=>[k,r[k]]));
  const replay=w.validate_browser_order_ledger(r.ledger_after_json,late)===r.ledger_after_json,blocked=[];
  for(const raw of [JSON.stringify({...ledger,reserved_amount:'0'}),JSON.stringify({...ledger,entries:[{...entry,recorded_at_utc:f.at,signature_recovery:{...entry.signature_recovery,evaluated_at_utc:late}}]})]){try{w.validate_browser_order_ledger(raw,late);blocked.push(false);}catch{blocked.push(true);}}
  let ordinaryLate=false;try{w.prepare_browser_order_accept(f.ledger,f.take,f.event,late);}catch{ordinaryLate=true;}
  return {replay,blocked,ordinaryLate,flags,reserved:ledger.reserved_amount,remaining:ledger.remaining_amount,recorded:entry.recorded_at_utc,evaluated:r.evaluated_at_utc,contextTime:JSON.parse(r.context_json).now_utc,stamp:entry.signature_recovery,signature_time:r.signature_time,prior_propagation_possible:r.prior_propagation_possible,eventUnchanged:r.event_json===f.event};
 },fixture);expect(result).toEqual({replay:true,blocked:[true,true],ordinaryLate:true,flags:{funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false,source_authenticated:false,history_completeness_proved:false},reserved:'50000000',remaining:'100000000',recorded:'1800001001',evaluated:fixture.at,contextTime:fixture.at,stamp:{format:'purity-signet-accept-recovery-stamp-v1',original_prepared_json:fixture.prepared,evaluated_at_utc:fixture.at,signature_time:'not_proved',prior_propagation_possible:true},signature_time:'not_proved',prior_propagation_possible:true,eventUnchanged:true});
});
test('Native ACCEPT recovery rejects wrong original and clock on the browser WASM boundary',async({page})=>{
 const fixture=signetAcceptRecovery();await loadTradingPage(page);const rejected=await page.evaluate(async f=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();if(typeof w.recover_signet_accept_signature!=='function')throw Error('missing Native ACCEPT recovery');
  const cases=[{...f,child:'a3'.repeat(32)},{...f,seed:Array(32).fill(18)},{...f,prepared:JSON.stringify({...JSON.parse(f.prepared),extra:false})},{...f,event:f.event+' '}],out=[];
  for(const q of cases){try{w.recover_signet_accept_signature(new Uint8Array(q.seed),q.parent,q.child,q.ledger,q.take,JSON.stringify(q.draft),q.prepared,q.event,'1800001001');out.push(false);}catch{out.push(true);}}
  try{w.recover_signet_accept_signature(new Uint8Array(f.seed),f.parent,f.child,f.ledger,f.take,JSON.stringify(f.draft),f.prepared,f.event,'1800000000');out.push(false);}catch{out.push(true);}return out;
 },fixture);expect(rejected).toEqual([true,true,true,true,true]);
});
test('ordinary Native ACCEPT ledger has no recovery stamp',async({page})=>{
 const fixture=signetAcceptRecovery();await loadTradingPage(page);const result=await page.evaluate(async f=>{const w=await import('/wasm/purity_wasm.js');await w.default();const raw=JSON.parse(w.prepare_browser_order_accept(f.ledger,f.take,f.event,f.at)).ledger_json;return {same:w.validate_browser_order_ledger(raw,f.at)===raw,entries:JSON.parse(raw).entries};},fixture);
 expect(result).toEqual({same:true,entries:[{kind:'Accept',take_json:fixture.take,accept_json:fixture.event,recorded_at_utc:fixture.at}]});
});
