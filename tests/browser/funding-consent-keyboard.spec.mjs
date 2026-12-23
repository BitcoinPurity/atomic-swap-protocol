import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';

test('shared funding consent keeps keyboard decisions explicit and restores focus across its lifecycle',async({page})=>{
 await page.setViewportSize({width:375,height:812});await loadTradingPage(page);
 await page.evaluate(async()=>{
  const {fundingConsent}=await import('/dist/wallet-funding-transport-dialog.js');
  const entry=document.createElement('button');entry.textContent='Test approval entrance.';entry.id='consent-entry';document.body.append(entry);window.consentResults=[];
  window.beginConsent=expired=>{entry.focus();window.consentController=new AbortController();fundingConsent('Keyboard approval regression','Test local approval boxes only, no funds authorized. ',[['Original public transaction','aa'.repeat(32)],['Current description','Original approved object maintained']],String(Math.floor(Date.now()/1000)+(expired?-1:25)),window.consentController.signal).then(value=>window.consentResults.push(value));};
 });
 const dialog=page.getByRole('dialog',{name:'Keyboard approval regression',exact:true}),entry=page.locator('#consent-entry');
 await page.evaluate(()=>window.beginConsent(false));await expect(dialog.getByRole('heading',{name:'Keyboard approval regression',exact:true})).toBeFocused();
 await expect(dialog).toHaveAccessibleDescription('Test local approval boxes only, no funds authorized. ');
 const no=dialog.getByRole('button',{name:'Decline',exact:true}),yes=dialog.getByRole('button',{name:'Approve Keyboard approval regression',exact:true});
 for(const [key,target]of [['Tab',no],['Tab',yes],['Tab',no],['Shift+Tab',yes],['Shift+Tab',no]]){await page.keyboard.press(key);await expect(target).toBeFocused();expect(await page.evaluate(()=>window.consentResults)).toEqual([]);}
 await page.keyboard.press('Enter');await expect(dialog).toHaveCount(0);await expect(entry).toBeFocused();expect(await page.evaluate(()=>window.consentResults)).toEqual([false]);
 await page.evaluate(()=>window.beginConsent(false));await page.keyboard.press('Shift+Tab');await expect(yes).toBeFocused();await page.keyboard.press('Enter');await expect(dialog).toHaveCount(0);await expect(entry).toBeFocused();expect(await page.evaluate(()=>window.consentResults)).toEqual([false,true]);
 await page.evaluate(()=>window.beginConsent(false));await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(entry).toBeFocused();expect(await page.evaluate(()=>window.consentResults)).toEqual([false,true,false]);
 await page.evaluate(()=>{window.beginConsent(false);window.consentController.abort();});await expect(dialog).toHaveCount(0);await expect(entry).toBeFocused();await expect.poll(()=>page.evaluate(()=>window.consentResults)).toEqual([false,true,false,false]);
 await page.evaluate(()=>window.beginConsent(true));await expect(dialog).toHaveCount(0);await expect.poll(()=>page.evaluate(()=>window.consentResults)).toEqual([false,true,false,false,false]);
});
