import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {installWalletSettlement} from '../helpers/signet-wallet-settlement.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {evidenceNow} from '../helpers/signet-evidence-fixture.mjs';

const field=(page,name)=>page.locator('#signet-ready-'+name);
const legacyCodec = `
import {canonicalJson} from './canonical.js';
import {packSignetEvidence as packCurrent} from './signet-compact-evidence.js';
export {assertSignetEvidenceChunk, repackSignetEvidenceChunk, unpackSignetEvidence} from './signet-compact-evidence.js';

export async function packSignetEvidence(raw) {
  const {manifest} = await packCurrent(raw);
  const {header, blocks} = JSON.parse(raw);
  const proofs = header.proof_batches?.flatMap(batch => JSON.parse(batch));
  const entries = typeof header.headers_hex === 'string'
    ? manifest.proof_chunks.map((id, index) => [id, header.headers_hex.slice(index * 10240, (index + 1) * 10240)])
    : [
      ...manifest.proof_chunks.map((id, index) => [id, canonicalJson(proofs.slice(index * 64, (index + 1) * 64))]),
      ...manifest.block_chunks.map((id, index) => [id, canonicalJson(blocks[index])]),
    ];
  const chunks = await Promise.all(entries.map(async ([id, value]) => ({id,data:await window.gzipFixtureEvidenceChunk(value)})));
  return {manifest, chunks};
}
`;

