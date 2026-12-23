import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
const html=(await readFile(new URL('../../web/trading.html',import.meta.url),'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
const css=await readFile(new URL('../../web/style.css',import.meta.url),'utf8');
test('static backup history summaries preserve the complete public ID without horizontal overflow',async({page},testInfo)=>{
 await page.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin==='https://layout.invalid'&&url.pathname==='/trading.html')return route.fulfill({body:html,contentType:'text/html; charset=utf-8'});if(url.origin==='https://layout.invalid'&&url.pathname==='/style.css')return route.fulfill({body:css,contentType:'text/css; charset=utf-8'});return route.abort();});
 await page.goto('https://layout.invalid/trading.html');expect(await page.locator('script').count()).toBe(0);const id='0123456789abcdef'.repeat(4),selectors=['recovery-archive-summary','backup-restore-history-summary'],evidence=[];
 for(const width of [1280,375]){await page.setViewportSize({width,height:812});for(const selector of selectors){const result=await page.evaluate(({selector,selectors,id})=>{for(const name of selectors)document.getElementById(name).textContent='';const text='Restore backup... '+id+' Check UTC 1792365107. Not reviewed 1, to-do 1; No back-up, no funding authority. ',node=document.getElementById(selector);node.textContent=text;return {selector,viewport:innerWidth,page:document.documentElement.scrollWidth,client:node.clientWidth,scroll:node.scrollWidth,exact:node.textContent===text};},{selector,selectors,id});evidence.push(result);await testInfo.attach('public-layout-'+selector+'-'+width,{body:JSON.stringify(result),contentType:'application/json'});if(width===375)await page.locator('#'+selector).screenshot({path:testInfo.outputPath(selector+'-375.png')});expect(result.exact).toBe(true);expect(result.scroll,selector+' text must fit its container at '+width).toBeLessThanOrEqual(result.client);expect(result.page,'page must fit viewport at '+width).toBeLessThanOrEqual(result.viewport);}}
 expect(evidence).toHaveLength(4);
 const panels=[
  ['backup-refund','Install Wallet Refund Status',{result:'Refund of Wallet Installed',records:'Install Wallet to authenticate refund history'}],
  ['backup-redeem','Install Wallet Exchange Status',{observation:'Installation of wallets for public exchange',result:'Install Wallet Exchange Results',records:'Installation of Wallet Certification Exchange History'}],
  ['recovery-refund','Original Archive Refund Status',{result:'Results of refunds from original filing',records:'Original archive certified refund history'}],
  ['recovery-redeem','Original archive conversion status',{observation:'Public exchange of knowledge on original archives',result:'Original archive conversion results',records:'Original archive certified exchange history'}],
  ['backup-restore','Restore Backup Operation Status',{summary:'Open Backup Directory','review-result':'Backup Source Verify Results',result:'Local backup recovery result'}],
  ['recovery','Review status of selected source for original archive',{
   summary:'Original Archived Accreditation Summary',source:'Source selected for original archive',market:'Signing and delivery history of the original archive market',
   funds:'History of signature and disclosure of funds originally filed',terminal:'History of original archived inventory and receipts',chains:'Current double-link observation of the original archive',
   migration:'The original archive isolated the migration and reopening results.',authorization:'Revert to result.',commits:'Authentication restores signature, submission and retry history',
  },'audit-summary'],
 ];
 await page.setViewportSize({width:375,height:812});
 for(const [prefix,status,fields,statusField='status'] of panels){
  const feedback=page.locator('#'+prefix+'-'+statusField);
  await expect.soft(feedback).toHaveRole('status',{timeout:150});
  if(prefix==='backup-restore'){
   await expect(feedback).toHaveAttribute('aria-live','off');
   const announcement=feedback.locator('#backup-restore-announcement');
   await expect(announcement).toHaveAttribute('aria-live','polite');
   await expect(announcement).toHaveAttribute('aria-atomic','true');
  }else await expect(feedback).toHaveAttribute('aria-live','polite');
  await expect.soft(feedback).toHaveAccessibleName(status,{timeout:150});
  for(const [field,label] of Object.entries(fields)){
   const region=page.locator('#'+prefix+'-'+field);
   const summary=region.locator('xpath=../summary');
   const detail=Array.from({length:40},(_,i)=>'Public records '+i+' · '+id).join('\n');
   await region.evaluate((node,text)=>{node.textContent=text;},detail);
   await expect(region).toBeHidden();
   await summary.focus();
   await page.keyboard.press('Enter');
   await expect(region).toBeVisible();
   await expect.soft(region).toHaveAccessibleName(label,{timeout:150});
   await expect.soft(region).toHaveRole('region',{timeout:150});
   await expect.soft(summary).toHaveCSS('outline-width','3px',{timeout:150});
   await page.keyboard.press('Tab');
   const focused=await region.evaluate(node=>node===document.activeElement);
   expect.soft(focused,label+' must be the next keyboard stop').toBe(true);
   if(focused){
    await expect.soft(region).toHaveCSS('outline-width','3px',{timeout:150});
    await page.keyboard.press('PageDown');
    await expect.poll(()=>region.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press('PageUp');
    await expect.poll(()=>region.evaluate(node=>node.scrollTop)).toBe(0);
    if(['records','commits','review-result'].includes(field)){
     await region.scrollIntoViewIfNeeded();
     await page.screenshot({path:testInfo.outputPath(prefix+'-history-focus.png'),scale:'css'});
    }
    await page.keyboard.press('Shift+Tab');
   }else await summary.focus();
   await expect(summary).toBeFocused();
   expect(await region.textContent()).toBe(detail);
   expect(await region.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
   await page.keyboard.press('Enter');
   await expect(region).toBeHidden();
  }
 }
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
