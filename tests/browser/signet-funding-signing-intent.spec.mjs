import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {installFundingSigningIntent} from '../helpers/signet-funding-signing-intent.mjs';
test.setTimeout(60000);
test('funding signer runs only after its unknown intent is durably committed',async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness;try{h.signingMode='throw';const failed=await h.stage().then(()=>false,()=>true),rows=await h.intentAccess.rows(),entry=rows.find(([k])=>k.startsWith('signed/')),raw=entry?await h.intentAccess.decode(...entry):null;return {failed,signs:h.signs,durable:h.enteredDurable,raw,signed:await h.wallet.listSignedFunding()};}finally{h.restoreIntentWrites();}});expect(r.failed).toBe(true);expect(r.signs).toBe(1);expect(r.durable).toEqual([true]);expect(r.raw.format).toBe('purity-signet-wallet-funding-signing-intent-v1');expect(r.raw.status).toBe('prepared');expect(r.raw.completion_reserve.length).toBeGreaterThan(8192);expect(r.signed).toEqual([]);
});
test('funding signing intent has an independently readable recovery view',async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(()=>typeof window.fundingHarness.wallet.getFundingSigningIntent);expect(r).toBe('function');
});
test('second-leg signing rechecks both chains while the local output read is pending', async ({page}) => {
  await installFundingSigningIntent(page, {party:'taker'});
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const local = h.readers[h.watch.ownership.second.chain], peer = h.readers[h.watch.ownership.first.chain];
    const localHints = local.getOutpointStatusHints.bind(local), peerHints = peer.getOutpointStatusHints.bind(peer);
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let localReads = 0, peerReads = 0, prompts = 0;
    peer.getOutpointStatusHints = (...args) => {peerReads++; return peerHints(...args);};
    local.getOutpointStatusHints = async (...args) => {
      if (++localReads === 1) {
        entered.resolve();
        await release.promise;
      }
      return localHints(...args);
    };
    const signing = h.stage(() => {prompts++; return false;});
    try {
      await Promise.race([entered.promise, signing]);
      const peerReadsWhileLocalPending = peerReads;
      release.resolve();
      return {peerReadsWhileLocalPending, signed:await signing, prompts, signs:h.signs};
    } finally {h.restoreIntentWrites();}
  });
  expect(result).toEqual({peerReadsWhileLocalPending:2, signed:null, prompts:1, signs:0});
});
for (const party of ['maker', 'taker']) test(`demo ${party} funding finishes Electrum reads before committing a signing intent`, async ({page}) => {
  await installFundingSigningIntent(page, {party});
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    let approved = false, interrupt = true;
    const observed = new Set();
    for (const [chain, reader] of Object.entries(h.readers)) {
      reader.demoTrustElectrum = true;
      for (const method of ['getOutpointStatusHints', 'recheckVerifiedTip']) {
        const original = reader[method].bind(reader);
        reader[method] = (...args) => {
          if (h.signMarker || approved && interrupt) throw new DOMException('signal timed out', 'TimeoutError');
          if (approved) observed.add(chain + '/' + method);
          return original(...args);
        };
      }
    }
    try {
      const approve = () => {approved = true; return true;};
      const failure = await h.stage(approve).then(() => null, error => error.name);
      const beforeRetry = {intent: await h.wallet.getFundingSigningIntent(h.trade, h.watch.ownership.local_leg), signs: h.signs};
      interrupt = approved = false;
      const signed = await h.stage(approve);
      return {failure, beforeRetry, observed: [...observed], txid: signed.template.txid,
        frozen: h.preview.template.txid, durable: h.enteredDurable, broadcasts: h.calls.broadcast};
    } finally {h.restoreIntentWrites();}
  });
  expect(result.failure).toBe('TimeoutError');
  expect(result.beforeRetry).toEqual({intent: null, signs: 0});
  expect(result.observed).toEqual(expect.arrayContaining(['bitcoin/recheckVerifiedTip', 'purity/recheckVerifiedTip',
    'purity/getOutpointStatusHints', ...(party === 'taker' ? ['bitcoin/getOutpointStatusHints'] : [])]));
  expect(result.txid).toBe(result.frozen);
  expect(result.durable).toEqual([true]);
  expect(result.broadcasts).toBe(0);
});

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])test(`funding intent ${side}/${initiator}/${party} completes atomically and remains readable after cold open`,async({page})=>{
 const source=await installFundingSigningIntent(page,{side,initiator,party}),r=await page.evaluate(async()=>{const h=window.fundingHarness;try{const before=(await h.intentAccess.rows()).length,[a,b]=await Promise.all([h.stage(),h.stage()]),view=await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg),rows=await h.intentAccess.rows(),[entry]=rows.filter(([k])=>k.startsWith('signed/')),raw=await h.intentAccess.decode(...entry),id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.verifier);return {a,b,view,cold:await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg),signs:h.signs,durable:h.enteredDurable,before,after:rows.length,delta:entry[1].ciphertext.byteLength-h.pendingBytes,rawStatus:raw.signing_intent.status,reserve:raw.signing_intent.completion_reserve,seedZero:Array.from(h.signSeed).every(n=>n===0),signed:await h.wallet.listSignedFunding(),calls:h.calls};}finally{h.restoreIntentWrites();}});
 expect(r.a).toEqual(r.b);expect(r.a.template.chain).toBe(source.chain);expect(r.view.status).toBe('signed');expect(r.view.result).toEqual({wtxid:r.a.wtxid,vsize:r.a.vsize});expect(r.view.prepared_at_utc).toBe(r.a.signed_at_utc);expect(r.cold).toEqual(r.view);expect(r.signs).toBe(1);expect(r.durable).toEqual([true]);expect(r.after).toBe(r.before+1);expect(r.delta).toBeLessThanOrEqual(0);expect(r.rawStatus).toBe('signed');expect(r.reserve).toBe('');expect(r.seedZero).toBe(true);expect(r.signed).toEqual([r.a]);expect(r.calls.preflight).toBe(0);expect(r.calls.broadcast).toBe(0);for(const k of ['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated','source_authenticated','history_completeness_proved'])expect(r.view[k]).toBe(false);expect(r.view).not.toHaveProperty('signed_tx_hex');expect(r.view).not.toHaveProperty('context_json');
});
for(const failure of ['intent-write','completion-write','signer','malformed','post-intent-risk','late-journal'])test(`funding signing ${failure} fails closed and preserves the correct signing uncertainty`,async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(async failure=>{const h=window.fundingHarness,add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;let touched=false;try{
  if(failure==='intent-write')IDBObjectStore.prototype.add=function(v,k){if(this.name==='funding'&&String(k).startsWith('signed/'+h.wallet.id+'/')){touched=true;this.transaction.abort();throw Error('fixture intent write');}return add.call(this,v,k);};
  if(failure==='completion-write')IDBObjectStore.prototype.put=function(v,k){if(this.name==='funding'&&String(k).startsWith('signed/'+h.wallet.id+'/')){touched=true;this.transaction.abort();throw Error('fixture completion write');}return put.call(this,v,k);};
  if(failure==='signer')h.signingMode='throw';if(failure==='malformed')h.signingMode='malformed';
  if(failure==='post-intent-risk'){const r=h.readers.bitcoin.recheckVerifiedTip;h.readers.bitcoin.recheckVerifiedTip=async function(...args){if(h.signMarker){touched=true;throw Error('fixture risk changed');}return r.apply(this,args);};}
  if(failure==='late-journal')h.onSign=()=>{touched=true;h.lateCommit=h.intentAccess.markInput();};
  const failed=await h.stage().then(()=>false,()=>true);await h.lateCommit;IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;const unknown=await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg),signed=await h.wallet.listSignedFunding();let prompts=0;const retry=await h.stage(()=>{prompts++;return false;}).then(v=>v===null?'declined':'returned',()=> 'rejected');return {failed,unknown,signed,signs:h.signs,durable:h.enteredDurable,touched,retry,prompts};
 }finally{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;h.restoreIntentWrites();}},failure);
 expect(r.failed).toBe(true);expect(r.signed).toEqual([]);expect(r.signs).toBe(['intent-write','post-intent-risk'].includes(failure)?0:1);if(failure==='intent-write'){expect(r.unknown).toBeNull();expect(r.retry).toBe('declined');expect(r.prompts).toBe(1);}else{expect(r.unknown.status).toBe('prepared');expect(r.unknown.result).toBeNull();expect(r.unknown.completed_at_utc).toBeNull();expect(r.retry).toBe('rejected');expect(r.prompts).toBe(0);}if(['intent-write','completion-write','post-intent-risk','late-journal'].includes(failure))expect(r.touched).toBe(true);
});
test('funding intent decline and cancelled approval never create an intent or invoke a signer',async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness;try{const before=(await h.intentAccess.rows()).length,declined=await h.stage(()=>false),ctl=new AbortController(),aborted=await h.stage(()=>{ctl.abort();return new Promise(()=>{});},ctl.signal).then(()=>false,()=>true);return {declined,aborted,before,after:(await h.intentAccess.rows()).length,signs:h.signs,view:await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg)};}finally{h.restoreIntentWrites();}});expect(r.declined).toBeNull();expect(r.aborted).toBe(true);expect(r.before).toBe(r.after);expect(r.signs).toBe(0);expect(r.view).toBeNull();
});
test('unknown funding signing intent survives cold restart expiry and allows independent ABORT without repeating a signature',async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness;try{h.signingMode='throw';await h.stage().catch(()=>{});const view=await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg),id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.verifier);await h.prepare();let prompts=0;const blocked=await h.stage(()=>{prompts++;return true;}).then(()=>false,()=>true),abort=await h.wallet.stageSwapAbort(h.trade,'USER_ABORT','300',()=>true);return {view,cold:await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg),blocked,prompts,signs:h.signs,abort:JSON.parse(abort.event_json).payload,signed:await h.wallet.listSignedFunding(),frozen:(await h.wallet.listFrozenFunding()).length};}finally{h.restoreIntentWrites();}});expect(r.cold).toEqual(r.view);expect(r.blocked).toBe(true);expect(r.prompts).toBe(0);expect(r.signs).toBe(1);expect(r.signed).toEqual([]);expect(r.frozen).toBe(1);expect(r.abort.phase).toBe('FUNDING');expect(r.abort.known_transactions).toHaveLength(1);expect(r.abort.known_transactions[0].txid).toBe(r.view.template.txid);
});
test('funding intent full encrypted import stays read-only and preserves unknown evidence without a chain service',async({page,browser})=>{
 await installFundingSigningIntent(page);const source=await page.evaluate(async()=>{const h=window.fundingHarness;try{h.signingMode='throw';await h.stage().catch(()=>{});return {view:await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg),trade:h.trade,leg:h.watch.ownership.local_leg,packet:await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53))};}finally{h.restoreIntentWrites();}}),ctx=await browser.newContext();try{const p=await ctx.newPage();await loadTradingPage(p);const r=await p.evaluate(async q=>{const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();const wallet=await W.restoreRecoveryBackup(q.packet,new Uint8Array(32).fill(53),new Uint8Array(32).fill(54),w);try{return {view:await wallet.getFundingSigningIntent(q.trade,q.leg),signed:await wallet.listSignedFunding(),readonly:wallet.recoveryOnly,blocked:await wallet.stageFundingSignature(null,{},()=>true).then(()=>false,e=>/read-only/.test(String(e)))};}finally{wallet.close();}},source);expect(r).toEqual({view:source.view,signed:[],readonly:true,blocked:true});}finally{await ctx.close();}
});
test('funding intent validation refuses damaged pending state instead of interpreting it as absent or completed',async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness;try{h.signingMode='throw';await h.stage().catch(()=>{});const entry=(await h.intentAccess.rows()).find(([k])=>k.startsWith('signed/')),original=await h.intentAccess.decode(...entry),blocked=[];for(const edit of [q=>q.status='signed',q=>q.completion_reserve='',q=>q.template.txid='99'.repeat(32),q=>q.approved_at_utc=q.approval_deadline_utc,q=>q.review.wallet_id='99'.repeat(32),q=>{const r=JSON.parse(q.request_json);r.fee_sat='1';q.request_json=JSON.stringify(r);},q=>q.source_authenticated=true]){const q=structuredClone(original);edit(q);await h.intentAccess.write(entry[0],q);blocked.push(await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg).then(()=>false,()=>true));}await h.intentAccess.write(entry[0],original);return {blocked,restored:(await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg)).status,signs:h.signs};}finally{h.restoreIntentWrites();}});expect(r.blocked).toEqual(Array(7).fill(true));expect(r.restored).toBe('prepared');expect(r.signs).toBe(1);
});
test('a clock rollback after durable funding intent must stop before the Native signer even above the original start',async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness,realNow=Date.now,start=Math.floor(realNow()/1000),recheck=h.readers.bitcoin.recheckVerifiedTip;let now=start,touched=false;Date.now=()=>now*1000;h.readers.bitcoin.recheckVerifiedTip=async function(...args){if(h.signMarker){touched=true;now=start+1;}return recheck.apply(this,args);};try{const failed=await h.stage(()=>{now=start+2;return true;}).then(()=>false,()=>true);now=start+3;return {failed,touched,signs:h.signs,intent:await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg)};}finally{Date.now=realNow;h.restoreIntentWrites();}});expect(r.failed).toBe(true);expect(r.touched).toBe(true);expect(r.signs).toBe(0);expect(r.intent.status).toBe('prepared');
});
test('funding UI reads unknown signing evidence and disables fresh signing and disclosure without hiding frozen history',async({page})=>{
 const source=await installFundingSigningIntent(page);await page.evaluate(async()=>{const h=window.fundingHarness;h.signingMode='throw';await h.stage().catch(()=>{});h.restoreIntentWrites();const {mountSignetFundingUI}=await import('/dist/signet-funding-ui.js');document.getElementById('signet-funding-panel').replaceChildren();h.active=null;h.ui=mountSignetFundingUI({wallet:()=>h.wallet,busy:()=>!!h.active,cancel:()=>h.active?.abort(),withReaders:async()=>{throw Error('reading unknown intent must not read chains');},run:async(out,pending,failure,task)=>{h.active=new AbortController();out.textContent=pending;h.ui.update();try{await task(h.active.signal);}catch(e){h.uiError=String(e);out.textContent=failure;}finally{h.active=null;h.ui.update();}}});document.getElementById('signet-wallet-panel').open=true;});
 const field=n=>page.locator('#signet-funding-'+n);await field('list').click();await field('trades').selectOption(source.trade);await field('read').click();await expect(field('overview')).toContainText('Signing outcome unknown');await expect(field('overview')).toContainText('Verify and save original financing signature');await expect(field('record')).toContainText('purity-signet-wallet-funding-signing-intent-view-v1');for(const name of ['restore-inputs','prepare','preflight','broadcast','notice-sign'])await expect(field(name)).toBeDisabled();expect(await page.evaluate(()=>window.fundingHarness.wallet.listSignedFunding())).toEqual([]);expect(await page.evaluate(()=>window.fundingHarness.signs)).toBe(1);
});
test('shape-consistent funding with a corrupted witness fails Native verification and retains an unknown intent',async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness;try{h.signingMode='signature';const failed=await h.stage().then(()=>false,()=>true);return {failed,status:(await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg)).status,signed:await h.wallet.listSignedFunding(),signs:h.signs};}finally{h.restoreIntentWrites();}});expect(r).toEqual({failed:true,status:'prepared',signed:[],signs:1});
});
test('a full portable budget refuses funding signing before the Native call and retains every original row',async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness;try{const rows=await h.intentAccess.rows(),values=await Promise.all(rows.map(async([k,v])=>[k,await h.intentAccess.decode(k,v)])),slot='future/'+h.wallet.id+'/'+'ab'.repeat(32),extra={format:'fixture-padding-v1',padding:''},all=[...values,[slot,extra]].sort(([a],[b])=>a<b?-1:1);extra.padding='0'.repeat(32*1024*1024-1024-32-new TextEncoder().encode(JSON.stringify(all)).length);await h.intentAccess.write(slot,extra);await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));const before=(await h.intentAccess.rows()).length;let prompts=0;const failed=await h.stage(()=>{prompts++;return true;}).then(()=>false,e=>/portable recovery limit/.test(String(e)));return {failed,prompts,signs:h.signs,before,after:(await h.intentAccess.rows()).length,intent:await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg)};}finally{h.restoreIntentWrites();}});expect(r.failed).toBe(true);expect(r.prompts).toBe(1);expect(r.signs).toBe(0);expect(r.before).toBe(r.after);expect(r.intent).toBeNull();
});
test('a truly earlier committed nonprotocol input write prevents funding intent commit and any signing',async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness,transaction=IDBDatabase.prototype.transaction;let armed=false,touched=false,committed=false;try{IDBDatabase.prototype.transaction=function(stores,mode,...args){if(armed&&mode==='readwrite'){armed=false;touched=true;h.lateCommit=h.intentAccess.markInput().then(()=>{committed=true;});}return transaction.call(this,stores,mode,...args);};const failed=await h.stage(()=>{armed=true;return true;}).then(()=>false,()=>true);await h.lateCommit;return {failed,touched,committed,signs:h.signs,intent:await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg)};}finally{IDBDatabase.prototype.transaction=transaction;h.restoreIntentWrites();}});expect(r).toEqual({failed:true,touched:true,committed:true,signs:0,intent:null});
});
test('expiry of funding approval never releases the persisted unknown intent or permits another signature',async({page})=>{
 await installFundingSigningIntent(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness,realNow=Date.now;try{h.signingMode='throw';await h.stage().catch(()=>{});const original=await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg);Date.now=()=>Number(original.approval_deadline_utc)*1000+1000;let prompts=0;const expired=await h.wallet.getFundingSigningIntent(h.trade,h.watch.ownership.local_leg),blocked=await h.stage(()=>{prompts++;return true;}).then(()=>false,()=>true);return {original,expired,blocked,prompts,signs:h.signs};}finally{Date.now=realNow;h.restoreIntentWrites();}});expect(r.original).toEqual(r.expired);expect(r.blocked).toBe(true);expect(r.prompts).toBe(0);expect(r.signs).toBe(1);
});
test('funding signing refuses a context other than the durable owned watch',async({page})=>{
 await installFundingSigningIntent(page);
 const r=await page.evaluate(async()=>{const h=window.fundingHarness,own=h.contexts[h.party];h.contexts[h.party]=h.contexts[h.party==='maker'?'taker':'maker'];try{await h.prepare();}finally{h.contexts[h.party]=own;}const before=h.signs,result=await h.stage().then(()=>'signed',e=>String(e.message));return {result,signs:h.signs-before};});
 expect(r).toEqual({result:expect.stringMatching(/owned watch/),signs:0});
});
