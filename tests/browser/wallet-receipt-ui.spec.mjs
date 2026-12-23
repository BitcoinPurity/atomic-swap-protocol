import {prepareOwnedLineageArchiveHistory,reviewPreparedLineageArchiveHistory} from '../helpers/lineage-archive-history-browser.mjs';
import {reviewOwnedWorkspaceArchiveHistory} from '../helpers/workspace-archive-history-browser.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {captureTerminalArchive,inspectTerminalArchive,inspectTerminalArchiveSuccessor} from '../helpers/wallet-recovery-terminal.mjs';
import {prepareOwnedArchiveHistory,reviewOwnedArchiveHistory} from '../helpers/funded-archive-history-browser.mjs';
import {verifyWholeArchiveHistory} from '../helpers/funded-archive-history-proof.mjs';
test('static trading page offers separate protected receipt actions and explicit risk inputs',async({page})=>{await loadTradingPage(page);for(const id of ['receipt-sign-private','receipt-send-private','receipt-receive-private','receipt-sign-public','receipt-publish','receipt-send-public','receipt-receive-public','receipt-pair','receipt-history'])await expect(page.locator('#'+id)).toBeVisible();for(const id of ['receipt-first-min_confirmations','receipt-second-min_confirmations','receipt-max_first_amount','receipt-lifetime_seconds'])await expect(page.locator('#'+id)).toBeVisible();await expect(page.locator('#receipt-status')).toContainText('receipt');});

import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';import {provisionParticipantRedeemUI} from '../helpers/wallet-participant-redeem-ui.mjs';
let service;test.beforeAll(async()=>{service=await walletWatchServers();});test.afterAll(async()=>service.close());
async function fillReceipt(page,terms){for(const leg of ['first','second'])for(const [name,value] of Object.entries({min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'30'}))await page.locator('#receipt-'+leg+'-'+name).fill(value);for(const [name,value] of Object.entries({max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,first_recent_reorg_depth:'0',second_recent_reorg_depth:'0',lifetime_seconds:'300'}))await page.locator('#receipt-'+name).fill(value);}
async function receiptStep(page,op,title,expected){
 const trigger=page.locator('#receipt-'+op);
 await expect(trigger).toBeEnabled();
 if(title){
  await page.bringToFront();
  await trigger.press('Enter');
  const dialog=page.getByRole('dialog',{name:title,exact:true});
  await expect(dialog).toBeVisible({timeout:30000});
  await dialog.getByRole('button',{name:'Decline',exact:true}).press('Enter');
  await expect(page.locator('#receipt-status')).toContainText('Declined this receipt approval');
  await expect(trigger).toBeEnabled();
  await expect(trigger).toBeFocused();
 }
 await page.evaluate(op=>{const names={'sign-private':'stageReceiptProposal','send-private':'sendReceiptProposal','receive-private':'receiveReceiptProposals','sign-public':'stagePublicReceiptSignature','publish':'stagePublicReceiptPublication','send-public':'sendPublicReceipt','receive-public':'receivePublicReceipts','pair':'reviewPublicReceiptPair','history':'getPublicReceiptHistory'};let resolve;const promise=new Promise(r=>resolve=r);window.receiptAwait={name:names[op],promise,resolve};},op);await page.locator('#receipt-'+op).click();if(title)await page.getByRole('button',{name:'Approve '+title,exact:true}).click();await page.evaluate(()=>window.receiptAwait.promise);try{await expect(page.locator('#receipt-status')).toContainText(expected);}catch(error){throw Error('receipt UI '+op+' '+JSON.stringify(await page.evaluate(()=>window.receiptFailures??[]))+' '+error.message);}}
