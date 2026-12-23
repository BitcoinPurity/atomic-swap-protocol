import {test,expect} from '@playwright/test';
import {installEvidenceWatch} from '../helpers/signet-watch-evidence.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {evidenceNow} from '../helpers/signet-evidence-fixture.mjs';
import {signetNegotiation} from '../helpers/signet-negotiation.mjs';

const field=(p,n)=>p.locator('#signet-ready-'+n);
async function mount(page,{installed=false}={}){
 if(!installed)await installEvidenceWatch(page);
 await page.evaluate(async()=>{
  const h=window.evidenceHarness,{mountSignetReadyUI}=await import('/dist/signet-ready-ui.js');
  const root=document.getElementById('signet-ready-panel');if(!root)throw Error('missing product READY panel');root.replaceChildren();
  h.calls=[];h.owner=h.wallet;h.active=null;
  h.ui=mountSignetReadyUI({wallet:()=>h.owner,busy:()=>!!h.active,cancel:()=>h.active?.abort(),
   withReaders:async(signal,use)=>use(h.readers,signal),
   run:async(output,pending,failure,task)=>{h.active=new AbortController();output.textContent=pending;h.ui.update();try{await task(h.active.signal);}catch{output.textContent=failure;}finally{h.active=null;h.ui.update();}}});
  document.getElementById('signet-wallet-panel').open=true;
 });
 await field(page,'list').click();await field(page,'trades').selectOption(await page.evaluate(()=>window.evidenceHarness.trade));await field(page,'read').click();
 await expect(field(page,'record')).toContainText('agreement_id');
}
async function approve(page,title,yes=true){const d=page.getByRole('dialog',{name:title,exact:true});await expect(d).toBeVisible();await d.getByRole('button',{name:yes?'Approve '+title:'Decline',exact:true}).click();await expect(d).toHaveCount(0);}

test('Signet READY UI requires separate approval preserves signed original and observes without a peer reply',async({page})=>{
 await mount(page);await expect(field(page,'record')).toContainText('Initiator');await expect(field(page,'overview')).toContainText('Own READY: Not signed');expect(await field(page,'obligation').evaluate(n=>n.parentElement.tagName)).toBe('LABEL');await field(page,'lifetime').fill('120');
 await expect(field(page,'sign')).toBeDisabled();await field(page,'obligation').check();await field(page,'sign').click();await approve(page,'Signature Signet READY',false);
 expect(await page.evaluate(()=>window.evidenceHarness.wallet.getSwapReady(window.evidenceHarness.trade))).toBeNull();
 await field(page,'sign').click();const dialog=page.getByRole('dialog',{name:'Signature Signet READY',exact:true});await expect(dialog).toContainText('Even if we don’t get the other one');
 await expect(dialog).toHaveAccessibleDescription(/Even if we don’t get the other one, we should keep an eye on it until the initial funding deadline..*The browser backstage is not guaranteed to run continuously/);
 await approve(page,'Signature Signet READY');
 await expect(field(page,'record')).toContainText('purity-signet-local-ready-v1');await expect(field(page,'sign')).toBeDisabled();await expect(field(page,'peer')).toContainText('Counterparty READY not received');
 const original=await page.evaluate(()=>window.evidenceHarness.wallet.getSwapReady(window.evidenceHarness.trade));
 await field(page,'observe').click();await expect(field(page,'observations')).toContainText('observed');await expect(field(page,'observations')).toContainText('false');await expect(field(page,'peer')).toContainText('Counterparty READY not received');
 await field(page,'read').click();expect(await page.evaluate(()=>window.evidenceHarness.wallet.getSwapReady(window.evidenceHarness.trade))).toEqual(original);
 const counts=await page.evaluate(async()=>{const rows=await window.evidenceHarness.journal();return {ready:rows.filter(([s])=>s.startsWith('ready/')).length,sends:rows.filter(([s])=>s.startsWith('ready-send/')).length};});expect(counts).toEqual({ready:1,sends:0});
});

