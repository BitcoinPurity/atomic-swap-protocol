import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionRefundUI} from '../helpers/wallet-refund-ui.mjs';
import {observeControlRecoveryUI} from '../helpers/control-recovery-ui-timing.mjs';

test('owned control recovery UI starts disabled without an unlocked bound original wallet',async({page})=>{
 await loadTradingPage(page);
 for(const id of ['wallet-control-recovery-start','wallet-control-recovery-history','wallet-control-recovery-reconcile']){await expect(page.locator('#'+id)).toHaveCount(1);await expect(page.locator('#'+id)).toBeDisabled();}
 await expect(page.locator('#wallet-control-recovery-status')).toContainText('has not yet been read');
});

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`owned control recovery UI ${side}/${initiator} separates proof review commit and cold observation`,async({page,context})=>{
 test.setTimeout(360000);const service=await walletWatchServers();try{
  const f=await provisionRefundUI(page,context,service,side,initiator);
  for(const p of f.pagesArray){await p.locator('#wallet-watch-stop').click();await expect(p.locator('#wallet-watch-status')).toContainText('Stopped');await p.getByRole('button',{name:'Lock wallet',exact:true}).click();}
  for(const chain of ['bitcoin','purity'])service.setRecoveryIndex(chain);
  const baseline=service.fundingCalls.length;
  for(const party of ['maker','taker']){const p=f.pages[party],actor=f.parties[party];
   const finishTiming=await observeControlRecoveryUI(p);try{
   await p.evaluate(async()=>{const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),open=W.open,journal=W.prototype.openSwapJournal;W.open=async function(...args){const wallet=await open.apply(this,args);window.controlUiWallet=wallet;return wallet;};W.prototype.openSwapJournal=async function(...args){const value=await journal.apply(this,args);window.controlUiJournal=value;return value;};});
   await p.locator('#wallet-id').selectOption(actor.id);await p.locator('#wallet-key').fill(actor.unlock);await p.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await p.locator('#session-id').selectOption(actor.session.session_id);await p.locator('#swap-journal-read').click();await p.locator('#swap-journal-open').click();await expect(p.locator('#swap-journal-status')).toContainText('isolated and reopened');await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled();
   for(const chain of ['bitcoin','purity'])await p.locator('#balance-'+chain+'-profile').fill(f.configs[chain].profile_json);
   const before=await p.evaluate(async id=>({checkpoint:await controlUiJournal.getRecoveryCheckpoint(),signatures:(await controlUiWallet.getSigningHistory(id)).entries.length}),actor.session.session_id);
   await p.locator('#wallet-control-recovery-history').click();await expect(p.locator('#wallet-control-recovery-status')).toContainText('Authenticated 0 recovery records');expect(await p.evaluate(()=>controlUiJournal.getRecoveryCheckpoint())).toEqual(before.checkpoint);
   await p.bringToFront();await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled({timeout:30000});await p.locator('#wallet-control-recovery-start').press('Enter');await expect(p.getByRole('dialog')).toContainText('Proof of original transaction control');await p.keyboard.press('Escape');await expect(p.getByRole('dialog')).toHaveCount(0);await expect(p.locator('#wallet-control-recovery-status')).toContainText('Declined');await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled({timeout:30000});await expect(p.locator('#wallet-control-recovery-start')).toBeFocused();
   await p.bringToFront();await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled({timeout:30000});await p.locator('#wallet-control-recovery-start').press('Enter');await p.getByRole('button',{name:'Approve Proof of original transaction control',exact:true}).click();await expect(p.getByRole('dialog')).toContainText('Restoring original transaction control');await p.keyboard.press('Escape');await expect(p.getByRole('dialog')).toHaveCount(0);await expect(p.locator('#wallet-control-recovery-status')).toContainText('Declined');await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled({timeout:30000});await expect(p.locator('#wallet-control-recovery-start')).toBeFocused();await p.locator('#wallet-control-recovery-history').click();await expect(p.locator('#wallet-control-recovery-list')).toContainText('signed');await expect(p.locator('#wallet-control-recovery-reconcile')).toBeDisabled();
   await p.bringToFront();await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled({timeout:30000});await p.locator('#wallet-control-recovery-start').press('Enter');await p.getByRole('button',{name:'Approve Proof of original transaction control',exact:true}).click();await p.getByRole('button',{name:'Approve Restoring original transaction control',exact:true}).click();await expect(p.getByRole('dialog')).toContainText('Submit original transaction recovery record');await p.keyboard.press('Escape');await expect(p.getByRole('dialog')).toHaveCount(0);await expect(p.locator('#wallet-control-recovery-status')).toContainText('Declined');await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled({timeout:30000});await expect(p.locator('#wallet-control-recovery-start')).toBeFocused();expect(await p.evaluate(()=>controlUiJournal.getRecoveryCheckpoint())).toEqual({...before.checkpoint,source_epoch:String(BigInt(before.checkpoint.source_epoch)+3n)});
   await p.locator('#wallet-control-recovery-start').click();await p.getByRole('button',{name:'Approve Proof of original transaction control',exact:true}).click();await p.getByRole('button',{name:'Approve Restoring original transaction control',exact:true}).click();await p.getByRole('button',{name:'Approve Submit original transaction recovery record',exact:true}).click();await expect(p.locator('#wallet-control-recovery-status')).toContainText('has been submitted');await expect(p.getByRole('dialog')).toHaveCount(0);
   await p.locator('#wallet-control-recovery-history').click();await expect(p.locator('#wallet-control-recovery-list')).toContainText('committed');expect(await p.evaluate(async id=>(await controlUiWallet.getSigningHistory(id)).entries.length,actor.session.session_id)).toBe(before.signatures);
   await p.locator('#wallet-watch-start').click();await expect(p.locator('#wallet-watch-status')).toContainText('both original contracts',{timeout:15000});await expect(p.locator('#wallet-control-recovery-start')).toBeDisabled();await p.locator('#wallet-watch-stop').click();await expect(p.locator('#wallet-watch-status')).toContainText('Stopped');await p.getByRole('button',{name:'Lock wallet',exact:true}).click();
   await p.locator('#wallet-id').selectOption(actor.id);await p.locator('#wallet-key').fill(actor.unlock);await p.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await p.locator('#session-id').selectOption(actor.session.session_id);await p.locator('#swap-journal-read').click();await p.locator('#swap-journal-open').click();await expect(p.locator('#swap-journal-status')).toContainText('isolated and reopened');await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled();await p.locator('#wallet-control-recovery-history').click();await expect(p.locator('#wallet-control-recovery-list')).toContainText('committed');await expect(p.locator('#wallet-watch-stop')).toBeDisabled();await p.locator('#wallet-watch-start').click();await expect(p.locator('#wallet-watch-status')).toContainText('isolated monitoring');await expect(p.locator('#refund-prepare')).toBeDisabled();await p.locator('#wallet-watch-stop').click();await expect(p.locator('#wallet-watch-status')).toContainText('Stopped');await test.info().attach('owned-control-recovery-ui',{body:JSON.stringify({side,initiator,party,role:actor.session.role,three_independent_declines:true,declines_preserve_state_revision:true,declines_advance_writer_epoch:3,explicit_commit:true,funds_signatures_unchanged:true,explicit_normal_watch:true,cold_isolated_watch:true,cold_refund_disabled:true,no_new_funding:true}),contentType:'application/json'});
  }finally{await finishTiming(test.info(),party);}
  }
  expect(service.fundingCalls.length).toBe(baseline);
 }finally{service.close();}
});

