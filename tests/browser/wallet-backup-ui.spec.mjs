import {captureBrowserDownload} from '../helpers/browser-download.mjs';
import {test,expect} from '@playwright/test';import {workspaceOrderSource} from '../helpers/workspace-order-migration.mjs';import {readFile} from 'node:fs/promises';
import {configureBackupUI as configure,fillBackupKeys as fill,uploadBackupUI as upload,approveBackupUI as approve,waitBackupUIOperation} from '../helpers/wallet-backup-ui.mjs';
import {createHash} from 'node:crypto';
async function completeBackupAction(p,action,expected,approvalTitle){
 await p.evaluate(({action,approvalTitle})=>{
  const button=document.getElementById('backup-restore-'+action);window.backupActionObservation=null;window.backupApprovalObservation=null;
  button.addEventListener('click',()=>{
   const started=performance.now();let requested=false,requestObserver,resolveRequest;
   if(approvalTitle){
    window.backupApprovalObservation=new Promise(resolve=>resolveRequest=resolve);
    requestObserver=new MutationObserver(()=>{
     const dialog=[...document.querySelectorAll('dialog[open]')].find(d=>d.querySelector('h2')?.textContent===approvalTitle);
     if(dialog){requested=true;requestObserver.disconnect();resolveRequest({shown:true,duration_ms:performance.now()-started});}
    });requestObserver.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open']});
   }
   window.backupActionObservation=new Promise(resolve=>{
    let entered=false;const observer=new MutationObserver(records=>{
     entered||=button.disabled||records.some(r=>r.oldValue===null);
     if(entered&&!button.disabled){observer.disconnect();requestObserver?.disconnect();if(approvalTitle&&!requested)resolveRequest({shown:false,duration_ms:performance.now()-started});resolve({duration_ms:performance.now()-started,status:document.getElementById('backup-restore-status').textContent});}
    });observer.observe(button,{attributes:true,attributeFilter:['disabled'],attributeOldValue:true});
   });
  },{capture:true,once:true});
 },{action,approvalTitle});
 const started=performance.now();await p.locator('#backup-restore-'+action).click();let approval;
 if(approvalTitle){approval=await p.evaluate(()=>window.backupApprovalObservation);expect(approval.shown).toBe(true);await approve(p,approvalTitle);}
 const observation=await p.evaluate(()=>window.backupActionObservation);
 await expect(p.locator('#backup-restore-status')).toContainText(expected);
 await test.info().attach('backup-action-completion',{body:JSON.stringify({action,...observation,host_elapsed_ms:performance.now()-started,approval:approval??null,operation_finished_before_assertion:true,final_status_expected:observation.status.includes(expected)}),contentType:'application/json'});
}