test('Signet READY UI names the chain tip age limit when it pauses an observation',async({page})=>{
 await mount(page);
 await page.clock.setFixedTime(new Date((Number(evidenceNow)+7201)*1000));
 await field(page,'observe').click();
 await expect(field(page,'status')).toHaveText(/observation is recorded.*Check the clock.*raise the maximum chain tip MTP age in the chain monitoring settings/);
});

test('Signet READY UI separately approves exact relay delivery and shows unknown without automatic retry',async({page})=>{
 await mount(page);await field(page,'lifetime').fill('120');await field(page,'obligation').check();await field(page,'sign').click();await approve(page,'Signature Signet READY');await expect(field(page,'record')).toContainText('purity-signet-local-ready-v1');
 await field(page,'relay').fill('ws://127.0.0.1:18877/ws');
 await page.evaluate(()=>{const h=window.evidenceHarness;h.wallet.publishSwapReady=async(trade,readers,url,options)=>{options.signal.throwIfAborted();h.calls.push({trade,url,readers:readers===h.readers});return {status:'unknown'};};h.wallet.receiveSwapPeerReady=async(trade,url,options)=>{options.signal.throwIfAborted();h.calls.push({receive:true,trade,url});return {changed:0};};});
 await field(page,'send').click();await approve(page,'Send Signet READY',false);expect(await page.evaluate(()=>window.evidenceHarness.calls)).toEqual([]);
 await field(page,'send').click();await expect(page.getByRole('dialog',{name:'Send Signet READY',exact:true})).toContainText('ws://127.0.0.1:18877/ws');await approve(page,'Send Signet READY');await expect(field(page,'status')).toContainText('unknown');
 await field(page,'receive').click();await expect(field(page,'status')).toContainText('Private receipt verified');const calls=await page.evaluate(()=>window.evidenceHarness.calls);expect(calls).toHaveLength(2);expect(calls[0].readers).toBe(true);expect(calls[1].receive).toBe(true);await expect(field(page,'peer')).toContainText('Counterparty READY not received');
});

test('Signet READY UI cancels on edit selection and lock without signing or disclosing',async({page},info)=>{
 await mount(page);await field(page,'lifetime').fill('120');await field(page,'obligation').check();
 const dialog=page.getByRole('dialog',{name:'Signature Signet READY',exact:true});
 await field(page,'sign').focus();await page.keyboard.press('Enter');await expect(dialog.getByRole('heading')).toBeFocused();await page.keyboard.press('Tab');await expect(dialog.getByRole('button',{name:'Decline',exact:true})).toBeFocused();await page.keyboard.press('Tab');await expect(dialog.getByRole('button',{name:'Approve Signature Signet READY',exact:true})).toBeFocused();await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(field(page,'sign')).toBeFocused();
 await field(page,'sign').click();await expect(page.getByRole('dialog',{name:'Signature Signet READY',exact:true})).toBeVisible();await field(page,'lifetime').evaluate(n=>{n.value='121';n.dispatchEvent(new Event('input',{bubbles:true}));});await expect(page.getByRole('dialog')).toHaveCount(0);
 await field(page,'sign').click();await expect(dialog).toBeVisible();await field(page,'trades').evaluate(n=>{n.value='';n.dispatchEvent(new Event('change',{bubbles:true}));});await expect(dialog).toHaveCount(0);await expect(field(page,'record')).toBeEmpty();await expect(field(page,'sign')).toBeDisabled();
 await field(page,'trades').selectOption(await page.evaluate(()=>window.evidenceHarness.trade));await field(page,'read').click();await expect(field(page,'record')).toContainText('agreement_id');await field(page,'obligation').check();
 for(const width of [375,1280]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await field(page,'panel').screenshot({path:info.outputPath('ready-'+width+'.png')});}
 await field(page,'sign').click();await expect(page.getByRole('dialog')).toBeVisible();await page.evaluate(()=>{const h=window.evidenceHarness;h.owner=undefined;h.ui.update();});await expect(page.getByRole('dialog')).toHaveCount(0);await expect(field(page,'record')).toBeEmpty();await expect(field(page,'lifetime')).toHaveValue('');await expect(field(page,'obligation')).not.toBeChecked();
 expect(await page.evaluate(()=>window.evidenceHarness.wallet.getSwapReady(window.evidenceHarness.trade))).toBeNull();
});

