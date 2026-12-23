import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
test('isolated refund UI exposes explicit protected actions and no initial authority',async({page})=>{
 await loadTradingPage(page);for(const id of ['recovery-refund-stage','recovery-refund-send','recovery-refund-history','recovery-refund-candidate']){await expect(page.locator('#'+id)).toHaveCount(1);await expect(page.locator('#'+id)).toBeDisabled();}
 for(const field of ['fee_sat','local_fee_cap','local_min_net_amount','target_blocks','min_sat_per_kvb','max_sat_per_kvb','max_fee_sat','require_estimate'])await expect(page.locator('#recovery-refund-'+field)).toHaveCount(1);
 await expect(page.locator('#recovery-refund-status')).toContainText('No original refund selected');await expect(page.locator('section[aria-labelledby="recovery-heading"]')).toContainText('Electrum');
});
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {archivedRefundSources,fillArchiveRefundForm,watchArchiveRefundUI} from '../helpers/archive-refund-ui.mjs';
import {openOwnedRecoveryUI,approveRecoveryDialog} from '../helpers/recovery-commit-ui.mjs';
async function waitArchiveRefundApproval(page,title){
 await page.waitForFunction(title=>{
  const status=document.getElementById('recovery-status');
  const approval=Array.from(document.querySelectorAll('dialog[open]')).some(dialog=>dialog.getAttribute('aria-label')===title);
  return approval||!status.textContent.startsWith('Authenticating and verifying this step');
 },title);
}
async function approveArchiveRefund(page,title,allow=true){
 await waitArchiveRefundApproval(page,title);
 await approveRecoveryDialog(page,title,allow);
}
for(const [side,initiator] of [['SELL','maker'],['BUY','maker'],['SELL','taker'],['BUY','taker']])test(`actual isolated refund UI ${side}/${initiator} both original legs with cold explicit selection`,async({page,context,browser})=>{
 test.setTimeout(360000);const service=await walletWatchServers(),destination=await browser.newContext();try{
 const sources=await archivedRefundSources(page,context,service,side,initiator);for(const d of sources)service.setRecoveryIndex(d.chain,d.now);await destination.addInitScript(offset=>{const base=Date.now;Date.now=()=>base()+offset;},Number(sources[0].now)*1000-Date.now());const p=await destination.newPage();for(const [index,d] of sources.entries()){
 await openOwnedRecoveryUI(p,d);await fillArchiveRefundForm(p);await watchArchiveRefundUI(p,d.chain);const baseline=service.fundingCalls.length;
 await expect(p.locator('#wallet-status')).toContainText('Wallet locked');await expect(p.locator('#recovery-refund-send')).toBeDisabled();await expect(p.locator('#recovery-refund-stage')).toBeEnabled();
 if(side==='SELL'&&initiator==='maker'&&index===0){
 await p.locator('#recovery-refund-stage').click();await approveArchiveRefund(p,'Prepare to file the original refund.',false);await expect(p.locator('#recovery-refund-status')).toContainText('Declined this refund preparation or signing');
 await p.locator('#recovery-refund-stage').click();await approveArchiveRefund(p,'Prepare to file the original refund.');await approveArchiveRefund(p,'Sign the original refund for filing',false);await expect(p.locator('#recovery-refund-status')).toContainText('Declined this refund preparation or signing');
 await p.locator('#recovery-refund-stage').click();await waitArchiveRefundApproval(p,'Prepare to file the original refund.');await expect(p.getByRole('dialog',{name:'Prepare to file the original refund.',exact:true})).toBeVisible();await p.locator('#recovery-refund-fee_sat').evaluate(e=>{e.value='999';e.dispatchEvent(new Event('input',{bubbles:true}));});await expect(p.getByRole('dialog')).toHaveCount(0);await expect(p.locator('#recovery-refund-candidate')).toHaveValue('');await p.locator('#recovery-refund-fee_sat').fill('1000');expect(await p.evaluate(()=>archiveRefundUI.signs)).toBe(0);expect(service.fundingCalls.length).toBe(baseline);
 }
 await p.locator('#recovery-refund-stage').click();await approveArchiveRefund(p,'Prepare to file the original refund.');await approveArchiveRefund(p,'Sign the original refund for filing');await p.evaluate(async()=>{await window.archiveRefundStageFinished;await window.archiveRefundHistoryFinished;});await expect(p.locator('#recovery-refund-status')).toContainText('Original refund candidate saved');const staged=JSON.parse(await p.locator('#recovery-refund-result').textContent());expect(staged.leg).toBe(d.leg);expect(await p.evaluate(()=>archiveRefundUI.signs)).toBe(1);expect(service.fundingCalls.length).toBe(baseline);service.setFundingSummary({txid:staged.txid,wtxid:staged.wtxid,vsize:staged.vsize,fee_sat:staged.fee_sat});await expect(p.locator('#recovery-refund-candidate')).toHaveValue(staged.candidate_context);
 if(side==='SELL'&&initiator==='maker'&&index===0){
 await p.locator('#recovery-refund-send').click();await approveArchiveRefund(p,'Disclosure of original refunds for archiving',false);await expect(p.locator('#recovery-refund-status')).toContainText('Declined this refund disclosure or broadcast');await p.locator('#recovery-refund-history').click();await expect(p.locator('#recovery-refund-status')).toContainText('Refund history authenticated');await p.locator('#recovery-refund-candidate').selectOption(staged.candidate_context);
 await p.locator('#recovery-refund-send').click();await approveArchiveRefund(p,'Disclosure of original refunds for archiving');await approveArchiveRefund(p,'Original refund for broadcast filing',false);await expect(p.locator('#recovery-refund-status')).toContainText('Declined this refund disclosure or broadcast');expect(service.fundingCalls.length).toBe(baseline);await p.locator('#recovery-refund-history').click();await expect(p.locator('#recovery-refund-status')).toContainText('Refund history authenticated');await p.locator('#recovery-refund-candidate').selectOption(staged.candidate_context);
 }
 const unknown=side==='SELL'&&initiator==='maker'&&index===0;
 await p.evaluate(value=>{window.archiveRefundMalformed=value;},unknown);
 await p.locator('#recovery-refund-send').click();
 await approveArchiveRefund(p,'Disclosure of original refunds for archiving');
 await approveArchiveRefund(p,'Original refund for broadcast filing');
 await expect(p.locator('#recovery-refund-status')).toContainText(unknown?'Refund sending outcome unknown':'Service reported receipt');
 await expect(p.locator('#recovery-refund-send')).toBeDisabled();
 const state=await p.evaluate(()=>archiveRefundUI);
 expect(state.noSecret).toBe(true);
 expect(state.raw).toEqual(['electrum_refund_broadcast']);
 expect(service.fundingCalls.length).toBe(baseline+1);
 await p.locator('#recovery-refund-history').click();
 await expect(p.locator('#recovery-refund-status')).toContainText('Refund history authenticated');
 const history=JSON.parse(await p.locator('#recovery-refund-records').textContent());
 expect(history.signatures[0].txid).toBe(staged.txid);
 expect(history.sdk.deliveries.at(-1).result.state).toBe(unknown?'unknown':'accepted');
 const attempted=history.sends.filter(send=>send.attempts.length>0);
 expect(attempted).toHaveLength(1);
 expect(attempted[0]).toMatchObject({txid:staged.txid,wtxid:staged.wtxid,attempts:[{op:'broadcast'}]});
 expect(history.recovery_reactivated).toBe(false);const archiveId=await p.locator('#recovery-archive-id').inputValue();
 if(side==='SELL'&&initiator==='maker'&&index===0){await p.locator('section[aria-labelledby="recovery-heading"]').screenshot({path:'target/archive-refund-ui-desktop.png'});await p.setViewportSize({width:375,height:812});expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await p.locator('section[aria-labelledby="recovery-heading"]').screenshot({path:'target/archive-refund-ui-mobile.png'});await p.setViewportSize({width:1280,height:900});}
 await p.locator('#recovery-close').click();await expect(p.locator('#recovery-refund-result')).toBeEmpty();await expect(p.locator('#recovery-refund-records')).toBeEmpty();await expect(p.locator('#recovery-refund-candidate')).toHaveValue('');await p.locator('#recovery-backup-key').fill('54'.repeat(32));await p.locator('#recovery-unlock-key').fill(d.unlock);await p.locator('#recovery-archive-id').fill(archiveId);await p.locator('#recovery-open').click();await expect(p.locator('#recovery-status')).toContainText('Archive authenticated and isolated');await p.locator('#recovery-session').selectOption(d.id);await p.locator('#recovery-refund-history').click();await expect(p.locator('#recovery-refund-status')).toContainText('Refund history authenticated');const cold=JSON.parse(await p.locator('#recovery-refund-records').textContent());expect(cold.signatures).toEqual(history.signatures);expect(cold.sends).toEqual(history.sends);expect(cold.sdk.epoch).toBe(history.sdk.epoch);expect(await p.evaluate(()=>archiveRefundUI.signs)).toBe(1);await expect(p.locator('#recovery-refund-candidate')).toHaveValue('');await expect(p.locator('#recovery-refund-send')).toBeDisabled();await expect(p.locator('#wallet-status')).toContainText('Wallet locked');
 }
 }finally{await destination.close();service.close();}
});
import {openRefundHarness} from '../helpers/archive-refund-ui.mjs';
test('refund harness completes public loading status after authenticated history',async({page})=>{await openRefundHarness(page);await expect(page.locator('#recovery-status')).not.toContainText('Authenticating and verifying');await expect(page.locator('#recovery-refund-send')).toBeDisabled();});
for(const fault of ['context','txid','wtxid','fee','broadcast'])test(`refund harness refuses changed selected ${fault} before the corresponding approval`,async({page})=>{await openRefundHarness(page,fault);await page.locator('#recovery-refund-candidate').selectOption('33'.repeat(32));await page.locator('#recovery-refund-send').click();if(fault==='broadcast')await approveRecoveryDialog(page,'Disclosure of original refunds for archiving');await expect(page.locator('#recovery-refund-status')).toContainText('Refund not completed');await expect(page.getByRole('dialog')).toHaveCount(0);expect(await page.evaluate(()=>refundHarness.disclosed)).toBe(fault==='broadcast'?1:0);await expect(page.locator('#recovery-refund-candidate')).toHaveValue('');});
for(const change of ['fee','profile','session','close'])test(`refund harness cancels pending disclosure on ${change} without granting raw access`,async({page})=>{
 await openRefundHarness(page);await page.locator('#recovery-refund-candidate').selectOption('33'.repeat(32));await page.locator('#recovery-refund-send').click();await expect(page.getByRole('dialog',{name:'Disclosure of original refunds for archiving',exact:true})).toBeVisible();if(change==='close')await page.locator('#recovery-close').evaluate(element=>element.click());else await page.locator(change==='fee'?'#recovery-refund-max_fee_sat':change==='profile'?'#balance-bitcoin-profile':'#recovery-session').evaluate(e=>{e.value='';e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}));});await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('#recovery-refund-candidate')).toHaveValue('');await expect(page.locator('#recovery-refund-send')).toBeDisabled();expect(await page.evaluate(()=>refundHarness.disclosed)).toBe(0);if(change==='close'){await expect(page.locator('#recovery-refund-records')).toBeEmpty();await expect(page.locator('#recovery-backup-key')).toHaveValue('');}
});

test('refund harness Escape cancels visible disclosure without raw access',async({page})=>{await openRefundHarness(page);await page.locator('#recovery-refund-candidate').selectOption('33'.repeat(32));await page.locator('#recovery-refund-send').click();await expect(page.getByRole('dialog',{name:'Disclosure of original refunds for archiving',exact:true})).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('#recovery-refund-status')).toContainText('Declined this refund disclosure or broadcast');expect(await page.evaluate(()=>refundHarness.disclosed)).toBe(0);await expect(page.locator('#recovery-refund-send')).toBeDisabled();});