for(const name of ['approveControlProof','approveControlRecovery','approveControlCommit','approveControlReconcile'])test(`owned control recovery dialog ${name} keeps focus cancellation and public details within the viewport`,async({page,browserName})=>{
 await loadTradingPage(page);
 for(const width of [1280,375]){
  await page.setViewportSize({width,height:800});
  const open=async expired=>page.evaluate(async({name,expired})=>{
   const api=await import('/dist/wallet-control-recovery-dialog.js'),id='11'.repeat(32),end=String(Math.floor(Date.now()/1000)+(expired?-1:30)),keys={identity_pubkey:id,first_pubkey:'02'+id,second_pubkey:'03'+id},body={kind:'browser-recovery-authorization-v1',new_trades_allowed:false,keys,expires_at_utc:end,review:{journal_revision:'61'}},common={wallet_id:id,session_id:'22'.repeat(32),binding_id:'33'.repeat(32)},requests={approveControlProof:{...common,operation:'SIGN_SWAP_RECOVERY_OWNERSHIP',body_json:JSON.stringify(body),request:{purpose:'local-recovery-ownership',trade_id:'44'.repeat(32),agreement_id:'55'.repeat(32),role:'Initiator',keys,context:'66'.repeat(32),expires_at_utc:end}},approveControlRecovery:{operation:'APPROVE_RECOVERY',keys_verified:true,body,context:'66'.repeat(32)},approveControlCommit:{...common,operation:'COMMIT_SWAP_RECOVERY',record:{body,context:'66'.repeat(32)},expected_revision:'62',expires_at_utc:end},approveControlReconcile:{...common,operation:'RECONCILE_SWAP_RECOVERY',nonce:'77'.repeat(32),context:'66'.repeat(32),sdk_revision:'62'}};
   let trigger=document.getElementById('control-dialog-test-focus');if(!trigger){trigger=document.createElement('button');trigger.id='control-dialog-test-focus';trigger.textContent='Independent open gate';document.body.append(trigger);}trigger.focus();window.controlDialogStop=new AbortController();window.controlDialogSettled=false;window.controlDialogResult=undefined;window.controlDialogPending=api[name](requests[name],controlDialogStop.signal).then(result=>{window.controlDialogSettled=true;window.controlDialogResult=result;});
  },{name,expired});
  await open(false);const dialog=page.getByRole('dialog');await expect(dialog).toHaveCount(1);await expect(dialog.locator('h2')).toBeFocused();await test.info().attach(`control-dialog-top-${name}-${width}`,{body:await page.screenshot(),contentType:'image/png'});await dialog.locator('summary').click();
  expect(await dialog.evaluate(e=>({inside:e.getBoundingClientRect().left>=0&&e.getBoundingClientRect().right<=innerWidth,width:e.scrollWidth<=e.clientWidth+1}))).toEqual({inside:true,width:true});
  await test.info().attach(`control-dialog-${name}-${width}`,{body:await page.screenshot(),contentType:'image/png'});
  await dialog.evaluate(e=>e.scrollTop=e.scrollHeight);await expect(dialog.getByRole('button',{name:/^Approve/})).toBeInViewport();await test.info().attach(`control-dialog-bottom-${name}-${width}`,{body:await page.screenshot(),contentType:'image/png'});
  await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);expect(await page.evaluate(async()=>{await controlDialogPending;return controlDialogResult;})).toBe(false);await expect(page.locator('#control-dialog-test-focus')).toBeFocused();
  await open(false);await page.evaluate(()=>controlDialogStop.abort());await expect(dialog).toHaveCount(0);expect(await page.evaluate(async()=>{await controlDialogPending;return controlDialogResult;})).toBe(false);
  await open(false);await dialog.getByRole('button',{name:/^Approve/}).click();await expect(dialog).toHaveCount(0);expect(await page.evaluate(async()=>{await controlDialogPending;return controlDialogResult;})).toBe(true);
  if(name!=='approveControlReconcile'){await open(true);expect(await page.evaluate(async()=>{await controlDialogPending;return controlDialogResult;})).toBe(false);await expect(dialog).toHaveCount(0);}
  if(width===375){
   await page.setViewportSize({width:320,height:568});
   const trigger=page.locator('#control-dialog-test-focus');
   await trigger.evaluate((element,action)=>{
    const anchor=document.getElementById(action==='approveControlReconcile'?'wallet-control-recovery-reconcile':'wallet-control-recovery-start');
    anchor.after(element);
    element.scrollIntoView({block:'center'});
   },name);
   await expect(trigger).toBeInViewport({ratio:1});
   await open(false);
   const details=dialog.locator('summary');
   await page.keyboard.press(browserName==='webkit'?'Alt+Tab':'Tab');
   await expect(details).toBeFocused();
   await page.keyboard.press('Space');
   await expect(dialog.locator('details')).toHaveAttribute('open','');
   const position=()=>dialog.evaluate(element=>({top:element.scrollTop,max:element.scrollHeight-element.clientHeight,page:scrollY}));
   const initial=await position();
   expect(initial.max).toBeGreaterThan(0);
   for(const key of ['PageDown','PageUp']){
    const towardsEnd=key==='PageDown';
    const remaining=({top,max})=>towardsEnd?max-top:top;
    for(let step=0;step<16;step++){
     const before=remaining(await position());
     if(before<=1)break;
     await page.keyboard.press(key);
     await expect.poll(async()=>remaining(await position())).toBeLessThan(before);
    }
    const current=await position();
    expect(remaining(current)).toBeLessThanOrEqual(1);
    expect(current.page).toBe(initial.page);
   }
   await expect(details).toBeFocused();
   await page.keyboard.press('Escape');
   await expect(dialog).toHaveCount(0);
   await expect(trigger).toBeFocused();
   await expect(trigger).toBeInViewport({ratio:1});
   expect(await page.evaluate(async()=>{await controlDialogPending;return controlDialogResult;})).toBe(false);
  }
 }
});

