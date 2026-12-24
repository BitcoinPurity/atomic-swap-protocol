import {test,expect} from '@playwright/test';
import {createCipheriv,createDecipheriv,createHash,hkdfSync} from 'node:crypto';
import {installEvidenceWatch,seedWatchHistoryFunding} from '../helpers/signet-watch-evidence.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {archivedSignetScript,checkpointHeaderWindow,evidenceNow} from '../helpers/signet-evidence-fixture.mjs';
import {createRequire} from 'node:module';
import {canonicalJson} from '../../web/dist/canonical.js';

test('Signet watch evidence persists deduplicated native proofs through cold open and isolated full recovery',async({page,browser})=>{
 await installEvidenceWatch(page);await page.evaluate(async()=>{
  const h=window.evidenceHarness,initial=await h.wallet.getSwapWatchEvidence(h.trade);await h.wallet.observeSwapWatch(h.trade,h.readers);
  const first=await h.wallet.getSwapWatchEvidence(h.trade),rows=await h.journal(),blobs=rows.filter(([s])=>s.startsWith('watch-evidence/'));
  window.evidenceFirst={initial,first,blobs};
 });await page.clock.setFixedTime(new Date((Number(evidenceNow)+1)*1000));const result=await page.evaluate(async()=>{
  const h=window.evidenceHarness,{initial,first,blobs}=window.evidenceFirst;
  await h.wallet.observeSwapWatch(h.trade,h.readers);const repeated=await h.wallet.getSwapWatchEvidence(h.trade),after=await h.journal();
  const sameBlobs=blobs.every(([s,r])=>{const current=after.find(([key])=>key===s)?.[1];return current?.iv===r.iv&&new Uint8Array(current.ciphertext).every((v,i)=>v===new Uint8Array(r.ciphertext)[i]);});
  const packet=await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),id=h.wallet.id;h.wallet.close();for(const r of Object.values(h.readers))r.close();
  const cold=await h.Wallet.open(id,h.unlock,h.w);let reopened;try{reopened=await cold.getSwapWatchEvidence(h.trade);}finally{cold.close();}
  const queryPrivacy=Object.values(h.states).every(s=>s.queries.every(q=>Object.keys(q).every(k=>!['script','script_pubkey','outpoint','txid'].includes(k))));
  const boundedHeaders=Object.values(h.states).every(s=>s.endpoints[0]==='/electrum/signet/window'&&s.endpoints.every((url,i)=>url!=='/electrum/signet/headers'||s.queries[i].tip_only===true));
  return {initial,first,repeated,reopened,packet,sameBlobs,blobCount:blobs.length,queryPrivacy,boundedHeaders,noRaw:!JSON.stringify(reopened).includes('block_hex')&&!JSON.stringify(reopened).includes('proof_batches')};
 });
 for(const side of ['first','second']){expect(result.initial[side].initial_evidence_missing).toBe(false);expect(result.first[side].records.map(r=>r.phase)).toEqual(['installed','observed']);expect(result.repeated[side].records).toEqual(result.first[side].records);expect(result.reopened[side].current_state_matches).toBe(true);expect(result.reopened[side].captures).toHaveLength(1);expect(result.reopened[side].history_completeness_proved).toBe(false);expect(result.reopened[side].source_authenticated).toBe(false);}
 expect(result.sameBlobs&&result.queryPrivacy&&result.noRaw).toBe(true);expect(result.blobCount).toBe(2);
 expect(result.boundedHeaders).toBe(true);
 const context=await browser.newContext();try{const target=await context.newPage();await loadTradingPage(target);await target.clock.setFixedTime(new Date((Number(evidenceNow)+1)*1000));const restored=await target.evaluate(async({packet,trade})=>{const [{BrowserSignetWallet:Wallet},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();if((await Wallet.list()).length)throw Error('recovery context was not empty');const wallet=await Wallet.restoreRecoveryBackup(packet,new Uint8Array(32).fill(53),new Uint8Array(32).fill(63),w);try{const view=await wallet.getSwapWatchEvidence(trade),blocked=await wallet.observeSwapWatch(trade,{}).then(()=>false,e=>/read-only recovery/.test(String(e)));return {view,blocked};}finally{wallet.close();}},{packet:result.packet,trade:result.first.first.trade_id});expect(restored.view).toEqual(result.reopened);expect(restored.blocked).toBe(true);}finally{await context.close();}
});