const receiptLineageSourcePages=new Map();
test.afterEach(async({},testInfo)=>{
 const pages=receiptLineageSourcePages.get(testInfo.testId);if(!pages)return;
 try{for(const page of pages)if(!page.isClosed())await page.close();expect(pages.every(page=>page.isClosed())).toBe(true);}finally{receiptLineageSourcePages.delete(testInfo.testId);}
});
function registerReceiptLineageStages(title,fixture){
 test.afterAll(async()=>{for(const entry of fixture.entries){entry.data.backup_bytes.fill(0);entry.data.unlock_bytes.fill(0);}fixture.entries.length=0;fixture.pages.length=0;fixture.original=undefined;});
 for(const carrier of ['legacy','v3'])test(`${title} [lineage ${carrier}]`,async({browser},testInfo)=>{
  test.setTimeout(480000);expect(fixture.entries).toHaveLength(2);expect(fixture.pages).toHaveLength(2);expect(fixture.pages.every(page=>page.isClosed())).toBe(true);expect(service.fundingCalls.length).toBe(fixture.funding_baseline);
  const proofs=[];
  for(const entry of fixture.entries){const data={...entry.data,backup_bytes:[...entry.data.backup_bytes],unlock_bytes:[...entry.data.unlock_bytes]},proof=await reviewPreparedLineageArchiveHistory(browser,data,carrier),actual={...proof.initial.archive.warm.report},original={...entry.archive.warm.report};delete actual.evaluated_at_utc;delete original.evaluated_at_utc;expect(actual).toEqual(original);proofs.push({party:entry.party,evidence:[{carrier,...proof}]});}
  expect(service.fundingCalls.length).toBe(fixture.funding_baseline);
  await testInfo.attach('receipt-owned-lineage-history',{body:JSON.stringify({side:fixture.original.side,initiator:fixture.original.initiator,source_test_id:fixture.source_test_id,carrier,source_pages_closed:true,proofs}),contentType:'application/json'});
 });
}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){test.describe.serial('',()=>{
 const pendingReceiptSources=[];
 const pendingReceiptMigrations=[];
 const fixture={entries:[],pages:[],original:undefined,source_test_id:undefined,funding_baseline:undefined},title=`actual receipt UI ${side}/${initiator} independent dialogs both public signatures and current pair`;
 test(title,async({page,context,browser,baseURL},testInfo)=>{
 fixture.source_test_id=test.info().testId;
 test.setTimeout(480000);const f=await provisionParticipantRedeemUI(page,context,service,side,initiator,installReceiptWatchHooks),p=f.participant;await p.locator('#participant-redeem-stage').click();await p.getByRole('button',{name:'Approve Preparation of Participant candidate for conversion',exact:true}).click();await p.getByRole('button',{name:'Approve signature',exact:true}).click();await expect(p.locator('#participant-redeem-status')).toContainText('Original redeem candidate saved');const txid=await p.locator('#participant-redeem-txid').textContent();service.setFundingSummary(await p.evaluate(()=>window.participantRedeemSummary));await p.locator('#participant-redeem-send').click();await p.getByRole('button',{name:'Approve Disclose Participant’s original redeem transaction',exact:true}).click();await p.getByRole('button',{name:'Approve Broadcast of Participant’s original exchange transactions',exact:true}).click();await expect(p.locator('#participant-redeem-status')).toContainText('reported receipt');const raw=service.fundingCalls.findLast(q=>q.chain===f.firstChain&&q.op==='electrum_redeem_broadcast'&&q.txid===txid).raw;await f.hold(()=>service.mineFunding(f.firstChain,raw,txid));const baseline=service.fundingCalls.length,terms=f.parties.context.accept.payload.settlement;for(const x of [f.pages.maker,f.pages.taker])await fillReceipt(x,terms);
 const maker=f.pages.maker,taker=f.pages.taker;if(side==='SELL'&&initiator==='maker'){await maker.locator('#receipt-sign-private').click();await maker.getByRole('button',{name:'Approve Sign private receipt proposal',exact:true}).waitFor({state:'visible',timeout:30000});await expect(maker.getByRole('dialog')).toContainText('will not be delivered');await maker.keyboard.press('Escape');await expect(maker.locator('#receipt-status')).toContainText('Declined this receipt approval');}
 for(const x of [maker,taker])await receiptStep(x,'sign-private','Sign private receipt proposal','Signed and saved');for(const x of [maker,taker])await receiptStep(x,'send-private','Send private receipt proposal','reported receipt: 2 / 2');for(const x of [maker,taker])await receiptStep(x,'receive-private',null,'Read counterparty receipt');
 if(side==='SELL'&&initiator==='maker'){await maker.locator('#receipt-sign-public').click();await maker.getByRole('button',{name:'Approve Sign public receipt',exact:true}).waitFor({state:'visible',timeout:30000});await expect(maker.getByRole('dialog')).toContainText('link the identity of the parties');await maker.evaluate(()=>{const e=document.getElementById('receipt-lifetime_seconds');e.value='301';e.dispatchEvent(new Event('input',{bubbles:true}));});await expect(maker.getByRole('dialog')).toHaveCount(0);await expect(maker.locator('#receipt-status')).toContainText('were revoked');await maker.locator('#receipt-lifetime_seconds').fill('300');}
 for(const x of [maker,taker])await receiptStep(x,'sign-public','Sign public receipt','Signed and saved');for(const x of [maker,taker])await receiptStep(x,'publish','Authorize public receipt publication','Queueing independently authorized');for(const x of [maker,taker])await receiptStep(x,'send-public','Send public receipt','reported receipt: 2 / 2');for(const x of [maker,taker])await receiptStep(x,'receive-public',null,'Read counterparty receipt');for(const x of [maker,taker]){await receiptStep(x,'pair',null,'Current dual-signature pair verified');const proof=JSON.parse(await x.locator('#receipt-pair-proof').textContent());expect(proof.format).toBe('purity-browser-saved-public-receipt-pair-v1');for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','recovery_reactivated','receipt_authorized'])expect(proof[k]).toBe(false);await expect(x.locator('#receipt-history-list')).toContainText('The rivals are public.');}
 await f.hold(async()=>{for(const name of ['maker','taker']){const review=await f.pages[name].evaluate(async actor=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:Wallet,BrowserWalletRecoveryArchive:Recovery}=await import('/dist/local-wallet.js'),settings=JSON.parse(localStorage.getItem('purity-trading-public-v1')),unlock=Uint8Array.from(actor.unlock.match(/../g),x=>parseInt(x,16)),backup=new Uint8Array(32).fill(76),wallet=await Wallet.open(actor.id,settings,unlock,w),archive=await wallet.exportRecoveryArchive(backup),h=await Recovery.import(settings,backup,unlock,archive,w),get=IDBObjectStore.prototype.get;let activeReads=0;IDBObjectStore.prototype.get=function(...args){if(['purity-local-wallet-v1','purity-local-wallet-sessions-v1','purity-swap-browser-v1'].includes(this.transaction.db.name)){activeReads++;throw Error('terminal active fallback');}return get.apply(this,args);};try{return {review:await h.reviewTerminalHistory(actor.session.session_id,w),activeReads};}finally{IDBObjectStore.prototype.get=get;h.close();wallet.close();}},f.parties[name]);expect(review.activeReads).toBe(0);expect(review.review.receipts).toHaveLength(2);expect(review.review.receipts.every(r=>r.status==='signed')).toBe(true);expect(review.review.receipt_send_grants).toHaveLength(1);expect(review.review.public_receipt_grants).toHaveLength(2);expect(review.review.unresolved_count).toBe(0);expect(review.review.recovery_reactivated).toBe(false);}});
 if(side==='SELL'&&initiator==='maker')await f.hold(async()=>{
  for(const [party,receiptKind] of [['maker','private'],['taker','public']]){
   const source=await captureTerminalArchive(f.pages[party],f.parties[party],receiptKind);
   pendingReceiptSources.push({party,receiptKind,...source});
  }
 });
 expect(service.fundingCalls.length).toBe(baseline);if(side==='SELL'&&initiator==='maker'){await maker.locator('#receipt-heading').scrollIntoViewIfNeeded();await maker.screenshot({path:'target/wallet-receipt-ui-desktop.png'});await maker.locator('#receipt-pair').scrollIntoViewIfNeeded();await maker.screenshot({path:'target/wallet-receipt-ui-desktop-actions.png'});await maker.setViewportSize({width:375,height:812});expect(await maker.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await maker.locator('#receipt-heading').scrollIntoViewIfNeeded();await maker.screenshot({path:'target/wallet-receipt-ui-mobile.png'});await maker.locator('#receipt-pair').scrollIntoViewIfNeeded();await maker.screenshot({path:'target/wallet-receipt-ui-mobile-actions.png'});await maker.getByRole('button',{name:'Stop foreground monitoring of both chains',exact:true}).click();await expect(maker.locator('#wallet-watch-status')).toContainText('Stopped');await expect(maker.locator('#receipt-pair-proof')).toHaveText('');await maker.getByRole('button',{name:'Lock wallet',exact:true}).click();await expect(maker.locator('#receipt-history-list li')).toHaveCount(0);await maker.reload();await installReceiptWatchHooks(maker);await maker.locator('#wallet-id').selectOption(f.parties.maker.id);await maker.getByLabel('Wallet unlock key').fill(f.parties.maker.unlock);await maker.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await maker.getByLabel('Local trade key record').selectOption(f.parties.maker.session.session_id);for(const chain of ['bitcoin','purity'])await maker.locator('#balance-'+chain+'-profile').fill(f.configs[chain].profile_json);await maker.locator('#swap-journal-read').click();await expect(maker.locator('#swap-journal-open')).toBeEnabled();await maker.locator('#swap-journal-open').click();await expect(maker.locator('#swap-journal-status')).toContainText('isolated and reopened');await waitForColdReceiptWatch(maker);await receiptStep(maker,'history',null,'Read authenticated');for(const op of ['sign-private','send-private','sign-public','publish','send-public','receive-private','receive-public','pair'])await expect(maker.locator('#receipt-'+op)).toBeDisabled();await expect(maker.locator('#receipt-history-list')).toContainText('The rivals are public.');}
 const wholeArchives=[];
 fixture.pages=Object.values(f.pages);
 for(const name of ['maker','taker']){
  const owned=f.pages[name];await owned.getByRole('button',{name:'Stop foreground monitoring of both chains',exact:true}).click();await expect(owned.locator('#wallet-watch-status')).toContainText('Stopped');await owned.getByRole('button',{name:'Lock wallet',exact:true}).click();await expect(owned.locator('#wallet-status')).toContainText('Wallet locked');
 }
 for(const name of ['maker','taker']){
  const owned=f.pages[name];await prepareOwnedArchiveHistory(owned,f.parties[name]);const proof=await reviewOwnedArchiveHistory(owned);
  Object.assign(proof.expected,{funding_released:true,required_families:['receipt-signature','receipt-send-grant','public-receipt-grant'],record_counts:{'receipt-signature':2,'receipt-send-grant':1,'public-receipt-grant':2},controls:[],disclosures:[]});verifyWholeArchiveHistory(proof);proof.workspace=await reviewOwnedWorkspaceArchiveHistory(owned,proof);wholeArchives.push({party:name,...proof});
  fixture.entries.push({party:name,archive:proof,data:await prepareOwnedLineageArchiveHistory(owned,proof)});
 }
 fixture.original={side,initiator};fixture.funding_baseline=baseline;expect(service.fundingCalls.length).toBe(baseline);receiptLineageSourcePages.set(fixture.source_test_id,fixture.pages);
 await test.info().attach('receipt-whole-archive-history',{body:Buffer.from(JSON.stringify({side,initiator,proofs:wholeArchives})),contentType:'application/json'});

});
 registerReceiptLineageStages(title,fixture);
 if(side==='SELL'&&initiator==='maker'){
  test.afterAll(()=>{
   for(const {review} of pendingReceiptSources){review.backupBytes.fill(0);review.unlockBytes.fill(0);}
   pendingReceiptSources.length=0;
   pendingReceiptMigrations.length=0;
  });
  test(`${title} [pending receipt carriers]`,async({browser,baseURL},testInfo)=>{
   test.setTimeout(480000);
   expect(pendingReceiptSources.map(({party,receiptKind})=>({party,receiptKind}))).toEqual([
    {party:'maker',receiptKind:'private'},{party:'taker',receiptKind:'public'},
   ]);
   expect(fixture.pages).toHaveLength(2);
   expect(fixture.pages.every(page=>page.isClosed())).toBe(true);
   expect(service.fundingCalls.length).toBe(fixture.funding_baseline);
   const proofs=[];
   for(const source of pendingReceiptSources){
    const {party,receiptKind}=source;
    const proof=await inspectTerminalArchive(browser,baseURL,source,migration=>pendingReceiptMigrations.push({party,receiptKind,...migration}));
    expect(proof).toEqual({intent:true,unreviewed:true,rejected:true,cold:['archive','workspace','legacy','legacy-v2','v3'].map(kind=>({
     kind,receipt_kind:receiptKind,fresh:true,isolated:true,closed:true,exact_bytes:true,identity:true,no_authority:true,effects:0,
     rows:Array(kind==='legacy-v2'?3:kind==='legacy'||kind==='v3'?2:1).fill({intent:true,authenticated:true,unreviewed:true}),
    }))});
    proofs.push({party,...proof});
   }
   expect(service.fundingCalls.length).toBe(fixture.funding_baseline);
   await testInfo.attach('fresh-receipt-intent-proof',{body:JSON.stringify({
    source_test_id:fixture.source_test_id,source_pages_closed:true,proofs,
   }),contentType:'application/json'});
  });
  test(`${title} [pending receipt v3 from v2]`,async({browser,baseURL},testInfo)=>{
   test.setTimeout(480000);
   expect(pendingReceiptMigrations.map(({party,receiptKind})=>({party,receiptKind}))).toEqual([
    {party:'maker',receiptKind:'private'},{party:'taker',receiptKind:'public'},
   ]);
   expect(fixture.pages).toHaveLength(2);
   expect(fixture.pages.every(page=>page.isClosed())).toBe(true);
   expect(service.fundingCalls.length).toBe(fixture.funding_baseline);
   const proofs=[];
   for(const source of pendingReceiptMigrations){
    const proof=await inspectTerminalArchiveSuccessor(browser,baseURL,source);
    expect(proof).toEqual({kind:'v3-from-v2',receipt_kind:source.receiptKind,fresh:true,isolated:true,closed:true,exact_bytes:true,identity:true,no_authority:true,effects:0,
     ancestors_exact:true,rows:Array(4).fill({intent:true,authenticated:true,unreviewed:true}),
    });
    proofs.push({party:source.party,...proof});
   }
   expect(service.fundingCalls.length).toBe(fixture.funding_baseline);
   await testInfo.attach('pending-receipt-v3-from-v2',{body:JSON.stringify({source_test_id:fixture.source_test_id,source_pages_closed:true,proofs}),contentType:'application/json'});
  });
 }
});}

