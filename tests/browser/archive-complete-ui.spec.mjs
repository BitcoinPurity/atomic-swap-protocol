import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {provisionMakerAccept} from '../helpers/wallet-accept-browser.mjs';
import {reviewOriginalArchiveUI as review} from '../helpers/archive-complete-ui-audit.mjs';

async function configure(page,settings){await loadTradingPage(page);await page.locator('#trading-relays').fill(settings.relays.join('\n'));for(const name of ['bitcoin-chain','purity-chain','bitcoin-profile','purity-profile'])await page.locator('#'+name).fill(settings[name.replace('-','_')]);await page.getByRole('button',{name:'Save public settings',exact:true}).click();}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const projected of [false,true])test(`Native all-archive UI ${side}/${initiator}/${projected?'projection':'legacy'} keeps every session pending and unknown local`,async({page,browser,browserName},testInfo)=>{
 test.setTimeout(120000);await provisionMakerAccept(page,side,initiator);
 const data=await page.evaluate(async projected=>{
  const t=makerAccept,{BrowserMakerOrderJournal:M}=await import('/dist/order-journal.js'),{canonicalJson}=await import('/dist/canonical.js'),backup=new Uint8Array(32).fill(84),unlock=new Uint8Array(32).fill(71),extra=await t.maker.createSession('Participant'),journal=await t.maker.createSwapJournal(t.child.session_id,{approve:()=>true,clock:()=>t.context.now_utc});await journal.withWriter(async writer=>{const saved=await writer.read(),next=structuredClone(saved.snapshot);next.outbox.push({action_id:'local-ui-pending-metadata',kind:'RECOVERY_METADATA',payload:{private_marker:'ui-must-not-leave-page'},acknowledged:false});await writer.commit(saved.revision,next);});journal.close();
  const state=await t.maker.getMakerState(t.pub.session_id),key=await crypto.subtle.importKey('raw',unlock,'AES-GCM',false,['encrypt','decrypt']);if(projected){const p=await M.openWalletProjection(t.maker.id,t.pub.session_id,state.ledger_json,key,t.w,{clock:()=>t.context.now_utc,check:()=>{}});p.close();}
  const packet=JSON.parse(await t.maker.exportRecoveryArchive(backup)),encode=new TextEncoder(),bytes=s=>Uint8Array.from(s.match(/../g),h=>parseInt(h,16)),hex=b=>[...new Uint8Array(b)].map(v=>v.toString(16).padStart(2,'0')).join(''),bk=await crypto.subtle.importKey('raw',backup,'AES-GCM',false,['encrypt','decrypt']),aad=encode.encode(JSON.stringify(['Purity/LocalWalletRecoveryArchive/v1',packet.wallet_id,packet.bitcoin_profile,packet.purity_profile])),plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(packet.iv),additionalData:aad},bk,bytes(packet.ciphertext)));let body;try{body=JSON.parse(new TextDecoder().decode(plain));}finally{plain.fill(0);}const unknown='future/'+t.maker.id+'/'+extra.session_id+'/opaque',orphan='signing/'+t.maker.id+'/'+'fe'.repeat(32)+'/'+'ef'.repeat(32);body.session_rows.push({key:unknown,value:{private_marker:'ui-opaque-preserved'}},{key:orphan,value:{private_marker:'ui-orphan-preserved'}});body.session_rows.sort((a,b)=>a.key<b.key?-1:1);const iv=crypto.getRandomValues(new Uint8Array(12)),archive=canonicalJson({...packet,iv:hex(iv),ciphertext:hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},bk,encode.encode(canonicalJson(body))))}),expectedRows=body.session_rows.map(r=>r.key),expectedSdk=body.sdk_rows.map(r=>r.key),sessions=[t.pub.session_id,t.child.session_id,extra.session_id].sort();t.maker.close();t.taker.close();const source_closed=await t.maker.getPublic().then(()=>false,()=>true)&&await t.taker.getPublic().then(()=>false,()=>true);return {settings:t.settings,archive,wallet:t.maker.id,child:t.child.session_id,source_closed,expectedRows,expectedSdk,sessions,unknown,orphan};
 },projected);expect(data.source_closed).toBe(true);const destination=await browser.newContext();
 try{const p=await destination.newPage();await configure(p,data.settings);await p.locator('#recovery-backup-key').fill('54'.repeat(32));await p.locator('#recovery-unlock-key').fill('47'.repeat(32));await p.locator('#recovery-file').setInputFiles({name:'whole-original-history.json',mimeType:'application/json',buffer:Buffer.from(data.archive)});await p.locator('#recovery-import').click();await expect(p.locator('#recovery-status')).toContainText('Archive authenticated and isolated');await expect(p.locator('#recovery-session')).toHaveValue('');const warm=await review(p),archiveId=await p.locator('#recovery-archive-id').inputValue();await p.locator('#recovery-close').click();await expect(p.locator('#recovery-archive-summary')).toHaveText('');await expect(p.locator('#recovery-archive-history')).toHaveText('');await p.reload();await p.locator('#recovery-backup-key').fill('54'.repeat(32));await p.locator('#recovery-unlock-key').fill('47'.repeat(32));await p.locator('#recovery-archive-id').fill(archiveId);await p.locator('#recovery-open').click();await expect(p.locator('#recovery-status')).toContainText('Archive authenticated and isolated');const cold=await review(p);
  for(const r of [warm,cold]){expect(r.report.wallet_id).toBe(data.wallet);expect(r.report.session_rows.map(r=>r.key)).toEqual(data.expectedRows);expect(r.report.sdk_rows.map(r=>r.key)).toEqual(data.expectedSdk);expect(r.report.sessions.map(s=>s.session_id)).toEqual(data.sessions);expect(r.report.unreviewed_session_rows).toEqual([data.unknown,data.orphan].sort());expect(r.report.orphan_session_rows).toEqual([data.orphan]);expect(r.report.unreviewed_sdk_rows).toEqual([]);expect(r.report.sessions.find(s=>s.session_id===data.child)).toMatchObject({sdk_status:'verified',sdk_outbox_total:1,sdk_outbox_pending:1});expect(r.report.orders[0].projection_status).toBe(projected?'verified':'absent');for(const text of ['3 sessions','SDK entries without ACK: 1','Unreviewed session records: 2','Workspace','lineage'])expect(r.summary).toContain(text);for(const flag of ['records_validated','runtime_restored','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])expect(r.report[flag]).toBe(false);for(const text of ['seed_hex','secret_hex','identity_key_hex','encryption_key_hex','key_hex','signed_context_json','ledger_json','ui-must-not-leave-page','ui-opaque-preserved','ui-orphan-preserved','"value":'])expect(JSON.stringify(r)).not.toContain(text);}
  const {evaluated_at_utc:now,...current}=cold.report,{evaluated_at_utc:before,...previous}=warm.report;expect(current).toEqual(previous);expect(BigInt(now)>=BigInt(before)).toBe(true);await expect(p.locator('#wallet-status')).toContainText('Wallet locked');await p.setViewportSize({width:375,height:812});await p.locator('details').filter({has:p.locator('#recovery-archive-history')}).locator('summary').click();expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await test.info().attach('archive-complete-ui',{body:JSON.stringify({side,initiator,projected,warm,cold,cold_equal:true,source_closed:true}),contentType:'application/json'});
  if(side==='SELL'&&initiator==='maker'&&!projected){
   await p.setViewportSize({width:320,height:480});
   const status=p.locator('#recovery-status'),summary=p.locator('#recovery-archive-summary');
   const content=p.locator('#recovery-archive-history');
   const reveal=p.locator('details').filter({has:content}).locator('summary');
   const reviewButton=p.locator('#recovery-review-archive');
   const tab=browserName==='webkit'&&process.platform==='darwin'?'Alt+Tab':'Tab';
   await expect.soft(status).toHaveAccessibleName('Dissociate Archive Operation Status');
   await expect.soft(summary).toHaveRole('status');
   await expect.soft(summary).toHaveAccessibleName('Original Archive Review Status');
   await expect(summary).toHaveAttribute('aria-live','polite');
   await reveal.press('Enter');
   await expect(content).toBeHidden();
   await reviewButton.press('Enter');
   await expect(summary).toContainText('Original archive review');
   await expect(reviewButton).toBeFocused();
   expect(await summary.ariaSnapshot()).toContain('Unreviewed session records: 2');
   await p.keyboard.press(tab);
   await expect(reveal).toBeFocused();
   await expect(reveal).toBeInViewport({ratio:1});
   await testInfo.attach('archive-history-disclosure-focus',{body:await p.screenshot({scale:'css'}),contentType:'image/png'});
   await expect.soft(reveal).toHaveCSS('outline-width','3px');
   await p.keyboard.press('Enter');
   await expect(content).toBeVisible();
   await p.keyboard.press(tab);
   await expect(content).toBeFocused();
   await expect(content).toHaveAccessibleName('Historical details of the original archive');
   expect(await content.evaluate(e=>e.scrollHeight>e.clientHeight)).toBe(true);
   await p.keyboard.press('PageDown');
   await expect.poll(()=>content.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
   await p.keyboard.press('PageUp');
   await expect.poll(()=>content.evaluate(e=>e.scrollTop)).toBe(0);
   await p.keyboard.press('Shift+'+tab);
   await expect(reveal).toBeFocused();
   await p.keyboard.press('Enter');
   await expect(content).toBeHidden();
   expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   const close=p.locator('#recovery-close');
   await close.press('Enter');
   await expect(close).toBeFocused();
   await expect(summary).toBeEmpty();
   await expect(content).toBeEmpty();
   await expect(p.locator('#recovery-backup-key')).toHaveValue('');
   await expect(p.locator('#recovery-unlock-key')).toHaveValue('');
   await expect(reviewButton).toBeDisabled();
   await testInfo.attach('archive-history-keyboard-proof',{body:JSON.stringify({
    width:320,read_status:true,details_scrolled:true,focus_returned:true,closed_and_cleared:true,
   }),contentType:'application/json'});
  }
 }finally{await destination.close();}
});