for(const projected of [false,true])test(`actual backup UI imports ${projected?'projected':'ledger'} source and downloads a fresh multi-generation recoverable file`,async({page,browser})=>{test.setTimeout(240000);const data=await workspaceOrderSource(page,projected,'SELL','maker',{multi:true}),ctx=await browser.newContext();let fresh;try{const p=await ctx.newPage();await configure(p,data.settings);await upload(p,data);await p.locator('#backup-restore-order').selectOption({index:1});await completeBackupAction(p,'review','Selected source review complete');await completeBackupAction(p,'migrate','Order group recovered in isolation','Isolation of selected orders');const result=JSON.parse(await p.locator('#backup-restore-result').textContent());expect(result.status).toBe('completed');expect(result.checkpoints).toHaveLength(2);expect(result.funds_authorized).toBe(false);const id=await p.locator('#backup-restore-id').inputValue();const download=captureBrowserDownload(p,()=>p.locator('#backup-restore-current').click());const file=await download,packet=await readFile(await file.path);expect(file.suggestedFilename).toBe('purity-recovery-lineage-'+createHash('sha256').update(packet).digest('hex')+'.json');await p.locator('#backup-restore-close').click();await expect(p.locator('#backup-restore-key')).toHaveValue('');await expect(p.locator('#backup-restore-result')).toBeEmpty();await fill(p);await p.locator('#backup-restore-id').fill(id);await p.locator('#backup-restore-kind').selectOption('workspace');await p.locator('#backup-restore-open').click();await expect(p.locator('#backup-restore-status')).toContainText('Backup authenticated and isolated');await p.locator('#backup-restore-order').selectOption({index:1});await completeBackupAction(p,'cold','The cold re-opening check has been completed');fresh=await browser.newContext();const dest=await fresh.newPage();await configure(dest,data.settings);await upload(dest,{...data,packet:packet.toString()});await expect(dest.locator('#backup-restore-kind')).toHaveValue('lineage');await dest.locator('#backup-restore-order').selectOption({index:1});await completeBackupAction(dest,'review','Selected source review complete');await completeBackupAction(dest,'migrate','Order group recovered in isolation','Isolation of selected orders');await expect(dest.locator('#wallet-status')).toContainText('Wallet locked');await dest.setViewportSize({width:375,height:812});expect(await dest.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await dest.locator('#backup-restore-heading').scrollIntoViewIfNeeded();await dest.screenshot({path:`target/backup-ui-${projected?'projection':'ledger'}-mobile.png`});}finally{await fresh?.close();await ctx.close();}});
test('a failed duplicate recovery does not keep showing a previous completed result as the current action',async({page,browser})=>{test.setTimeout(120000);const data=await workspaceOrderSource(page),ctx=await browser.newContext();try{const p=await ctx.newPage();await configure(p,data.settings);await upload(p,data);await p.locator('#backup-restore-order').selectOption({index:1});await p.locator('#backup-restore-review').click();await waitBackupUIOperation(p,'review');await expect(p.locator('#backup-restore-status')).toContainText('Selected source review complete');await p.locator('#backup-restore-migrate').click();await approve(p,'Isolation of selected orders');await expect(p.locator('#backup-restore-status')).toContainText('Order group recovered in isolation');await expect(p.locator('#backup-restore-result')).not.toBeEmpty();await p.locator('#backup-restore-migrate').click();await expect(p.locator('#backup-restore-status')).toContainText('Step incomplete');await expect(p.locator('#backup-restore-result')).toBeEmpty();}finally{await ctx.close();}});
async function prepareUI(page,browser,extra={}){const data=await workspaceOrderSource(page,false,'SELL','maker',extra),context=await browser.newContext(),p=await context.newPage();try{await configure(p,data.settings);await upload(p,data);await p.locator('#backup-restore-order').selectOption({index:1});await p.locator('#backup-restore-review').click();await waitBackupUIOperation(p,'review');await expect(p.locator('#backup-restore-status')).toContainText('Selected source review complete');return {context,p,data};}catch(e){await context.close();throw e;}}
async function counts(p){return p.evaluate(async()=>{const read=async(name,store)=>{const d=await new Promise((res,rej)=>{const q=indexedDB.open(name,1);q.onupgradeneeded=()=>q.result.createObjectStore(store);q.onsuccess=()=>res(q.result);q.onerror=rej;});try{return await new Promise((res,rej)=>{const tx=d.transaction(store),k=tx.objectStore(store).getAllKeys(),v=tx.objectStore(store).getAll();tx.oncomplete=()=>res(k.result.map((key,i)=>({key,value:v.result[i]})));tx.onabort=rej;});}finally{d.close();}};return {workspace:JSON.stringify(await read('purity-wallet-recovery-workspaces-v1','workspaces')),sdk:JSON.stringify(await read('purity-swap-browser-v1','journals'))};});}
test('refusal Escape and changed key revoke the exact independent approval without writing a migration or SDK',async({page,browser,browserName})=>{test.setTimeout(180000);const nextFocus=browserName==='webkit'&&process.platform==='darwin'?'Alt+Tab':'Tab';const {context,p}=await prepareUI(page,browser);try{const before=await counts(p);for(const choice of ['refuse','escape','edit']){if(choice!=='refuse'){await p.locator('#backup-restore-review').click();await waitBackupUIOperation(p,'review');await expect(p.locator('#backup-restore-status')).toContainText('Selected source review complete');}await p.evaluate(()=>{window.backupApprovalReturnFocus=null;document.getElementById('backup-restore-migrate').addEventListener('click',()=>{window.backupApprovalReturnFocus=document.activeElement;},{capture:true,once:true});});await p.locator('#backup-restore-migrate').click();const returnFocus=await p.evaluateHandle(()=>window.backupApprovalReturnFocus);expect(await returnFocus.evaluate(el=>el instanceof HTMLElement)).toBe(true);const dialog=p.getByRole('dialog',{name:'Isolation of selected orders',exact:true});await expect(dialog).toBeVisible();const q=JSON.parse(await dialog.locator('pre').textContent());expect(q.operation).toBe('IMPORT_WORKSPACE_ORDER_GROUP');expect(q.funds_authorized).toBe(false);expect(q.expires_at_utc).toMatch(/^[0-9]+$/);if(choice==='refuse'){await expect(dialog.locator('h2')).toBeFocused();await p.keyboard.press(nextFocus);if(await dialog.locator('pre').evaluate(e=>e===document.activeElement))await p.keyboard.press(nextFocus);await expect(dialog.getByRole('button',{name:'Decline',exact:true})).toBeFocused();await dialog.screenshot({path:'target/backup-ui-dialog-desktop.png'});await p.setViewportSize({width:375,height:812});await dialog.screenshot({path:'target/backup-ui-dialog-mobile.png'});expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await dialog.getByRole('button',{name:'Decline',exact:true}).click();}if(choice==='escape')await p.keyboard.press('Escape');if(choice==='edit')await p.evaluate(()=>{const input=document.getElementById('backup-restore-key');input.value='55'.repeat(32);input.dispatchEvent(new Event('input',{bubbles:true}));});await expect(dialog).toHaveCount(0);if(choice!=='edit')await expect.poll(()=>returnFocus.evaluate(el=>el===document.activeElement)).toBe(true);await expect(p.locator('#backup-restore-result')).toBeEmpty();expect(await counts(p)).toEqual(before);}await expect(p.locator('#backup-restore-summary')).toBeEmpty();await expect(p.locator('#backup-restore-key')).toHaveValue('55'.repeat(32));await expect(p.locator('#backup-restore-status')).not.toContainText('key input cleared');await expect(p.locator('#backup-restore-migrate')).toBeDisabled();}finally{await context.close();}});
test('actual UI keeps prepared intent after SDK failure and requires explicit approved retry with predecessor',async({page,browser})=>{test.setTimeout(180000);const {context,p}=await prepareUI(page,browser,{multi:true});try{await p.evaluate(()=>{const put=IDBObjectStore.prototype.put;window.restoreBackupPut=()=>{IDBObjectStore.prototype.put=put;};IDBObjectStore.prototype.put=function(...args){if(this.transaction.db.name==='purity-swap-browser-v1')throw Error('SDK group unavailable');return put.apply(this,args);};});await p.locator('#backup-restore-migrate').click();await approve(p,'Isolation of selected orders','migrate');await expect(p.locator('#backup-restore-status')).toContainText('Step incomplete');const before=await counts(p);expect(JSON.parse(before.sdk)).toHaveLength(0);expect(JSON.parse(before.workspace).filter(r=>r.key.startsWith('order-migration/'))).toHaveLength(1);await p.evaluate(()=>window.restoreBackupPut());await p.locator('#backup-restore-retry').click();let request;await approve(p,'Retry selected order restored','retry',async dialog=>{request=JSON.parse(await dialog.locator('pre').textContent());expect(request.previous_attempt_nonce).toMatch(/^[0-9a-f]{64}$/);expect(await counts(p)).toEqual(before);});await expect(p.locator('#backup-restore-status')).toContainText('Order group recovered in isolation');const r=JSON.parse(await p.locator('#backup-restore-result').textContent());expect(r.attempts.map(a=>a.status)).toEqual(['prepared','completed']);expect(r.checkpoints).toHaveLength(2);expect(r.attempts[0].nonce).toBe(request.previous_attempt_nonce);}finally{await context.close();}});
test('actual UI cold inspection of completion failure does not write and separate reconciliation preserves SDK epochs',async({page,browser})=>{test.setTimeout(180000);const {context,p}=await prepareUI(page,browser);try{await p.evaluate(()=>{const put=IDBObjectStore.prototype.put;let writes=0;window.restoreBackupPut=()=>{IDBObjectStore.prototype.put=put;};IDBObjectStore.prototype.put=function(value,key){if(this.transaction.db.name==='purity-wallet-recovery-workspaces-v1'&&String(key).startsWith('order-migration/')&&++writes===2)throw Error('completion unavailable');return put.call(this,value,key);};});await p.locator('#backup-restore-migrate').click();await approve(p,'Isolation of selected orders');await expect(p.locator('#backup-restore-status')).toContainText('Step incomplete');await p.evaluate(()=>window.restoreBackupPut());const before=await counts(p);await p.locator('#backup-restore-cold').click();await expect(p.locator('#backup-restore-status')).toContainText('The cold re-opening check has been completed');expect(JSON.parse(await p.locator('#backup-restore-result').textContent()).status).toBe('prepared');expect(await counts(p)).toEqual(before);await p.locator('#backup-restore-reconcile').click();const dialog=p.getByRole('dialog',{name:'Check for the selected order to be reinstated',exact:true});await expect(dialog).toBeVisible();expect(await counts(p)).toEqual(before);await dialog.getByRole('button',{name:'Decline',exact:true}).click();await expect(p.locator('#backup-restore-status')).toContainText('Declined this operation');expect(await counts(p)).toEqual(before);await p.locator('#backup-restore-reconcile').click();await approve(p,'Check for the selected order to be reinstated');await expect(p.locator('#backup-restore-status')).toContainText('independently');expect(JSON.parse(await p.locator('#backup-restore-result').textContent()).status).toBe('completed');expect((await counts(p)).sdk).toBe(before.sdk);}finally{await context.close();}});
test('exact original download and cold opening never automatically select or restore an order',async({page,browser,browserName},testInfo)=>{
 test.setTimeout(120000);
 const data=await workspaceOrderSource(page,false,'SELL','maker'),context=await browser.newContext();
 try{
  const p=await context.newPage();
  await configure(p,data.settings);
  const status=p.locator('#backup-restore-status'),summary=p.locator('#backup-restore-history-summary');
  await expect.soft(status).toHaveAccessibleName('Restore Backup Operation Status',{timeout:1000});
  await expect.soft(summary).toHaveAccessibleName('Backup history review status',{timeout:1000});
  await expect(status).toHaveAttribute('aria-live','off');
  const announcement=status.locator('#backup-restore-announcement');
  await expect(announcement).toHaveAttribute('aria-live','polite');
  await expect(announcement).toHaveAttribute('aria-atomic','true');
  await expect(summary).toHaveAttribute('aria-live','polite');

  await fill(p);
  await p.locator('#backup-restore-file').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(data.packet)});
  const importButton=p.getByRole('button',{name:'Import and authenticate backup',exact:true});
  await importButton.press('Enter');
  await expect(status).toContainText('Backup authenticated and isolated');
  await expect(importButton).toBeFocused();
  expect(await status.ariaSnapshot()).toContain('no active wallet is installed');

  await p.locator('#backup-restore-order').selectOption({index:1});
  await p.locator('#backup-restore-review').click();
  await waitBackupUIOperation(p,'review');
  await expect(status).toContainText('Selected source review complete');
  const before=await counts(p),id=await p.locator('#backup-restore-id').inputValue();
  const warmDirectory=JSON.parse(await p.locator('#backup-restore-summary').textContent());
  const downloading=captureBrowserDownload(p,()=>p.locator('#backup-restore-original').click());
  expect(await readFile(await (await downloading).path)).toEqual(Buffer.from(data.packet));
  expect(await counts(p)).toEqual(before);

  const close=p.getByRole('button',{name:'Close backup and clear key',exact:true});
  await close.press('Enter');
  await expect(close).toBeFocused();
  await expect(status).toContainText('key input cleared');
  await fill(p);
  await p.locator('#backup-restore-id').fill(id);
  const open=p.getByRole('button',{name:'Cold open saved backup',exact:true});
  await open.press('Enter');
  await expect(status).toContainText('Backup authenticated and isolated');
  await expect(open).toBeFocused();
  await expect(p.locator('#backup-restore-order')).toHaveValue('');
  await expect(p.locator('#backup-restore-migrate')).toBeDisabled();
  expect(await counts(p)).toEqual(before);

  await p.locator('#backup-restore-order').selectOption({index:1});
  await p.locator('#backup-restore-review').press('Enter');
  await waitBackupUIOperation(p,'review');
  await expect(status).toContainText('Selected source review complete');
  for(const [field,label] of [['summary','Open Backup Directory'],['review-result','Backup Source Verify Results']]){
   const region=p.locator('#backup-restore-'+field);
   const disclosure=region.locator('xpath=../summary');
   await expect(region).toBeHidden();
   await disclosure.press('Enter');
   await expect(region).toHaveAccessibleName(label);
   await p.keyboard.press('Tab');
   await expect(region).toBeFocused();
   const value=JSON.parse(await region.textContent());
   if(field==='summary')expect(value).toEqual(warmDirectory);
   else{
    expect(value.file_id).toBe(id);
    expect(value.funds_authorized).toBe(false);
   }
   await p.keyboard.press('Shift+Tab');
   await expect(disclosure).toBeFocused();
   await p.keyboard.press('Enter');
   await expect(region).toBeHidden();
  }
  expect(await counts(p)).toEqual(before);

  const history=p.getByRole('button',{name:'Review all backup history (read-only)',exact:true});
  await history.press('Enter');
  await expect(status).toContainText('Read-only review of all backup history complete');
  await expect(history).toBeFocused();
  expect(await summary.ariaSnapshot()).toContain('Permissions for funding, inventory, and migration remain unavailable');
  expect(await counts(p)).toEqual(before);

  await p.setViewportSize({width:320,height:480});
  await history.focus();
  await expect(history).toBeFocused();
  const details=p.locator('details').filter({has:p.locator('#backup-restore-history-details')});
  const reveal=details.locator('summary'),content=details.locator('pre');
  const tab=browserName==='webkit'&&process.platform==='darwin'?'Alt+Tab':'Tab';
  await expect(reveal).toHaveAccessibleName('View all backup history, to-do and unreviewed records');
  await expect(content).toBeHidden();
  await p.keyboard.press(tab);
  await expect(reveal).toBeFocused();
  await expect(reveal).toBeInViewport({ratio:1});
  const focus=await reveal.evaluate(element=>{
   const style=getComputedStyle(element);
   const background=getComputedStyle(element.closest('section')).backgroundColor;
   const luminance=color=>color.match(/\d+(?:\.\d+)?/g).slice(0,3).map(Number)
    .map(n=>n/255).map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4)
    .reduce((sum,n,i)=>sum+n*[0.2126,0.7152,0.0722][i],0);
   const lights=[luminance(style.outlineColor),luminance(background)].sort((a,b)=>b-a);
   return {style:style.outlineStyle,width:parseFloat(style.outlineWidth),
    contrast:(lights[0]+0.05)/(lights[1]+0.05),viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth};
  });
  await testInfo.attach('backup-history-summary-focus',{body:await p.screenshot({scale:'css'}),contentType:'image/png'});
  expect.soft(focus.style).not.toBe('none');
  expect.soft(focus.width).toBeGreaterThanOrEqual(2);
  expect.soft(focus.contrast).toBeGreaterThanOrEqual(3);
  expect(focus.scrollWidth).toBeLessThanOrEqual(focus.viewport);
  await p.keyboard.press('Enter');
  await expect(content).toBeVisible();
  await expect(reveal).toBeFocused();
  await p.keyboard.press(tab);
  await expect(content).toBeFocused();
  await expect.soft(content).toHaveAccessibleName('Backup history details for all');
  expect(await content.evaluate(e=>e.scrollHeight>e.clientHeight)).toBe(true);
  await p.keyboard.press('PageDown');
  await expect.poll(()=>content.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
  await p.keyboard.press('PageUp');
  await expect.poll(()=>content.evaluate(e=>e.scrollTop)).toBe(0);
  await p.keyboard.press('Shift+'+tab);
  await expect(reveal).toBeFocused();
  await p.keyboard.press('Enter');
  await expect(content).toBeHidden();
  await expect(reveal).toBeFocused();
  await testInfo.attach('backup-history-summary-keyboard',{
   body:JSON.stringify({...focus,opened_and_closed:true,detail_scrolled_by_keyboard:true}),contentType:'application/json',
  });
  await close.press('Enter');
  await expect(close).toBeFocused();
  await expect(summary).toBeEmpty();
  await expect(p.getByLabel('Independent Backup Key',{exact:true})).toHaveValue('');
  await expect(p.getByLabel('Backup the corresponding original unlock key',{exact:true})).toHaveValue('');
  await expect(history).toBeDisabled();
  expect(await status.ariaSnapshot()).toContain('Fund operations are unauthorized');
 }finally{await context.close();}
});
test('close or settings changes during decryption cannot revive a source or its key inputs',async({page,browser})=>{test.setTimeout(120000);const data=await workspaceOrderSource(page),context=await browser.newContext();try{const p=await context.newPage();await configure(p,data.settings);for(const action of ['close','settings']){await fill(p);await p.locator('#backup-restore-file').setInputFiles({name:'workspace.json',mimeType:'application/json',buffer:Buffer.from(data.packet)});await p.evaluate(()=>{const decrypt=crypto.subtle.decrypt.bind(crypto.subtle);let release;const held=new Promise(r=>release=r);window.releaseBackupDecrypt=()=>{crypto.subtle.decrypt=decrypt;release();};window.backupDecryptEntered=false;crypto.subtle.decrypt=async(...args)=>{window.backupDecryptEntered=true;await held;return decrypt(...args);};});await p.locator('#backup-restore-import').click();await expect.poll(()=>p.evaluate(()=>window.backupDecryptEntered)).toBe(true);if(action==='close')await p.locator('#backup-restore-close').click();else await p.locator('#bitcoin-profile').fill(data.settings.bitcoin_profile);await p.evaluate(()=>window.releaseBackupDecrypt());await expect(p.locator('#backup-restore-key')).toHaveValue('');await expect(p.locator('#backup-restore-unlock')).toHaveValue('');await expect(p.locator('#backup-restore-summary')).toBeEmpty();await expect(p.locator('#backup-restore-migrate')).toBeDisabled();await expect(p.locator('#backup-restore-status')).toContainText('Backup closed');}}finally{await context.close();}});
test('wrong keys digest profiles and unsupported files fail locally without rendering an authenticated source',async({page,browser})=>{test.setTimeout(120000);const data=await workspaceOrderSource(page),context=await browser.newContext();try{const p=await context.newPage();await configure(p,data.settings);for(const mode of ['backup','unlock','digest','profile','format']){await p.locator('#backup-restore-close').click();if(mode==='profile'){await p.locator('#bitcoin-profile').fill('ee'.repeat(32));await p.getByRole('button',{name:'Save public settings',exact:true}).click();}await fill(p,{backup_hex:mode==='backup'?'55'.repeat(32):'56'.repeat(32),unlock:mode==='unlock'?'48'.repeat(32):'47'.repeat(32)});await p.locator('#backup-restore-file').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(mode==='format'?JSON.stringify({format:'unsupported-backup-v2'}):data.packet)});if(mode==='digest')await p.locator('#backup-restore-id').fill('ff'.repeat(32));await p.locator('#backup-restore-import').click();await expect(p.locator('#backup-restore-status')).toContainText('Step incomplete');await expect(p.locator('#backup-restore-summary')).toBeEmpty();await expect(p.locator('#backup-restore-order')).toHaveValue('');await expect(p.locator('#backup-restore-migrate')).toBeDisabled();if(mode==='profile'){await configure(p,data.settings);}}}finally{await context.close();}});
test('locking the active wallet clears an independently opened recovery source and cancels its controls',async({page,browser})=>{test.setTimeout(120000);const {context,p}=await prepareUI(page,browser);try{await p.locator('#wallet-key').fill('49'.repeat(32));await p.locator('#wallet-retained').check();await p.locator('#wallet-create').click();await expect(p.locator('#wallet-status')).toContainText('Wallet unlocked');await p.locator('#wallet-lock').click();await expect(p.locator('#backup-restore-key')).toHaveValue('');await expect(p.locator('#backup-restore-unlock')).toHaveValue('');await expect(p.locator('#backup-restore-summary')).toBeEmpty();await expect(p.locator('#backup-restore-review')).toBeDisabled();await expect(p.locator('#backup-restore-status')).toContainText('Backup closed');}finally{await context.close();}});

import {prepareLineageInstall} from '../helpers/lineage-order-install.mjs';
test('unresolved lineage sources stay visible in the actual UI and cannot approve or install an order',async({page,browser})=>{test.setTimeout(120000);const {context,p}=await prepareLineageInstall(page,browser);try{const data=await p.evaluate(async()=>{const v=lineageInstall;await v.write(v.db,'workspaces','order-migration/'+'ee'.repeat(32)+'/'+v.t.data.parent+'/'+v.t.data.order,null);const packet=await v.h.exportLineage(),settings=v.t.data.settings;v.close();return {packet,settings};});await configure(p,data.settings);const before=await counts(p);await upload(p,data);await p.locator('#backup-restore-order').selectOption({index:1});await expect(p.locator('#backup-restore-order option:checked')).toContainText('Source to be processed');for(const name of ['review','migrate','retry','reconcile','cold'])await expect(p.locator('#backup-restore-'+name)).toBeDisabled();const report=JSON.parse(await p.locator('#backup-restore-summary').textContent());expect(report.directory.groups[0].source_file_id).toBeNull();expect(report.directory.order_groups_validated).toBe(false);expect((await counts(p)).sdk).toBe(before.sdk);}finally{await context.close();}});