test('owned control recovery UI revokes changed sources and explicitly reconciles an interrupted completion without activating control',async({page,context})=>{
 test.setTimeout(360000);const service=await walletWatchServers();try{
  const f=await provisionRefundUI(page,context,service,'SELL','maker');for(const p of f.pagesArray){await p.locator('#wallet-watch-stop').click();await expect(p.locator('#wallet-watch-status')).toContainText('Stopped');await p.getByRole('button',{name:'Lock wallet',exact:true}).click();}for(const chain of ['bitcoin','purity'])service.setRecoveryIndex(chain);const calls=service.fundingCalls.length;
  for(const party of ['maker','taker']){const p=f.pages[party],actor=f.parties[party];
   await p.evaluate(async({actor,party})=>{const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),open=W.open,openJournal=W.prototype.openSwapJournal,add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;window.controlUiTrace={proofs:0,writes:0,completion_failed:false};W.open=async function(...args){const verifier=args[3];args[3]={...verifier,sign_wallet_recovery_ownership:(...input)=>{controlUiTrace.proofs++;return verifier.sign_wallet_recovery_ownership(...input);}};const wallet=await open.apply(this,args);window.controlUiWallet=wallet;return wallet;};W.prototype.openSwapJournal=async function(...args){const journal=await openJournal.apply(this,args);window.controlUiJournal=journal;return journal;};if(party==='taker'){const wrap=original=>function(value,key){if(typeof key==='string'&&key.startsWith('control-recovery/'+actor.id+'/'+actor.session.session_id+'/')){if(controlUiTrace.writes===3&&!controlUiTrace.completion_failed){controlUiTrace.completion_failed=true;this.transaction.abort();throw Error('controlled UI completion failure');}this.transaction.addEventListener('complete',()=>controlUiTrace.writes++,{once:true});}return original.call(this,value,key);};IDBObjectStore.prototype.add=wrap(add);IDBObjectStore.prototype.put=wrap(put);}}, {actor,party});
   const unlock=async()=>{await p.locator('#wallet-id').selectOption(actor.id);await p.locator('#wallet-key').fill(actor.unlock);await p.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await p.locator('#session-id').selectOption(actor.session.session_id);await p.locator('#swap-journal-read').click();await p.locator('#swap-journal-open').click();await expect(p.locator('#swap-journal-status')).toContainText('isolated and reopened');await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled();};await unlock();for(const chain of ['bitcoin','purity'])await p.locator('#balance-'+chain+'-profile').fill(f.configs[chain].profile_json);
   const before=await p.evaluate(async id=>({checkpoint:await controlUiJournal.getRecoveryCheckpoint(),signatures:(await controlUiWallet.getSigningHistory(id)).entries.length}),actor.session.session_id);
   await p.locator('#wallet-control-recovery-start').click();await p.getByRole('button',{name:'Approve Proof of original transaction control',exact:true}).click();await expect(p.getByRole('dialog')).toContainText('Restoring original transaction control');
   if(party==='maker'){
    await p.locator('#balance-bitcoin-profile').evaluate(e=>{e.value='{}';e.dispatchEvent(new Event('input',{bubbles:true}));});await expect(p.getByRole('dialog')).toHaveCount(0);await expect(p.locator('#wallet-control-recovery-status')).toContainText('Unfinished or cancelled');await p.locator('#balance-bitcoin-profile').fill(f.configs.bitcoin.profile_json);await p.locator('#swap-journal-open').click();await expect(p.locator('#swap-journal-status')).toContainText('isolated and reopened');await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled();
    await p.locator('#wallet-control-recovery-start').click();await p.getByRole('button',{name:'Approve Proof of original transaction control',exact:true}).click();await p.getByRole('button',{name:'Approve Restoring original transaction control',exact:true}).click();await expect(p.getByRole('dialog')).toContainText('Submit original transaction recovery record');const old=await p.locator('#bitcoin-chain').inputValue();await p.locator('#bitcoin-chain').evaluate(e=>{e.value='https://edited.example/api';e.dispatchEvent(new Event('input',{bubbles:true}));});await expect(p.getByRole('dialog')).toHaveCount(0);await expect(p.locator('#wallet-status')).toContainText('Wallet locked');await p.locator('#bitcoin-chain').fill(old);await unlock();
    await p.locator('#wallet-control-recovery-start').click();await expect(p.getByRole('dialog')).toContainText('Proof of original transaction control');await p.locator('#wallet-lock').evaluate(e=>e.click());await expect(p.getByRole('dialog')).toHaveCount(0);await expect(p.locator('#wallet-status')).toContainText('Wallet locked');await unlock();await p.locator('#wallet-control-recovery-history').click();await expect(p.locator('#wallet-control-recovery-status')).toContainText('Authenticated 2 recovery records');await expect(p.locator('#wallet-control-recovery-reconcile')).toBeDisabled();
    const after=await p.evaluate(async id=>({checkpoint:await controlUiJournal.getRecoveryCheckpoint(),signatures:(await controlUiWallet.getSigningHistory(id)).entries.length,history:await controlUiWallet.getSwapRecoveryHistory(id),proofs:controlUiTrace.proofs}),actor.session.session_id);expect(after.checkpoint.source_revision).toBe(before.checkpoint.source_revision);expect(after.checkpoint.state_digest).toBe(before.checkpoint.state_digest);expect(after.signatures).toBe(before.signatures);expect(after.proofs).toBe(2);expect(after.history.records.map(r=>[r.status,r.sdk_found])).toEqual([['signed',false],['signed',false]]);
   }else{
    await p.getByRole('button',{name:'Approve Restoring original transaction control',exact:true}).click();await p.getByRole('button',{name:'Approve Submit original transaction recovery record',exact:true}).click();await expect(p.locator('#wallet-control-recovery-status')).toContainText('Unfinished or cancelled');await expect(p.getByRole('dialog')).toHaveCount(0);await p.locator('#wallet-control-recovery-history').click();await expect(p.locator('#wallet-control-recovery-list')).toContainText('commit-intent');await expect(p.locator('#wallet-control-recovery-list')).toContainText('Accurate SDK submission found');await p.locator('#wallet-control-recovery-record').selectOption({index:1});await expect(p.locator('#wallet-control-recovery-reconcile')).toBeEnabled();
    const accepted=await p.evaluate(async id=>(await controlUiWallet.getSwapRecoveryHistory(id)).checkpoint,actor.session.session_id);expect(accepted.source_revision).toBe(String(BigInt(before.checkpoint.source_revision)+1n));
    await p.locator('#swap-journal-open').click();await expect(p.locator('#swap-journal-status')).toContainText('isolated and reopened');await expect(p.locator('#wallet-control-recovery-start')).toBeEnabled();const committed=await p.evaluate(()=>controlUiJournal.getRecoveryCheckpoint());expect(committed.source_revision).toBe(String(BigInt(accepted.source_revision)+1n));
    await p.bringToFront();await expect(p.locator('#wallet-control-recovery-reconcile')).toBeEnabled({timeout:30000});await p.locator('#wallet-control-recovery-reconcile').press('Enter');await expect(p.getByRole('dialog')).toContainText('Recover the original transaction');await p.keyboard.press('Escape');await expect(p.locator('#wallet-control-recovery-status')).toContainText('Declined reconciliation');await expect(p.locator('#wallet-control-recovery-reconcile')).toBeEnabled({timeout:30000});await expect(p.locator('#wallet-control-recovery-reconcile')).toBeFocused();expect(await p.evaluate(()=>controlUiJournal.getRecoveryCheckpoint())).toEqual(committed);
    await p.locator('#wallet-control-recovery-reconcile').click();await p.getByRole('button',{name:'Approve Recover the original transaction',exact:true}).click();await expect(p.locator('#wallet-control-recovery-status')).toContainText('Recovered completed record');await expect(p.getByRole('dialog')).toHaveCount(0);await expect(p.locator('#wallet-control-recovery-list')).toContainText('committed');await expect(p.locator('#wallet-control-recovery-reconcile')).toBeDisabled();expect(await p.evaluate(()=>controlUiJournal.getRecoveryCheckpoint())).toEqual(committed);expect(await p.evaluate(()=>controlUiTrace)).toEqual({proofs:1,writes:4,completion_failed:true});expect(await p.evaluate(async id=>(await controlUiWallet.getSigningHistory(id)).entries.length,actor.session.session_id)).toBe(before.signatures);
   }
   await expect(p.locator('#wallet-watch-stop')).toBeDisabled();await p.locator('#wallet-watch-start').click();await expect(p.locator('#wallet-watch-status')).toContainText('isolated monitoring');await expect(p.locator('#refund-prepare')).toBeDisabled();await p.locator('#wallet-watch-stop').click();await expect(p.locator('#wallet-watch-status')).toContainText('Stopped');await test.info().attach('owned-control-recovery-ui-interrupted',{body:JSON.stringify({party,role:actor.session.role,source_changes_revoked:party==='maker',explicit_reconcile:party==='taker',no_reactivation:true,funds_signatures_unchanged:true,no_new_funding:true}),contentType:'application/json'});
  }expect(service.fundingCalls.length).toBe(calls);
 }finally{service.close();}
});