test('Signet watch evidence retains a verified old path when the final source tip check fails',async({page})=>{
 await installEvidenceWatch(page,{initialPurity:327022});const result=await page.evaluate(async()=>{const h=window.evidenceHarness;h.states.purity.height=327023;h.states.purity.onBlock=()=>{h.states.purity.stale=true;};const cycle=await h.wallet.observeSwapWatch(h.trade,h.readers),view=await h.wallet.getSwapWatchEvidence(h.trade),side=h.watch.ownership.first.chain==='purity'?'first':'second';h.wallet.close();for(const r of Object.values(h.readers))r.close();return {leg:cycle[side],view:view[side]};});
 expect(result.leg.outcome).toBe('read_failed');expect(result.leg.latest).toBe(null);expect(result.view.records.map(r=>r.phase)).toEqual(['installed','captured','fault']);expect(result.view.captures.map(c=>c.inspection.header.tip.height)).toEqual(['327022','327023']);expect(result.view.current_state_matches).toBe(true);expect(result.view.inventory_release_authorized).toBe(false);
});

test('unfunded Signet demo resumes only after both fresh observations and the original READY pair', async ({page}) => {
  await installEvidenceWatch(page);
  const result = await page.evaluate(async () => {
    const h = window.evidenceHarness;
    await h.wallet.stageSwapReady(h.trade, h.readers, '300');
    const outer = h.w.seal_event(JSON.stringify(h.participant_ready), JSON.stringify(h.context.order),
      '00'.repeat(31) + '02', JSON.stringify({nonce: '81'.repeat(32), entropy: '82'.repeat(32), aux: '83'.repeat(32)}),
      String(Math.floor(Date.now() / 1000)));
    for (const state of Object.values(h.states)) state.onBlock = () => { throw Error('temporary Electrum read failure'); };
    const failed = await h.wallet.observeSwapWatch(h.trade, h.readers);
    for (const state of Object.values(h.states)) state.onBlock = null;
    for (const reader of Object.values(h.readers)) Object.defineProperty(reader, 'demoTrustElectrum', {value: true, configurable: true});
    const missingPeer = await h.wallet.observeSwapWatch(h.trade, h.readers);
    await h.wallet.recordSwapPeerReady(h.trade, outer);
    const ready = await h.wallet.getSwapReady(h.trade), peer = await h.wallet.getSwapPeerReady(h.trade);
    for (const reader of Object.values(h.readers)) Object.defineProperty(reader, 'demoTrustElectrum', {value: false, configurable: true});
    const strict = await h.wallet.observeSwapWatch(h.trade, h.readers);
    for (const reader of Object.values(h.readers)) Object.defineProperty(reader, 'demoTrustElectrum', {value: true});
    const recovered = await h.wallet.observeSwapWatch(h.trade, h.readers);
    const evidence = await h.wallet.getSwapWatchEvidence(h.trade), journal = await h.journal();
    return {
      failed: [failed.first.outcome, failed.second.outcome],
      missingPeer: [missingPeer.first.pause?.reason, missingPeer.second.pause?.reason],
      strict: [strict.first.pause?.reason, strict.second.pause?.reason],
      recovered: [recovered.first.pause, recovered.second.pause],
      outcomes: [recovered.first.outcome, recovered.second.outcome],
      retained: Object.values(evidence).every(view => view.records.some(record => record.phase === 'fault' && record.fault === 'read_failed') && view.records.at(-1).phase === 'resumed'),
      readyUnchanged: ready.event_id === (await h.wallet.getSwapReady(h.trade)).event_id && peer.inner_event_id === (await h.wallet.getSwapPeerReady(h.trade)).inner_event_id,
      fundingCreated: journal.some(([slot]) => /^(record|signed|funding-broadcast)\//.test(slot)),
    };
  });
  expect(result).toEqual({failed: ['read_failed','read_failed'], missingPeer: ['read_failed','read_failed'], strict: ['read_failed','read_failed'], recovered: [null,null],
    outcomes: ['observed','observed'], retained: true, readyUnchanged: true, fundingCreated: false});
});

test('a Signet watch round replays each identical evidence body once in the wallet',async({page})=>{
 await installEvidenceWatch(page);
 const round=await page.evaluate(async()=>{
   const h=window.evidenceHarness,before=h.reads.inspections;
   const cycle=await h.wallet.observeSwapWatch(h.trade,h.readers);
   return {scans:h.reads.inspections-before,outcomes:[cycle.first.outcome,cycle.second.outcome]};
 });
 expect(round).toEqual({scans:4,outcomes:['observed','observed']});
});

test('a Signet watch installation reuses the wallet verification of the same evidence bytes', async ({page}) => {
  const {installationScans} = await installEvidenceWatch(page);
  expect(installationScans).toBe(4);
});

test('an older Signet watch stays indexed across observation, recheck and cold open', async ({page}) => {
  await installEvidenceWatch(page, {initialPurity:327023, longPurity:true});
  const result = await page.evaluate(async () => {
    const h=window.evidenceHarness, state=h.states.purity, side=h.watch.ownership.first.chain==='purity'?'first':'second';
    state.height=327024;
    await h.wallet.observeSwapWatch(h.trade,h.readers);
    state.height=327021+h.fixtures.purity.rows.length;
    const cycle=await h.wallet.observeSwapWatch(h.trade,h.readers);
    const observed=await h.wallet.getSwapWatchEvidence(h.trade);
    const repeat=await h.wallet.observeSwapWatch(h.trade,h.readers);
    const latest=await h.wallet.getSwapWatchEvidence(h.trade);
    const requested=state.queries.filter((_,i)=>state.endpoints[i]==='/electrum/signet/positions');
    const indexed=state.endpoints.every((url,i)=>url!=='/electrum/signet/headers'||state.queries[i].tip_only===true);
    const id=h.wallet.id;h.wallet.close();
    const session=await h.Wallet.open(id,h.unlock,h.w);
    let reopened;
    try {reopened=await session.getSwapWatchEvidence(h.trade);} finally {session.close();}
    return {cycle:cycle[side],repeat:repeat[side],indexed,requested,unchanged:JSON.stringify(observed)===JSON.stringify(latest),
      latest:latest[side],reopened:reopened[side]};
  });
  expect(result.cycle).toMatchObject({outcome:'observed',pause:null});
  expect(result.repeat).toMatchObject({outcome:'observed',pause:null});
  expect(result.indexed).toBe(true);
  expect(result.requested).toHaveLength(1);
  expect(result.requested[0].heights).toEqual([327023,327024]);
  expect(result.unchanged).toBe(true);
  expect(result.reopened).toEqual(result.latest);
});

test('hundreds of small payments to a contract script do not stop its Signet watch', async ({page}) => {
  await installEvidenceWatch(page, {initialPurity: 327022});
  const result = await page.evaluate(async () => {
    const h = window.evidenceHarness, state = h.states.purity;
    const leg = h.watch.ownership.first.chain === 'purity' ? 'first' : 'second', script = h.watch.ownership[leg].script_pubkey;
    const digest = async data => new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    state.height = 327023;
    state.transactions = await Promise.all(Array.from({length: 300}, async (_, index) => {
      const tx_hex = '0200000001' + index.toString(16).padStart(64, '0') + '0000000000ffffffff01' + '4a01000000000000' +
        (script.length / 2).toString(16).padStart(2, '0') + script + '00000000';
      const id = await digest(await digest(Uint8Array.from(tx_hex.match(/../g), byte => parseInt(byte, 16))));
      return {txid: Array.from(id.reverse(), byte => byte.toString(16).padStart(2, '0')).join(''), tx_hex, height: 327023, block_hash: h.fixtures.purity.hashes[1]};
    }));
    const cycle = await h.wallet.observeSwapWatch(h.trade, h.readers), evidence = await h.wallet.getSwapWatchEvidence(h.trade);
    const id = h.wallet.id; h.wallet.close();
    const session = await h.Wallet.open(id, h.unlock, h.w);
    let reopened;
    try {reopened = await session.getSwapWatchEvidence(h.trade);} finally {session.close();}
    return {outcome: cycle[leg].outcome, pause: cycle[leg].pause, outputs: cycle[leg].latest?.matches.length, unchanged: JSON.stringify(evidence) === JSON.stringify(reopened)};
  });
  expect(result).toEqual({outcome: 'observed', pause: null, outputs: 300, unchanged: true});
});

test('large indexed Signet transaction evidence deduplicates encrypted chunks and restores exactly', async ({page, browser}) => {
  const {trade} = await installEvidenceWatch(page, {initialPurity: 327022});
  const result = await page.evaluate(async () => {
    const h = window.evidenceHarness;
    const chunkRows = async () => (await h.journal()).filter(([slot]) => slot.startsWith('watch-evidence-chunk/'));
    const leg=h.watch.ownership.first.chain==='purity'?'first':'second',script=h.watch.ownership[leg].script_pubkey;
    const value='0100000000000000',scriptSize=(script.length/2).toString(16).padStart(2,'0');
    const extraOutput='0000000000000000fd10276a'+'00'.repeat(9999);
    const tx_hex='0200000001'+'51'.repeat(32)+'0000000000ffffffff0f'+value+scriptSize+script+extraOutput.repeat(14)+'00000000';
    const raw=Uint8Array.from(tx_hex.match(/../g),byte=>parseInt(byte,16)),first=await crypto.subtle.digest('SHA-256',raw);
    const txid=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',first)).reverse(),b=>b.toString(16).padStart(2,'0')).join('');
    h.states.purity.height=327023;
    h.states.purity.transactions=[{txid,tx_hex,height:327023,block_hash:h.fixtures.purity.hashes[1]}];
    const cycle=await h.wallet.observeSwapWatch(h.trade,h.readers);
    if(cycle[leg].outcome!=='observed')throw Error('large indexed fixture was not observed: '+cycle[leg].outcome);
    const evidence = await h.wallet.getSwapWatchEvidence(h.trade);
    const chunks = await chunkRows();
    await h.wallet.observeSwapWatch(h.trade, h.readers);
    const repeated = await chunkRows();
    const packet = await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
    const walletId = h.wallet.id;
    h.wallet.close();
    const cold = await h.Wallet.open(walletId, h.unlock, h.w);
    const reopened = await cold.getSwapWatchEvidence(h.trade);
    cold.close();
    if (!chunks.length) return {chunks: 0};
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('purity-signet-wallet-v1', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction('funding', 'readwrite');
        transaction.objectStore('funding').delete(chunks[0][0]);
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
    const broken = await h.Wallet.open(walletId, h.unlock, h.w);
    const rejectedMissingChunk = await broken.getSwapWatchEvidence(h.trade).then(() => false, () => true);
    broken.close();
    const reused = chunks.length === repeated.length && chunks.every(([slot, row], index) =>
      repeated[index][0] === slot && repeated[index][1].iv === row.iv);
    return {chunks: chunks.length, reused, evidence, reopened, packet, rejectedMissingChunk};
  });
  expect(result.chunks).toBeGreaterThan(0);
  expect(result).toMatchObject({reused: true, rejectedMissingChunk: true, reopened: result.evidence});

  const clean = await browser.newContext();
  try {
    const target = await clean.newPage();
    await loadTradingPage(target);
    await target.clock.setFixedTime(new Date(Number(evidenceNow) * 1000));
    const restored = await target.evaluate(async ({trade, packet}) => {
      const [{BrowserSignetWallet}, verifier] = await Promise.all([
        import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js'),
      ]);
      await verifier.default();
      const wallet = await BrowserSignetWallet.restoreRecoveryBackup(
        packet, new Uint8Array(32).fill(53), new Uint8Array(32).fill(63), verifier,
      );
      try {
        return {readonly: wallet.recoveryOnly, evidence: await wallet.getSwapWatchEvidence(trade)};
      } finally { wallet.close(); }
    }, {trade, packet: result.packet});
    expect(restored).toEqual({readonly: true, evidence: result.evidence});
  } finally { await clean.close(); }
});

test('Signet watch evidence explicitly preserves legacy gaps and never manufactures complete retained history',async({page})=>{
 await installEvidenceWatch(page,{legacy:true});const result=await page.evaluate(async()=>{const h=window.evidenceHarness;await h.wallet.observeSwapWatch(h.trade,h.readers);const view=await h.wallet.getSwapWatchEvidence(h.trade);h.wallet.close();for(const r of Object.values(h.readers))r.close();return view;});for(const side of ['first','second']){expect(result[side].initial_evidence_missing).toBe(true);expect(result[side].captures).toEqual([]);expect(result[side].records.map(r=>r.phase)).toEqual(['installed','unproved']);expect(result[side].history_completeness_proved).toBe(false);}
});

for(const mode of ['abort-transaction','source-change','capacity'])test(`Signet watch evidence ${mode} ${mode==='capacity'?'still records the observation beyond the portable limit':'rejects partial historical writes and observation advancement'}`,async({page})=>{
 await installEvidenceWatch(page,{initialPurity:327022});const result=await page.evaluate(async mode=>{
  const h=window.evidenceHarness,before=await h.wallet.getSwapWatchEvidence(h.trade),rows=await h.journal(),watchRow=rows.find(([s])=>s.startsWith('watch/')),side=h.watch.ownership.first.chain==='purity'?'first':'second';h.states.purity.height=327023;
  const write=async(action)=>{const db=await new Promise(resolve=>{const r=indexedDB.open('purity-signet-wallet-v1',2);r.onsuccess=()=>resolve(r.result);});try{await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'});action(tx.objectStore('funding'));tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}};
  const originalPut=IDBObjectStore.prototype.put,capacity='capacity/'+h.wallet.id+'/'+'cc'.repeat(32);let injected=false;
  if(mode==='abort-transaction')IDBObjectStore.prototype.put=function(value,key){if(String(key).startsWith('watch-evidence-head/')&&String(key).endsWith('/'+side)){injected=true;throw Error('test strict transaction failure');}return originalPut.call(this,value,key);};
  if(mode==='source-change')h.states.purity.onBlock=async()=>{if(injected)return;injected=true;const r=watchRow[1],changed=r.ciphertext.slice(0);new Uint8Array(changed)[0]^=1;await write(s=>s.put({...r,ciphertext:changed},watchRow[0]));};
  if(mode==='capacity'){await write(s=>s.put({iv:'00'.repeat(12),ciphertext:new ArrayBuffer(32*1024*1024)},capacity));injected=!(await h.wallet.getRecoveryCapacity()).exportable;}
  let failed=false;try{await h.wallet.observeSwapWatch(h.trade,h.readers);}catch{failed=true;}finally{IDBObjectStore.prototype.put=originalPut;if(mode==='source-change')await write(s=>s.put(watchRow[1],watchRow[0]));if(mode==='capacity')await write(s=>s.delete(capacity));}
  const after=await h.wallet.getSwapWatchEvidence(h.trade),stored=await h.wallet.getSwapWatchObservations(h.trade),blobCount=(await h.journal()).filter(([s])=>s.startsWith('watch-evidence/')).length;h.wallet.close();for(const r of Object.values(h.readers))r.close();return {failed,injected,unchanged:JSON.stringify(before[side])===JSON.stringify(after[side]),stored:stored[side],blobCount};
 },mode);
 if(mode==='capacity')expect(result).toMatchObject({failed:false,injected:true,unchanged:false,stored:{outcome:'observed',pause:null,latest:{tip_height:'327023'}},blobCount:3});
 else expect(result).toEqual({failed:true,injected:true,unchanged:true,stored:null,blobCount:2});
});


test('Signet watch evidence cold reads reject missing heads missing blobs and damaged ciphertext',async({browser})=>{
 for(const mode of ['missing-head','missing-blob','damaged-blob']){const context=await browser.newContext();try{const page=await context.newPage();await installEvidenceWatch(page);const result=await page.evaluate(async mode=>{
  const h=window.evidenceHarness,rows=await h.journal(),row=rows.find(([slot])=>slot.startsWith(mode==='missing-head'?'watch-evidence-head/':'watch-evidence/')),id=h.wallet.id;h.wallet.close();for(const r of Object.values(h.readers))r.close();
  const db=await new Promise(resolve=>{const r=indexedDB.open('purity-signet-wallet-v1',2);r.onsuccess=()=>resolve(r.result);});try{await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite'),s=tx.objectStore('funding');if(mode==='damaged-blob'){const data=row[1].ciphertext.slice(0);new Uint8Array(data)[0]^=1;s.put({...row[1],ciphertext:data},row[0]);}else s.delete(row[0]);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}
  const cold=await h.Wallet.open(id,h.unlock,h.w);try{return await cold.getSwapWatchEvidence(h.trade).then(()=>false,()=>true);}finally{cold.close();}
 },mode);expect(result).toBe(true);}finally{await context.close();}}
});

test('Signet watch evidence observations do not invalidate an unrelated approved maker order',async({page})=>{
 await installEvidenceWatch(page);const result=await page.evaluate(async()=>{const h=window.evidenceHarness;try{const order=await h.wallet.stageMakerOrder('ab'.repeat(32),'Initiator',{side:'SELL',price:{N:'1',D:'1'},amount:'100000000',min_fill:'100000000',expires_at:String(Math.floor(Date.now()/1000)+600)},async()=>{await h.wallet.observeSwapWatch(h.trade,h.readers);return true;});return {status:order.status,events:(await h.wallet.getSwapWatchEvidence(h.trade)).first.records.map(r=>r.phase)};}finally{h.wallet.close();for(const r of Object.values(h.readers))r.close();}});expect(result).toEqual({status:'signed',events:['installed','observed']});
});


test('Signet watch evidence reads a genuine pre-evidence recovery shape without inventing a stored source',async({page,browser})=>{
 await installEvidenceWatch(page,{legacy:true});const original=await page.evaluate(async()=>{const h=window.evidenceHarness;try{return {packet:await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),trade:h.trade};}finally{h.wallet.close();for(const r of Object.values(h.readers))r.close();}}),packet={...original.packet};
 const domain='Purity/SignetWallet/v1',key=Buffer.from(hkdfSync('sha256',Buffer.alloc(32,53),Buffer.from(packet.id,'hex'),domain+'/'+packet.format,32)),aad=Buffer.from(JSON.stringify([domain,packet.format,packet.id,packet.bitcoin_anchor,packet.purity_anchor])),ciphertext=Buffer.from(packet.ciphertext,'hex'),decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(packet.iv,'hex'));decipher.setAAD(aad);decipher.setAuthTag(ciphertext.subarray(-16));const plaintext=Buffer.concat([decipher.update(ciphertext.subarray(0,-16)),decipher.final()]),rows=JSON.parse(plaintext.subarray(32));const legacy=rows.filter(([slot])=>!slot.startsWith('watch-evidence'));for(const [slot,value]of legacy)if(slot.startsWith('watch/'))delete value.evidence_version;
 const data=Buffer.concat([plaintext.subarray(0,32),Buffer.from(JSON.stringify(legacy))]);packet.iv='fa'.repeat(12);const cipher=createCipheriv('aes-256-gcm',key,Buffer.from(packet.iv,'hex'));cipher.setAAD(aad);packet.ciphertext=Buffer.concat([cipher.update(data),cipher.final(),cipher.getAuthTag()]).toString('hex');key.fill(0);plaintext.fill(0);data.fill(0);
 const context=await browser.newContext();try{const target=await context.newPage();await loadTradingPage(target);await target.clock.setFixedTime(new Date(Number(evidenceNow)*1000));const view=await target.evaluate(async({packet,trade})=>{const [{BrowserSignetWallet:Wallet},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();const wallet=await Wallet.restoreRecoveryBackup(packet,new Uint8Array(32).fill(53),new Uint8Array(32).fill(63),w);try{return await wallet.getSwapWatchEvidence(trade);}finally{wallet.close();}},{packet,trade:original.trade});for(const side of ['first','second']){expect(view[side].records).toEqual([]);expect(view[side].captures).toEqual([]);expect(view[side].initial_evidence_missing).toBe(true);expect(view[side].current_state_matches).toBe(false);expect(view[side].source_authenticated).toBe(false);}}finally{await context.close();}
});

test('authenticated backups keep retired Signet archive records without invoking a block verifier',async({page,browser})=>{
 const {trade,watch}=await installEvidenceWatch(page,{initialPurity:327022});
 const funding=await seedWatchHistoryFunding(page),side=funding.leg,chain=funding.chain;
 const {original,fixture}=await page.evaluate(async chain=>{
  const h=window.evidenceHarness;
  return {original:await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),fixture:h.fixtures[chain]};
 },chain);
 const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
 const archive=JSON.parse(archivedSignetScript(native,chain,327022,watch.ownership[side].script_pubkey));
 archive.discovery.matches.push({txid:funding.txid,vout:'0',spend:{txid:'51'.repeat(32),wtxid:'52'.repeat(32),
  block_hash:watch[side].block_hash,height:watch[side].height}});
 const raw=canonicalJson(archive);
 const domain='Purity/SignetWallet/v1',key=Buffer.from(hkdfSync('sha256',Buffer.alloc(32,53),Buffer.from(original.id,'hex'),domain+'/'+original.format,32));
 const aad=Buffer.from(JSON.stringify([domain,original.format,original.id,original.bitcoin_anchor,original.purity_anchor]));
 const sealed=Buffer.from(original.ciphertext,'hex'),decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(original.iv,'hex'));
 decipher.setAAD(aad);decipher.setAuthTag(sealed.subarray(-16));
 const clear=Buffer.concat([decipher.update(sealed.subarray(0,-16)),decipher.final()]);
 const rows=JSON.parse(clear.subarray(32)),head=rows.find(([slot])=>slot.startsWith('watch-evidence-head/')&&slot.endsWith('/'+side))[1];
 const digest=parts=>createHash('sha256').update(canonicalJson(parts)).digest('hex');
 const evidence=JSON.parse(raw);evidence.header.observed_at_utc='0';
 const id=digest(['Purity/SignetWatchEvidence/v1',canonicalJson(evidence)]);
 const {record_id:_old,...body}=head.records[0],slot='watch-evidence/'+original.id+'/'+body.evidence_id;
 head.records[0]={...body,evidence_id:id};
 head.records[0].record_id=digest(['Purity/SignetWatchEvidenceRecord/v1',head.watch_id,side,canonicalJson(head.records[0])]);
 const blob=rows.find(row=>row[0]===slot);
 blob[0]='watch-evidence/'+original.id+'/'+id;blob[1]={format:'purity-signet-watch-evidence-blob-v1',evidence_id:id,evidence_json:raw};
 rows.sort(([a],[b])=>a<b?-1:a>b?1:0);
 const packet={...original,iv:'db'.repeat(12)},cipher=createCipheriv('aes-256-gcm',key,Buffer.from(packet.iv,'hex'));
 cipher.setAAD(aad);packet.ciphertext=Buffer.concat([cipher.update(clear.subarray(0,32)),cipher.update(JSON.stringify(rows)),cipher.final(),cipher.getAuthTag()]).toString('hex');
 clear.fill(0);key.fill(0);
 const context=await browser.newContext();
 try {
  const target=await context.newPage();await loadTradingPage(target);await target.clock.setFixedTime(new Date(Number(evidenceNow)*1000));
  const result=await target.evaluate(async({packet,trade,side,chain,fixture,checkpointHeaderWindow})=>{
   const [{BrowserSignetWallet:Wallet},{BrowserSignetReader:Reader},native]=await Promise.all([
    import('/dist/signet-wallet-vault.js'),import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js'),
   ]);await native.default();
   let retiredOpens=0;
   const verifier={...native,BrowserSignetHeaderPath:class extends native.BrowserSignetHeaderPath {
    constructor(...args){super(...args);retiredOpens++;}
   }};
   const wallet=await Wallet.restoreRecoveryBackup(packet,new Uint8Array(32).fill(53),new Uint8Array(32).fill(63),verifier);
   const requests=[];
   const reader=new Reader({chain,max_tip_age_seconds:'7200'},verifier,async(url,init)=>{
    requests.push(url);
    const q=JSON.parse(init.body),tip_hash=fixture.hashes[0],
      frame={chain,activation_block_hash:tip_hash,tip_height:327022,tip_hash};
    if(url==='/electrum/signet/window')return Response.json({...frame,headers_hex:[...checkpointHeaderWindow,fixture.rows[0].header_hex].slice(-12).join('')});
    if(url==='/electrum/signet/history')return Response.json({...frame,scripthash:q.scripthash,height:q.height,transactions:[]});
    if(url==='/electrum/signet/headers'&&q.tip_only===true)return Response.json({...frame,headers_start:null,headers_hex:null});
    throw Error('unexpected legacy archive review request');
   });
   try {
    const view=(await wallet.getSwapWatchEvidence(trade))[side];
    const review=await wallet.reviewSwapWatchHistory(trade,side,reader);
    return {retiredOpens,requests,readonly:wallet.recoveryOnly,archived:view.archived_captures,indexed:view.captures,
      record:view.records[0],authorized:view.funds_authorized,history:review.history};
   } finally {reader.close();wallet.close();}
  },{packet,trade,side,chain,fixture,checkpointHeaderWindow});
  expect(result).toMatchObject({retiredOpens:0,readonly:true,indexed:[],archived:[{evidence_id:id,tip_height:'327022'}],
    record:{evidence_id:id},authorized:false,history:{prior_tip_count:'1',anchor_count:'0',unanchored_spend_count:'1',funds_authorized:false}});
  expect(result.requests).toEqual(['/electrum/signet/window','/electrum/signet/history','/electrum/signet/headers','/electrum/signet/headers']);
 } finally {await context.close();}
});
