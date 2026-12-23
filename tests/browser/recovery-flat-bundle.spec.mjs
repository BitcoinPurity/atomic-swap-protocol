import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {constants,createReadStream} from 'node:fs';
import {copyFile,mkdir,readFile,stat,unlink} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname} from 'node:path';
import {captureBrowserDownload} from '../helpers/browser-download.mjs';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {fundedBootstrapLineage,openBootstrapTarget} from '../helpers/taker-bootstrap.mjs';
const vector=JSON.parse(await readFile(new URL('../../test-vectors/local-wallet/recovery-flat-bundle-v3.json',import.meta.url),'utf8'));
test('Chrome opens the independent fixed vector and reconstructs eight flat generations byte for byte',async({page})=>{await loadTradingPage(page);const result=await page.evaluate(async vector=>{const {RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js'),key=Uint8Array.from(vector.backup_key_hex.match(/../g),x=>parseInt(x,16)),first=await RecoveryBundle.open(vector.packet,key,vector.pins),handles=[first],packets=[first.exportEncrypted()];let exact=true;try{for(let n=1;n<8;n++){const {prior_bundles,...s}=handles.at(-1).readSnapshot();s.sdk_rows[0].value={epoch:String(n+1),payload:'x'.repeat(65536)};const next=await RecoveryBundle.create(s,key,{priors:[handles.at(-1)]});for(let i=0;i<n;i++)exact&&=await next.reconstructPrior(handles[i].id)===packets[i];handles.push(next);packets.push(next.exportEncrypted());}return {exact,first_id:first.id,summary:handles.at(-1).getSummary(),bounded:packets.at(-1).length<packets[1].length*10};}finally{for(const h of handles)h.close();key.fill(0);}},vector);expect(result.exact&&result.bounded).toBe(true);expect(result.first_id).toBe(vector.file_id);expect(result.summary).toMatchObject({prior_bundles:7,container_authenticated:true,native_history_validated:false,runtime_restored:false,funds_authorized:false});});
test('real funded multi-source legacy backup above the old aggregate limit survives flat generations with exact Native-readable legacy bytes',async({page,context,browser})=>{test.setTimeout(600000);const service=await walletWatchServers();let target,fresh,staged;try{const data=await fundedBootstrapLineage(page,context,service,'SELL','maker');target=await browser.newContext();const p=await target.newPage();await openBootstrapTarget(p,data);const bindingFields=['archive_id','wallet_id','session_id','source_file_id','namespace','trade_id','agreement_id','role','checkpoint'];
let result,expected;
const downloaded=await captureBrowserDownload(p,async()=>{({result,expected}=await p.evaluate(async bindingFields=>{const t=bootstrap,{RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js'),{canonicalJson}=await import('/dist/canonical.js'),{e,b}=await t.decode(t.data.lineage),legacy={key:'lineage/'+t.l.id,value:{format:'purity-wallet-recovery-lineage-quarantine-v1',id:t.l.id,backup:t.data.lineage}},s={source_workspace_id:e.source_workspace_id,archive_id:e.archive_id,wallet_id:e.wallet_id,bitcoin_profile:e.bitcoin_profile,purity_profile:e.purity_profile,source_workspaces:b.source_workspaces,legacy_backups:[...b.prior_backups,legacy].sort((a,b)=>a.key<b.key?-1:1),migration_rows:b.migration_rows,recovery_rows:b.recovery_rows,sdk_rows:b.sdk_rows},before=canonicalJson(await t.read('purity-wallet-recovery-workspaces-v1','workspaces')),fetcher=fetch;let network=0,a,next;globalThis.fetch=()=>{network++;throw Error('codec is offline');};try{const original=await t.l.reviewTakerSession(...t.route);a=await RecoveryBundle.create(s,t.backup());next=await RecoveryBundle.create(s,t.backup(),{priors:[a]});const exactPrior=await next.reconstructPrior(a.id)===a.exportEncrypted(),exactRoot=next.readLegacyFile(t.l.id)===t.data.lineage,sourceExact=b.source_workspaces.every(r=>next.readLegacyFile(r.key)===r.value.workspace),snap=next.readSnapshot(),currentExact=canonicalJson(snap.sdk_rows)===canonicalJson(b.sdk_rows),native=await t.m.BrowserWalletRecoveryLineage.open(t.l.id,t.data.settings,t.backup(),t.unlock(),t.w);try{const reviewed=await native.reviewTakerSession(...t.route);const nextPacket=next.exportEncrypted(),url=URL.createObjectURL(new Blob([nextPacket],{type:'application/json'})),link=document.createElement('a');
link.href=url;link.download='funded-v3-successor.json';document.body.append(link);link.click();link.remove();
return {
 result:{legacy_bytes:t.data.lineage.length,first_bytes:a.exportEncrypted().length,next_bytes:nextPacket.length,exactPrior,exactRoot,sourceExact,currentExact,network,unchanged:before===canonicalJson(await t.read('purity-wallet-recovery-workspaces-v1','workspaces')),native_sources:reviewed.validated_source_workspaces.length,native_priors:reviewed.validated_prior_backups.length,sameReview:canonicalJson(reviewed)===canonicalJson(original),summary:next.getSummary()},
 expected:{file_id:next.id,source_file_id:reviewed.source_file_id,session_id:reviewed.session_id,binding:canonicalJson(Object.fromEntries(bindingFields.map(field=>[field,reviewed[field]]))),workspaces:[...reviewed.validated_source_workspaces].sort(),priors:[...new Set([...reviewed.validated_prior_backups,t.l.id,a.id])].sort()}
};}finally{native.close();}}finally{globalThis.fetch=fetcher;next?.close();a?.close();t.l.close();t.h.close();}},bindingFields));});
const input=test.info().outputPath('funded-v3-transfer','successor.json');
await mkdir(dirname(input),{recursive:true,mode:0o700});await copyFile(downloaded.path,input,constants.COPYFILE_EXCL);staged=input;
const hash=createHash('sha256');for await(const bytes of createReadStream(input))hash.update(bytes);
expect(hash.digest('hex')).toBe(expected.file_id);expect((await stat(input)).size).toBe(result.next_bytes);
await target.close();target=undefined;

fresh=await browser.newContext();const q=await fresh.newPage();await loadTradingPage(q);
await q.locator('#backup-restore-file').setInputFiles(input);
const restored=await q.evaluate(async({settings,backupHex,unlockHex,expected,bindingFields})=>{
 const w=await import('/wasm/purity_wasm.js');await w.default();
 const {BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js'),{canonicalJson}=await import('/dist/canonical.js');
 const bytes=hex=>Uint8Array.from(hex.match(/../g),value=>parseInt(value,16)),backup=bytes(backupHex),unlock=bytes(unlockHex);
 const sdk='purity-swap-browser-v1',workspaces='purity-wallet-recovery-workspaces-v1',before=await indexedDB.databases();
 const packet=await document.getElementById('backup-restore-file').files[0].text(),fetcher=fetch,send=WebSocket.prototype.send;
 let network=0,signs=0,h;
 const verifier={...w};
 for(const name of Object.keys(verifier))if(name.startsWith('sign_'))verifier[name]=()=>{signs++;throw Error('isolated review attempted signing');};
 globalThis.fetch=WebSocket.prototype.send=()=>{network++;throw Error('isolated review attempted network');};
 try{
  h=await L.import(settings,backup,unlock,packet,verifier,{expected_digest:expected.file_id});
  const warm=await h.reviewTakerSession(expected.source_file_id,expected.session_id);h.close();
  h=await L.open(expected.file_id,settings,backup,unlock,verifier,{expected_digest:expected.file_id});
  const cold=await h.reviewTakerSession(expected.source_file_id,expected.session_id);
  return {
   fresh_target:!before.some(db=>db.name===sdk||db.name===workspaces),
   sdk_absent:!(await indexedDB.databases()).some(db=>db.name===sdk),exact_file:h.id===expected.file_id,
   same_binding:canonicalJson(Object.fromEntries(bindingFields.map(field=>[field,warm[field]])))===expected.binding,
   same_workspaces:canonicalJson([...warm.validated_source_workspaces].sort())===canonicalJson(expected.workspaces),
   same_priors:canonicalJson([...warm.validated_prior_backups].sort())===canonicalJson(expected.priors),
   cold_equal:canonicalJson(cold)===canonicalJson(warm),source_history_validated:warm.source_history_validated,
   recovery_only:warm.recovery_only,unmigrated:warm.status==='unmigrated',funds_authorized:warm.funds_authorized,network,signs
  };
 }finally{h?.close();globalThis.fetch=fetcher;WebSocket.prototype.send=send;backup.fill(0);unlock.fill(0);}
},{settings:data.settings,backupHex:data.backup_hex,unlockHex:data.unlock,expected,bindingFields});
expect(restored).toEqual({fresh_target:true,sdk_absent:true,exact_file:true,same_binding:true,same_workspaces:true,same_priors:true,cold_equal:true,source_history_validated:true,recovery_only:true,unmigrated:true,funds_authorized:false,network:0,signs:0});
await test.info().attach('funded-v3-fresh-native-history',{body:JSON.stringify(restored),contentType:'application/json'});
await test.info().attach('public-capacity-summary',{body:JSON.stringify(result),contentType:'application/json'});expect(result.legacy_bytes).toBeGreaterThan(67108864);expect(result.next_bytes-result.first_bytes).toBeLessThan(32768);for(const field of ['exactPrior','exactRoot','sourceExact','currentExact','unchanged','sameReview'])expect(result[field],field).toBe(true);expect(result.network).toBe(0);expect(result.native_sources).toBe(2);expect(result.native_priors).toBe(2);expect(result.summary).toMatchObject({prior_bundles:1,native_history_validated:false,runtime_restored:false,funds_authorized:false});}finally{await fresh?.close();await target?.close();if(staged)await unlink(staged);service.close();}});
