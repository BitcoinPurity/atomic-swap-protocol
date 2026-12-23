import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
test('participant controls require independent preparation signing disclosure and broadcast',async({page})=>{await loadTradingPage(page);for(const id of ['participant-redeem-stage','participant-redeem-send']){await expect(page.locator('#'+id)).toHaveCount(1);await expect(page.locator('#'+id)).toBeDisabled();}await expect(page.locator('[aria-labelledby="wallet-participant-redeem-heading"]')).toContainText('public secret');await expect(page.locator('[aria-labelledby="wallet-participant-redeem-heading"]')).toContainText('Local check of signed transactions');});
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';import {provisionParticipantRedeemUI} from '../helpers/wallet-participant-redeem-ui.mjs';let service;test.beforeAll(async()=>{service=await walletWatchServers();});test.afterAll(async()=>service.close());
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`actual Participant UI ${side}/${party} uses original public secret and four distinct approvals`,async({page,context})=>{
 test.setTimeout(360000);const f=await provisionParticipantRedeemUI(page,context,service,side,party),p=f.participant,baseline=service.fundingCalls.length;
 await f.hold(async()=>{await p.locator('#participant-redeem-stage').click();await p.locator('#participant-redeem-fee_sat').fill('999');await expect(p.locator('#participant-redeem-status')).toContainText('were revoked');await expect(p.getByRole('dialog')).toHaveCount(0);});await p.locator('#participant-redeem-fee_sat').fill('1000');expect(service.fundingCalls.length).toBe(baseline);
 await p.bringToFront();
 await expect.poll(()=>p.evaluate(()=>document.hasFocus())).toBe(true);
 const stage=p.locator('#participant-redeem-stage'),send=p.locator('#participant-redeem-send'),dialog=p.getByRole('dialog');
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
  await expect(p.locator('#participant-redeem-status')).toContainText(status);
  await expect(button).toBeEnabled();
  await expect.soft(button).toBeFocused();
  expect(service.fundingCalls.length).toBe(baseline);
 };
 await openApproval(stage);
 await expect(dialog).toContainText('public secret');
 await decline(stage,'Declined');
 await p.locator('#participant-redeem-stage').click();await expect(p.getByRole('dialog')).toBeVisible();await p.locator('#participant-redeem-fee_sat').evaluate(e=>{e.value='999';e.dispatchEvent(new Event('input',{bubbles:true}));});await expect(p.getByRole('dialog')).toHaveCount(0);await expect(p.locator('#participant-redeem-status')).toContainText('Declined');await p.locator('#participant-redeem-fee_sat').fill('1000');
 await openApproval(stage);
 await p.getByRole('button',{name:'Approve Preparation of Participant candidate for conversion',exact:true}).click();
 await expect(dialog).toContainText('target first-leg chain');
 await decline(stage,'Declined');
 await p.locator('#participant-redeem-stage').click();await p.getByRole('button',{name:'Approve Preparation of Participant candidate for conversion',exact:true}).click();await p.getByRole('button',{name:'Approve signature',exact:true}).click();await expect(p.locator('#participant-redeem-status')).toContainText('Original redeem candidate saved');await expect(p.locator('#participant-redeem-stage')).toBeDisabled();const txid=await p.locator('#participant-redeem-txid').textContent();expect(service.fundingCalls.length).toBe(baseline);service.setFundingSummary(await p.evaluate(()=>window.participantRedeemSummary));
 await p.locator('#participant-redeem-fee_sat').fill('999');await p.locator('#participant-redeem-send').click();await expect(p.locator('#participant-redeem-status')).toContainText('not completed');await expect(p.getByRole('dialog')).toHaveCount(0);expect(service.fundingCalls.length).toBe(baseline);await p.locator('#participant-redeem-fee_sat').fill('1000');
 await openApproval(send);
 await expect(dialog).toContainText('transaction locally');
 await decline(send,'Declined this Participant disclosure');
 await openApproval(send);
 await p.getByRole('button',{name:'Approve Disclose Participant’s original redeem transaction',exact:true}).click();
 await expect(dialog).toHaveAccessibleName('Broadcast of Participant’s original exchange transactions');
 await decline(send,'operation not completed');
 await p.locator('#participant-redeem-send').click();await p.getByRole('button',{name:'Approve Disclose Participant’s original redeem transaction',exact:true}).click();await expect(p.getByRole('dialog')).toContainText('Node acceptance');expect(service.fundingCalls.length).toBe(baseline);await p.getByRole('button',{name:'Approve Broadcast of Participant’s original exchange transactions',exact:true}).click();await expect(p.locator('#participant-redeem-status')).toContainText('reported receipt of the Participant original redeem transaction');await expect(p.locator('#participant-redeem-send')).toBeDisabled();await p.locator('#participant-redeem-read').click();await expect(p.locator('#participant-redeem-history li')).toHaveCount(1);await p.locator('#participant-redeem-disclosures').click();await expect(p.locator('#participant-redeem-disclosure-history')).toContainText(txid);await expect(p.locator('#participant-redeem-disclosure-history')).toContainText('unknown');await expect(p.locator('#participant-redeem-disclosure-history')).toContainText('completed');expect(service.fundingCalls.slice(baseline).map(request=>request.op)).toEqual(['electrum_redeem_broadcast']);
 if(side==='SELL'&&party==='maker'){await p.locator('[aria-labelledby="wallet-participant-redeem-heading"]').screenshot({path:'target/phase8-participant-ui-desktop.png'});await p.setViewportSize({width:375,height:900});expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await p.locator('[aria-labelledby="wallet-participant-redeem-heading"]').screenshot({path:'target/phase8-participant-ui-mobile.png'});}
 await p.getByRole('button',{name:'Stop foreground monitoring of both chains',exact:true}).click();await expect(p.locator('#wallet-watch-status')).toContainText('Stopped');await expect(p.locator('#participant-redeem-context')).toBeEmpty();await expect(p.locator('#participant-redeem-txid')).toBeEmpty();await expect(p.locator('#participant-redeem-history li')).toHaveCount(0);await expect(p.locator('#participant-redeem-send')).toBeDisabled();await p.getByRole('button',{name:'Lock wallet',exact:true}).click();await expect(p.locator('#participant-redeem-txid')).toBeEmpty();await expect(p.locator('#participant-redeem-history li')).toHaveCount(0);await expect(p.locator('#participant-redeem-disclosure-history li')).toHaveCount(0);await p.reload();await p.locator('#wallet-id').selectOption(f.parties[f.participantParty].id);await p.getByLabel('Wallet unlock key').fill(f.parties[f.participantParty].unlock);await p.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await p.getByLabel('Local trade key record').selectOption(f.parties[f.participantParty].session.session_id);await p.locator('#participant-redeem-read').click();await expect(p.locator('#participant-redeem-history')).toContainText(txid);await p.locator('#participant-redeem-disclosures').click();await expect(p.locator('#participant-redeem-disclosure-history')).toContainText(txid);await expect(p.locator('#participant-redeem-stage')).toBeDisabled();await expect(p.locator('#participant-redeem-send')).toBeDisabled();await f.pages.taker.close();
});
