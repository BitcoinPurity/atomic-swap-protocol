import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {configureBackupUI,uploadBackupUI,waitBackupStep} from '../helpers/wallet-backup-ui.mjs';

const source=readFileSync(new URL('../helpers/wallet-core-installed-refund.mjs',import.meta.url),'utf8');
const begin="   await p.locator('#backup-restore-wallet-prepare').click();",end="   await p.locator('#backup-restore-wallet-review').click();",start=source.indexOf(begin),finish=source.indexOf(end,start);
if(start<0||finish<=start||source.indexOf(begin,start+1)!==-1)throw Error('Expected one original Core wallet prepare step');
const runPrepare=new (Object.getPrototypeOf(async function(){}).constructor)('p','expect','waitBackupStep',source.slice(start,finish));

for(const mode of ['complete','reject'])test(`Core refund prepare waits for its original UI callback before the unchanged status assertion: ${mode}`,async({page,browser})=>{
 await loadTradingPage(page);
 const data=await page.evaluate(async()=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),settings={version:'1',network:'regtest',relays:['wss://relay-a.example/ws','wss://relay-b.example/ws'],bitcoin_chain:'https://bitcoin.example/api',purity_chain:'https://purity.example/api',bitcoin_profile:'11'.repeat(32),purity_profile:'22'.repeat(32)},unlock=new Uint8Array(32).fill(71),backup=new Uint8Array(32).fill(86);let wallet,archive;
  try{wallet=await m.BrowserLocalWallet.create(settings,unlock,w);archive=await m.BrowserWalletRecoveryArchive.import(settings,backup,unlock,await wallet.exportRecoveryArchive(backup),w);return {settings,packet:await archive.exportWorkspace(),unlock:'47'.repeat(32),backup_hex:'56'.repeat(32)};}
  finally{archive?.close();wallet?.close();unlock.fill(0);backup.fill(0);}
 });
 const context=await browser.newContext();try{
  const p=await context.newPage();await configureBackupUI(p,data.settings);await uploadBackupUI(p,data);const original=await p.locator('#backup-restore-id').inputValue();await expect(p.locator('#backup-restore-wallet-prepare')).toBeEnabled();
  await p.evaluate(async mode=>{
   const {BrowserWalletRecoveryWorkspace:Workspace}=await import('/dist/local-wallet.js'),list=Workspace.prototype.listOrderGroups;window.prepareCompletion={started:false,finished:false};
   Workspace.prototype.listOrderGroups=async function(...args){if(!prepareCompletion.started){prepareCompletion.started=true;await new Promise(resolve=>setTimeout(resolve,6500));prepareCompletion.finished=true;if(mode==='reject')throw Error('controlled source review failure');}return list.apply(this,args);};
  },mode);
  if(mode==='complete'){await runPrepare(p,expect,waitBackupStep);await expect(p.locator('#backup-restore-kind')).toHaveValue('lineage');await expect(p.locator('#backup-restore-wallet-install')).toBeDisabled();}
  else{await expect(runPrepare(p,expect,waitBackupStep)).rejects.toThrow();expect(await p.evaluate(()=>prepareCompletion.finished)).toBe(true);await expect(p.locator('#backup-restore-status')).toContainText('Step incomplete');await expect(p.locator('#backup-restore-kind')).toHaveValue('workspace');await expect(p.locator('#backup-restore-id')).toHaveValue(original);}
  expect(await p.evaluate(()=>prepareCompletion)).toEqual({started:true,finished:true});
 }finally{await context.close();}
});
