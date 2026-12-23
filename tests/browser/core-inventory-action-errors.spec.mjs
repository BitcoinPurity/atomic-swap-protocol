import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {runCoreInventoryUI} from '../helpers/wallet-core-inventory-ui.mjs';
import {observeCoreReceiptActions} from '../helpers/wallet-core-receipt-ui.mjs';

const party={id:'a'.repeat(64),parent_session_id:'b'.repeat(64),session:{session_id:'c'.repeat(64)},unlock:'11'.repeat(32)};
const terms={first:{amount:'100000000'},second:{amount:'1000'}};

async function fixture(page,mode){
 await page.route('**/wasm/purity_wasm.js',route=>route.fulfill({contentType:'text/javascript',body:'export default async function(){}'}));
 await page.route('**/dist/local-wallet.js',route=>route.fulfill({contentType:'text/javascript',body:`
  globalThis.actionStub={completed:false,approvals:[],actions:[]};
  export class BrowserLocalWallet{
   static async open(){return new BrowserLocalWallet();}
   async getMakerState(){return {ledger_json:JSON.stringify({remaining_amount:'100000000',reserved_amount:actionStub.completed?'0':'100000000',revision:actionStub.completed?'2':'1'})};}
   async getInventoryResolutionHistory(){return actionStub.completed?[{body:{resolution:'RefundConfirmed'},status:'completed'}]:[];}
   async getInventorySigningHistory(){return actionStub.completed?[{status:'signed'}]:[];}
   async getAccept(){return {accept_json:JSON.stringify({event_id:'original-accept'})};}
   async runSwapWatch(id,cfg,o){await o.observe({}, {
    prepareRefund:async()=>{actionStub.actions.push('prepareRefund');throw Error('invalid browser refund review');},
    resolveInventory:async()=>{
     actionStub.actions.push('resolveInventory');
     for(const title of ['Signature of ownership of inventory','Submission to stock terminal'])await new Promise(resolve=>{
      const dialog=document.querySelector('dialog');dialog.innerHTML='<p>'+title+'</p><button>Approve '+title+'</button>';
      dialog.querySelector('button').onclick=()=>{actionStub.approvals.push(title);dialog.close();resolve();};dialog.showModal();
     });
     if(${JSON.stringify(mode)}==='new-error')throw Error('inventory action failed');
     actionStub.completed=true;document.getElementById('inventory-status').textContent='The original inventory final has been submitted';document.getElementById('inventory-reserved').textContent='0';document.getElementById('inventory-remaining').textContent='100000000';document.getElementById('inventory-history').textContent='completed';document.getElementById('inventory-resolve').disabled=true;
    }
   });}
   close(){}
  }
 `}));
 const fields=['first-min_confirmations','first-min_chainwork_delta','first-max_recent_reorg_depth','first-max_age','second-min_confirmations','second-min_chainwork_delta','second-max_recent_reorg_depth','second-max_age','max_clock_uncertainty','max_first_amount','max_second_amount','first_recent_reorg_depth','second_recent_reorg_depth'];
 await page.route('**/trading.html',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8"><button id="inventory-history-read">Read inventory</button><p id="inventory-reserved">100000000</p><p id="inventory-remaining">100000000</p><select id="inventory-resolution"><option>RefundConfirmed</option></select>${fields.map(k=>'<input id="inventory-'+k+'">').join('')}<button id="inventory-resolve">Commit</button><p id="inventory-status"></p><p id="inventory-history"></p><p id="wallet-watch-status">isolated monitoring of the original contracts</p><dialog></dialog>`}));
 await loadTradingPage(page,undefined,'#inventory-history-read');await page.evaluate(()=>localStorage.setItem('purity-trading-public-v1','{}'));await observeCoreReceiptActions(page);
 await page.evaluate(async mode=>{
  const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js');
  await new W().runSwapWatch('',{}, {observe:async(_,actions)=>{
   if(mode!=='missing-boundary')try{await actions.prepareRefund();}catch{}
   if(mode==='extra-history')try{await actions.prepareRefund();}catch{}
   document.getElementById('inventory-resolve').onclick=()=>actions.resolveInventory().catch(()=>{});
  }});
 },mode);
}

test('refund inventory retains the single expected boundary rejection and both inventory approvals',async({page})=>{
 await fixture(page,'valid');const proof=await runCoreInventoryUI(page,party,terms,'RefundConfirmed');
 expect(proof.after).toEqual({remaining_amount:'100000000',reserved_amount:'0',revision:'2'});expect(proof.accept_id_after).toBe('original-accept');
 expect(await page.evaluate(()=>coreReceiptErrors)).toEqual([{name:'prepareRefund',message:'invalid browser refund review'}]);
 expect(await page.evaluate(()=>actionStub)).toMatchObject({completed:true,approvals:['Signature of ownership of inventory','Submission to stock terminal'],actions:['prepareRefund','resolveInventory']});
});

for(const mode of ['missing-boundary','extra-history','new-error'])test(`refund inventory refuses ${mode} action evidence`,async({page})=>{
 await fixture(page,mode);await expect(runCoreInventoryUI(page,party,terms,'RefundConfirmed')).rejects.toThrow();
 const stats=await page.evaluate(()=>actionStub);expect(stats.completed).toBe(false);
 if(mode!=='new-error')expect(stats.actions).not.toContain('resolveInventory');
 else expect(await page.evaluate(()=>coreReceiptErrors)).toContainEqual({name:'resolveInventory',message:'inventory action failed'});
});
