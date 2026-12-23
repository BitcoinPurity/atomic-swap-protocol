import {sameStoredJson} from './wallet-stored-scope.js';
import {canonicalJson} from './canonical.js';
import {RecoveryBundle,BUNDLE_MAX_BYTES} from './wallet-recovery-bundle.js';
import {WORKSPACE_MAX_ROWS,type WorkspaceRow} from './wallet-recovery-workspace.js';
export type BundleStored={format:'purity-wallet-recovery-bundle-quarantine-v3';id:string;source_workspace_id:string;archive_id:string;wallet_id:string;bitcoin_profile:string;purity_profile:string;root_frame_id:string;frame_ids:string[]};
const invalid=()=>Error('The local source for the flat recovery backup has changed'),encoder=new TextEncoder(),id=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
export function bundleStored(raw:unknown,expected:string):BundleStored{
 const r=raw as BundleStored;if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).sort().join()!=='archive_id,bitcoin_profile,format,frame_ids,id,purity_profile,root_frame_id,source_workspace_id,wallet_id'||r.format!=='purity-wallet-recovery-bundle-quarantine-v3'||r.id!==expected||![r.id,r.source_workspace_id,r.archive_id,r.wallet_id,r.bitcoin_profile,r.purity_profile,r.root_frame_id].every(id)||!Array.isArray(r.frame_ids)||!r.frame_ids.length||r.frame_ids.length>WORKSPACE_MAX_ROWS||!r.frame_ids.includes(r.root_frame_id))throw invalid();let before='';for(const value of r.frame_ids){if(!id(value)||value<=before)throw invalid();before=value;}return r;
}
export function bundleStorageRows(h:RecoveryBundle):{record:BundleStored;rows:WorkspaceRow[]}{
 const inventory=h.getFileInventory(),make=(file:string)=>{const {prior_bundles,...v}=h.getFileInventory(file);return bundleStored({format:'purity-wallet-recovery-bundle-quarantine-v3',id:file,...v},file);},record=make(h.id),rows:WorkspaceRow[]=inventory.prior_bundles.map(p=>({key:'lineage/'+p.file_id,value:make(p.file_id)})),packet=JSON.parse(h.exportEncrypted());for(const f of packet.frames)rows.push({key:'bundle-frame/'+f.id,value:{format:'purity-wallet-recovery-bundle-stored-frame-v3',id:f.id,value:f.value}});return {record,rows};
}
async function visitStoredBundleFrames(db:IDBDatabase,record:BundleStored,check:()=>void,visit:(id:string,row:Record<string,unknown>)=>void):Promise<void>{
 check();
 await new Promise<void>((resolve,reject)=>{
  const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces'),root=store.get('lineage/'+record.id);
  for(const id of record.frame_ids){
   const request=store.get('bundle-frame/'+id);
   request.onsuccess=()=>{
    try{
     check();
     const row=request.result;
     if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).sort().join()!=='format,id,value'||row.format!=='purity-wallet-recovery-bundle-stored-frame-v3'||row.id!==id)throw invalid();
     visit(id,row);
    }catch{tx.abort();}
   };
  }
  tx.oncomplete=()=>{
   try{
    check();
    if(canonicalJson(bundleStored(root.result,record.id))!==canonicalJson(record))throw invalid();
    resolve();
   }catch(error){reject(error);}
  };
  tx.onabort=tx.onerror=()=>reject(invalid());
 });
 check();
}

export async function assertStoredBundleFrames(db:IDBDatabase,record:BundleStored,frames:ReadonlyMap<string,unknown>,check:()=>void):Promise<void>{
 await visitStoredBundleFrames(db,record,check,(id,row)=>{
  if(!sameStoredJson(row,frames.get('bundle-frame/'+id)))throw invalid();
 });
}

export async function readBundlePacket(db:IDBDatabase,record:BundleStored,check:()=>void):Promise<string>{
 const frames:{id:string;value:unknown}[]=[];
 await visitStoredBundleFrames(db,record,check,(id,row)=>frames.push({id,value:row.value}));
 // Keep the canonical outer key order and validate each frame at its depth in the packet.
 const prefix='{"format":"purity-wallet-recovery-bundle-v3","frames":[';
 const suffix='],"root_frame_id":'+canonicalJson(record.root_frame_id)+'}';
 const encodedFrames:string[]=[];
 let length=prefix.length+suffix.length;
 for(const frame of frames){
  const encodedFrame=canonicalJson(frame,2);
  length+=encodedFrame.length+Number(encodedFrames.length>0);
  if(length>BUNDLE_MAX_BYTES)throw invalid();
  encodedFrames.push(encodedFrame);
 }
 const packet=prefix+encodedFrames.join(',')+suffix;
 const packetBytes=encoder.encode(packet);
 if(packetBytes.length>BUNDLE_MAX_BYTES)throw invalid();
 const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',packetBytes))].map(v=>v.toString(16).padStart(2,'0')).join('');check();if(hash!==record.id)throw invalid();return packet;
}
