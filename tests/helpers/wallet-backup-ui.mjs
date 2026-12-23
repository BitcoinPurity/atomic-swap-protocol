import {loadTradingPage} from './browser-load-navigation.mjs';
import {expect,test} from '@playwright/test';
export async function configureBackupUI(p,s,baseURL=test.info().project.use.baseURL){await loadTradingPage(p,baseURL);await p.locator('#trading-relays').fill(s.relays.join('\n'));for(const name of ['bitcoin-chain','purity-chain','bitcoin-profile','purity-profile'])await p.locator('#'+name).fill(s[name.replace('-','_')]);await p.getByRole('button',{name:'Save public settings',exact:true}).click();}
export async function fillBackupKeys(p,data={}){await expect(p.locator('#backup-restore-key')).toBeVisible();await p.locator('#backup-restore-key').fill(data.backup_hex??'56'.repeat(32));await p.locator('#backup-restore-unlock').fill(data.unlock??'47'.repeat(32));}
export async function uploadBackupUI(p,d){await fillBackupKeys(p,d);await p.locator('#backup-restore-file').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(d.packet)});await p.locator('#backup-restore-import').click();await expect(p.locator('#backup-restore-import')).toBeEnabled({timeout:30000});await expect(p.locator('#backup-restore-status')).toContainText('Backup authenticated and isolated');}
export async function waitBackupUIOperation(p,action){
 await p.evaluate(async action=>{
  const button=document.getElementById('backup-restore-'+action);if(!button.disabled)return;
  await new Promise(resolve=>{const observer=new MutationObserver(()=>{if(!button.disabled){observer.disconnect();resolve();}});observer.observe(button,{attributes:true,attributeFilter:['disabled']});});
 },action);
}
export async function approveBackupUI(p,title,action,review){
 if(action)await p.evaluate(async({action,title})=>{
  const button=document.getElementById('backup-restore-'+action),requested=()=>[...document.querySelectorAll('dialog[open]')].some(d=>d.querySelector('h2')?.textContent===title);
  if(requested()||!button.disabled)return;
  await new Promise(resolve=>{const observer=new MutationObserver(()=>{if(requested()||!button.disabled){observer.disconnect();resolve();}});observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open','disabled']});});
 },{action,title});
 const d=p.getByRole('dialog',{name:title,exact:true});await expect(d).toBeVisible();if(review)await review(d);await d.getByRole('button',{name:'Approve '+title,exact:true}).click();if(action)await waitBackupUIOperation(p,action);
}

export async function waitBackupStep(p,title){
 await p.locator('#backup-restore-status').evaluate((status,title)=>new Promise(resolve=>{
  const check=()=>{if((title&&Array.from(document.querySelectorAll('dialog')).some(d=>d.open&&d.getAttribute('aria-label')===title))||!status.textContent.startsWith('Working')){observer.disconnect();resolve();}};
  const observer=new MutationObserver(check);observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['open']});check();
 }),title);
}