async function waitForColdReceiptWatch(page){
 await page.locator('#wallet-watch-start').click();
 await expect.poll(()=>page.evaluate(()=>globalThis.receiptColdWatch===true),{timeout:15000}).toBe(true);
 await expect(page.locator('#wallet-watch-status')).toContainText('isolated monitoring');
}

async function installReceiptWatchHooks(p){await p.evaluate(async()=>{const {BrowserLocalWallet}=await import('/dist/local-wallet.js');for(const name of ['getReceiptSigningHistory']){const read=BrowserLocalWallet.prototype[name];BrowserLocalWallet.prototype[name]=async function(...args){try{return await read.apply(this,args);}catch(error){window.receiptFailures=[...(window.receiptFailures??[]),{name,message:String(error?.message??error),stack:String(error?.stack??'')}];throw error;}};}const original=BrowserLocalWallet.prototype.runSwapWatch;BrowserLocalWallet.prototype.runSwapWatch=function(id,cfg,o){return original.call(this,id,cfg,{...o,observe:async(status,actions)=>{if(status.recovery_only===true)window.receiptColdWatch=true;return o.observe(status,Object.fromEntries(Object.entries(actions).map(([name,fn])=>[name,async(...args)=>{try{const result=await fn(...args);if(window.receiptAwait?.name===name)window.receiptAwait.resolve();return result;}catch(error){if(window.receiptAwait?.name===name)window.receiptAwait.resolve();window.receiptFailures=[...(window.receiptFailures??[]),{name,message:String(error?.message??error),stack:String(error?.stack??'')}];throw error;}}])));}});};});}