test('Signet READY UI reads isolated recovery history with all write controls disabled',async({page,browser})=>{
 await installEvidenceWatch(page);const source=await page.evaluate(async()=>{const h=window.evidenceHarness;const ready=await h.wallet.stageSwapReady(h.trade,h.readers,'120');return {packet:await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),trade:h.trade,ready};});
 const context=await browser.newContext();try{const target=await context.newPage();await loadTradingPage(target);await target.clock.setFixedTime(new Date(Number(evidenceNow)*1000));await target.evaluate(async source=>{const [{BrowserSignetWallet:Wallet},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();window.evidenceHarness={wallet:await Wallet.restoreRecoveryBackup(source.packet,new Uint8Array(32).fill(53),new Uint8Array(32).fill(63),w),trade:source.trade,readers:{}};},source);
 await mount(target,{installed:true});await expect(field(target,'record')).toContainText('Read-only restored copy');expect(JSON.parse(await field(target,'record').textContent()).ready).toEqual(source.ready);await expect(field(target,'overview')).toContainText('READY: Signed');for(const n of ['sign','send','receive','observe'])await expect(field(target,n)).toBeDisabled();
 await expect(field(target,'lifetime')).toBeDisabled();await expect(field(target,'obligation')).toBeDisabled();await field(target,'read').click();await expect(field(target,'peer')).toContainText('Counterparty READY not received');
 for(const width of [375,1280]){await target.setViewportSize({width,height:900});expect(await target.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
 }finally{await context.close();}
});

test('mounted Signet READY UI sends original through a real relay receives peer and survives cold reopen',async({page})=>{
 const fixture=signetNegotiation('SELL','maker');await loadTradingPage(page);
 const source=await page.evaluate(async f=>{
  const [{BrowserSignetWallet:W},w,{BrowserSignetReader:R}]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/signet-reader.js')]);await w.default();
  const maker=await W.restore(f.backups.maker,new Uint8Array(32).fill(41),new Uint8Array(32).fill(42),w),taker=await W.restore(f.backups.taker,new Uint8Array(32).fill(41),new Uint8Array(32).fill(42),w);
  const tips=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{network:'signet',chain,activation_block_hash:f.identities.maker[chain].activation_block_hash,height:'327030',tip_hash:(chain==='bitcoin'?'11':'22').repeat(32),funds_authorized:false}]));
  const readers=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{async getVerifiedSnapshot(){return tips[chain];},assertCurrentSnapshot(tip){if(tip!==tips[chain])throw Error('wrong model tip');},async recheckVerifiedTip(tip){this.assertCurrentSnapshot(tip);},getVerifiedBlockHash(tip,height){this.assertCurrentSnapshot(tip);if(height!==tip.height)throw Error('wrong model anchor');return tip.tip_hash;},async discoverConfirmedScript(tip,script,start){this.assertCurrentSnapshot(tip);return {network:'signet',chain,tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,script_pubkey:script,matches:[],utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false};}}]));
  try{const watch=await maker.installSwapWatch(f.nonces.maker,f.contexts.maker,readers);await taker.installSwapWatch(f.nonces.taker,f.contexts.taker,readers);const trade=watch.ownership.trade_id;await taker.stageSwapReady(trade,readers,'120');
   const assignments=new WeakMap(),sequence=[watch.ownership.first.chain,watch.ownership.second.chain];let count=0;window.readyModelCounts={snapshots:0,rechecks:0,scans:0};
   R.prototype.getVerifiedSnapshot=async function(signal){signal.throwIfAborted();let tip=assignments.get(this);if(!tip){tip=tips[sequence[count++%2]];assignments.set(this,tip);}window.readyModelCounts.snapshots++;return tip;};
   R.prototype.getWatchSnapshot=async function(height,signal){const tip=await this.getVerifiedSnapshot(signal);this.getVerifiedBlockHash(tip,height);return tip;};
   R.prototype.assertCurrentSnapshot=function(tip){if(assignments.get(this)!==tip)throw Error('wrong modeled source');};
   R.prototype.getVerifiedBlockHash=function(tip,height){this.assertCurrentSnapshot(tip);if(height!==tip.height)throw Error('wrong model height');return tip.tip_hash;};R.prototype.captureScriptEvidence=undefined;
   R.prototype.recheckVerifiedTip=async function(tip,signal){signal.throwIfAborted();this.assertCurrentSnapshot(tip);window.readyModelCounts.rechecks++;};
   R.prototype.discoverConfirmedScript=async function(tip,script,start,signal){signal.throwIfAborted();this.assertCurrentSnapshot(tip);window.readyModelCounts.scans++;return readers[tip.chain].discoverConfirmedScript(tip,script,start);};
   window.readyPeer={wallet:taker,readers,trade};return {id:maker.id,trade};
  }finally{maker.close();}
 },fixture);
 await page.locator('#signet-wallet-panel').evaluate(n=>n.open=true);await page.locator('#signet-wallet-select').selectOption(source.id);await page.getByLabel('Signet Unlock Key',{exact:true}).fill('2a'.repeat(32));await page.getByRole('button',{name:'Unlock Signet Wallet',exact:true}).click();await expect(page.locator('#signet-wallet-status')).toContainText('Signet wallet unlocked');
 await page.locator('#signet-observation-settings').evaluate(n=>n.closest('details').open=true);await page.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
 await field(page,'list').click();await field(page,'trades').selectOption(source.trade);await field(page,'read').click();await expect(field(page,'record')).toContainText(source.trade);await field(page,'lifetime').fill('120');await field(page,'obligation').check();
 await field(page,'sign').click();await expect(page.getByRole('dialog',{name:'Signature Signet READY',exact:true})).toBeVisible();await page.locator('#signet-observation-settings').evaluate(form=>form.dispatchEvent(new Event('input',{bubbles:true})));await expect(page.getByRole('dialog')).toHaveCount(0);await expect(field(page,'record')).not.toContainText('purity-signet-local-ready-v1');
 await page.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
 await field(page,'sign').click();await approve(page,'Signature Signet READY');await expect(field(page,'record')).toContainText('purity-signet-local-ready-v1');
 await field(page,'relay').fill('ws://127.0.0.1:18877/ws');await field(page,'send').click();await approve(page,'Send Signet READY');await expect(field(page,'delivery')).toContainText('accepted');
 const received=await page.evaluate(async()=>{const h=window.readyPeer;const result=await h.wallet.receiveSwapPeerReady(h.trade,'ws://127.0.0.1:18877/ws');const peer=await h.wallet.getSwapPeerReady(h.trade);await h.wallet.publishSwapReady(h.trade,h.readers,'ws://127.0.0.1:18878/ws');return {result,peer};});expect(received.result.changed).toBe(1);expect(received.peer.inner_event_id).toBe(JSON.parse(JSON.parse(await field(page,'record').textContent()).ready.event_json).event_id);
 await field(page,'relay').fill('ws://127.0.0.1:18878/ws');await field(page,'receive').click();await expect(field(page,'peer')).toContainText('purity-signet-peer-ready-v1');await field(page,'observe').click();await expect(field(page,'observations')).toContainText('observed');
 const original={record:await field(page,'record').textContent(),peer:await field(page,'peer').textContent(),delivery:await field(page,'delivery').textContent()};await page.getByRole('button',{name:'Lock Signet Wallet',exact:true}).click();await expect(field(page,'record')).toBeEmpty();await expect(field(page,'send')).toBeDisabled();
 await page.getByLabel('Signet Unlock Key',{exact:true}).fill('2a'.repeat(32));await page.getByRole('button',{name:'Unlock Signet Wallet',exact:true}).click();await expect(page.locator('#signet-wallet-status')).toContainText('Signet wallet unlocked');await field(page,'list').click();await field(page,'trades').selectOption(source.trade);await field(page,'read').click();for(const name of ['record','peer','delivery'])await expect(field(page,name)).toHaveText(original[name]);
 const counts=await page.evaluate(()=>window.readyModelCounts);expect(counts.snapshots).toBeGreaterThanOrEqual(6);expect(counts.scans).toBeGreaterThanOrEqual(6);expect(counts.rechecks).toBeGreaterThanOrEqual(6);
});
