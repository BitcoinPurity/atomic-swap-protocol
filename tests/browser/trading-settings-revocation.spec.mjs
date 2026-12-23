import {test,expect} from '@playwright/test';
import {provisionRefundUI} from '../helpers/wallet-refund-ui.mjs';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';

async function history(page,actor) {
 return page.evaluate(async actor=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),{canonicalJson}=await import('/dist/canonical.js');
  const settings=JSON.parse(localStorage.getItem('purity-trading-public-v1')),unlock=Uint8Array.from(actor.unlock.match(/../g),x=>parseInt(x,16));
  const wallet=await BrowserLocalWallet.open(actor.id,settings,unlock,w);
  try {
   const signed=(await wallet.getSigningHistory(actor.session.session_id)).entries.filter(e=>e.status==='signed');
   const rows={signed,binding:await wallet.getBinding(actor.session.session_id),funding:await wallet.getFundingDisclosures(actor.session.session_id),refund:await wallet.getRefundDisclosures(actor.session.session_id)};
   const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(rows)));
   return {digest:[...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join(''),signed:signed.length,refund_disclosures:rows.refund.length};
  } finally {wallet.close();unlock.fill(0);}
 },actor);
}

const fields=['trading-relays','bitcoin-chain','purity-chain','bitcoin-profile','purity-profile'];
for(const [s,side] of ['BUY','SELL'].entries())for(const [i,initiator] of ['maker','taker'].entries())test(`funded settings input withdraws pending refunds without changing originals ${side}/${initiator}`,async({page,context},testInfo)=>{
 test.setTimeout(360000);
 const service=await walletWatchServers();
 try {
  const original=await provisionRefundUI(page,context,service,side,initiator),proofs=[];
  for(const [k,kind] of ['maker','taker'].entries()) {
   const p=original.pages[kind],actor=original.parties[kind],id=fields[(s*4+i*2+k)%fields.length];
   const saved=await p.evaluate(()=>localStorage.getItem('purity-trading-public-v1')),before=await history(p,actor),calls=structuredClone(service.fundingCalls);
   await p.locator('#refund-prepare').click();
   await expect(p.getByRole('dialog')).toBeVisible();
   await p.locator('#'+id).evaluate(e=>{e.value=e.id.endsWith('profile')?'33'.repeat(32):e.id==='trading-relays'?'wss://edited-a.example/ws\nwss://edited-b.example/ws':'https://edited.example/api';e.dispatchEvent(new Event('input',{bubbles:true}));});
   await expect(p.getByRole('dialog')).toHaveCount(0);
   await expect(p.locator('#wallet-status')).toContainText('Wallet locked');
   await expect(p.locator('#wallet-key')).toHaveValue('');
   await expect(p.locator('#setup-status')).toContainText('Funded sessions must resume monitoring with their original saved settings');
   for(const name of ['refund-prepare','refund-queue','refund-broadcast','funding-prepare','funding-broadcast'])await expect(p.locator('#'+name)).toBeDisabled();
   expect(await p.evaluate(()=>localStorage.getItem('purity-trading-public-v1'))).toBe(saved);
   expect(service.fundingCalls).toEqual(calls);
   const after=await history(p,actor);expect(after).toEqual(before);
   await p.reload();await expect(p.locator('#wallet-status')).toContainText('Wallet locked');
   await expect(p.locator('#wallet-key')).toHaveValue('');
   expect(await p.evaluate(()=>localStorage.getItem('purity-trading-public-v1'))).toBe(saved);
   const cold=await history(p,actor);expect(cold).toEqual(before);expect(service.fundingCalls).toEqual(calls);
   proofs.push({kind,role:actor.session.role,field:id,original_signed_count:before.signed,refund_disclosures:before.refund_disclosures,original_history_preserved:true,cold_history_preserved:true,raw_calls_unchanged:true,settings_unchanged:true,wallet_locked:true,input_event_programmatic:true});
  }
  await testInfo.attach('funded-settings-revocation',{body:JSON.stringify({side,initiator,proofs,actual_core_used:false,hardware_signer_instrumented:false}),contentType:'application/json'});
 } finally {service.close();}
});
