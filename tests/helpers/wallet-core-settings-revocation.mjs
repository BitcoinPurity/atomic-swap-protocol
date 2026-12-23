import {expect} from '@playwright/test';

async function history(page,actor) {
 return page.evaluate(async actor=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),{canonicalJson}=await import('/dist/canonical.js');
  const settings=JSON.parse(localStorage.getItem('purity-trading-public-v1')),unlock=Uint8Array.from(actor.unlock.match(/../g),x=>parseInt(x,16));
  const wallet=await BrowserLocalWallet.open(actor.id,settings,unlock,w);
  try {
   const entries=await wallet.getSigningHistory(actor.session.session_id);if(entries.next_nonce!==null)throw Error('settings audit requires complete signing history');
   const signed=entries.entries.filter(row=>row.status==='signed'),body={signed,binding:await wallet.getBinding(actor.session.session_id),funding:await wallet.getFundingDisclosures(actor.session.session_id),refund:await wallet.getRefundDisclosures(actor.session.session_id)};
   const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(body)));
   return {hash:[...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join(''),signed_records:signed.length};
  } finally {wallet.close();unlock.fill(0);}
 },actor);
}

export async function revokeAndResumeCoreRefund({pages,parties,configs,side,initiator,fundings,controlled}) {
 const rows=[],fields=['trading-relays','bitcoin-chain','purity-chain','bitcoin-profile','purity-profile'];
 for(const [index,kind] of ['maker','taker'].entries()) {
  const page=pages[kind],actor=parties[kind],funding=fundings[actor.session.role==='Initiator'?0:1],field=fields[((side==='BUY'?0:4)+(initiator==='maker'?0:2)+index)%fields.length];
  const settings=await page.evaluate(()=>localStorage.getItem('purity-trading-public-v1')),oldValue=await page.locator('#'+field).inputValue(),before=await history(page,actor);
  await expect(page.locator('#funding-txid')).toHaveText(funding.txid);
  await page.evaluate(()=>{const original=fetch;window.coreSettingsTrace={raw_calls:0};globalThis.fetch=async(...args)=>{const body=args[1]?.body;if(typeof body==='string'){const q=JSON.parse(body);if(typeof q.raw==='string')window.coreSettingsTrace.raw_calls++;}return original(...args);};window.restoreCoreSettingsFetch=()=>{globalThis.fetch=original;};});
  try {
   const beforeErrors=[{name:'prepareRefund',message:'invalid browser refund review'}],afterErrors=[...beforeErrors,{name:'prepareRefund',message:'Could not unlock the local wallet or the record has changed'}];expect(await page.evaluate(()=>coreReceiptErrors)).toEqual(beforeErrors);
   await page.evaluate(()=>{const attempt={done:false};let resolve,dialogResolve;const promise=new Promise(r=>resolve=()=>{attempt.done=true;r();}),dialogPromise=new Promise(r=>dialogResolve=r);window.coreSettingsRefundAttempt=attempt;window.coreReceiptAwait={name:'prepareRefund',promise,resolve,dialogPromise,dialogResolve};});
   await page.locator('#refund-prepare').click();await expect(page.getByRole('dialog')).toContainText('Evidence of current refund chain');expect(await page.evaluate(()=>window.coreSettingsRefundAttempt.done)).toBe(false);
   await page.locator('#'+field).evaluate(e=>{e.value=e.id.endsWith('profile')?'33'.repeat(32):e.id==='trading-relays'?'wss://edited-a.example/ws\nwss://edited-b.example/ws':'https://edited.example/api';e.dispatchEvent(new Event('input',{bubbles:true}));});
   await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('#wallet-status')).toContainText('Wallet locked');await expect(page.locator('#wallet-key')).toHaveValue('');await expect(page.locator('#wallet-watch-stop')).toBeDisabled();
   await expect.poll(()=>page.evaluate(()=>({done:window.coreSettingsRefundAttempt.done,errors:coreReceiptErrors}))).toEqual({done:true,errors:afterErrors});
   await page.evaluate(value=>{window.coreSettingsCancellation=Object.freeze(value);},{wallet_id:actor.id,session_id:actor.session.session_id,field,before:beforeErrors,after:afterErrors,completed:true});
   await expect(page.locator('#setup-status')).toContainText('Funded sessions must resume monitoring with their original saved settings');
   for(const id of ['refund-prepare','refund-queue','refund-broadcast','funding-prepare','funding-broadcast'])await expect(page.locator('#'+id)).toBeDisabled();
   expect(await page.evaluate(()=>localStorage.getItem('purity-trading-public-v1'))).toBe(settings);
   const cancelled=await history(page,actor),cold=await history(page,actor);expect(cancelled).toEqual(before);expect(cold).toEqual(before);
   await page.locator('#'+field).fill(oldValue);
   await page.locator('#wallet-id').selectOption(actor.id);await page.locator('#wallet-key').fill(actor.unlock);await page.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await page.locator('#session-id').selectOption(actor.session.session_id);
   await page.locator('#swap-journal-read').click();await page.locator('#swap-journal-open').click();await expect(page.locator('#wallet-watch-start')).toBeEnabled();
   for(const chain of ['bitcoin','purity'])await page.locator('#balance-'+chain+'-profile').fill(configs[chain].profile_json);
   await expect(page.locator('#wallet-control-recovery-start')).toBeEnabled();await page.locator('#wallet-control-recovery-start').click();
   for(const name of ['Authorize proof of original transaction control','Approve Restoring original transaction control','Approve Submit original transaction recovery record'])await page.getByRole('button',{name,exact:true}).click();
   await expect(page.locator('#wallet-control-recovery-status')).toContainText('has been submitted');
   await page.locator('#wallet-watch-start').click();await expect(page.locator('#wallet-watch-status')).toContainText('both original contracts',{timeout:15000});
   await page.locator('#funding-read').click();await expect(page.locator('#funding-history li').filter({hasText:'signed; Original Templatetxid '+funding.txid+'; '})).toHaveCount(1);
   for(const [name,value] of Object.entries({fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'1',target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000'}))await page.locator('#refund-'+name).fill(value);
   await expect(page.locator('#refund-prepare')).toBeEnabled({timeout:15000});
   const trace=await page.evaluate(()=>window.coreSettingsTrace);expect(trace.raw_calls).toBe(0);expect(await page.evaluate(()=>localStorage.getItem('purity-trading-public-v1'))).toBe(settings);
   rows.push({format:'purity-core-settings-revocation-v1',role:actor.session.role,chain:funding.chain,wallet_id:actor.id,session_id:actor.session.session_id,funding_txid:funding.txid,funding_wtxid:funding.wtxid,field,before_history_hash:before.hash,cancelled_history_hash:cancelled.hash,cold_history_hash:cold.hash,signed_records:before.signed_records,cancelled_signed_records:cancelled.signed_records,cold_signed_records:cold.signed_records,raw_calls:trace.raw_calls,pending_dialog_observed:true,dialog_revoked:true,wallet_locked:true,watch_stopped:true,original_histories_equal:true,cold_histories_equal:true,saved_settings_unchanged:true,no_new_raw:true,reopened_original_journal:true,resumed_original_watch:true,input_event_programmatic:true,private_signer_counters_instrumented:false});
  } finally {await page.evaluate(()=>window.restoreCoreSettingsFetch());}
 }
 await controlled(async()=>{
  for(const row of rows){const kind=row.wallet_id===parties.maker.id?'maker':'taker',state=await pages[kind].evaluate(async()=>{if(!window.coreArchiveWriter)throw Error('missing original watch writer');const {snapshot}=await window.coreArchiveWriter.read();return {role:snapshot.state.role,funding_released:snapshot.state.funding_released,secret_exposure_possible:snapshot.state.secret_exposure_possible};});expect(state).toEqual({role:row.role,funding_released:true,secret_exposure_possible:false});Object.assign(row,state);}
 });
 return rows;
}