for(const budgetMiB of [8,16,32]) test(`Signet READY UI preserves the original signed trade at the ${budgetMiB} MiB journal boundary`,async({page,browser})=>{
 test.setTimeout(90_000);
 const code=await readFile(new URL('../../web/dist/signet-wallet-vault.js',import.meta.url),'utf8');
 const original=/\/dist\/signet-wallet-vault\.js(?:\?.*)?$/, legacy='**/dist/signet-compact-evidence.js?fixture-old';
 await page.exposeFunction('gzipFixtureEvidenceChunk',value=>gzipSync(value,{level:0}).toString('base64'));
 await page.route(original,route=>route.fulfill({contentType:'text/javascript',
  body:code.replace('./signet-compact-evidence.js','./signet-compact-evidence.js?fixture-old')
   .replace('watchEvidenceChunkThreshold = 256 * 1024','watchEvidenceChunkThreshold = 0')}));
 await page.route(legacy,route=>route.fulfill({contentType:'text/javascript',body:legacyCodec}));
 await installWalletSettlement(page,{undisclosed:true});
 await page.unroute(original);
 const setup=await page.evaluate(async budgetMiB=>{
  const h=window.settlementHarness;
  h.states.bitcoin.onBlock=()=>{throw Error('fixture first chain read failed');};
  const observed=await h.wallet.observeSwapWatch(h.trade,h.readers);
  if(observed.second.pause?.reason!=='read_failed')throw Error('fixture did not pause the original trade');
  h.states.bitcoin.onBlock=null;
  const prior=(await h.wallet.getSwapWatchEvidence(h.trade)).second.records.map(row=>row.record_id);
  const identity=await h.wallet.getPublic(),id=h.wallet.id;
  const original=(await h.wallet.listSignedFunding())[0];
  h.wallet.close();
  const [{BrowserSignetWallet}, {mountSignetReadyUI}]=await Promise.all([
   import('/dist/signet-wallet-vault.js?fixture-current'),import('/dist/signet-ready-ui.js'),
  ]);
  h.wallet=await BrowserSignetWallet.open(id,h.unlock,h.provider);
  const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('purity-signet-wallet-v1');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
  const snapshot=()=>new Promise((resolve,reject)=>{
   const txn=db.transaction('funding','readonly'),s=txn.objectStore('funding'),keys=s.getAllKeys(),rows=s.getAll();
   txn.oncomplete=()=>resolve(keys.result.map((key,i)=>[key,rows.result[i]]).filter(([key])=>key.split('/')[1]===id));
   txn.onabort=()=>reject(txn.error);
  });
  h.cipherRecordHashes=async prefix=>await Promise.all((await snapshot()).filter(([slot])=>slot.startsWith(prefix))
   .map(async([slot,row])=>[slot,Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',row.ciphertext)))]));
  const baseline=await snapshot();
  if(!baseline.some(([slot])=>slot.startsWith('watch-evidence-chunk/')))throw Error('missing legacy encrypted evidence chunks');
  const bytes=32+1+baseline.reduce((n,[slot,row])=>n+slot.length+(row===true?4:row.ciphertext.byteLength-16)+6,0);
  const padSlot='capacity/'+id+'/'+'bc'.repeat(32), encoder=new TextEncoder(), format='purity-signet-wallet-frozen-funding-v1', domain='Purity/SignetWallet/v1';
  const slack=64,padding=budgetMiB*1024*1024-bytes-padSlot.length-6-encoder.encode(JSON.stringify({padding:''})).length-slack;
  if(padding<0)throw Error('invalid recovery capacity fixture');
  const seedKey=await crypto.subtle.importKey('raw',h.unlock,'HKDF',false,['deriveKey']);
  const key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:Uint8Array.from(id.match(/../g),hex=>parseInt(hex,16)),info:encoder.encode(domain+'/'+format)},seedKey,{name:'AES-GCM',length:256},false,['encrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const aad=encoder.encode(JSON.stringify([domain,format,id,identity.bitcoin.activation_block_hash,identity.purity.activation_block_hash,padSlot]));
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,encoder.encode(JSON.stringify({padding:'0'.repeat(padding)})));
  await new Promise((resolve,reject)=>{
   const txn=db.transaction('funding','readwrite',{durability:'strict'});
   txn.objectStore('funding').add({iv:Array.from(iv,byte=>byte.toString(16).padStart(2,'0')).join(''),ciphertext:cipher},padSlot);
   txn.oncomplete=resolve;txn.onabort=()=>reject(txn.error);
  });
  document.getElementById('signet-ready-panel').replaceChildren();
  h.ui=mountSignetReadyUI({wallet:()=>h.wallet,busy:()=>!!h.active,cancel:()=>h.active?.abort(),
   withReaders:(signal,use)=>use(h.readers,signal),
   run:async(output,pending,failure,task)=>{h.active=new AbortController();output.textContent=pending;h.ui.update();try{await task(h.active.signal);}catch(error){output.textContent=failure+' '+error.message;}finally{h.active=null;h.ui.update();}}});
  document.getElementById('signet-wallet-panel').open=true;
  return {trade:h.trade,prior,original,signatures:await h.cipherRecordHashes('signed/'),chunks:await h.cipherRecordHashes('watch-evidence-chunk/')};
 },budgetMiB);
 await field(page,'list').click();
 await field(page,'trades').selectOption(setup.trade);
 await field(page,'read').click();
 await expect(field(page,'observation-summary')).toContainText('Paused (read_failed)');
 if(budgetMiB===8){
  await page.evaluate(()=>{
   const h=window.settlementHarness;
   h.originalResume=h.wallet.resumeBroadcastedSwapWatch.bind(h.wallet);
   h.originalBroadcasts=h.wallet.getSwapFundingBroadcasts.bind(h.wallet);
   h.wallet.getSwapFundingBroadcasts=async()=>[{status:'accepted'}];
   h.wallet.resumeBroadcastedSwapWatch=async()=>{
    throw Error('Signet watch resume requires uninterrupted retained evidence apart from read failures');
   };
  });
  await field(page,'resume-watch').click();
  await expect(field(page,'status')).toContainText('There were gaps in the original observation history or other reasons for the suspension');
  await expect(field(page,'observation-summary')).toContainText('Paused (read_failed)');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.evaluate(()=>{
   window.settlementHarness.wallet.resumeBroadcastedSwapWatch=async()=>{
    throw new AggregateError([Error('Signet watch evidence history limit reached')], 'Signet watch cycle could not commit both leg records');
   };
  });
  await field(page,'resume-watch').click();
  await expect(field(page,'status')).toContainText('This single observation record is up to the limit');
  await page.evaluate(()=>{
   const h=window.settlementHarness;
   h.wallet.resumeBroadcastedSwapWatch=h.originalResume;
   h.wallet.getSwapFundingBroadcasts=h.originalBroadcasts;
   h.states.bitcoin.onBlock=()=>{throw Error('stale Signet tip');};
  });
  await field(page,'resume-watch').click();
  await expect(field(page,'status')).toHaveText(/bitcoin: stale Signet tip.*raise the maximum chain tip MTP age in the chain monitoring settings/);
  await page.evaluate(()=>{window.settlementHarness.states.bitcoin.onBlock=null;});
 }
 if(budgetMiB===32){
  const repack=field(page,'repack-watch'),title='No-lost compression Signet observation evidence';
  const consent=page.getByRole('dialog',{name:title,exact:true});
  await expect(repack).toBeVisible();
  await repack.click();
  await expect(consent).toBeVisible();
  await expect(consent).toContainText('requires a new version');
  await consent.getByRole('button',{name:'Decline',exact:true}).click();
  await expect(field(page,'status')).toContainText('Compression Not Approved');
  expect(await page.evaluate(()=>window.settlementHarness.cipherRecordHashes('watch-evidence-chunk/'))).toEqual(setup.chunks);
  await repack.click();
  await consent.getByRole('button',{name:'Approve '+title,exact:true}).click();
  await expect(field(page,'status')).toContainText('Released');
  await expect(field(page,'observation-summary')).toContainText('Paused (read_failed)');
 }
 await field(page,'resume-watch').click();
 await page.getByRole('dialog',{name:'Restore Signet Observation',exact:true}).getByRole('button',{name:'Approve Restore Signet Observation',exact:true}).click();
 await expect(field(page,'status')).toContainText('Resumed Signet observation');
 const result=await page.evaluate(async()=>{
  const h=window.settlementHarness;
  return {signatures:await h.cipherRecordHashes('signed/'),metadata:(await h.wallet.listSignedFunding())[0],
   phases:(await h.wallet.getSwapWatchEvidence(h.trade)).second.records,attempts:[...await h.cipherRecordHashes('funding-preflight/'),...await h.cipherRecordHashes('funding-broadcast/')]};
 });
 expect(result.signatures).toEqual(setup.signatures);
 expect(result.metadata).toEqual(setup.original);
 expect(result.phases.slice(0,setup.prior.length).map(row=>row.record_id)).toEqual(setup.prior);
 expect(result.phases.at(-1).phase).toBe('resumed');
 expect(result.attempts).toEqual([]);
 if(budgetMiB<32){
  const backup=await page.evaluate(()=>window.settlementHarness.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)));
  expect(backup.ciphertext.length).toBeGreaterThan((budgetMiB*1024*1024+16)*2);
  const context=await browser.newContext();
  try{
   const target=await context.newPage();
   await loadTradingPage(target);
   await target.clock.setFixedTime(new Date(Number(evidenceNow)*1000));
   const restored=await target.evaluate(async({backup,trade})=>{
    const [{BrowserSignetWallet},verifier]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
    await verifier.default();
    const backupKey = new Uint8Array(32).fill(53);
    const wallet=await BrowserSignetWallet.restoreRecoveryBackup(backup,backupKey,new Uint8Array(32).fill(63),verifier);
    try {
     const encoder = new TextEncoder(), domain = 'Purity/SignetWallet/v1';
     const decodeHex = value => {
      const result = new Uint8Array(value.length / 2);
      for (let i = 0; i < result.length; i++) result[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
      return result;
     };
     const root = await crypto.subtle.importKey('raw', backupKey, 'HKDF', false, ['deriveKey']);
     const key = await crypto.subtle.deriveKey({name:'HKDF', hash:'SHA-256', salt:decodeHex(backup.id),
      info:encoder.encode(domain + '/' + backup.format)}, root, {name:'AES-GCM', length:256}, false, ['decrypt']);
     const digest = async packet => {
      const aad = encoder.encode(JSON.stringify([domain,packet.format,packet.id,packet.bitcoin_anchor,packet.purity_anchor]));
      const plaintext = new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:decodeHex(packet.iv),additionalData:aad},key,decodeHex(packet.ciphertext)));
      try {return new Uint8Array(await crypto.subtle.digest('SHA-256', plaintext)).join(',');}
      finally {plaintext.fill(0);}
     };
     const reexport = await wallet.exportRecoveryBackup(backupKey);
     const fullJournalMatches = await digest(backup) === await digest(reexport);
     return {readOnly:wallet.recoveryOnly,fullJournalMatches,signed:(await wallet.listSignedFunding())[0],history:(await wallet.getSwapWatchEvidence(trade)).second.records};
    }
    finally{wallet.close();}
   },{backup,trade:setup.trade});
   expect(restored).toEqual({readOnly:true,fullJournalMatches:true,signed:setup.original,history:result.phases});
  }finally{await context.close();}
 }
});

test('Signet recovery rejects an envelope above 32 MiB before installing a wallet', async ({page}) => {
  await loadTradingPage(page);
  const outcome = await page.evaluate(async () => {
    const {BrowserSignetWallet, maxSignetRecoveryFileBytes} = await import('/dist/signet-wallet-vault.js');
    const maxPlaintextBytes = 32 * 1024 * 1024;
    const backup = {
      format: 'purity-signet-wallet-recovery-v1', id: 'aa'.repeat(32),
      bitcoin_anchor: 'bb'.repeat(32), purity_anchor: 'cc'.repeat(32), iv: '00'.repeat(12),
      ciphertext: '00'.repeat(maxPlaintextBytes + 17),
    };
    const key = new Uint8Array(32).fill(53);
    const rejected = await BrowserSignetWallet.restoreRecoveryBackup(backup, key, key, {})
      .then(wallet => {wallet.close(); return false;}, () => true);
    return {rejected, maxSignetRecoveryFileBytes, wallets: (await BrowserSignetWallet.list()).length};
  });
  expect(outcome).toEqual({rejected: true, maxSignetRecoveryFileBytes: 2 * (32 * 1024 * 1024 + 16) + 1024, wallets: 0});
});
