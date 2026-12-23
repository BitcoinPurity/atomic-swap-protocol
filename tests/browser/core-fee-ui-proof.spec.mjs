import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {runCoreWalletFeeUI,verifyCoreFeeColdUI} from '../helpers/wallet-core-fee-ui.mjs';

const party={id:'a'.repeat(64),session:{session_id:'b'.repeat(64),identity_pubkey:'public'},unlock:'11'.repeat(32)};

async function fixture(page,kind,mode='valid'){
 await page.addInitScript(()=>{window.feeStubClicks=[];window.feeStubCold=false;});
 await page.route('**/wasm/purity_wasm.js',route=>route.fulfill({contentType:'text/javascript',body:`export default async function(){};export function finalize_browser_funding_fee(){return JSON.stringify({txid:'tx',wtxid:'wtx',frozen_funding_txid:'funding',parameters:{kind:'${mode==='wrong-kind'?(kind==='CPFP'?'CANCEL':'CPFP'):kind}'},leg:'first',chain_profile:'chain',fee_sat:'2000',vsize:'150'});}`}));
 await page.route('**/dist/local-wallet.js',route=>route.fulfill({contentType:'text/javascript',body:`
  export class BrowserLocalWallet{
   static async open(){return new BrowserLocalWallet();}
   async getSwapJournalInfo(){return {status:'created',namespace:'fee-model-journal'};}
   async getSigningHistory(){return {entries:[{status:'signed',body:{operation:'SIGN_FUNDING_FEE',request_json:JSON.stringify({frozen_request_json:'{}',frozen_at_utc:'1',parameters_json:'{}'}),unsigned_tx_hex:'00'},result_json:'{"signatures":[]}'}]};}
   async getFundingFeeDisclosures(){return [{status:'completed',kind:'${kind}',leg:'first',chain_profile:'chain',funding_txid:'funding',txid:'tx',wtxid:'wtx',candidate_context:'candidate',attempts:[{op:'funding_preflight'},{op:'broadcast'}],result:{state:'accepted',txid:globalThis.feeStubCold&&${JSON.stringify(mode)}==='changed-history'?'other':'tx'}}];}
   close(){}
  }
 `}));
 const fields=['fee_cap','min_fee_increment_sat','min_net_amount','max_quote_age_seconds','target_blocks','min_sat_per_kvb','max_sat_per_kvb'];
 await page.route('**/trading.html',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8">
  <select id="wallet-id"><option value="${party.id}">wallet</option></select><label>Wallet unlock key<input></label><button id="unlock">Unlock selected wallet</button><label>Local trade key record<select><option value="${party.session.session_id}">session</option></select></label>
  <select id="funding-fee-kind"><option>CPFP</option><option>CANCEL</option></select><input id="funding-fee-local_abort" type="checkbox"><input id="funding-fee-require_estimate" type="checkbox">${fields.map(k=>'<input id="funding-fee-'+k+'">').join('')}
  <button id="funding-fee-stage">Candidate</button><button id="funding-fee-broadcast" disabled>Broadcast</button><button id="funding-fee-disclosures">History</button><p id="funding-fee-status"></p><p id="funding-fee-txid"></p><p id="funding-fee-context"></p><ul id="funding-fee-history"></ul><dialog></dialog>
  <script type="module">
   import{BrowserLocalWallet as W}from'/dist/local-wallet.js';localStorage.setItem('purity-trading-public-v1','{}');
   const mode=${JSON.stringify(mode)};
   async function approve(t){await new Promise(resolve=>{const d=document.querySelector('dialog');d.innerHTML='<p>'+t+' tx</p><button>Approve '+t+'</button>';d.querySelector('button').onclick=()=>{feeStubClicks.push(t);d.close();resolve();};d.showModal();});}
   document.getElementById('funding-fee-stage').onclick=async()=>{await approve('Save your fee candidate');await approve('Sign your fee transaction');document.getElementById('funding-fee-txid').textContent=mode==='wrong-txid'?'other':'tx';document.getElementById('funding-fee-context').textContent=mode==='wrong-context'?'other':'candidate';document.getElementById('funding-fee-status').textContent='Signed and saved';document.getElementById('funding-fee-broadcast').disabled=false;};
   document.getElementById('funding-fee-broadcast').onclick=async()=>{await approve('Broadcast your fee transaction');await approve('Disclose your signed fee transaction');document.getElementById('funding-fee-status').textContent='reported receipt';document.getElementById('funding-fee-broadcast').disabled=true;};
   document.getElementById('unlock').onclick=async()=>{feeStubCold=true;document.getElementById('funding-fee-stage').disabled=mode!=='cold-active';const button=document.getElementById('funding-fee-disclosures');button.disabled=true;if(mode==='cold-sdk-change')await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-swap-browser-v1',1);q.onsuccess=()=>{const db=q.result,t=db.transaction('journals','readwrite'),store=t.objectStore('journals'),read=store.get('fee-model-journal');read.onsuccess=()=>store.put({...read.result,epoch:'6'},'fee-model-journal');t.oncomplete=()=>{db.close();resolve();};t.onabort=()=>reject(Error('model SDK mutation failed'));};});button.disabled=false;};
   document.getElementById('funding-fee-disclosures').onclick=async()=>{const w=await W.open();await w.getSigningHistory();await w.getFundingFeeDisclosures();document.getElementById('funding-fee-history').innerHTML='<li>tx completed</li><li>Original fee signature signed</li>';document.getElementById('funding-fee-status').textContent='Authenticated fee signature and disclosure history';if(feeStubCold&&mode==='cold-query')await fetch('/query',{method:'POST',body:JSON.stringify({op:'get_tip'})});};
  </script>`}));
 await page.route('**/query',route=>route.fulfill({body:'{}'}));await loadTradingPage(page,undefined,'#funding-fee-stage');await expect(page.locator('#funding-fee-stage')).toBeVisible();await page.evaluate(()=>new Promise((resolve,reject)=>{const q=indexedDB.open('purity-swap-browser-v1',1);q.onupgradeneeded=()=>q.result.createObjectStore('journals');q.onsuccess=()=>{const db=q.result,t=db.transaction('journals','readwrite');t.objectStore('journals').put({format:'purity-browser-journal-v2',epoch:'5',revision:'9',iv:'iv',ciphertext:'opaque model ciphertext'},'fee-model-journal');t.oncomplete=()=>{db.close();resolve();};t.onabort=()=>reject(Error('model SDK setup failed'));};}));
}

for(const kind of ['CPFP','CANCEL'])test(`Core fee helper ${kind} uses four UI approvals and exact cold histories`,async({page})=>{
 await fixture(page,kind);const warm=await runCoreWalletFeeUI(page,party,{},kind);
 expect(await page.evaluate(()=>feeStubClicks)).toEqual(['Save your fee candidate','Sign your fee transaction','Broadcast your fee transaction','Disclose your signed fee transaction']);expect(warm.candidate).toMatchObject({txid:'tx',kind,inventory_released:false});
 const cold=await verifyCoreFeeColdUI(page,party,warm);expect(cold).toMatchObject({txid:'tx',kind,leg:'first',cold_equal:true,cold_sdk_unchanged:true,cold_controls_disabled:true,cold_io:{queries:[],publishes:0},signature_records:1,disclosure_records:1});
});

for(const mode of ['wrong-txid','wrong-context','wrong-kind','changed-history','cold-query','cold-active','cold-sdk-change'])test(`Core fee helper refuses ${mode} UI evidence`,async({page})=>{
 await fixture(page,'CPFP',mode);
 if(['wrong-txid','wrong-context','wrong-kind'].includes(mode))await expect(runCoreWalletFeeUI(page,party,{},'CPFP')).rejects.toThrow();
 else{const warm=await runCoreWalletFeeUI(page,party,{},'CPFP');await expect(verifyCoreFeeColdUI(page,party,warm)).rejects.toThrow();}
});
