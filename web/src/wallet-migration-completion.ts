import {canonicalJson} from './canonical.js';
import {BrowserSwapJournal,type BrowserRecoveryCheckpoint,type BrowserSwapSnapshot} from './journal.js';
import type {EmergencyRefundVerifier} from './emergency-refund.js';
export const MIGRATION_INTENT_V2_MAX_BYTES=16777216;
export function migrationCompletionSource(value:unknown,checkpoint:BrowserRecoveryCheckpoint):unknown{
 const r=value as Record<string,unknown>;
 if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).sort().join()!=='ciphertext,epoch,format,iv,revision'||r.format!=='purity-browser-journal-v2'||r.epoch!==checkpoint.source_epoch||r.revision!==checkpoint.source_revision||typeof r.iv!=='string'||!/^[0-9a-f]{24}$/.test(r.iv)||typeof r.ciphertext!=='string'||r.ciphertext.length<32||r.ciphertext.length>2097184||r.ciphertext.length%2!==0||!/^[0-9a-f]+$/.test(r.ciphertext))throw Error('Migration completed originals not matched');
 return structuredClone(r);
}
export async function inspectMigrationCompletion(namespace:string,key:Uint8Array,current:unknown,initial:BrowserSwapSnapshot,verifier:EmergencyRefundVerifier,completion:{checkpoint:BrowserRecoveryCheckpoint;source:unknown},check?:()=>void){
 const checkpoint=structuredClone(completion.checkpoint),source=migrationCompletionSource(completion.source,checkpoint);
 const proof=await BrowserSwapJournal.inspectSealedRecoveryHistory(namespace,key,current,initial,verifier,{original_source:source,check});
 if(canonicalJson(proof.source_checkpoint)!==canonicalJson(checkpoint))throw Error('Migration completed summary not matched');
 return proof;
}
