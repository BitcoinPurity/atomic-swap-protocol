import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetControlRecovery} from '../helpers/signet-control-signature-recovery.mjs';
test.setTimeout(60000);
for(const kind of ['ORDER_UPDATE','CANCEL'])for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])test(`Native original ${kind} ${side}/${role} recovery retains reservation and historical time`,async({page})=>{
 const f=signetControlRecovery(kind,side,role);await loadTradingPage(page);const r=await page.evaluate(async f=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();if(typeof w.recover_signet_control_signature!=='function')throw Error('missing Native original control recovery');
  const r=JSON.parse(w.recover_signet_control_signature(new Uint8Array(f.seed),f.parent,f.ledger,JSON.stringify(f.draft),f.prepared,f.event,'1800001001')),l=JSON.parse(r.ledger_after_json),e=l.entries[1];
  let ordinary=false;try{w.prepare_browser_order_control(f.ledger,f.event,'1800001001');}catch{ordinary=true;}
  return {same:w.validate_browser_order_ledger(r.ledger_after_json,'1800001001')===r.ledger_after_json,event:r.event_json===f.event,original:JSON.stringify(l.entries[0])===JSON.stringify(JSON.parse(f.ledger).entries[0]),kind:r.message_type,closed:l.closed,reserved:l.reserved_amount,remaining:l.remaining_amount,recorded:e.recorded_at_utc,evaluated:e.signature_recovery.evaluated_at_utc,originalPrepared:e.signature_recovery.original_prepared_json===f.prepared,signature_time:r.signature_time,ordinary,flags:['source_authenticated','history_completeness_proved','funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'].map(k=>r[k])};
 },f);expect(r).toEqual({same:true,event:true,original:true,kind,closed:kind==='CANCEL',reserved:'50000000',remaining:'100000000',recorded:'1800001001',evaluated:f.at,originalPrepared:true,signature_time:'not_proved',ordinary:true,flags:Array(8).fill(false)});
});
test('Native control recovery browser boundary validates original signature and stamp',async({page})=>{
 const f=signetControlRecovery();await loadTradingPage(page);const r=await page.evaluate(async f=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();if(typeof w.recover_signet_control_signature!=='function')throw Error('missing Native original control recovery');
  const rejected=[];for(const q of [{...f,parent:'a3'.repeat(32)},{...f,event:f.event+' '},{...f,prepared:JSON.stringify({...JSON.parse(f.prepared),extra:false})}]){try{w.recover_signet_control_signature(new Uint8Array(q.seed),q.parent,q.ledger,JSON.stringify(q.draft),q.prepared,q.event,'1800001001');rejected.push(false);}catch{rejected.push(true);}}
  const r=JSON.parse(w.recover_signet_control_signature(new Uint8Array(f.seed),f.parent,f.ledger,JSON.stringify(f.draft),f.prepared,f.event,'1800001001')),l=JSON.parse(r.ledger_after_json);delete l.entries[1].signature_recovery;
  try{w.validate_browser_order_ledger(JSON.stringify(l),'1800001001');rejected.push(false);}catch{rejected.push(true);}return rejected;
 },f);expect(r).toEqual([true,true,true,true]);
});
test('ordinary browser control entries retain original v1 serialization',async({page})=>{
 const f=signetControlRecovery();await loadTradingPage(page);const entry=await page.evaluate(async f=>{const w=await import('/wasm/purity_wasm.js');await w.default();return JSON.parse(JSON.parse(w.prepare_browser_order_control(f.ledger,f.event,f.at)).ledger_json).entries[1];},f);expect(entry).toEqual({kind:'Control',event_json:f.event,recorded_at_utc:f.at});
});
