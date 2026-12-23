import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {verifyCoreInventoryColdUI} from '../helpers/wallet-core-inventory-ui.mjs';

const party={id:'a'.repeat(64),parent_session_id:'c'.repeat(64),session:{session_id:'b'.repeat(64)},unlock:'11'.repeat(32)};
const ledger={remaining_amount:'0',reserved_amount:'0',revision:'2'},history=[{status:'completed',context:'resolution'}],signatures=[{status:'signed',context:'ownership'}];
const proof={after:ledger,history,signatures,accept_id_after:'accept',cold_equal:false};

async function fixture(page,mode){
 await page.route('**/dist/local-wallet.js',route=>route.fulfill({contentType:'text/javascript',body:`
  globalThis.coldStub={opens:0,calls:[],history:${JSON.stringify(history)},signatures:${JSON.stringify(signatures)},ledger:${JSON.stringify(mode==='refunded'?{...ledger,remaining_amount:'100000000'}:ledger)},offsets:[]};
  export class BrowserLocalWallet{
   constructor(id){this.id=id;}
   static async open(id){coldStub.opens++;return new BrowserLocalWallet(id);}
   async getInventoryResolutionHistory(id){coldStub.calls.push('history');coldStub.offsets.push(globalThis.refundClockOffset??0);if(this.deferHistory)await new Promise(resolve=>coldStub.releaseHistory=resolve);return coldStub.history;}
   async getInventorySigningHistory(id){coldStub.calls.push('signatures');coldStub.offsets.push(globalThis.refundClockOffset??0);return coldStub.signatures;}
   async getMakerState(id){coldStub.calls.push('maker_state');coldStub.offsets.push(globalThis.refundClockOffset??0);return {ledger_json:JSON.stringify(coldStub.ledger)};}
   async getAccept(id){coldStub.calls.push('accept');coldStub.offsets.push(globalThis.refundClockOffset??0);return {accept_json:JSON.stringify({event_id:'accept'})};}
   close(){}
  }
 `}));
 await page.route('**/trading.html',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><html><head><meta charset="utf-8"></head><body>
  <select id="wallet-id"><option value="${party.id}">wallet</option></select>
  <label>Wallet unlock key<input></label><button id="unlock">Unlock selected wallet</button>
  <label>Local trade key record<select><option value="${party.session.session_id}">session</option></select></label>
  <button id="inventory-history-read">Read inventory</button><p id="inventory-status"></p>
  <p id="inventory-remaining"></p><p id="inventory-reserved"></p>
  <button id="inventory-resolve" disabled>Commit</button><button id="wallet-watch-stop" disabled>Stop</button>
  <button id="lock">Lock wallet</button>
  <script type="module">
   import {BrowserLocalWallet as W}from'/dist/local-wallet.js';
   localStorage.setItem('purity-trading-public-v1','{}');
   const mode=${JSON.stringify(mode)},session=${JSON.stringify(party.session.session_id)},parent=${JSON.stringify(party.parent_session_id)};let opened,stale;
   document.getElementById('unlock').onclick=()=>{opened=W.open(${JSON.stringify(party.id)});if(mode==='stale')opened.then(w=>{w.deferHistory=true;stale=w.getInventoryResolutionHistory(session);});};
   document.getElementById('inventory-history-read').onclick=async()=>{
    const w=await opened;
    if(mode==='stale'){coldStub.releaseHistory();await stale;}
    else if(mode!=='missing')await w.getInventoryResolutionHistory(mode==='wrong-session'?'other':session);
    await (mode==='mixed'?new W(w.id):w).getInventorySigningHistory(session);
    if(mode==='wrong-wallet')await new W('other').getMakerState(parent);else await w.getMakerState(parent);
    if(mode==='duplicate')await w.getMakerState(parent);
    document.getElementById('inventory-remaining').textContent=coldStub.ledger.remaining_amount;document.getElementById('inventory-reserved').textContent='0';document.getElementById('inventory-status').textContent='Authenticated';
   };
   document.getElementById('lock').onclick=async()=>{(await opened).close();};
  </script></body></html>`}));
 await loadTradingPage(page,undefined,'#inventory-history-read');await expect(page.getByLabel('Wallet unlock key')).toBeVisible();
}

test('cold inventory oracle reuses the UI wallet and every public result without duplicate opens',async({page})=>{
 await fixture(page,'valid');const result=await verifyCoreInventoryColdUI(page,party,proof),stats=await page.evaluate(()=>coldStub);
 expect(stats.opens).toBe(1);expect(stats.calls).toEqual(['history','signatures','maker_state','accept']);
 expect(result.cold_equal).toBe(true);expect(result.cold_io).toEqual({queries:[],publishes:0});
 expect(result.cold_ui_reads).toEqual({history:1,signatures:1,maker_state:1,accept:1});
 const repeat=await page.evaluate(async()=>{try{await coreColdInventoryReads.finish();return false;}catch{return true;}});expect(repeat).toBe(true);expect((await page.evaluate(()=>coldStub.calls)).filter(x=>x==='accept')).toHaveLength(1);
});

for(const mode of ['missing','mixed','wrong-session','wrong-wallet','duplicate','stale'])test(`cold inventory oracle refuses ${mode} UI provenance`,async({page})=>{
 await fixture(page,mode);await expect(verifyCoreInventoryColdUI(page,party,proof)).rejects.toThrow('cold inventory UI read incomplete or changed');
 expect((await page.evaluate(()=>coldStub.calls)).filter(x=>x==='accept')).toHaveLength(0);
});


test('cold refund inventory preserves amount and the original wall clock across reload',async({page})=>{
 await page.addInitScript(()=>{window.refundClockOffset=0;const clock=Date.now;Date.now=()=>clock()+window.refundClockOffset;});
 await fixture(page,'refunded');await page.evaluate(()=>window.refundClockOffset=3600000);
 const refunded={...proof,after:{...ledger,remaining_amount:'100000000'}},result=await verifyCoreInventoryColdUI(page,party,refunded),stats=await page.evaluate(()=>coldStub);
 expect(result.after).toEqual(refunded.after);expect(result.cold_equal).toBe(true);expect(result.cold_io).toEqual({queries:[],publishes:0});expect(result.cold_ui_reads).toEqual({history:1,signatures:1,maker_state:1,accept:1});
 expect(stats.opens).toBe(1);expect(stats.offsets).toEqual([3600000,3600000,3600000,3600000]);
});
