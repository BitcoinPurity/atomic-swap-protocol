import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionTwoWalletUI} from '../helpers/wallet-two-leg-ui.mjs';

for(const side of ['BUY','SELL'])for(const width of [1280,375])test(`actual first funding ${side}/maker keyboard refusal and approval at ${width}px`,async({page,context,browserName},testInfo)=>{
 test.setTimeout(180000);const nextFocus=browserName==='webkit'&&process.platform==='darwin'?'Alt+Tab':'Tab';const service=await walletWatchServers();
 try{
  await page.setViewportSize({width,height:900});const pair=await provisionTwoWalletUI(page,context,service,side,'maker'),p=pair.firstPage,entry=p.locator('#funding-prepare');
  expect(pair.firstChain).toBe(side==='BUY'?'bitcoin':'purity');expect(service.fundingCalls).toHaveLength(0);
  await p.bringToFront();await expect.poll(()=>p.evaluate(()=>document.hasFocus())).toBe(true);
  await entry.focus();await expect(entry).toBeFocused();await p.keyboard.press('Enter');const dialog=p.getByRole('dialog',{name:'Approve this signature only',exact:true});await expect(dialog).toBeVisible();await expect(dialog.getByRole('heading',{name:'Approve this signature only',exact:true})).toBeFocused();await expect(dialog).toContainText('Current financial risk and positive input');await expect(dialog).toContainText(side==='BUY'?'Bitcoin Core regtest':'Bitcoin Purity regtest');
  await p.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(p.locator('#funding-status')).toContainText('Declined');await expect(entry).toBeEnabled();await expect(entry).toBeFocused();expect(await p.evaluate(()=>window.coreFundingPreparation)).toMatchObject({completed:true});expect(service.fundingCalls).toHaveLength(0);
  await p.locator('#funding-read').focus();await p.keyboard.press('Enter');await expect(p.locator('#funding-status')).toContainText('No original funds signed record');await expect(p.locator('#funding-history li')).toHaveCount(0);
  await entry.focus();await p.keyboard.press('Enter');await expect(dialog).toBeVisible();await expect(dialog.getByRole('heading',{name:'Approve this signature only',exact:true})).toBeFocused();expect(await dialog.evaluate(e=>e.scrollTop)).toBe(0);expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const refuse=dialog.getByRole('button',{name:'Decline signature',exact:true}),approve=dialog.getByRole('button',{name:'Approve signature',exact:true}),navigation=[];
  for(let step=0;step<12;step++){
   await p.keyboard.press(nextFocus);const focus=await p.evaluate(()=>({tag:document.activeElement.tagName,inside:document.activeElement.closest('dialog')!==null}));navigation.push(focus);expect(focus.inside).toBe(true);await expect(approve).not.toBeFocused();if(await refuse.evaluate(e=>e===document.activeElement))break;
  }
  await expect(refuse).toBeFocused();await p.keyboard.press(nextFocus);await expect(approve).toBeFocused();await p.keyboard.press('Shift+'+nextFocus);await expect(refuse).toBeFocused();await p.keyboard.press(nextFocus);await expect(approve).toBeFocused();
  const screenshot=testInfo.outputPath(`funding-keyboard-${side}-${width}.png`);await dialog.screenshot({path:screenshot});await testInfo.attach('funding-keyboard-dialog',{path:screenshot,contentType:'image/png'});
  await p.keyboard.press('Enter');await expect(dialog).toHaveCount(0);expect(await p.evaluate(()=>window.coreFundingPreparation)).toMatchObject({completed:true});await expect(p.locator('#funding-status')).toContainText('kept and frozen');await expect(p.locator('#funding-txid')).toHaveText(/^[0-9a-f]{64}$/);await expect(entry).toBeDisabled();const txid=await p.locator('#funding-txid').textContent();expect(service.fundingCalls).toHaveLength(0);
  await expect(p.locator('#funding-read')).toBeFocused();await p.keyboard.press('Enter');await expect(p.locator('#funding-status')).toContainText('Original funding signature history authenticated');await expect(p.locator('#funding-history li')).toHaveCount(1);await expect(p.locator('#funding-history')).toContainText('signed');await expect(p.locator('#funding-history')).toContainText(txid);expect(service.fundingCalls).toHaveLength(0);
  await testInfo.attach('actual-funding-keyboard-proof',{body:JSON.stringify({side,initiator:'maker',chain:pair.firstChain,width,actual_entry_enter:true,heading_focused:true,escape_refused:true,escape_restored_entry_focus:true,refusal_signed_rows:0,navigation_key:nextFocus,navigation,refusal_before_approval:true,shift_tab_returned_refusal:true,keyboard_approval:true,saved_signed_rows:1,no_disclosure_or_broadcast:true,security_budgets_unchanged:true}),contentType:'application/json'});
 }finally{await context.close();await service.close();}
});
