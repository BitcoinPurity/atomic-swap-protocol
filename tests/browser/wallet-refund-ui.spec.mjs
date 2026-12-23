import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
test('refund controls display distinct signing queue and disclosure boundaries without authority',async({page})=>{
 await loadTradingPage(page);for(const id of ['refund-prepare','refund-queue','refund-broadcast']){await expect(page.locator('#'+id)).toHaveCount(1);await expect(page.locator('#'+id)).toBeDisabled();}await expect(page.locator('[aria-labelledby="wallet-refund-heading"]')).toContainText('chain MTP');await expect(page.locator('[aria-labelledby="wallet-refund-heading"]')).toContainText('no automatic retry');
});
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionRefundUI} from '../helpers/wallet-refund-ui.mjs';
let service;test.beforeAll(async()=>{service=await walletWatchServers();});test.afterAll(async()=>service.close());
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`actual owned refund UI ${side}/${party} independently signs queues and discloses both original legs`,async({page,context})=>{
 test.setTimeout(360000);const f=await provisionRefundUI(page,context,service,side,party);const baseline=service.fundingCalls.length;
 for(const p of f.pagesArray){
 await p.bringToFront();
 await expect.poll(()=>p.evaluate(()=>document.hasFocus())).toBe(true);
 const dialog=p.getByRole('dialog'),prepare=p.locator('#refund-prepare'),queue=p.locator('#refund-queue'),broadcast=p.locator('#refund-broadcast');
 const openApproval=async button=>{
  await expect(button).toBeEnabled();
  await button.focus();
  await expect(button).toBeFocused();
  await p.keyboard.press('Enter');
 };
 const decline=async (button,status)=>{
  await expect(dialog.getByRole('heading',{level:2})).toBeFocused();
  await p.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(p.locator('#refund-status')).toContainText(status);
  await expect(button).toBeEnabled();
  await expect.soft(button).toBeFocused();
 };
 const callsBefore=service.fundingCalls.length;
 await openApproval(prepare);
 await expect(dialog).toContainText('Evidence of current refund chain');
 await decline(prepare,'Declined this refund signature');
 expect(service.fundingCalls.length).toBe(callsBefore);await p.locator('#refund-prepare').click();await expect(p.getByRole('dialog')).toBeVisible();await p.locator('#refund-fee_sat').evaluate(e=>{e.value='999';e.dispatchEvent(new Event('input',{bubbles:true}));});await expect(p.getByRole('dialog')).toHaveCount(0);await expect(p.locator('#refund-status')).toContainText('Declined');await p.locator('#refund-fee_sat').fill('1000');
 await p.locator('#refund-prepare').click();await p.getByRole('button',{name:'Approve signature',exact:true}).click();await expect(p.locator('#refund-status')).toContainText('Original refund signature saved');await expect(p.locator('#refund-prepare')).toBeDisabled();const txid=await p.locator('#refund-txid').textContent();await p.locator('#refund-read').click();await expect(p.locator('#refund-history li')).toHaveCount(1);await expect(p.locator('#refund-history')).toContainText(txid);expect(service.fundingCalls.length).toBe(baseline+(p===f.secondPage?1:0));
 await openApproval(queue);
 await expect(dialog).toContainText('Save only original refund queues');
 await decline(queue,'Declined the refund queue');
 await expect(p.locator('#refund-action-id')).toBeEmpty();
 expect(service.fundingCalls.length).toBe(callsBefore);
 await p.locator('#refund-queue').click();await expect(p.getByRole('dialog')).toContainText('Save only original refund queues');await p.getByRole('button',{name:'Approve Queue the original refund transaction',exact:true}).click();await expect(p.locator('#refund-status')).toContainText('queued independently');await expect(p.locator('#refund-action-id')).toHaveText('refund:'+txid);service.setFundingSummary(await p.evaluate(()=>window.refundSummary));
 await openApproval(broadcast);
 await expect(dialog).toHaveAccessibleName('Disclose your signed refund transaction');
 await decline(broadcast,'Declined this refund disclosure');
 expect(service.fundingCalls.length).toBe(callsBefore);
 if(side==='SELL'&&party==='maker'&&p===f.firstPage){
  await openApproval(broadcast);
  await p.getByRole('button',{name:'Approve Disclose your signed refund transaction',exact:true}).click();
  await expect(dialog).toHaveAccessibleName('Broadcast the original refund transaction');
  await decline(broadcast,'Refund not completed');await p.locator('#refund-disclosures').click();await expect(p.locator('#refund-disclosure-history li')).toHaveCount(1);await expect(p.locator('#refund-disclosure-history')).toContainText('unknown');expect(service.fundingCalls.length).toBe(baseline);}await p.locator('#refund-broadcast').click();await p.getByRole('button',{name:'Approve Disclose your signed refund transaction',exact:true}).click();await p.getByRole('button',{name:'Approve Broadcast the original refund transaction',exact:true}).click();await expect(p.locator('#refund-status')).toContainText('reported receipt of the original refund transaction');await expect(p.locator('#refund-broadcast')).toBeDisabled();await p.locator('#refund-disclosures').click();await expect(p.locator('#refund-disclosure-history li')).toHaveCount(side==='SELL'&&party==='maker'&&p===f.firstPage?2:1);await expect(p.locator('#refund-disclosure-history')).toContainText('completed');await expect(p.locator('#refund-disclosure-history')).toContainText(txid);
 if(side==='SELL'&&party==='maker'&&p===f.firstPage){await p.locator('[aria-labelledby="wallet-refund-heading"]').screenshot({path:'target/phase8-wallet-refund-ui-desktop.png'});await p.setViewportSize({width:375,height:900});expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await p.locator('[aria-labelledby="wallet-refund-heading"]').screenshot({path:'target/phase8-wallet-refund-ui-mobile.png'});}
 await p.getByRole('button',{name:'Stop foreground monitoring of both chains',exact:true}).click();await expect(p.locator('#wallet-watch-status')).toContainText('Stopped');await p.getByRole('button',{name:'Lock wallet',exact:true}).click();await expect(p.locator('#refund-txid')).toBeEmpty();await expect(p.locator('#refund-action-id')).toBeEmpty();await expect(p.locator('#refund-history li')).toHaveCount(0);await expect(p.locator('#refund-disclosure-history li')).toHaveCount(0);
 const name=p===f.firstPage?party:party==='maker'?'taker':'maker',owner=f.parties[name];await p.reload();await p.locator('#wallet-id').selectOption(owner.id);await p.getByLabel('Wallet unlock key').fill(owner.unlock);await p.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await p.getByLabel('Local trade key record').selectOption(owner.session.session_id);await p.locator('#refund-read').click();await expect(p.locator('#refund-history')).toContainText(txid);await p.locator('#refund-disclosures').click();await expect(p.locator('#refund-disclosure-history')).toContainText(txid);for(const id of ['refund-prepare','refund-queue','refund-broadcast'])await expect(p.locator('#'+id)).toBeDisabled();}
 expect(service.fundingCalls.length-baseline).toBe(2);await f.pages.taker.close();
});
