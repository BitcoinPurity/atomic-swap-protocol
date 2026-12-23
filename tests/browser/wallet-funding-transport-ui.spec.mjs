import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {provisionFundingUI} from '../helpers/wallet-funding-ui.mjs';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {reviewFreshRecoveryCarriers} from '../helpers/fresh-recovery-history-browser.mjs';
import {makeV2LineageFixture} from '../helpers/recovery-lineage-v2-fixture.mjs';
let service;test.beforeAll(async()=>{service=await walletWatchServers();});test.afterAll(async()=>service.close());
test('owned funding transport controls require a live frozen candidate and explain local approval and Electrum broadcast',async({page})=>{
 await loadTradingPage(page);for(const id of ['funding-queue','funding-broadcast','funding-disclosures'])await expect(page.locator('#'+id)).toBeDisabled();await expect(page.locator('[aria-labelledby="funding-transport-heading"]')).toContainText('Wallet check signed transactions and line up locally');
});
for(const outcome of ['accepted','unknown','locked_history'])test(`actual owned UI queues locally and broadcasts with ${outcome} service outcome and passive cold history`,async({page,context,browser,baseURL},testInfo)=>{
 test.setTimeout(240000);const {f,pub}=await provisionFundingUI(page,context,service);
 await page.evaluate(async()=>{const {BrowserChainBackend}=await import('/dist/chain-backend.js'),original=BrowserChainBackend.prototype.getFundingLifecycle;BrowserChainBackend.prototype.getFundingLifecycle=async function(...args){try{return await original.apply(this,args);}catch(e){window.fundingLifecycleError=String(e?.message??e);throw e;}};});
 await page.locator('#funding-prepare').click();await page.getByRole('button',{name:'Approve signature',exact:true}).click();await expect(page.locator('#funding-status')).toContainText('kept and frozen');const txid=await page.locator('#funding-txid').textContent();
 const summary=await page.evaluate(async({id,session,wireContext})=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),settings=JSON.parse(localStorage.getItem('purity-trading-public-v1')),wallet=await BrowserLocalWallet.open(id,settings,new Uint8Array(32).fill(71),w);try{const row=(await wallet.getSigningHistory(session)).entries[0],signed=JSON.parse(row.result_json),p=await wallet.getSession(session),c=JSON.parse(w.finalize_swap_funding(JSON.stringify({...wireContext,now_utc:row.body.reviewed_at_utc}),row.body.request_json,row.body.unsigned_tx_hex,JSON.stringify(signed.signatures),p.purity.pubkey));return {txid:c.txid,wtxid:c.wtxid,vsize:c.vsize,fee_sat:c.fee_sat};}finally{wallet.close();}},{id:f.id,session:f.child,wireContext:pub.wireContext});expect(summary.txid).toBe(txid);service.setFundingSummary(summary);service.setFundingOutcome(outcome==='locked_history'?'accepted':outcome);
 for(const [name,value] of Object.entries({target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000'}))await page.locator('#funding-'+name).fill(value);
 const queue=page.locator('#funding-queue'),broadcast=page.locator('#funding-broadcast');
 const feedback=page.getByRole('status',{name:'Status of financial disclosure and dispatch',exact:true});
 const keyboardStart=async button=>{
  await expect(button).toBeEnabled();
  await button.focus();
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
 };
 await page.setViewportSize({width:375,height:812});
 await keyboardStart(queue);
 await expect.poll(()=>page.evaluate(()=>({dialog:!!document.querySelector('dialog'),lifecycleError:window.fundingLifecycleError??null,status:document.getElementById('funding-transport-status').textContent})),{timeout:10000}).toMatchObject({dialog:true,lifecycleError:null});
 const queueDialog=page.getByRole('dialog',{name:'Queue your funding transaction',exact:true});
 await expect(queueDialog).toContainText('Only keep the original transaction locally after approval');
 await expect(queueDialog).toContainText(txid);
 await expect(queueDialog.getByRole('heading',{name:'Queue your funding transaction',exact:true})).toBeFocused();
 await page.keyboard.press('Escape');
 await expect(feedback).toContainText('This funding queue did not complete');
 await expect(queue).toBeEnabled();
 await expect.soft(queue).toBeFocused({timeout:350});
 expect(service.fundingCalls).toHaveLength(0);
 await page.locator('#funding-disclosures').click();
 await expect(page.locator('#funding-disclosure-history li')).toHaveCount(0);
 if(outcome==='locked_history')await page.evaluate(async()=>{const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),original=BrowserLocalWallet.prototype.getFundingDisclosures;BrowserLocalWallet.prototype.getFundingDisclosures=async function(...args){const history=await original.apply(this,args);window.delayedHistoryReady=true;await new Promise(resolve=>{window.releaseDelayedHistory=resolve;});return history;};});
 await page.locator('#funding-queue').click();await page.getByRole('button',{name:'Approve Queue your funding transaction',exact:true}).click();await expect(page.locator('#funding-transport-status')).toContainText('lined up locally');await expect(page.locator('#funding-queue')).toBeDisabled();await expect(page.locator('#funding-broadcast')).toBeEnabled();expect(service.fundingCalls.some(x=>x.op==='electrum_funding_broadcast')).toBe(false);
 if(outcome==='locked_history'){await expect.poll(()=>page.evaluate(()=>window.delayedHistoryReady===true)).toBe(true);await page.getByRole('button',{name:'Lock wallet',exact:true}).click();await page.evaluate(()=>window.releaseDelayedHistory());await expect(page.locator('#wallet-watch-status')).toContainText('not started');await expect(page.locator('#funding-disclosure-history li')).toHaveCount(0);await expect(page.locator('#funding-queue')).toBeDisabled();return;}
 if(outcome==='accepted'){
  const beforeBroadcast=service.fundingCalls.length;
  await keyboardStart(broadcast);
  await expect(page.getByRole('dialog').getByRole('heading',{name:'Disclose your signed funding transaction',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(feedback).toContainText('Declined this disclosure');
  await expect(broadcast).toBeEnabled();
  await expect.soft(broadcast).toBeFocused({timeout:350});
  expect(service.fundingCalls).toHaveLength(beforeBroadcast);
 }
 await page.setViewportSize({width:1280,height:900});
 await page.locator('#funding-broadcast').click();await page.getByRole('button',{name:'Approve Disclose your signed funding transaction',exact:true}).click();await expect(page.getByRole('dialog')).toContainText('Broadcast your funding transaction');await expect(page.getByRole('dialog')).toContainText(txid);await page.getByRole('button',{name:'Approve Broadcast your funding transaction',exact:true}).click();await expect(page.locator('#funding-transport-status')).toContainText(outcome==='accepted'?'report receipt of original money transactions':'Sending outcome unknown');expect(service.fundingCalls.filter(x=>x.op==='electrum_funding_broadcast')).toHaveLength(1);await page.locator('#funding-disclosures').click();const count=1;await expect(page.locator('#funding-disclosure-history li')).toHaveCount(count);await expect(page.locator('#funding-disclosure-history')).toContainText(txid);expect(service.fundingCalls.filter(x=>x.op==='electrum_funding_broadcast')).toHaveLength(1);
 await page.locator('[aria-labelledby="funding-transport-heading"]').screenshot({path:`target/phase8-funding-transport-${outcome}-desktop.png`});await page.setViewportSize({width:375,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.locator('[aria-labelledby="funding-transport-heading"]').screenshot({path:`target/phase8-funding-transport-${outcome}-mobile.png`});await page.getByRole('button',{name:'Stop foreground monitoring of both chains',exact:true}).click();await expect(page.locator('#wallet-watch-status')).toContainText('Stopped');await page.getByRole('button',{name:'Lock wallet',exact:true}).click();await page.reload();await page.getByLabel('Wallet unlock key').fill('47'.repeat(32));await page.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await page.getByLabel('Local trade key record').selectOption(f.child);await page.locator('#funding-disclosures').click();await expect(page.locator('#funding-disclosure-history li')).toHaveCount(count);await expect(page.locator('#funding-queue')).toBeDisabled();await expect(page.locator('#funding-broadcast')).toBeDisabled();expect(service.fundingCalls.filter(x=>x.op==='electrum_funding_broadcast')).toHaveLength(1);
 if(outcome==='unknown'){
  const baseline=service.fundingCalls.length;
  const backupBytes=Array(32).fill(78),unlockBytes=Array(32).fill(71);
  const source=await page.evaluate(async({walletId,sessionId,backupBytes,unlockBytes})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();
   const {BrowserLocalWallet:Wallet,BrowserWalletRecoveryArchive:Archive,
    BrowserWalletRecoveryWorkspace:Workspace,BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
   const settings=JSON.parse(localStorage.getItem('purity-trading-public-v1'));
   const backup=Uint8Array.from(backupBytes),unlock=Uint8Array.from(unlockBytes);
   const wallet=await Wallet.open(walletId,settings,unlock,w);
   try{
    const sends=(await wallet.getFundingDisclosures(sessionId)).filter(row=>row.operation==='BROADCAST_FUNDING');
    const [send]=sends;
    if(sends.length!==1||send.status!=='completed'||send.result?.state!=='unknown')
     throw Error('source did not retain its original unknown funding response');
    const packet=await wallet.exportRecoveryArchive(backup);
    const archive=await Archive.import(settings,backup,unlock,packet,w);
    const archiveId=archive.id;
    let workspacePacket;
    try{workspacePacket=await archive.exportWorkspace();}finally{archive.close();}
    const workspace=await Workspace.import(settings,backup,unlock,workspacePacket,w);
    const workspaceId=workspace.id;
    const carriers=[{kind:'archive',packet,id:archiveId},{kind:'workspace',packet:workspacePacket,id:workspaceId}];
    try{
     for(const [kind,format,version,encrypted] of [
      ['legacy','purity-wallet-recovery-lineage-v1','1',await workspace.exportLineage(w)],
      ['v3','purity-wallet-recovery-bundle-v3','3',await workspace.exportBundle(w)],
     ]){
      const lineage=await Lineage.import(settings,backup,unlock,encrypted,w);
      try{carriers.push({kind,format,version,packet:encrypted,id:lineage.id});}finally{lineage.close();}
     }
    }finally{workspace.close();}
    return {settings,walletId,sessionId,archiveId,workspaceId,carriers,
     funding:{nonce:send.nonce,txid:send.txid,wtxid:send.wtxid,attempts:send.attempts.length}};
   }finally{wallet.close();backup.fill(0);unlock.fill(0);}
  },{walletId:f.id,sessionId:f.child,backupBytes,unlockBytes});
  expect(source.funding).toMatchObject({txid:summary.txid,wtxid:summary.wtxid});
  expect(source.funding.attempts).toBeGreaterThan(0);
  await page.getByRole('button',{name:'Lock wallet',exact:true}).click();
  await expect(page.locator('#wallet-status')).toContainText('Wallet locked');
  const {carriers,...fixture}=source;
  const legacy=carriers.find(carrier=>carrier.kind==='legacy');
  const v2=await page.evaluate(makeV2LineageFixture,{packet:legacy.packet,id:legacy.id,backupBytes});
  carriers.splice(3,0,v2);
  const migration=await browser.newContext({baseURL,storageState:{cookies:[],origins:[]}});
  try{
   const target=await migration.newPage();
   await target.route('**/dist/trading.js',route=>route.abort());
   await loadTradingPage(target,baseURL);
   const successor=await target.evaluate(async({settings,packet,id,backupBytes,unlockBytes})=>{
    const w=await import('/wasm/purity_wasm.js');await w.default();
    const {BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
    const backup=Uint8Array.from(backupBytes),unlock=Uint8Array.from(unlockBytes);
    let prior;
    try{
     if((await indexedDB.databases()).length)throw Error('v2 migration did not start with empty storage');
     prior=await Lineage.import(settings,backup,unlock,packet,w,{expected_digest:id});
     const next=await prior.exportBundle();
     if(await prior.exportEncrypted()!==packet)throw Error('v2 migration changed original backup');
     const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(next));
     return {packet:next,id:Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')};
    }finally{prior?.close();backup.fill(0);unlock.fill(0);}
   },{settings:fixture.settings,packet:v2.packet,id:v2.id,backupBytes,unlockBytes});
   carriers.push({kind:'v3-from-v2',format:'purity-wallet-recovery-bundle-v3',version:'3',...successor,
    ancestors:{v2:{id:v2.id,packet:v2.packet},v1:{id:legacy.id,packet:legacy.packet}}});
  }finally{await migration.close();}
  const cold=await reviewFreshRecoveryCarriers(browser,baseURL,carriers,{...fixture,backupBytes,unlockBytes});
  expect(cold).toEqual(['archive','workspace','legacy','legacy-v2','v3'].map(kind=>({
   kind,fresh:true,isolated:true,closed:true,exact_bytes:true,identity:true,no_authority:true,effects:0,
   rows:Array(kind==='legacy-v2'?3:kind==='legacy'||kind==='v3'?2:1).fill({unknown:true,exact_identity:true,authenticated:true}),
  })).concat({kind:'v3-from-v2',fresh:true,isolated:true,closed:true,exact_bytes:true,identity:true,no_authority:true,effects:0,
   ancestors_exact:true,rows:Array(4).fill({unknown:true,exact_identity:true,authenticated:true}),
  }));
  expect(service.fundingCalls).toHaveLength(baseline);
  await testInfo.attach('fresh-unknown-funding-proof',{body:JSON.stringify(cold),contentType:'application/json'});
 }
});
