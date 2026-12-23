import {canonicalJson} from './canonical.js';

export type RecoveredWalletPins={bitcoin_profile:string;purity_profile:string};
type OriginalRoot={format:'purity-local-wallet-v1';id:string;bitcoin_profile:string;purity_profile:string;iv:string;ciphertext:string};
export type RecoveredWalletManifest=Readonly<{count:string;digest:string}>;
export type RecoveredWalletMetadata=Readonly<{source_kind:'archive'|'workspace'|'lineage';source_id:string;archive_id:string;installation_id:string;session_manifest:RecoveredWalletManifest;recovery_manifest:RecoveredWalletManifest;sdk_manifest:RecoveredWalletManifest}>;
export type RecoveredWalletRecord={format:'purity-local-wallet-recovered-v1';id:string;bitcoin_profile:string;purity_profile:string;iv:string;ciphertext:string};
const encoder=new TextEncoder(),maxBody=65536;
const bad=()=>Error('Restore wallet record invalid or source changed');
const object=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw bad();return v as Record<string,unknown>;};
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const hex=(v:ArrayBuffer)=>[...new Uint8Array(v)].map(n=>n.toString(16).padStart(2,'0')).join('');
const bytes=(v:string)=>Uint8Array.from(v.match(/../g)??[],n=>parseInt(n,16));
function envelope(v:unknown,id:unknown,pins:RecoveredWalletPins|undefined,original:boolean){
 const r=object(v);if(Object.keys(r).sort().join()!=='bitcoin_profile,ciphertext,format,id,iv,purity_profile'||r.format!==(original?'purity-local-wallet-v1':'purity-local-wallet-recovered-v1')||!hash(id)||r.id!==id||!hash(r.bitcoin_profile)||!hash(r.purity_profile)||r.bitcoin_profile===r.purity_profile||pins&&(r.bitcoin_profile!==pins.bitcoin_profile||r.purity_profile!==pins.purity_profile)||typeof r.iv!=='string'||!/^[0-9a-f]{24}$/.test(r.iv)||typeof r.ciphertext!=='string'||r.ciphertext.length<32||r.ciphertext.length>(original?2048:2*(maxBody+16))||r.ciphertext.length%2!==0||!/^[0-9a-f]+$/.test(r.ciphertext))throw bad();return r;
}
export function validateRecoveredWalletRecord(value:unknown,id:string,pins?:RecoveredWalletPins):RecoveredWalletRecord{return envelope(value,id,pins,false) as RecoveredWalletRecord;}
function body(value:unknown,id:string,pins:RecoveredWalletPins){
 const b=object(value);if(Object.keys(b).sort().join()!=='format,metadata,root'||b.format!=='purity-local-wallet-recovered-body-v1')throw bad();
 const root=envelope(b.root,id,pins,true) as OriginalRoot,m=object(b.metadata);if(Object.keys(m).sort().join()!=='archive_id,installation_id,recovery_manifest,sdk_manifest,session_manifest,source_id,source_kind'||!['archive','workspace','lineage'].includes(m.source_kind as string)||![m.source_id,m.archive_id,m.installation_id].every(hash))throw bad();
 for(const name of ['session_manifest','recovery_manifest','sdk_manifest']){const r=object(m[name]);if(Object.keys(r).sort().join()!=='count,digest'||typeof r.count!=='string'||!/^(0|[1-9][0-9]{0,4})$/.test(r.count)||BigInt(r.count)>65536n||!hash(r.digest))throw bad();Object.freeze(r);}
 return Object.freeze({format:'purity-local-wallet-recovered-body-v1' as const,root:Object.freeze(root),metadata:Object.freeze(m) as RecoveredWalletMetadata});
}
const aad=(r:RecoveredWalletRecord)=>encoder.encode(JSON.stringify(['Purity/RecoveredWallet/v1',r.id,r.bitcoin_profile,r.purity_profile]));
function guard(k:CryptoKey,check:(()=>void)|undefined){if(!(k instanceof CryptoKey)||k.extractable||k.type!=='secret'||k.algorithm.name!=='AES-GCM'||(k.algorithm as AesKeyAlgorithm).length!==256||k.usages.slice().sort().join()!=='decrypt,encrypt'||check!==undefined&&typeof check!=='function')throw bad();return ()=>{if(check?.()!==undefined)throw bad();};}
export async function sealRecoveredWalletRecord(original:unknown,metadata:unknown,k:CryptoKey,options:{check?:()=>void}={}):Promise<RecoveredWalletRecord>{
 const root=structuredClone(original),meta=structuredClone(metadata),r=object(root),check=guard(k,options.check);check();const parsed=body({format:'purity-local-wallet-recovered-body-v1',root,metadata:meta},r.id as string,r as RecoveredWalletPins),raw=encoder.encode(canonicalJson(parsed));
 try{if(raw.length>maxBody)throw bad();const out:RecoveredWalletRecord={format:'purity-local-wallet-recovered-v1',id:parsed.root.id,bitcoin_profile:parsed.root.bitcoin_profile,purity_profile:parsed.root.purity_profile,iv:hex(crypto.getRandomValues(new Uint8Array(12)).buffer),ciphertext:''};out.ciphertext=hex(await crypto.subtle.encrypt({name:'AES-GCM',iv:bytes(out.iv),additionalData:aad(out)},k,raw));check();return Object.freeze(validateRecoveredWalletRecord(out,out.id));}finally{raw.fill(0);}
}
export async function openRecoveredWalletRecord(value:unknown,k:CryptoKey,pins:RecoveredWalletPins,options:{check?:()=>void}={}){
 const copy=structuredClone(value),check=guard(k,options.check),r=validateRecoveredWalletRecord(copy,object(copy).id as string,{...pins});check();let raw:Uint8Array|undefined;
 try{raw=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(r.iv),additionalData:aad(r)},k,bytes(r.ciphertext)));check();if(raw.length>maxBody)throw bad();const text=new TextDecoder('utf-8',{fatal:true}).decode(raw),parsed=JSON.parse(text);if(canonicalJson(parsed)!==text)throw bad();return body(parsed,r.id,r);}finally{raw?.fill(0);}
}
export async function recoveredWalletRowsManifest(value:unknown,wallet:string,options:{check?:()=>void}={}):Promise<RecoveredWalletManifest>{
 const rows=structuredClone(value),check=options.check;if(!hash(wallet)||!Array.isArray(rows)||rows.length>65536||check!==undefined&&typeof check!=='function')throw bad();let previous='';for(const item of rows){const r=object(item);if(Object.keys(r).sort().join()!=='key,value'||typeof r.key!=='string'||r.key<=previous||!r.key.startsWith(wallet+'/')&&r.key.split('/')[1]!==wallet)throw bad();previous=r.key;}if(check?.()!==undefined)throw bad();const raw=encoder.encode(canonicalJson(rows));
 try{if(raw.length>33554432)throw bad();const digest=hex(await crypto.subtle.digest('SHA-256',raw));if(check?.()!==undefined)throw bad();return Object.freeze({count:String(rows.length),digest});}finally{raw.fill(0);}
}
