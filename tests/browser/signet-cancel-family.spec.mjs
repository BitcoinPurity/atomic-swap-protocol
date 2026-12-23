import {test,expect} from '@playwright/test';
import {installCancelFamily} from '../helpers/signet-cancel-family.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {readFileSync} from 'node:fs';
test.setTimeout(60000);
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized','source_authenticated','history_completeness_proved'];
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])test(`Signet cancel family ${side}/${initiator}/${party} watches older successors and cold reads all candidates`,async({page})=>{await installCancelFamily(page,{side,initiator,party});const r=await page.evaluate(async()=>{const h=window.fundingHarness,before=await h.wallet.getSwapFundingCancelCandidates(h.trade);h.familyMode.confirmed=['1'];const record=await h.observeFamily(),id=h.wallet.id;h.wallet.close();const cold=await h.W.open(id,h.unlock,h.w);try{return {record,cold:await cold.getSwapFundingCancelCandidateObservations(h.trade),before,after:await cold.getSwapFundingCancelCandidates(h.trade),signs:h.cancelCalls.sign,paused:(await cold.getSwapTermination(h.trade)).paused};}finally{cold.close();h.restoreWrites();}});expect(r.record).toEqual(r.cold);expect(r.record.members).toHaveLength(3);expect(r.record.members[1].observation.latest.cancel.txid).toBe(r.before[1].cancel_txid);expect(r.record.members[1].confirmed_signature_validated).toBe(true);expect(r.record.members[2].observation.latest.cancel).toBeNull();expect(r.before).toEqual(r.after);expect(r.signs).toBe(3);expect(r.paused).toBe(true);for(const f of flags)expect(r.record[f]).toBe(false);expect(JSON.stringify(r.record)).not.toMatch(/tx_hex|signature_hex/);});
test('Signet cancel family keeps successor reorg history and blocks new fee signing',async({page})=>{await installCancelFamily(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness;h.familyMode.confirmed=['1'];const first=await h.observeFamily();h.familyMode.confirmed=[];h.familyMode.orphan=true;const second=await h.observeFamily();let approved=false;const before=h.cancelCalls.sign,denied=await h.replace(second.catalogue.at(-1).request_digest,{...h.replacementParameters,fee_sat:'11000'},()=>{approved=true;return true;}).then(()=>false,e=>/retained|family/.test(String(e)));return {first,second,denied,approved,before,after:h.cancelCalls.sign};});expect(r.second.members[1].observation.latest.cancel).toBeNull();expect(r.second.members[1].observation.anchors[0].displaced).not.toBeNull();expect(r.denied).toBe(true);expect(r.approved).toBe(false);expect(r.before).toBe(r.after);});
test('Signet cancel family imports retained legacy root anchors without erasing them',async({page})=>{await installCancelFamily(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness;h.familyMode.confirmed=['0'];const legacy=await h.wallet.reconcileSwapFundingCancel(h.trade,h.familyReader);h.familyMode.confirmed=[];h.familyMode.orphan=true;const record=await h.observeFamily();return {legacy,record};});expect(r.record.members[0].observation.anchors[0].block_hash).toBe(r.legacy.anchors[0].block_hash);expect(r.record.members[0].observation.anchors[0].displaced).not.toBeNull();});
for(const confirmed of [['0','1'],['funding','2']])test('Signet cancel family rejects contradictory branch '+confirmed.join('+')+' atomically',async({page})=>{await installCancelFamily(page);const r=await page.evaluate(async confirmed=>{const h=window.fundingHarness,before=await h.observeFamily();h.familyMode.confirmed=confirmed;const denied=await h.observeFamily().then(()=>false,()=>true);return {denied,before,after:await h.wallet.getSwapFundingCancelCandidateObservations(h.trade)};},confirmed);expect(r.denied).toBe(true);expect(r.after).toEqual(r.before);});
test('Signet prepared cancel family validates observed signatures without completing the intent',async({page})=>{await installCancelFamily(page,{prepared:true});const r=await page.evaluate(async()=>{const h=window.fundingHarness;h.familyMode.confirmed=['2'];const record=await h.observeFamily();return {record,rows:await h.wallet.getSwapFundingCancelCandidates(h.trade),signs:h.cancelCalls.sign};});expect(r.rows[2].status).toBe('prepared');expect(r.rows[2].cancel_wtxid).toBeNull();expect(r.record.members[2].observation.cancel_wtxid).toBeNull();expect(r.record.members[2].observation.latest.cancel.wtxid).toMatch(/^[0-9a-f]{64}$/);expect(r.record.members[2].confirmed_signature_validated).toBe(true);expect(r.signs).toBe(3);});
test('Signet prepared cancel family retains unverified mempool hints after disappearance',async({page})=>{await installCancelFamily(page,{prepared:true});const r=await page.evaluate(async()=>{const h=window.fundingHarness;h.familyMode.pool={'2':['match','unavailable']};const first=await h.observeFamily();h.familyMode.pool={};const last=await h.observeFamily();return {first,last};});expect(r.first.members[2].observation.latest.mempool.slice(0,2).map(v=>v.status)).toEqual(['unverified','unavailable']);expect(r.last.members[2].first_unverified).toEqual(r.first.members[2].first_unverified);expect(r.last.members[2].first_unverified).not.toBeNull();expect(r.last.members[2].observation.first_mempool_mismatch).toBeNull();});
test('Signet cancel family retains known witness conflicts across later missing observations',async({page})=>{await installCancelFamily(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness;h.familyMode.confirmed=['1'];h.familyMode.witness='1';h.familyMode.pool={'2':'mismatch'};const first=await h.observeFamily();h.familyMode.confirmed=[];h.familyMode.pool={};return {first,last:await h.observeFamily()};});expect(r.first.members[1].confirmed_signature_validated).toBe(false);expect(r.last.members[1].observation.anchors).toHaveLength(1);expect(r.last.members[2].observation.first_mempool_mismatch).toEqual(r.first.members[2].observation.first_mempool_mismatch);});
for(const failure of ['badRaw','badHint','stale'])test('Signet cancel family rejects '+failure+' without partial member writes',async({page})=>{await installCancelFamily(page);const r=await page.evaluate(async failure=>{const h=window.fundingHarness,before=await h.observeFamily();h.familyMode.confirmed=['2'];h.familyMode[failure]=true;const denied=await h.observeFamily().then(()=>false,()=>true);return {before,denied,after:await h.wallet.getSwapFundingCancelCandidateObservations(h.trade)};},failure);expect(r.denied).toBe(true);expect(r.after).toEqual(r.before);});
test('Signet cancel family append keeps existing members and adds the new candidate on one snapshot',async({page})=>{await installCancelFamily(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness,before=await h.observeFamily(),latest=before.catalogue.at(-1),next=await h.replace(latest.request_digest,{...h.replacementParameters,fee_sat:'11000'});const after=await h.observeFamily();return {before,after,next};});expect(r.after.members).toHaveLength(4);expect(r.after.catalogue.slice(0,3)).toEqual(r.before.catalogue);expect(r.after.catalogue[3]).toEqual(r.next);expect(r.after.revision).toBe('2');});
for(const lateFunding of [false,true])
test(lateFunding?'Signet cancel family retains late original funding after the cancellation reorg':
  'Signet cancel family persists isolated recovery against its imported family baseline',async({page,browser},testInfo)=>{
  await installCancelFamily(page);
  const source=await page.evaluate(async()=>{
    const h=window.fundingHarness;
    h.familyMode.confirmed=['1'];
    const record=await h.observeFamily();
    return {record,backup:await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(44)),trade:h.trade,fixture:h.familyFixture};
  });
  const first=await browser.newContext();
  try{
    const p=await first.newPage();
    await p.route('**/tests/helpers/signet-cancel-family-model.mjs',route=>route.fulfill({contentType:'text/javascript',body:readFileSync(new URL('../helpers/signet-cancel-family-model.mjs',import.meta.url),'utf8')}));
    await loadTradingPage(p);
    const recovered=await p.evaluate(async ({source,lateFunding})=>{
      const [{BrowserSignetWallet:Wallet},wasm,{makeCancelFamilyReader}]=await Promise.all([
        import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/tests/helpers/signet-cancel-family-model.mjs'),
      ]);
      await wasm.default();
      const key=new Uint8Array(32).fill(44),unlock=new Uint8Array(32).fill(45),successorKey=new Uint8Array(32).fill(46);
      const wallet=await Wallet.restoreRecoveryBackup(source.backup,key,unlock,wasm);
      try{
        const before=await wallet.getSwapFundingCancelCandidateObservations(source.trade);
        const reader=makeCancelFamilyReader(source.fixture,{orphan:true,confirmed:lateFunding?['funding']:[]});
        const review=await wallet.reviewRecoveredFundingCancelCandidates(source.trade,reader);
        const denied=await wallet.reconcileSwapFundingCancelCandidates(source.trade,reader).then(()=>false,()=>true);
        return {before,review,saved:await wallet.getSwapFundingCancelCandidateObservations(source.trade),denied,readonly:wallet.recoveryOnly,
          catalogue:await wallet.getSwapFundingCancelCandidates(source.trade),
          submissions:await wallet.getSwapFundingCancelCandidateSubmissions(source.trade),
          successor:await wallet.exportRecoveryBackup(successorKey)};
      }finally{wallet.close();key.fill(0);unlock.fill(0);successorKey.fill(0);}
    },{source,lateFunding});
    expect(recovered.before).toEqual(source.record);
    expect(recovered.review.recovery_only).toBe(true);
    expect(recovered.review.baseline_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(recovered.review.members[1].observation.anchors[0].displaced).not.toBeNull();
    expect(recovered.review).toEqual(recovered.saved);
    expect(recovered.denied&&recovered.readonly).toBe(true);
    expect(recovered.successor.id).toBe(source.backup.id);
    const second=await browser.newContext();
    try{
      const fresh=await second.newPage();
      await loadTradingPage(fresh);
      const panel=fresh.locator('#signet-wallet-panel > summary');
      await panel.press('Enter');
      const select=fresh.getByLabel('Local Signet Wallet',{exact:true});
      const unlock=fresh.getByLabel('Signet Unlock Key',{exact:true});
      const walletStatus=fresh.getByRole('status',{name:'Signet Wallet Status',exact:true});
      await expect(select.locator('option')).toHaveCount(1);
      await fresh.getByLabel('Signet trade recovery bundle',{exact:true}).setInputFiles({
        name:'signet-recovery-successor.json',mimeType:'application/json',
        buffer:Buffer.from(JSON.stringify(recovered.successor)),
      });
      await unlock.fill('2f'.repeat(32));
      await fresh.getByLabel('Signet Backup Key',{exact:true}).fill('2e'.repeat(32));
      await fresh.getByLabel('I have stored these Signet keys separately',{exact:true}).check();
      await fresh.getByRole('button',{name:'Restore Signet transaction log',exact:true}).press('Enter');
      await expect(walletStatus).toContainText('Signet transaction log restored. This recovery copy can read records and check on-chain status. ');
      await expect(walletStatus).toBeFocused();
      await fresh.reload();
      await panel.press('Enter');
      const restored=await fresh.evaluate(async({walletId,trade,endpoint})=>{
        const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
        await wasm.default();
        if((await Wallet.list()).join()!==walletId)throw Error('cancel family successor target has unexpected wallet identities');
        const unlock=new Uint8Array(32).fill(47);
        const wallet=await Wallet.open(walletId,unlock,wasm);
        try{
          const observation=await wallet.getSwapFundingCancelCandidateObservations(trade);
          const catalogue=await wallet.getSwapFundingCancelCandidates(trade);
          const submissions=await wallet.getSwapFundingCancelCandidateSubmissions(trade);
          const digest=catalogue.at(-1).request_digest;
          let approvals=0,readerCalls=0;
          const reader=new Proxy({}, {get(){readerCalls++;throw Error('cold recovery reader invoked');}});
          const readers={bitcoin:reader,purity:reader},approve=()=>{approvals++;return true;};
          const rejected=await Promise.all([
            ()=>wallet.reconcileSwapFundingCancelCandidates(trade,reader),
            ()=>wallet.preflightFundingCancelCandidate(trade,readers,endpoint,digest,[],'6',approve),
            ()=>wallet.broadcastFundingCancelCandidate(trade,readers,endpoint,digest,[],'01'.repeat(32),approve),
          ].map(async action=>{try{await action();return false;}catch(error){return /read-only recovery/.test(String(error));}}));
          return {observation,catalogue,submissions,readonly:wallet.recoveryOnly,rejected,approvals,readerCalls,
            unchanged:JSON.stringify(observation)===JSON.stringify(await wallet.getSwapFundingCancelCandidateObservations(trade))};
        }finally{wallet.close();unlock.fill(0);}
      },{walletId:recovered.successor.id,trade:source.trade,endpoint:'https://one.example/query'});
      expect(restored.observation).toEqual(recovered.review);
      for(const member of restored.observation.members){
        if(lateFunding)expect(member.observation.latest.funding).toMatchObject({
          txid:source.fixture.original.template.txid,wtxid:source.fixture.original.wtxid,
        });
        else expect(member.observation.latest.funding).toBeNull();
        expect(member.observation.latest.cancel).toBeNull();
      }
      expect(restored.catalogue).toEqual(recovered.catalogue);
      expect(restored.submissions).toEqual(recovered.submissions);
      expect(restored).toMatchObject({readonly:true,rejected:[true,true,true],approvals:0,readerCalls:0,unchanged:true});
      for(const flag of flags)expect(restored.observation[flag]).toBe(false);
      await select.selectOption(recovered.successor.id);
      await unlock.fill('2f'.repeat(32));
      await fresh.getByRole('button',{name:'Unlock Signet Wallet',exact:true}).press('Enter');
      await expect(walletStatus).toContainText('This recovery copy can read records and check on-chain status');
      await fresh.getByRole('button',{name:'Read Signet Unexchange List',exact:true}).click();
      await fresh.locator('#signet-cancel-trades').selectOption(source.trade);
      await fresh.getByRole('button',{name:'Read Signet Cancel History',exact:true}).click();
      const summary=fresh.locator('#signet-cancel-observation-summary');
      await expect(summary).toContainText('The cancellation of prior confirmations of the transaction has lapsed as a result of chain reorganization');
      const status=fresh.getByRole('status',{name:'Signet Cancel Operation',exact:true});
      await expect(status).toHaveAttribute('aria-live','polite');
      await expect(status).toContainText('The cancellation of prior confirmations of the transaction has lapsed as a result of chain reorganization');
      if(lateFunding){
        const fundingHistory='Last observation recorded the original funding confirmation.';
        await expect(summary).toContainText(fundingHistory);
        await expect(status).toContainText(fundingHistory);
        await expect(status).toContainText('does not prove that the current chain terminal or funds are available');
      }else{
        await expect(summary).not.toContainText('Last observation recorded the original funding confirmation.');
      }
      await expect(summary).toContainText('Former HTLC secret/refundback watch continues.');
      for(const name of ['sign','replace','preflight','broadcast'])
        await expect(fresh.locator('#signet-cancel-'+name)).toBeDisabled();
      await expect(fresh.locator('#signet-cancel-observe')).toBeEnabled();
      await testInfo.attach('signet-cancel-recovery-successor',{
        body:JSON.stringify({retainedCandidates:restored.catalogue.length,isolated:restored.readonly,
          anchoredDisplacement:restored.observation.members[1].observation.anchors[0].displaced!==null,
          rejected:restored.rejected,approvals:restored.approvals,readerCalls:restored.readerCalls,unchanged:restored.unchanged}),
        contentType:'application/json',
      });
    }finally{await second.close();}
  }finally{await first.close();}
});
test('Signet cancel family preserves history after a directory source changes at recheck',async({page})=>{await installCancelFamily(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness,before=await h.observeFamily();const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});let slot,saved;const write=change=>new Promise((resolve,reject)=>{const t=db.transaction('funding','readwrite',{durability:'strict'}),s=t.objectStore('funding');if(change){const q=s.openCursor();q.onsuccess=()=>{const c=q.result;if(!c)return;if(c.key.startsWith('cancel-replacement/'+h.wallet.id+'/')){slot=c.key;saved=c.value;c.update({...saved,iv:(saved.iv[0]==='0'?'1':'0')+saved.iv.slice(1)});}else c.continue();};}else s.put(saved,slot);t.oncomplete=resolve;t.onabort=()=>reject(t.error);});try{h.familyMode.confirmed=['2'];h.familyMode.onRecheck=()=>write(true);const denied=await h.observeFamily().then(()=>false,()=>true);await write(false);return {before,denied,after:await h.wallet.getSwapFundingCancelCandidateObservations(h.trade)};}finally{db.close();}});expect(r.denied).toBe(true);expect(r.after).toEqual(r.before);});
test('Signet cancel family persistence failure never writes a partial member set',async({page})=>{await installCancelFamily(page);const r=await page.evaluate(async()=>{const h=window.fundingHarness,before=await h.observeFamily(),put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){if(typeof key==='string'&&key.startsWith('cancel-family-observation/')){this.transaction.abort();throw Error('modeled family persistence failure');}return put.apply(this,arguments);};try{h.familyMode.confirmed=['1'];const denied=await h.observeFamily().then(()=>false,()=>true);return {before,denied,after:await h.wallet.getSwapFundingCancelCandidateObservations(h.trade)};}finally{IDBObjectStore.prototype.put=put;}});expect(r.denied).toBe(true);expect(r.after).toEqual(r.before);});
for(const recovery of [false,true])test('Signet cancel family keeps '+(recovery?'isolated recovery':'active')+' observation past the portable limit',async({page})=>{await installCancelFamily(page);const r=await page.evaluate(async recovery=>{const h=window.fundingHarness,before=await h.observeFamily();let wallet=h.wallet;if(recovery){const backup=await wallet.exportRecoveryBackup(new Uint8Array(32).fill(44)),id=wallet.id;wallet.close();const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});try{await new Promise((resolve,reject)=>{const t=db.transaction(['vaults','funding'],'readwrite');t.objectStore('vaults').delete(id);const q=t.objectStore('funding').openCursor();q.onsuccess=()=>{const c=q.result;if(c){if(c.key.split('/')[1]===id)c.delete();c.continue();}};t.oncomplete=resolve;t.onabort=()=>reject(t.error);});}finally{db.close();}wallet=await h.W.restoreRecoveryBackup(backup,new Uint8Array(32).fill(44),h.unlock,h.w);}const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});try{await new Promise((resolve,reject)=>{const t=db.transaction('funding','readwrite',{durability:'strict'});t.objectStore('funding').add({iv:'00'.repeat(12),ciphertext:new Uint8Array(32*1024*1024).buffer},'family-capacity-fixture/'+wallet.id+'/'+'de'.repeat(32));t.oncomplete=resolve;t.onabort=()=>reject(t.error);});}finally{db.close();}const written=await (recovery?wallet.reviewRecoveredFundingCancelCandidates(h.trade,h.familyReader):wallet.reconcileSwapFundingCancelCandidates(h.trade,h.familyReader)).then(()=>true,e=>String(e));return {before,written,after:await wallet.getSwapFundingCancelCandidateObservations(h.trade),capacity:await wallet.getRecoveryCapacity()};},recovery);expect(r.written).toBe(true);expect(r.after.recovery_only).toBe(recovery);expect(r.after.members.length).toBe(r.before.members.length);expect(r.capacity.exportable).toBe(false);});
