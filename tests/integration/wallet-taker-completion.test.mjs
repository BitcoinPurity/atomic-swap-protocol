import test from 'node:test';import assert from 'node:assert/strict';
import {takerMigrationDocument,sessionMigrationRoute} from '../../web/dist/wallet-taker-migration.js';
import {decodeTakerMigration} from '../../web/dist/wallet-taker-runtime.js';
import {canonicalJson} from '../../web/dist/canonical.js';
const id=n=>n.toString(16).padStart(2,'0').repeat(32),route={file_id:id(1),archive_id:id(2),wallet_id:id(3),session_id:id(4),namespace:id(5),trade_id:id(6),agreement_id:id(7)};
function fixture(version='v2'){
 const checkpoint={format:'purity-browser-recovery-checkpoint-v1',namespace:route.namespace,source_epoch:'1',source_revision:'0',state_digest:id(8),funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false};
 const request={...route,original_digest:id(9),source_digest:id(9),original_checkpoint:checkpoint,source_checkpoint:checkpoint,registration:{scope:id(10),context:'{}'},operation:'IMPORT_TAKER_SESSION',nonce:id(11),previous_attempt_nonce:null,issued_at_utc:'100',expires_at_utc:'130',funds_authorized:false,signing_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false},completion={...checkpoint,source_epoch:'2',source_revision:'1'};
 if(version==='v2')completion.source={format:'purity-browser-journal-v2',epoch:'2',revision:'1',iv:'00'.repeat(12),ciphertext:'00'.repeat(16)};
 return {format:'purity-wallet-taker-migration-'+version,...route,attempts:[{request,status:'completed',completion}]};
}
test('taker completion v2 requires exact bounded baseline shape and preserves v1 shape',()=>{
 for(const v of ['v1','v2']){const d=fixture(v);assert.deepEqual(takerMigrationDocument(d,route),d);}
 for(const change of [d=>delete d.attempts[0].completion.source,d=>d.attempts[0].completion.source.revision='2',d=>d.attempts[0].completion.source.extra=true,d=>d.format='purity-wallet-taker-migration-v1']){const d=fixture();change(d);assert.throws(()=>takerMigrationDocument(d,route));}
 assert.equal(sessionMigrationRoute('session-migration/'+route.file_id+'/'+route.wallet_id+'/'+route.session_id).source_id,route.file_id);
});
test('taker v1 and v2 encrypted intents bind separate AAD and reject format relabeling',async()=>{
 const key=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(41),'AES-GCM',false,['encrypt','decrypt']),enc=new TextEncoder(),hex=b=>Buffer.from(b).toString('hex');
 for(const version of ['v1','v2']){const body=fixture(version),iv=crypto.getRandomValues(new Uint8Array(12)),aad=enc.encode(canonicalJson(['Purity/WalletTakerMigration/'+version,route.file_id,route.archive_id,route.wallet_id,route.session_id,route.namespace,route.trade_id,route.agreement_id,'2'])),sealed={format:'purity-wallet-taker-migration-sealed-'+version,revision:'2',iv:hex(iv),ciphertext:hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,enc.encode(canonicalJson(body))))};const read=await decodeTakerMigration(sealed,route,key,()=>{});assert.deepEqual(read.document,body);await assert.rejects(decodeTakerMigration({...sealed,format:'purity-wallet-taker-migration-sealed-'+(version==='v1'?'v2':'v1')},route,key,()=>{}));}
});
