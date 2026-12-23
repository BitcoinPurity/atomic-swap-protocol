import {canonicalJson} from './canonical.js';
import type {UnreleasedInventoryApprovalOptions} from './unreleased-inventory.js';
import type {CancelledInventoryCommitOptions} from './cancelled-inventory.js';
import { decodeNegotiationStorage, encodeNegotiationStorage, withNegotiationSession, type NegotiationAttempt, type NegotiationPort, type NegotiationStorage, type NegotiationVerifier, type NegotiationView } from './negotiation-transport.js';
import { createNegotiatedSwap, type NegotiatedSwapVerifier, type SwapCreationOptions } from './swap-binding.js';
import {BrowserSwapJournal,type BrowserWriter,type BrowserSwapSnapshot,type BrowserRecoveryCheckpoint} from './journal.js';
import type {EmergencyRefundVerifier} from './emergency-refund.js';
import type {InventoryApprovalOptions} from './inventory-approval.js';
import {BROWSER_ORDER_JOURNAL_DB,BROWSER_ORDER_JOURNAL_STORE,browserOrderStorageKey,openBrowserJournalDatabase} from './browser-storage.js';
export {BROWSER_ORDER_JOURNAL_DB,BROWSER_ORDER_JOURNAL_STORE,browserOrderStorageKey} from './browser-storage.js';
export const LEGACY_BROWSER_ORDER_JOURNAL_DB='purity-order-browser-v1';
export type MakerOrderVerifier = NegotiationVerifier & {
  create_browser_order_ledger(order: string, limits: string, maker: string, now: string): string;
  validate_browser_order_ledger(ledger: string, now: string): string;
  prepare_browser_order_accept(ledger: string, take: string, accept: string, now: string): string;
  prepare_browser_order_control(ledger: string, event: string, now: string): string;
  check_browser_maker_private_action(ledger: string, id: string, now: string): string;
};
type Sealed = { format: string; id: string; revision: string; iv: string; ciphertext: string };
type Prepared = { ledger_json: string; accept_json?: string; take_json?: string; event_json?: string; duplicate?: boolean; funds_authorized: false };
export type MakerOrderSnapshot = { ledger_json: string; revision: string; recovery_only: boolean; funds_authorized: false;
  transport: NegotiationAttempt[];
  outbox: { action_id: string; event_json: string; kind: string; transport_authorized: false }[] };
const encoder = new TextEncoder(), MAX = 1048576;
const fail = () => Error('browser maker order journal conflict');
function object(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw fail(); return v as Record<string, unknown>;
}
function hex(bytes: Uint8Array): string { return [...bytes].map(n => n.toString(16).padStart(2, '0')).join(''); }
function bytes(raw: string): Uint8Array<ArrayBuffer> { return Uint8Array.from(raw.match(/../g) ?? [], n => parseInt(n, 16)); }
function counter(v: unknown): bigint {
  if (typeof v !== 'string' || !/^(0|[1-9][0-9]{0,6})$/.test(v) || BigInt(v) > 1048575n) throw fail(); return BigInt(v);
}
function record(raw: unknown, id: string): Sealed {
  const r = object(raw);
  if (Object.keys(r).sort().join() !== 'ciphertext,format,id,iv,revision' || r.format !== 'purity-browser-order-journal-v1' || r.id !== id ||
    typeof r.iv !== 'string' || !/^[0-9a-f]{24}$/.test(r.iv) || typeof r.ciphertext !== 'string' || r.ciphertext.length < 32 || r.ciphertext.length > (MAX + 16) * 2 || !/^(?:[0-9a-f]{2})+$/.test(r.ciphertext)) throw fail();
  counter(r.revision); return r as Sealed;
}
function capable(id: string, key: Uint8Array): void {
  if (!globalThis.isSecureContext || !navigator.locks || !indexedDB || !crypto.subtle || !/^[0-9a-f]{64}$/.test(id) || !(key instanceof Uint8Array) || key.length !== 32) throw fail();
}
async function database(): Promise<IDBDatabase> {
  return openBrowserJournalDatabase();
}
async function legacyDatabase():Promise<IDBDatabase>{
  return new Promise((resolve, reject) => {
    let blocked = false; const r = indexedDB.open(LEGACY_BROWSER_ORDER_JOURNAL_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('orders');
    r.onsuccess = () => { if (blocked) r.result.close(); else resolve(r.result); };
    r.onerror = () => reject(fail()); r.onblocked = () => { blocked = true; reject(fail()); };
  });
}
type Row={present:boolean;value:unknown};
async function readRow(db:IDBDatabase,store:string,id:string):Promise<Row>{
 return new Promise((resolve,reject)=>{const t=db.transaction(store),s=t.objectStore(store),r=s.get(id),p=s.getKey(id);t.oncomplete=()=>resolve({present:p.result!==undefined,value:r.result});t.onabort=()=>reject(fail());});
}
function canonical(value:unknown):unknown{return Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(object(value)[k])])):value;}
const same=(a:unknown,b:unknown)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
function migrationSource(raw:unknown,id:string):Sealed|null{
 if(!raw||typeof raw!=='object'||object(raw).format!=='purity-browser-order-migrated-v1')return null;
 const r=object(raw);if(Object.keys(r).sort().join()!=='format,id,source_record,target'||r.id!==id||r.target!==BROWSER_ORDER_JOURNAL_DB)throw fail();return record(r.source_record,id);
}
function retained(before:NegotiationStorage,after:NegotiationStorage):void{
 const a=object(JSON.parse(before.document_json)),b=object(JSON.parse(after.document_json)),entries=a.entries as unknown[],next=b.entries as unknown[];
 if(['order_id','maker_pubkey','order_json','asset_limits_json'].some(k=>a[k]!==b[k])||!same(entries,next.slice(0,entries.length))||after.attempts.length<before.attempts.length)throw fail();
 for(let i=0;i<before.attempts.length;i++){const {delivery,...old}=before.attempts[i],{delivery:now,...current}=after.attempts[i];if(!same(old,current)||delivery!==null&&!same(delivery,now))throw fail();}
}
async function legacyFence(id:string,create:boolean):Promise<{fenced:boolean;source:Sealed|null}>{
 const db=await legacyDatabase();
 try{
  const value=await new Promise<unknown>((resolve,reject)=>{
   const t=db.transaction('orders',create?'readwrite':'readonly',create?{durability:'strict'}:undefined),store=t.objectStore('orders'),p=store.getKey(id),r=store.get(id);let value:unknown;
   if(create&&t.durability!=='strict'){t.abort();reject(fail());return;}
   r.onsuccess=()=>{value=r.result;if(!p.result&&create){value={format:'purity-browser-order-storage-fence-v1',id,target:BROWSER_ORDER_JOURNAL_DB};store.put(value,id);}};
   t.oncomplete=()=>resolve(value);t.onabort=()=>reject(fail());
  });
  const source=migrationSource(value,id);return {fenced:source!==null||same(value,{format:'purity-browser-order-storage-fence-v1',id,target:BROWSER_ORDER_JOURNAL_DB}),source};
 }finally{db.close();}
}
export type LegacyOrderMigrationRequest=Readonly<{operation:'MIGRATE_LEGACY_ORDER_STORAGE';order_id:string;maker_pubkey:string;source_revision:string;source_digest:string;target_digest:string|null;nonce:string;issued_at_utc:string;expires_at_utc:string;inventory_release_authorized:false;funds_authorized:false;recovery_reactivated:false}>;
export type LegacyOrderMigrationOptions={clock?:()=>string;signal?:AbortSignal;approve:(request:LegacyOrderMigrationRequest)=>boolean|Promise<boolean>};
async function migrationDigest(value:unknown,domain='Purity/BrowserLegacyOrderCiphertext/v1'):Promise<string>{
 const tag=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(domain))),body=encoder.encode(canonicalJson(value)),bytes=new Uint8Array(64+body.length);bytes.set(tag);bytes.set(tag,32);bytes.set(body,64);
 try{return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));}finally{body.fill(0);bytes.fill(0);}
}
const MARKET_MAX=4*MAX;
const marketAad=(order:string,namespace:string)=>encoder.encode(JSON.stringify(['Purity/BrowserMarketRecovery/v1',order,namespace]));
function exact(v:unknown,keys:string[]):Record<string,unknown>{const r=object(v);if(Object.keys(r).sort().join()!==keys.sort().join())throw fail();return r;}
function marketPair(storage:NegotiationStorage,value:BrowserSwapSnapshot):void{
 const ledger=object(JSON.parse(storage.document_json));if(typeof value.private_material.signed_context_json!=='string')throw fail();const c=object(JSON.parse(value.private_material.signed_context_json)),order=object(c.order),accept=object(c.accept),entries=ledger.entries as Record<string,unknown>[];
 if(value.trade_id!==object(accept.payload).trade_id||value.agreement_id!==object(accept.payload).agreement_id||ledger.maker_pubkey!==order.author_pubkey||value.private_material.local_author_pubkey!==order.author_pubkey||!same(JSON.parse(ledger.order_json as string),c.order)||!same(JSON.parse(ledger.asset_limits_json as string),c.asset_limits)||!entries.some(e=>e.kind==='Accept'&&same(JSON.parse(e.take_json as string),c.take)&&same(JSON.parse(e.accept_json as string),accept)))throw fail();
 const resolutions=entries.filter(e=>e.kind==='Resolution'&&object(object(JSON.parse(e.record_json as string)).body).trade_id===value.trade_id),checkpoint=value.private_material.inventory_resolution;
 if(!resolutions.length){if(checkpoint!==undefined)throw fail();return;}
 if(resolutions.length!==1||checkpoint===undefined)throw fail();const saved=object(JSON.parse(object(checkpoint).ledger_json as string)),history=saved.entries as Record<string,unknown>[];
 if(!same(history,entries.slice(0,history.length))||!same(history.at(-1),resolutions[0]))throw fail();
}
async function swapRecoverySource(namespace:string,key:CryptoKey,bundle:string):Promise<Record<string,unknown>>{
 if(encoder.encode(bundle).length>2*(MAX+4096+16)+256)throw fail();const e=exact(JSON.parse(bundle),['format','iv','ciphertext']);if(JSON.stringify(canonical(e))!==bundle||e.format!=='purity-browser-recovery-v1'||typeof e.iv!=='string'||!/^[0-9a-f]{24}$/.test(e.iv)||typeof e.ciphertext!=='string'||!/^(?:[0-9a-f]{2})+$/.test(e.ciphertext)||e.ciphertext.length<32||e.ciphertext.length>2*(MAX+4096+16))throw fail();
 const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(e.iv),additionalData:encoder.encode(JSON.stringify(['Purity/BrowserRecovery/v1',namespace]))},key,bytes(e.ciphertext)));
 try{const text=new TextDecoder('utf-8',{fatal:true}).decode(plain),v=exact(JSON.parse(text),['namespace','source_epoch','source_revision','snapshot']);if(JSON.stringify(canonical(v))!==text||v.namespace!==namespace||counter(v.source_epoch)===0n)throw fail();counter(v.source_revision);return v;}finally{plain.fill(0);}
}
export type MarketRecoveryImportRequest=Readonly<{operation:'IMPORT_PAIRED_BROWSER_RECOVERY';order_id:string;namespace:string;maker_pubkey:string;trade_id:string;agreement_id:string;source_order_revision:string;source_swap_revision:string;source_swap_epoch:string;bundle_digest:string;nonce:string;issued_at_utc:string;expires_at_utc:string;funds_authorized:false;inventory_release_authorized:false;recovery_reactivated:false}>;
export type MarketRecoveryImportOptions={clock?:()=>string;signal?:AbortSignal;approve:(request:MarketRecoveryImportRequest)=>boolean|Promise<boolean>};
const recoveryToken=Symbol('paired recovery import owner');
type RecoveryImportOwner={check:()=>void;source:(namespace:string,value:BrowserSwapSnapshot,revision:string,epoch:string)=>void;before:()=>Promise<void>;record:()=>unknown};
export class BrowserOrderRecoveryImportScope{
 #held=true;
 constructor(token:symbol,readonly storage_key:string,readonly signal:AbortSignal,private owner:RecoveryImportOwner){if(token!==recoveryToken)throw fail();}
 check(){if(!this.#held)throw fail();this.owner.check();}
 validateSource(namespace:string,value:BrowserSwapSnapshot,revision:string,epoch:string){this.check();this.owner.source(namespace,value,revision,epoch);}
 async beforeCommit(){this.check();await this.owner.before();this.check();}
 record(){this.check();return this.owner.record();}
 close(){this.#held=false;}
}
export type WalletLedgerRecoverySource={namespace:string;swap_key:Uint8Array;source:unknown;original_source:unknown;initial:BrowserSwapSnapshot};
export type WalletLedgerGroupOptions={workspace_id:string;clock?:()=>string;signal?:AbortSignal;check?:()=>void;owner_check:()=>void};
export type WalletLedgerGroupImportOptions=WalletLedgerGroupOptions & {approve:(request:Readonly<Record<string,unknown>>,signal:AbortSignal)=>boolean|Promise<boolean>};
export type WalletLedgerRecoveryGroup={order:BrowserMakerOrderJournal;swaps:{namespace:string;swap:BrowserSwapJournal;registration:{scope:string;context:string}}[];group_digest:string;unrepresented_trade_ids:string[];recovery_only:true;workspace_migrated:false;source_latestness_verified:false;funds_authorized:false;signing_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;inventory_release_authorized:false;receipt_authorized:false;recovery_reactivated:false};
export type WalletProjectionRecoveryGroup=WalletLedgerRecoveryGroup & {order_source:'sdk-projection';original_order_revision:string;source_order_revision:string;order_revision:string;original_projection_digest:string;source_projection_digest:string};
export type WalletRecoveryGroupTargets={order:unknown;swaps:readonly {namespace:string;source:unknown}[]};
export type WalletRecoveryGroupInspection=Readonly<{format:'purity-wallet-recovery-group-inspection-v1';workspace_id:string;wallet_id:string;parent_session_id:string;order_id:string;group_digest:string;sealed_targets_digest:string;ledger_digest:string;order_source:'wallet-ledger'|'sdk-projection';source_order_revision:string|null;target_order_revision:string;order_revision:string;original_order_revision?:string;original_projection_digest?:string;source_projection_digest?:string;checkpoints:BrowserRecoveryCheckpoint[];sources:{namespace:string;trade_id:string;agreement_id:string;original_checkpoint:BrowserRecoveryCheckpoint;source_checkpoint:BrowserRecoveryCheckpoint;ledger_digest:string}[];registrations:{namespace:string;scope:string;context:string}[];unrepresented_trade_ids:string[];group_history_authenticated:true;source_latestness_verified:false;funds_authorized:false;signing_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false;inventory_release_authorized:false;receipt_authorized:false;recovery_reactivated:false}>;

export class BrowserOrderRecoveryGroupScope extends BrowserOrderRecoveryImportScope{
 readonly namespaces:readonly string[];#staged=new Map<string,unknown>();
 constructor(token:symbol,storage_key:string,signal:AbortSignal,namespaces:readonly string[],owner:RecoveryImportOwner){super(token,storage_key,signal,owner);if(!namespaces.length||namespaces.length>128||new Set(namespaces).size!==namespaces.length||namespaces.some(n=>!/^[0-9a-f]{64}$/.test(n)))throw fail();this.namespaces=Object.freeze([...namespaces].sort());}
 stageRecord(namespace:string,value:unknown):void{this.check();if(!this.namespaces.includes(namespace)||this.#staged.has(namespace))throw fail();this.#staged.set(namespace,structuredClone(value));}
 stagedRecords():readonly {namespace:string;record:unknown}[]{this.check();if(this.#staged.size!==this.namespaces.length)throw fail();return this.namespaces.map(namespace=>({namespace,record:structuredClone(this.#staged.get(namespace))}));}
}
const inventoryToken=Symbol('maker inventory owner');
export class BrowserOrderInventoryScope{
 #held=true;
 constructor(token:symbol,readonly storage_key:string,readonly database_name:string,private owner:{read:()=>Promise<MakerOrderSnapshot>;prepare:(ledger:string,check:()=>void)=>Promise<{previous:unknown;next:unknown}>;check:()=>void;complete:(next:unknown)=>void}){if(token!==inventoryToken)throw fail();}
 check():void{if(!this.#held)throw fail();this.owner.check();}
 read():Promise<MakerOrderSnapshot>{this.check();return this.owner.read();}
 async prepare(ledger:string,check:()=>void){this.check();return this.owner.prepare(ledger,check);}
 complete(next:unknown):void{this.check();this.owner.complete(next);}
 close():void{this.#held=false;}
}
async function importKey(key: Uint8Array): Promise<CryptoKey> {
  const copy = new Uint8Array(key); try { return await crypto.subtle.importKey('raw', copy, 'AES-GCM', false, ['encrypt', 'decrypt']); } finally { copy.fill(0); }
}

export class BrowserMakerOrderJournal {
  #db: IDBDatabase; #key?: CryptoKey; #wasm: MakerOrderVerifier; #clock: () => string; #id: string; #expected?: Sealed; #lastUtc?: bigint;
  #store:string;#storageKey:string;#walletProjection?:{wallet:string;parent:string;check:()=>void};
  private constructor(db: IDBDatabase, id: string, key: CryptoKey, wasm: MakerOrderVerifier, clock?: () => string,legacy=false) {
    this.#db = db; this.#id = id; this.#key = key; this.#wasm = wasm; this.#clock = clock ?? (() => String(Math.floor(Date.now() / 1000)));
    this.#store=legacy?'orders':BROWSER_ORDER_JOURNAL_STORE;this.#storageKey=legacy?id:browserOrderStorageKey(id);db.onversionchange=()=>this.close();
  }
  #active(): CryptoKey { if(this.#walletProjection&&this.#walletProjection.check()!==undefined)throw fail(); if (!this.#key) throw fail(); return this.#key; }
  #now(): string {
    const raw = this.#clock();
    if (typeof raw !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(raw) || BigInt(raw) > 18446744073709551615n || this.#lastUtc !== undefined && BigInt(raw) < this.#lastUtc) throw fail();
    this.#lastUtc = BigInt(raw); return raw;
  }
  #aad(r: Sealed): Uint8Array<ArrayBuffer> { const route=this.#walletProjection;return encoder.encode(JSON.stringify(route?['Purity/BrowserWalletOrderProjection/v1',route.wallet,route.parent,this.#id,r.revision]:['Purity/BrowserOrderJournal/v1', this.#id, r.revision])); }
  async #encrypt(ledger: string, revision: string, attempts: NegotiationAttempt[] = []): Promise<Sealed> {
    const r: Sealed = { format: 'purity-browser-order-journal-v1', id: this.#id, revision, iv: hex(crypto.getRandomValues(new Uint8Array(12))), ciphertext: '' };
    const data = encoder.encode(encodeNegotiationStorage({ document_json: ledger, attempts }));
    try { if (data.length > MAX) throw fail();
      r.ciphertext = hex(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bytes(r.iv), additionalData: this.#aad(r) }, this.#active(), data)));
      this.#active(); return record(r, this.#id);
    } finally { data.fill(0); }
  }
  static #historical(ledger: string, id: string, at: string): NegotiationView {
    const doc = object(JSON.parse(ledger));
    const entry = (doc.entries as Record<string, unknown>[]).find(e => e.kind === 'Accept' && typeof e.accept_json === 'string' && object(JSON.parse(e.accept_json)).event_id + ':ACCEPT' === id);
    if (!entry || typeof entry.recorded_at_utc !== 'string' || BigInt(entry.recorded_at_utc) > BigInt(at)) throw fail();
    return { context_json: JSON.stringify({ order_json: doc.order_json, take_json: entry.take_json, asset_limits_json: doc.asset_limits_json, local_author_pubkey: doc.maker_pubkey }), inner_json: entry.accept_json as string, action_id: id };
  }
  async #decrypt(r: Sealed): Promise<NegotiationStorage> {
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(r.iv), additionalData: this.#aad(r) }, this.#active(), bytes(r.ciphertext)));
    try { this.#active(); if (plain.length > MAX) throw fail(); const now = this.#now(), state = decodeNegotiationStorage(new TextDecoder('utf-8', { fatal: true }).decode(plain), now,
      raw => this.#wasm.validate_browser_order_ledger(raw, now), (doc, id, at) => BrowserMakerOrderJournal.#historical(doc, id, at), this.#wasm);
      if (object(JSON.parse(state.document_json)).order_id !== this.#id) throw fail(); return state;
    } finally { plain.fill(0); }
  }
  async #readRecord(): Promise<Sealed> {
    this.#active();const fence=this.#db.name===BROWSER_ORDER_JOURNAL_DB&&!this.#walletProjection?await legacyFence(this.#id,false):null;if(fence&&!fence.fenced)throw fail();
    const row=await readRow(this.#db,this.#store,this.#storageKey),r=record(row.value,this.#id);this.#active();
    if(fence?.source){if(counter(r.revision)<counter(fence.source.revision))throw fail();retained(await this.#decrypt(fence.source),await this.#decrypt(r));}
    return r;
  }
  async #cas(previous: Sealed | undefined, next: Sealed, validate?: () => void): Promise<void> {
    this.#active(); await new Promise<void>((resolve, reject) => {
      const t = this.#db.transaction(this.#store, 'readwrite', { durability: 'strict' });
      if (t.durability !== 'strict') { t.abort(); reject(fail()); return; }
      const store = t.objectStore(this.#store), present = store.getKey(this.#storageKey), r = store.get(this.#storageKey);
      r.onsuccess = () => { try {
        this.#active(); validate?.();
        if (previous === undefined ? present.result !== undefined : JSON.stringify(record(r.result, this.#id)) !== JSON.stringify(previous)) { t.abort(); return; }
        const put = store.put(next, this.#storageKey); put.onsuccess = () => { try { this.#active(); validate?.(); } catch { t.abort(); } };
      } catch { t.abort(); } };
      t.oncomplete = () => resolve(); t.onabort = () => reject(fail());
    });
  }
  static async openWalletProjection(wallet:string,parent:string,ledger:string,key:CryptoKey,wasm:MakerOrderVerifier,options:{clock:()=>string;check:()=>void}):Promise<BrowserMakerOrderJournal>{
    if(!isSecureContext||!navigator.locks||!indexedDB||!crypto.subtle||![wallet,parent].every(v=>/^[0-9a-f]{64}$/.test(v))||!(key instanceof CryptoKey)||key.extractable||key.type!=='secret'||key.algorithm.name!=='AES-GCM'||(key.algorithm as AesKeyAlgorithm).length!==256||key.usages.slice().sort().join()!=='decrypt,encrypt'||typeof options?.clock!=='function'||typeof options.check!=='function')throw fail();
    const {clock,check}=options;const id=object(JSON.parse(ledger)).order_id;if(typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id))throw fail();
    const owner=new BrowserMakerOrderJournal(await database(),id,key,wasm,clock);owner.#walletProjection={wallet,parent,check};owner.#storageKey='wallet-order:'+wallet+'/'+parent+'/'+id;
    try{return await navigator.locks.request(owner.#lock(),{mode:'exclusive'},async()=>{
      owner.#active();if(wasm.validate_browser_order_ledger(ledger,owner.#now())!==ledger)throw fail();const row=await readRow(owner.#db,owner.#store,owner.#storageKey);owner.#active();
      if(row.present){const previous=record(row.value,id),storage=await owner.#decrypt(previous);if(storage.document_json===ledger){owner.#expected=previous;return owner;}
        retained(storage,{document_json:ledger,attempts:storage.attempts});const revision=counter(previous.revision)+1n;if(revision>1048575n)throw fail();const next=await owner.#encrypt(ledger,String(revision),storage.attempts);await owner.#cas(previous,next,()=>{if(wasm.validate_browser_order_ledger(ledger,owner.#now())!==ledger)throw fail();});owner.#active();owner.#expected=next;return owner;
      }
      const next=await owner.#encrypt(ledger,'1');await owner.#cas(undefined,next,()=>{if(wasm.validate_browser_order_ledger(ledger,owner.#now())!==ledger)throw fail();});owner.#active();owner.#expected=next;return owner;
    });}catch(e){owner.close();throw e;}
  }
  static async create(order: string, limits: string, maker: string, keyBytes: Uint8Array, wasm: MakerOrderVerifier, options: { clock?: () => string } = {}): Promise<BrowserMakerOrderJournal> {
    const clock = options.clock ?? (() => String(Math.floor(Date.now() / 1000)));
    const createdAt = clock(), ledger = wasm.create_browser_order_ledger(order, limits, maker, createdAt), id = object(JSON.parse(ledger)).order_id as string;
    capable(id, keyBytes); const key = await importKey(keyBytes), db = await database(), journal = new BrowserMakerOrderJournal(db, id, key, wasm, clock);
    journal.#lastUtc = BigInt(createdAt);
    try { await navigator.locks.request(journal.#lock(), { mode: 'exclusive' }, async () => {
      const fence=await legacyFence(id,true);if(!fence.fenced||fence.source!==null)throw fail();
      const next = await journal.#encrypt(ledger, '0'); await journal.#cas(undefined, next, () => { wasm.create_browser_order_ledger(order, limits, maker, journal.#now()); }); journal.#expected = next;
    }); return journal; } catch (e) { journal.close(); throw e; }
  }
  static async open(id: string, keyBytes: Uint8Array, wasm: MakerOrderVerifier, options: { clock?: () => string } = {}): Promise<BrowserMakerOrderJournal> {
    capable(id, keyBytes); const key = await importKey(keyBytes);
    const db=await database();
    const present=await new Promise<boolean>((resolve,reject)=>{const t=db.transaction('journals'),r=t.objectStore('journals').getKey(browserOrderStorageKey(id));t.oncomplete=()=>resolve(r.result!==undefined);t.onabort=()=>reject(fail());});
    if(present){let fence;try{fence=await legacyFence(id,false);}catch(e){db.close();throw e;}if(fence.fenced)return new BrowserMakerOrderJournal(db,id,key,wasm,options.clock);
      const legacy=await legacyDatabase();try{record((await readRow(legacy,'orders',id)).value,id);}catch(e){legacy.close();db.close();throw e;}db.close();return new BrowserMakerOrderJournal(legacy,id,key,wasm,options.clock,true);}
    db.close();return new BrowserMakerOrderJournal(await legacyDatabase(),id,key,wasm,options.clock,true);
  }
  static async migrateLegacy(id:string,keyBytes:Uint8Array,wasm:MakerOrderVerifier,options:LegacyOrderMigrationOptions):Promise<BrowserMakerOrderJournal|null>{
    capable(id,keyBytes);const {clock,signal,approve}=options;if(typeof approve!=='function')throw fail();const key=await importKey(keyBytes),legacy=new BrowserMakerOrderJournal(await legacyDatabase(),id,key,wasm,clock,true);let shared:IDBDatabase;try{shared=await database();}catch(e){legacy.close();throw e;}let adopted=false;
    try{return await navigator.locks.request(legacy.#lock(),{mode:'exclusive'},async()=>{
      const started=performance.now(),at=BigInt(legacy.#now());if(signal?.aborted)throw fail();
      const original=await readRow(legacy.#db,'orders',id),source=migrationSource(original.value,id);
      if(source){const owner=new BrowserMakerOrderJournal(shared,id,key,wasm,clock);try{await owner.read();adopted=true;return owner;}catch(e){owner.close();throw e;}}
      const previous=record(original.value,id),storage=await legacy.#decrypt(previous),target=await readRow(shared,'journals',browserOrderStorageKey(id));
      if(target.present){const staged=record(target.value,id);if(counter(staged.revision)>counter(previous.revision))throw fail();retained(await legacy.#decrypt(staged),storage);}
      if(at>18446744073709551585n)throw fail();
      const stop=new AbortController(),cancel=()=>stop.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();const timer=setTimeout(cancel,Math.max(0,30000-(performance.now()-started)));
      const check=()=>{legacy.#active();const now=BigInt(legacy.#now());if(stop.signal.aborted||now>at+30n||performance.now()-started>=30000)throw fail();};
      const refresh=async()=>{check();if(!same((await readRow(legacy.#db,'orders',id)).value,previous))throw fail();const actual=await readRow(shared,'journals',browserOrderStorageKey(id));check();if(actual.present!==target.present||!same(actual.value,target.value))throw fail();await legacy.#decrypt(previous);check();};
      try{
        check();const request:LegacyOrderMigrationRequest=Object.freeze({operation:'MIGRATE_LEGACY_ORDER_STORAGE',order_id:id,maker_pubkey:object(JSON.parse(storage.document_json)).maker_pubkey as string,source_revision:previous.revision,source_digest:await migrationDigest(previous),target_digest:target.present?await migrationDigest(target.value):null,nonce:hex(crypto.getRandomValues(new Uint8Array(32))),issued_at_utc:String(at),expires_at_utc:String(at+30n),inventory_release_authorized:false,funds_authorized:false,recovery_reactivated:false});await refresh();
        let rejectAbort:()=>void=()=>{};const aborted=new Promise<never>((_resolve,reject)=>rejectAbort=()=>reject(fail()));stop.signal.addEventListener('abort',rejectAbort,{once:true});if(stop.signal.aborted)rejectAbort();let approved:unknown;
        try{approved=await Promise.race([Promise.resolve().then(()=>{check();return approve(request);}),aborted]);}finally{stop.signal.removeEventListener('abort',rejectAbort);}
        await refresh();if(typeof approved!=='boolean')throw fail();if(!approved)return null;
        await new Promise<void>((resolve,reject)=>{
          const t=shared.transaction('journals','readwrite',{durability:'strict'});if(t.durability!=='strict'){t.abort();reject(fail());return;}const store=t.objectStore('journals'),p=store.getKey(browserOrderStorageKey(id)),r=store.get(browserOrderStorageKey(id));
          r.onsuccess=()=>{try{check();if((p.result!==undefined)!==target.present||!same(r.result,target.value)){t.abort();return;}const put=store.put(previous,browserOrderStorageKey(id));put.onsuccess=()=>{try{check();}catch{t.abort();}};}catch{t.abort();}};t.oncomplete=()=>resolve();t.onabort=()=>reject(fail());
        });
        check();if(!same((await readRow(shared,'journals',browserOrderStorageKey(id))).value,previous))throw fail();check();
        await new Promise<void>((resolve,reject)=>{
          const t=legacy.#db.transaction('orders','readwrite',{durability:'strict'});if(t.durability!=='strict'){t.abort();reject(fail());return;}const store=t.objectStore('orders'),r=store.get(id);
          r.onsuccess=()=>{try{check();if(!same(r.result,previous)){t.abort();return;}const put=store.put({format:'purity-browser-order-migrated-v1',id,target:BROWSER_ORDER_JOURNAL_DB,source_record:previous},id);put.onsuccess=()=>{try{check();}catch{t.abort();}};}catch{t.abort();}};t.oncomplete=()=>resolve();t.onabort=()=>reject(fail());
        });
        check();const owner=new BrowserMakerOrderJournal(shared,id,key,wasm,clock);try{await owner.read();check();adopted=true;return owner;}catch(e){owner.close();throw e;}
      }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);stop.abort();}
    });}finally{legacy.close();if(!adopted)shared.close();}
  }
  async exportPairedRecovery(swap:BrowserSwapJournal,backupKeyBytes:Uint8Array):Promise<string>{
    capable(this.#id,backupKeyBytes);this.#active();if(!(swap instanceof BrowserSwapJournal))throw fail();const backupKey=await importKey(backupKeyBytes),namespace=BrowserSwapJournal.prototype.recoveryNamespace.call(swap);
    return navigator.locks.request(this.#lock(),{mode:'exclusive'},async()=>{
      const previous=await this.#readRecord();if(counter(previous.revision)===1048575n)throw fail();const storage=await this.#decrypt(previous),bundle=await BrowserSwapJournal.prototype.exportRecovery.call(swap,backupKeyBytes),source=await swapRecoverySource(namespace,backupKey,bundle);marketPair(storage,source.snapshot as BrowserSwapSnapshot);
      const data=encoder.encode(JSON.stringify(canonical({order_id:this.#id,namespace,source_revision:previous.revision,storage,swap_bundle:bundle}))),iv=crypto.getRandomValues(new Uint8Array(12));
      try{if(data.length>MARKET_MAX)throw fail();const ciphertext=hex(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:marketAad(this.#id,namespace)},backupKey,data)));this.#active();if(!same(await this.#readRecord(),previous))throw fail();return JSON.stringify(canonical({format:'purity-browser-market-recovery-v1',iv:hex(iv),ciphertext}));}finally{data.fill(0);}
    });
  }
  static async importPairedRecovery(orderId:string,namespace:string,orderKeyBytes:Uint8Array,swapKeyBytes:Uint8Array,backupKeyBytes:Uint8Array,bundle:string,wasm:MakerOrderVerifier & EmergencyRefundVerifier,options:MarketRecoveryImportOptions):Promise<{order:BrowserMakerOrderJournal;swap:BrowserSwapJournal}|null>{
    const started=performance.now(),{clock,signal,approve}=options;capable(orderId,orderKeyBytes);capable(namespace,swapKeyBytes);capable(orderId,backupKeyBytes);if(typeof approve!=='function'||typeof bundle!=='string'||encoder.encode(bundle).length>2*(MARKET_MAX+16)+256)throw fail();
    const e=exact(JSON.parse(bundle),['format','iv','ciphertext']);if(JSON.stringify(canonical(e))!==bundle||e.format!=='purity-browser-market-recovery-v1'||typeof e.iv!=='string'||!/^[0-9a-f]{24}$/.test(e.iv)||typeof e.ciphertext!=='string'||e.ciphertext.length<32||e.ciphertext.length>2*(MARKET_MAX+16)||!/^(?:[0-9a-f]{2})+$/.test(e.ciphertext))throw fail();
    const backupKey=await importKey(backupKeyBytes),orderKey=await importKey(orderKeyBytes);let data:Uint8Array<ArrayBuffer>|undefined,payload:Record<string,unknown>;
    try{data=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(e.iv),additionalData:marketAad(orderId,namespace)},backupKey,bytes(e.ciphertext)));const text=new TextDecoder('utf-8',{fatal:true}).decode(data);payload=exact(JSON.parse(text),['order_id','namespace','source_revision','storage','swap_bundle']);if(JSON.stringify(canonical(payload))!==text||payload.order_id!==orderId||payload.namespace!==namespace||typeof payload.swap_bundle!=='string'||counter(payload.source_revision)===1048575n)throw fail();}finally{data?.fill(0);}
    const owner=new BrowserMakerOrderJournal(await database(),orderId,orderKey,wasm,clock);let at:bigint;try{at=BigInt(owner.#now());}catch(e){owner.close();throw e;}let adopted=false,refused=false,scope:BrowserOrderRecoveryImportScope|undefined;
    const stop=new AbortController(),cancel=()=>stop.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();const timer=setTimeout(cancel,Math.max(0,30000-(performance.now()-started)));
    const check=()=>{owner.#active();const now=BigInt(owner.#now());if(at>18446744073709551585n||now>at+30n||stop.signal.aborted||performance.now()-started>=30000)throw fail();};
    try{return await navigator.locks.request(owner.#lock(),{mode:'exclusive',signal:stop.signal},async()=>{
      check();const raw=exact(payload.storage,['document_json','attempts']);if(typeof raw.document_json!=='string'||!Array.isArray(raw.attempts))throw fail();const storage=decodeNegotiationStorage(encodeNegotiationStorage(raw as NegotiationStorage),owner.#now(),doc=>wasm.validate_browser_order_ledger(doc,owner.#now()),(doc,id,utc)=>BrowserMakerOrderJournal.#historical(doc,id,utc),wasm);if(object(JSON.parse(storage.document_json)).order_id!==orderId)throw fail();
      const revision=payload.source_revision as string,original=await owner.#encrypt(storage.document_json,revision,storage.attempts),next=await owner.#encrypt(storage.document_json,String(counter(revision)+1n),storage.attempts);let source:BrowserSwapSnapshot,sourceRevision:string,sourceEpoch:string;
      const absent=async()=>{check();if((await readRow(owner.#db,'journals',owner.#storageKey)).present||(await readRow(owner.#db,'journals',namespace)).present)throw fail();check();};await absent();
      scope=new BrowserOrderRecoveryImportScope(recoveryToken,owner.#storageKey,stop.signal,{check,record:()=>next,source:(id,value,rev,epoch)=>{if(id!==namespace)throw fail();marketPair(storage,value);source=value;sourceRevision=rev;sourceEpoch=epoch;},before:async()=>{
        check();await absent();const sourceLedger=object(JSON.parse(storage.document_json));const request:MarketRecoveryImportRequest=Object.freeze({operation:'IMPORT_PAIRED_BROWSER_RECOVERY',order_id:orderId,namespace,maker_pubkey:sourceLedger.maker_pubkey as string,trade_id:source.trade_id,agreement_id:source.agreement_id,source_order_revision:revision,source_swap_revision:sourceRevision,source_swap_epoch:sourceEpoch,bundle_digest:await migrationDigest(bundle,'Purity/BrowserMarketRecoveryEnvelope/v1'),nonce:hex(crypto.getRandomValues(new Uint8Array(32))),issued_at_utc:String(at),expires_at_utc:String(at+30n),funds_authorized:false,inventory_release_authorized:false,recovery_reactivated:false});check();
        let rejectAbort=()=>{};const aborted=new Promise<never>((_r,reject)=>rejectAbort=()=>reject(fail()));stop.signal.addEventListener('abort',rejectAbort,{once:true});if(stop.signal.aborted)rejectAbort();let approved:unknown;
        try{approved=await Promise.race([Promise.resolve().then(()=>{check();return approve(request);}),aborted]);}finally{stop.signal.removeEventListener('abort',rejectAbort);}check();if(typeof approved!=='boolean')throw fail();if(!approved){refused=true;throw fail();}await absent();
        const old=await legacyDatabase();try{const row=await readRow(old,'orders',orderId),saved=migrationSource(row.value,orderId),fence={format:'purity-browser-order-storage-fence-v1',id:orderId,target:BROWSER_ORDER_JOURNAL_DB};
          if(saved){if(saved.revision!==revision||!same(await owner.#decrypt(saved),storage))throw fail();check();return;}
          if(row.present&&!same(row.value,fence))throw fail();
          await new Promise<void>((resolve,reject)=>{const t=old.transaction('orders','readwrite',{durability:'strict'});if(t.durability!=='strict'){t.abort();reject(fail());return;}const s=t.objectStore('orders'),p=s.getKey(orderId),r=s.get(orderId);r.onsuccess=()=>{try{check();if((p.result!==undefined)!==row.present||!same(r.result,row.value)){t.abort();return;}const put=s.put({format:'purity-browser-order-migrated-v1',id:orderId,target:BROWSER_ORDER_JOURNAL_DB,source_record:original},orderId);put.onsuccess=()=>{try{check();}catch{t.abort();}};}catch{t.abort();}};t.oncomplete=()=>resolve();t.onabort=()=>reject(fail());});check();
        }finally{old.close();}
      }});
      const swap=await BrowserSwapJournal.importRecovery(namespace,swapKeyBytes,backupKeyBytes,payload.swap_bundle as string,wasm,{check,pair:scope});
      try{check();await owner.read();check();adopted=true;return {order:owner,swap};}catch(e){swap.close();throw e;}
    });}catch(e){if(refused)return null;throw e;}finally{scope?.close();clearTimeout(timer);signal?.removeEventListener('abort',cancel);stop.abort();if(!adopted)owner.close();}
  }
  static async #ledgerDigest(wallet:string,parent:string,id:string,ledger:string):Promise<string>{const plain=encoder.encode(canonicalJson(['Purity/WalletRecoveryLedger/v1',wallet,parent,id,ledger]));try{return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',plain)));}finally{plain.fill(0);}}
  static async #projectionStorage(wallet:string,parent:string,id:string,key:CryptoKey,source:Sealed,wasm:MakerOrderVerifier,clock:()=>string,check:()=>void):Promise<NegotiationStorage>{const raw=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(source.iv),additionalData:encoder.encode(JSON.stringify(['Purity/BrowserWalletOrderProjection/v1',wallet,parent,id,source.revision]))},key,bytes(source.ciphertext)));try{check();if(raw.length>MAX)throw fail();const now=clock();if(typeof now!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(now)||BigInt(now)>18446744073709551615n)throw fail();const storage=decodeNegotiationStorage(new TextDecoder('utf-8',{fatal:true}).decode(raw),now,ledger=>wasm.validate_browser_order_ledger(ledger,now),(doc,action,at)=>BrowserMakerOrderJournal.#historical(doc,action,at),wasm);if(object(JSON.parse(storage.document_json)).order_id!==id)throw fail();check();return storage;}finally{raw.fill(0);}}
  static async inspectWalletLedgerPair(wallet:string,parent:string,id:string,ledger:string,original:BrowserSwapSnapshot,current:BrowserSwapSnapshot,wasm:MakerOrderVerifier,options:{clock?:()=>string;check?:()=>void}={}){
    const before=structuredClone(original),after=structuredClone(current),clock=options.clock??(()=>String(Math.floor(Date.now()/1000))),guard=options.check,captured=Object.freeze(Object.fromEntries(Object.entries(wasm).filter(([,v])=>typeof v==='function'))) as unknown as MakerOrderVerifier,check=()=>{if(guard?.()!==undefined)throw fail();};check();if(![wallet,parent,id].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||typeof ledger!=='string'||encoder.encode(ledger).length>MAX||before.trade_id!==after.trade_id||before.agreement_id!==after.agreement_id)throw fail();const now=clock();if(typeof now!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(now)||BigInt(now)>18446744073709551615n)throw fail();const checked=captured.validate_browser_order_ledger(ledger,now);if(checked!==ledger||object(JSON.parse(checked)).order_id!==id)throw fail();const storage={document_json:checked,attempts:[]};marketPair(storage,before);marketPair(storage,after);const digest=await this.#ledgerDigest(wallet,parent,id,checked);check();return Object.freeze({wallet_id:wallet,parent_session_id:parent,order_id:id,ledger_digest:digest,entries:(object(JSON.parse(checked)).entries as unknown[]).length,ledger_validated:true as const,order_projection_present:false as const,source_pair_matches:true as const,swap_pair_matches:true as const,source_latestness_verified:false as const,funds_authorized:false as const,signing_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const,recovery_reactivated:false as const});
  }
  static async inspectWalletLedgerProjectionHistory(wallet:string,parent:string,id:string,key:CryptoKey,ledger:string,current:unknown,wasm:MakerOrderVerifier,options:{clock?:()=>string;check?:()=>void;include_obligations?:boolean}={}){
    const target=record(structuredClone(current),id),clock=options.clock??(()=>String(Math.floor(Date.now()/1000))),guard=options.check,includeObligations=options.include_obligations,captured=Object.freeze(Object.fromEntries(Object.entries(wasm).filter(([,v])=>typeof v==='function'))) as unknown as MakerOrderVerifier,check=()=>{if(guard?.()!==undefined)throw fail();};check();
    if(includeObligations!==undefined&&typeof includeObligations!=='boolean'||![wallet,parent,id].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||typeof ledger!=='string'||encoder.encode(ledger).length>MAX||!(key instanceof CryptoKey)||key.extractable||key.type!=='secret'||key.algorithm.name!=='AES-GCM'||(key.algorithm as AesKeyAlgorithm).length!==256||key.usages.slice().sort().join()!=='decrypt,encrypt')throw fail();let last:bigint|undefined;
    const tracked=()=>{const now=clock();if(typeof now!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(now)||BigInt(now)>18446744073709551615n||last!==undefined&&BigInt(now)<last)throw fail();last=BigInt(now);return now;},now=tracked(),before=captured.validate_browser_order_ledger(ledger,now);if(before!==ledger||object(JSON.parse(before)).order_id!==id)throw fail();
    const next=await this.#projectionStorage(wallet,parent,id,key,target,captured,tracked,check);retained({document_json:before,attempts:[]},next);const digest=await this.#ledgerDigest(wallet,parent,id,before);check();return Object.freeze({wallet_id:wallet,parent_session_id:parent,order_id:id,source_ledger_digest:digest,order_revision:target.revision,entries:(object(JSON.parse(next.document_json)).entries as unknown[]).length,...(includeObligations?{transport_attempts:next.attempts.length,unresolved_transport_attempts:next.attempts.filter(a=>a.delivery===null||a.delivery.ack_json===null).length}:{}),ledger_history_retained:true as const,source_latestness_verified:false as const,funds_authorized:false as const,signing_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const,recovery_reactivated:false as const});
  }
  static async inspectWalletLedgerProjectionPair(wallet:string,parent:string,id:string,key:CryptoKey,ledger:string,originalSnapshot:BrowserSwapSnapshot,currentProjection:unknown,currentSnapshot:BrowserSwapSnapshot,wasm:MakerOrderVerifier,options:{clock?:()=>string;check?:()=>void}={}){
    const target=record(structuredClone(currentProjection),id),before=structuredClone(originalSnapshot),after=structuredClone(currentSnapshot),clock=options.clock??(()=>String(Math.floor(Date.now()/1000))),guard=options.check,captured=Object.freeze(Object.fromEntries(Object.entries(wasm).filter(([,v])=>typeof v==='function'))) as unknown as MakerOrderVerifier,check=()=>{if(guard?.()!==undefined)throw fail();};check();
    if(![wallet,parent,id].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||typeof ledger!=='string'||encoder.encode(ledger).length>MAX||!(key instanceof CryptoKey)||key.extractable||key.type!=='secret'||key.algorithm.name!=='AES-GCM'||(key.algorithm as AesKeyAlgorithm).length!==256||key.usages.slice().sort().join()!=='decrypt,encrypt'||before.trade_id!==after.trade_id||before.agreement_id!==after.agreement_id)throw fail();let last:bigint|undefined;
    const tracked=()=>{const now=clock();if(typeof now!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(now)||BigInt(now)>18446744073709551615n||last!==undefined&&BigInt(now)<last)throw fail();last=BigInt(now);return now;},now=tracked(),validated=captured.validate_browser_order_ledger(ledger,now);if(validated!==ledger||object(JSON.parse(validated)).order_id!==id)throw fail();
    const original={document_json:validated,attempts:[]};marketPair(original,before);const context=object(JSON.parse(before.private_material.signed_context_json as string)),accepted=object(object(context.accept).payload);if(!same(context,JSON.parse(after.private_material.signed_context_json as string))||before.trade_id!==accepted.trade_id||before.agreement_id!==accepted.agreement_id)throw fail();const next=await this.#projectionStorage(wallet,parent,id,key,target,captured,tracked,check);retained(original,next);marketPair(next,after);const digest=await this.#ledgerDigest(wallet,parent,id,validated);tracked();check();return Object.freeze({format:'purity-wallet-ledger-projection-pair-v1' as const,wallet_id:wallet,parent_session_id:parent,order_id:id,storage_key:'wallet-order:'+wallet+'/'+parent+'/'+id,source_ledger_digest:digest,source_order_revision:null,order_revision:target.revision,entries:(object(JSON.parse(next.document_json)).entries as unknown[]).length,transport_attempts:next.attempts.length,unresolved_transport_attempts:next.attempts.filter(a=>a.delivery===null||a.delivery.ack_json===null).length,ledger_validated:true as const,ledger_history_retained:true as const,source_pair_matches:true as const,swap_pair_matches:true as const,order_history_authenticated:true as const,source_latestness_verified:false as const,funds_authorized:false as const,signing_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const,recovery_reactivated:false as const});
  }
  static async inspectWalletProjectionHistory(wallet:string,parent:string,id:string,key:CryptoKey,original:unknown,current:unknown,wasm:MakerOrderVerifier,options:{clock?:()=>string;check?:()=>void}={}){
    const before=record(structuredClone(original),id),after=record(structuredClone(current),id),clock=options.clock??(()=>String(Math.floor(Date.now()/1000))),guard=options.check,captured=Object.freeze(Object.fromEntries(Object.entries(wasm).filter(([,v])=>typeof v==='function'))) as unknown as MakerOrderVerifier,check=()=>{if(guard?.()!==undefined)throw fail();};check();
    if(![wallet,parent,id].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||!(key instanceof CryptoKey)||key.extractable||key.type!=='secret'||key.algorithm.name!=='AES-GCM'||(key.algorithm as AesKeyAlgorithm).length!==256||key.usages.slice().sort().join()!=='decrypt,encrypt'||counter(after.revision)<counter(before.revision)||after.revision===before.revision&&!same(before,after))throw fail();let last:bigint|undefined;
    const tracked=()=>{const now=clock();if(typeof now!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(now)||BigInt(now)>18446744073709551615n||last!==undefined&&BigInt(now)<last)throw fail();last=BigInt(now);return now;},decode=(r:Sealed)=>this.#projectionStorage(wallet,parent,id,key,r,captured,tracked,check);
    const old=await decode(before),next=same(before,after)?old:await decode(after);retained(old,next);check();return Object.freeze({wallet_id:wallet,parent_session_id:parent,order_id:id,storage_key:'wallet-order:'+wallet+'/'+parent+'/'+id,source_order_revision:before.revision,order_revision:after.revision,order_continuation:old===next?'unchanged' as const:'extended' as const,entries:(object(JSON.parse(next.document_json)).entries as unknown[]).length,transport_attempts:next.attempts.length,order_history_authenticated:true as const,source_latestness_verified:false as const,funds_authorized:false as const,signing_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const,recovery_reactivated:false as const});
  }
  static async inspectWalletProjectionPair(wallet:string,parent:string,id:string,key:CryptoKey,original:unknown,current:unknown,value:BrowserSwapSnapshot,wasm:MakerOrderVerifier,options:{clock?:()=>string;check?:()=>void}={}){
    const before=record(structuredClone(original),id),after=record(structuredClone(current),id),snapshot=structuredClone(value),clock=options.clock??(()=>String(Math.floor(Date.now()/1000))),guard=options.check,captured=Object.freeze(Object.fromEntries(Object.entries(wasm).filter(([,v])=>typeof v==='function'))) as unknown as MakerOrderVerifier,check=()=>{if(guard?.()!==undefined)throw fail();};check();
    if(![wallet,parent,id].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||!(key instanceof CryptoKey)||key.extractable||key.type!=='secret'||key.algorithm.name!=='AES-GCM'||(key.algorithm as AesKeyAlgorithm).length!==256||key.usages.slice().sort().join()!=='decrypt,encrypt'||counter(after.revision)<counter(before.revision)||after.revision===before.revision&&!same(before,after))throw fail();let last:bigint|undefined;
    const tracked=()=>{const now=clock();if(typeof now!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(now)||BigInt(now)>18446744073709551615n||last!==undefined&&BigInt(now)<last)throw fail();last=BigInt(now);return now;},decode=(r:Sealed)=>this.#projectionStorage(wallet,parent,id,key,r,captured,tracked,check);
    const old=await decode(before),next=same(before,after)?old:await decode(after);retained(old,next);marketPair(next,snapshot);check();return Object.freeze({wallet_id:wallet,parent_session_id:parent,order_id:id,storage_key:'wallet-order:'+wallet+'/'+parent+'/'+id,source_order_revision:before.revision,order_revision:after.revision,order_continuation:old===next?'unchanged' as const:'extended' as const,entries:(object(JSON.parse(next.document_json)).entries as unknown[]).length,transport_attempts:next.attempts.length,order_history_authenticated:true as const,swap_pair_matches:true as const,source_latestness_verified:false as const,funds_authorized:false as const,signing_authorized:false as const,broadcast_authorized:false as const,secret_exposure_authorized:false as const,inventory_release_authorized:false as const,receipt_authorized:false as const,recovery_reactivated:false as const});
  }
  static async openRecoveredWalletProjection(wallet:string,parent:string,id:string,key:CryptoKey,wasm:MakerOrderVerifier,options:{clock:()=>string;check:()=>void;expected_source:unknown}):Promise<BrowserMakerOrderJournal>{
    if(![wallet,parent,id].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||!(key instanceof CryptoKey)||key.extractable||key.type!=='secret'||key.algorithm.name!=='AES-GCM'||(key.algorithm as AesKeyAlgorithm).length!==256||key.usages.slice().sort().join()!=='decrypt,encrypt')throw fail();const owner=new BrowserMakerOrderJournal(await database(),id,key,wasm,options.clock);owner.#walletProjection={wallet,parent,check:options.check};owner.#storageKey='wallet-order:'+wallet+'/'+parent+'/'+id;try{const source=record(structuredClone(options.expected_source),id),current=await owner.#readRecord();if(counter(current.revision)<=counter(source.revision))throw fail();retained(await owner.#decrypt(source),await owner.#decrypt(current));await owner.read();return owner;}catch(e){owner.close();throw e;}
  }
  static async inspectWalletRecoveryGroup(wallet:string,parent:string,id:string,key:CryptoKey,ledger:string,sources:readonly WalletLedgerRecoverySource[],targets:WalletRecoveryGroupTargets,wasm:MakerOrderVerifier & EmergencyRefundVerifier,options:Omit<WalletLedgerGroupOptions,'owner_check'> & {projection?:{original:unknown;current:unknown}}):Promise<WalletRecoveryGroupInspection>{
    const {workspace_id,clock,signal,check,projection}=options;if(!targets||typeof targets!=='object'||Array.isArray(targets))throw fail();return this.#recoverWalletLedgerGroup(wallet,parent,id,key,ledger,sources,wasm,{workspace_id,clock,signal,check,owner_check:()=>{}},false,projection,targets) as Promise<WalletRecoveryGroupInspection>;
  }
  static async #inspectRecoveryGroupTargets(wallet:string,parent:string,id:string,key:CryptoKey,sources:readonly WalletLedgerRecoverySource[],targets:WalletRecoveryGroupTargets,storage:NegotiationStorage,targetRevision:string,registrations:ReadonlyMap<string,{scope:string;context:string}>,wasm:MakerOrderVerifier & EmergencyRefundVerifier,clock:()=>string,check:()=>void){
    check();if(!targets||typeof targets!=='object'||Array.isArray(targets)||Object.keys(targets).sort().join()!=='order,swaps'||!Array.isArray(targets.swaps)||targets.swaps.length!==sources.length)throw fail();const members=new Map<string,unknown>();for(const row of targets.swaps){if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).sort().join()!=='namespace,source'||typeof row.namespace!=='string'||!registrations.has(row.namespace)||members.has(row.namespace)||row.source==null)throw fail();members.set(row.namespace,row.source);}
    const target=record(targets.order,id),current=await this.#projectionStorage(wallet,parent,id,key,target,wasm,clock,check);if(counter(target.revision)<counter(targetRevision))throw fail();retained(storage,current);if(target.revision===targetRevision&&!same(current,storage))throw fail();const checkpoints:BrowserRecoveryCheckpoint[]=[];
    for(const s of sources){const raw=members.get(s.namespace),continuation=await BrowserSwapJournal.inspectSealedRecoveryContinuation(s.namespace,s.swap_key,raw,s.initial,wasm,{original_source:s.source,registration:registrations.get(s.namespace)!,retain_history:true,check});if(continuation.continuation!=='registered'||continuation.history_retained!==true||!continuation.source_recovery_only)throw fail();await BrowserSwapJournal.inspectSealedRecoveryWalletLedger(s.namespace,s.swap_key,raw,s.initial,wasm,{wallet_id:wallet,parent_session_id:parent,order_id:id,ledger_json:current.document_json,original_swap:raw,clock,check});checkpoints.push(continuation.checkpoint);check();}return {order_revision:target.revision,checkpoints};
  }
  static importWalletProjectionGroup(wallet:string,parent:string,id:string,key:CryptoKey,original:unknown,current:unknown,sources:readonly WalletLedgerRecoverySource[],wasm:MakerOrderVerifier & EmergencyRefundVerifier,options:WalletLedgerGroupImportOptions):Promise<WalletProjectionRecoveryGroup|null>{return this.#recoverWalletLedgerGroup(wallet,parent,id,key,'',sources,wasm,options,true,{original,current}) as Promise<WalletProjectionRecoveryGroup|null>;}
  static async openWalletProjectionGroup(wallet:string,parent:string,id:string,key:CryptoKey,original:unknown,current:unknown,sources:readonly WalletLedgerRecoverySource[],wasm:MakerOrderVerifier & EmergencyRefundVerifier,options:WalletLedgerGroupOptions):Promise<WalletProjectionRecoveryGroup>{const result=await this.#recoverWalletLedgerGroup(wallet,parent,id,key,'',sources,wasm,options,false,{original,current});if(!result)throw fail();return result as WalletProjectionRecoveryGroup;}
  static importWalletLedgerGroup(wallet:string,parent:string,id:string,key:CryptoKey,ledger:string,sources:readonly WalletLedgerRecoverySource[],wasm:MakerOrderVerifier & EmergencyRefundVerifier,options:WalletLedgerGroupImportOptions):Promise<WalletLedgerRecoveryGroup|null>{return this.#recoverWalletLedgerGroup(wallet,parent,id,key,ledger,sources,wasm,options,true) as Promise<WalletLedgerRecoveryGroup|null>;}
  static async openWalletLedgerGroup(wallet:string,parent:string,id:string,key:CryptoKey,ledger:string,sources:readonly WalletLedgerRecoverySource[],wasm:MakerOrderVerifier & EmergencyRefundVerifier,options:WalletLedgerGroupOptions):Promise<WalletLedgerRecoveryGroup>{const result=await this.#recoverWalletLedgerGroup(wallet,parent,id,key,ledger,sources,wasm,options,false);if(!result)throw fail();return result as WalletLedgerRecoveryGroup;}
  static async #recoverWalletLedgerGroup(wallet:string,parent:string,id:string,key:CryptoKey,ledger:string,input:readonly WalletLedgerRecoverySource[],wasm:MakerOrderVerifier & EmergencyRefundVerifier,options:WalletLedgerGroupOptions|WalletLedgerGroupImportOptions,importing:boolean,projection?:{original:unknown;current:unknown},inspection?:WalletRecoveryGroupTargets):Promise<WalletLedgerRecoveryGroup|WalletRecoveryGroupInspection|null>{
    const started=performance.now(),inspectedTargets=inspection===undefined?undefined:structuredClone(inspection),projected=projection===undefined?undefined:structuredClone(projection),workspace=options.workspace_id,clock=options.clock??(()=>String(Math.floor(Date.now()/1000))),signal=options.signal,guard=options.check,ownerCheck=options.owner_check,approve=importing?(options as WalletLedgerGroupImportOptions).approve:undefined,captured=Object.freeze(Object.fromEntries(Object.entries(wasm).filter(([,v])=>typeof v==='function'))) as unknown as MakerOrderVerifier & EmergencyRefundVerifier;
    if(![wallet,parent,id,workspace].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||typeof ledger!=='string'||encoder.encode(ledger).length>MAX||!(key instanceof CryptoKey)||key.extractable||key.type!=='secret'||key.algorithm.name!=='AES-GCM'||(key.algorithm as AesKeyAlgorithm).length!==256||key.usages.slice().sort().join()!=='decrypt,encrypt'||!Array.isArray(input)||!input.length||input.length>128||typeof ownerCheck!=='function'||importing&&typeof approve!=='function')throw fail();
    const sources:WalletLedgerRecoverySource[]=[],stop=new AbortController(),cancel=()=>stop.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();const timer=setTimeout(cancel,30000);let owner:BrowserMakerOrderJournal|undefined,scope:BrowserOrderRecoveryGroupScope|undefined,adopted=false,refused=false,last:bigint|undefined;const swaps:WalletLedgerRecoveryGroup['swaps']=[];
    const now=()=>{const raw=clock();if(typeof raw!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(raw)||BigInt(raw)>18446744073709551615n||last!==undefined&&BigInt(raw)<last)throw fail();last=BigInt(raw);return last;};let at:bigint;const check=()=>{if(guard?.()!==undefined||ownerCheck()!==undefined)throw fail();if(owner)owner.#active();if(stop.signal.aborted||performance.now()-started>=30000||now()>=at+30n)throw fail();};
    try{let total=encoder.encode(ledger).length+(projected?encoder.encode(canonicalJson(projected)).length:0)+(inspectedTargets?encoder.encode(canonicalJson(inspectedTargets)).length:0);if(total>67108864)throw fail();for(const item of input){if(!item||typeof item.namespace!=='string'||!/^[0-9a-f]{64}$/.test(item.namespace)||!(item.swap_key instanceof Uint8Array)||item.swap_key.length!==32||sources.some(s=>s.namespace===item.namespace))throw fail();const copy={namespace:item.namespace,swap_key:new Uint8Array(item.swap_key),source:undefined as unknown,original_source:undefined as unknown,initial:undefined as unknown as BrowserSwapSnapshot};sources.push(copy);copy.source=structuredClone(item.source);copy.original_source=structuredClone(item.original_source);copy.initial=structuredClone(item.initial);total+=encoder.encode(canonicalJson([copy.source,copy.original_source,copy.initial])).length;if(total>67108864)throw fail();}sources.sort((a,b)=>a.namespace<b.namespace?-1:a.namespace>b.namespace?1:0);at=now();if(at>18446744073709551585n)throw fail();check();
      let orderStorage:NegotiationStorage={document_json:ledger,attempts:[]},originalProjection:Sealed|undefined,currentProjection:Sealed|undefined,projectionLineage:{original_order_revision:string;original_projection_digest:string;source_projection_digest:string}|undefined,sourceOrderRevision:string|null=null,targetOrderRevision='0';
      if(projected){originalProjection=record(projected.original,id);currentProjection=record(projected.current,id);if(counter(currentProjection.revision)<counter(originalProjection.revision)||currentProjection.revision===originalProjection.revision&&!same(originalProjection,currentProjection)||counter(currentProjection.revision)===1048575n)throw fail();const old=await this.#projectionStorage(wallet,parent,id,key,originalProjection,captured,()=>String(now()),check);orderStorage=same(originalProjection,currentProjection)?old:await this.#projectionStorage(wallet,parent,id,key,currentProjection,captured,()=>String(now()),check);retained(old,orderStorage);ledger=orderStorage.document_json;sourceOrderRevision=currentProjection.revision;targetOrderRevision=String(counter(currentProjection.revision)+1n);projectionLineage={original_order_revision:originalProjection.revision,original_projection_digest:await migrationDigest(originalProjection,'Purity/WalletProjectionRecoverySource/v1'),source_projection_digest:await migrationDigest(currentProjection,'Purity/WalletProjectionRecoverySource/v1')};check();}
      const projectedLedgerDigest=projected?await this.#ledgerDigest(wallet,parent,id,ledger):undefined;
      const reviewed:{namespace:string;trade_id:string;agreement_id:string;original_checkpoint:BrowserRecoveryCheckpoint;source_checkpoint:BrowserRecoveryCheckpoint;ledger_digest:string}[]=[];for(const s of sources){if(projected){const review=await BrowserSwapJournal.inspectSealedRecoveryOrderPair(s.namespace,s.swap_key,s.source,s.initial,captured,{wallet_id:wallet,parent_session_id:parent,order_id:id,order_key:key,original_swap:s.original_source,original_order:originalProjection,current_order:currentProjection,retain_history:true,clock:()=>String(now()),check});if(review.history_retained!==true)throw fail();reviewed.push({namespace:s.namespace,trade_id:s.initial.trade_id,agreement_id:s.initial.agreement_id,original_checkpoint:review.source_sdk_checkpoint,source_checkpoint:review.sdk_checkpoint,ledger_digest:projectedLedgerDigest!});}else{const review=await BrowserSwapJournal.inspectSealedRecoveryWalletLedger(s.namespace,s.swap_key,s.source,s.initial,captured,{wallet_id:wallet,parent_session_id:parent,order_id:id,ledger_json:ledger,original_swap:s.original_source,retain_history:true,clock,check});if(review.history_retained!==true)throw fail();reviewed.push({namespace:s.namespace,trade_id:s.initial.trade_id,agreement_id:s.initial.agreement_id,original_checkpoint:review.source_sdk_checkpoint,source_checkpoint:review.sdk_checkpoint,ledger_digest:review.ledger_digest});}check();}
if(new Set(reviewed.map(s=>s.trade_id)).size!==sources.length||reviewed.some(r=>r.ledger_digest!==reviewed[0].ledger_digest))throw fail();const ledgerDigest=reviewed[0].ledger_digest,groupDigest=await migrationDigest({format:projected?'purity-wallet-projection-group-basis-v1':'purity-wallet-ledger-group-basis-v1',workspace_id:workspace,wallet_id:wallet,parent_session_id:parent,order_id:id,ledger_digest:ledgerDigest,...(projectionLineage?{...projectionLineage,source_order_revision:sourceOrderRevision}:{}),sources:reviewed},projected?'Purity/WalletProjectionRecoveryGroup/v1':'Purity/WalletLedgerRecoveryGroup/v1'),registrations=new Map<string,{scope:string;context:string}>();for(const r of reviewed)registrations.set(r.namespace,{scope:await migrationDigest([wallet,parent,id,r.namespace],projected?'Purity/WalletProjectionRecoveryGroupScope/v1':'Purity/WalletLedgerRecoveryGroupScope/v1'),context:canonicalJson({format:projected?'purity-wallet-projection-group-recovery-v1':'purity-wallet-ledger-group-reconstruction-v1',workspace_id:workspace,wallet_id:wallet,parent_session_id:parent,order_id:id,namespace:r.namespace,ledger_digest:ledgerDigest,group_digest:groupDigest,group_size:String(sources.length),original_checkpoint:r.original_checkpoint,source_checkpoint:r.source_checkpoint,...(projectionLineage??{}),source_order_revision:sourceOrderRevision,target_order_revision:targetOrderRevision,...(projected?{projection_transport_preserved:true}:{wallet_transport_retained_separately:true})})});check();const covered=new Set(reviewed.map(s=>s.trade_id)),unrepresented=(object(JSON.parse(ledger)).entries as Record<string,unknown>[]).filter(e=>e.kind==='Accept').map(e=>object(object(JSON.parse(e.accept_json as string)).payload).trade_id as string).filter(trade=>!covered.has(trade));
      if(inspectedTargets){const target=await this.#inspectRecoveryGroupTargets(wallet,parent,id,key,sources,inspectedTargets,orderStorage,targetOrderRevision,registrations,captured,()=>String(now()),check),sealedTargetsDigest=await migrationDigest({group_digest:groupDigest,order:inspectedTargets.order,swaps:[...inspectedTargets.swaps].sort((a,b)=>a.namespace<b.namespace?-1:1)},'Purity/WalletRecoveryGroupTargets/v1');check();return Object.freeze({format:'purity-wallet-recovery-group-inspection-v1',workspace_id:workspace,wallet_id:wallet,parent_session_id:parent,order_id:id,group_digest:groupDigest,sealed_targets_digest:sealedTargetsDigest,ledger_digest:ledgerDigest,order_source:projected?'sdk-projection':'wallet-ledger',...(projectionLineage??{}),source_order_revision:sourceOrderRevision,target_order_revision:targetOrderRevision,...target,sources:reviewed,registrations:sources.map(s=>({namespace:s.namespace,...registrations.get(s.namespace)!})),unrepresented_trade_ids:unrepresented,group_history_authenticated:true,source_latestness_verified:false,funds_authorized:false,signing_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false});}
      owner=new BrowserMakerOrderJournal(await database(),id,key,captured,clock);owner.#walletProjection={wallet,parent,check:ownerCheck};owner.#storageKey='wallet-order:'+wallet+'/'+parent+'/'+id;const keys=[owner.#storageKey,...sources.map(s=>s.namespace)],readTargets=async()=>{check();const rows=await new Promise<Row[]>((resolve,reject)=>{const tx=owner!.#db.transaction('journals'),store=tx.objectStore('journals'),reads=keys.map(k=>({value:store.get(k),present:store.getKey(k)}));tx.oncomplete=()=>resolve(reads.map(r=>({present:r.present.result!==undefined,value:r.value.result})));tx.onabort=()=>reject(fail());});check();return rows;},absent=async()=>{if((await readTargets()).some(r=>r.present))throw fail();};
      let actualOrderRevision=targetOrderRevision;return await navigator.locks.request(owner.#lock(),{mode:'exclusive',signal:stop.signal},async()=>{check();if(importing){await absent();const next=await owner!.#encrypt(ledger,targetOrderRevision,orderStorage.attempts);scope=new BrowserOrderRecoveryGroupScope(recoveryToken,owner!.#storageKey,stop.signal,sources.map(s=>s.namespace),{check,source:(namespace,value)=>{if(!registrations.has(namespace))throw fail();marketPair(orderStorage,value);},record:()=>next,before:async()=>{await absent();const request=Object.freeze({operation:projected?'IMPORT_WALLET_PROJECTION_GROUP':'IMPORT_RECONSTRUCTED_WALLET_LEDGER_GROUP',workspace_id:workspace,wallet_id:wallet,parent_session_id:parent,order_id:id,group_digest:groupDigest,ledger_digest:ledgerDigest,sources:structuredClone(reviewed),unrepresented_trade_ids:[...unrepresented],...(projectionLineage??{}),source_order_revision:sourceOrderRevision,target_order_revision:targetOrderRevision,nonce:hex(crypto.getRandomValues(new Uint8Array(32))),issued_at_utc:String(at),expires_at_utc:String(at+30n),funds_authorized:false,signing_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false});let rejectAbort=()=>{};const aborted=new Promise<never>((_r,reject)=>rejectAbort=()=>reject(fail()));stop.signal.addEventListener('abort',rejectAbort,{once:true});let allowed:unknown;try{allowed=await Promise.race([Promise.resolve().then(()=>{check();return approve!(request,stop.signal);}),aborted]);}finally{stop.signal.removeEventListener('abort',rejectAbort);}check();if(typeof allowed!=='boolean')throw fail();if(!allowed){refused=true;throw fail();}await absent();}});for(const s of sources){const registration=registrations.get(s.namespace)!,swap=await BrowserSwapJournal.importSealedRecoverySource(s.namespace,s.swap_key,s.source,s.initial,captured,{signal:stop.signal,check,pair:scope,expected_checkpoint:reviewed.find(r=>r.namespace===s.namespace)!.source_checkpoint,registration});swaps.push({namespace:s.namespace,swap,registration});check();}await BrowserSwapJournal.commitRecoveryGroup(scope,swaps.map(s=>s.swap));check();await owner!.read();check();}
        else{const before=await readTargets();if(before.some(r=>!r.present))throw fail();const review=await this.#inspectRecoveryGroupTargets(wallet,parent,id,key,sources,{order:before[0].value,swaps:sources.map((s,i)=>({namespace:s.namespace,source:before[i+1].value}))},orderStorage,targetOrderRevision,registrations,captured,()=>String(now()),check);actualOrderRevision=review.order_revision;for(const s of sources){const swap=await BrowserSwapJournal.open(s.namespace,s.swap_key,captured);swaps.push({namespace:s.namespace,swap,registration:registrations.get(s.namespace)!});check();}if(!same(before,await readTargets()))throw fail();await owner!.read();check();}
        adopted=true;return {order:owner!,swaps,...(projectionLineage?{...projectionLineage,order_source:'sdk-projection' as const,source_order_revision:sourceOrderRevision!,order_revision:actualOrderRevision}:{}),group_digest:groupDigest,unrepresented_trade_ids:unrepresented,recovery_only:true,workspace_migrated:false,source_latestness_verified:false,funds_authorized:false,signing_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false};
      });
    }catch(e){if(refused)return null;throw e;}finally{for(const s of sources)s.swap_key.fill(0);scope?.close();clearTimeout(timer);signal?.removeEventListener('abort',cancel);if(!adopted){for(const s of swaps)s.swap.close();owner?.close();}}
  }
  static async importWalletLedgerPair(wallet:string,parent:string,id:string,key:CryptoKey,ledger:string,namespace:string,swapKey:Uint8Array,swapSource:unknown,initial:BrowserSwapSnapshot,wasm:MakerOrderVerifier & EmergencyRefundVerifier,options:{workspace_id:string;original_swap:unknown;clock?:()=>string;signal?:AbortSignal;check?:()=>void;owner_check:()=>void;approve:(request:Readonly<Record<string,unknown>>,signal:AbortSignal)=>boolean|Promise<boolean>}):Promise<{order:BrowserMakerOrderJournal;swap:BrowserSwapJournal;registration:{scope:string;context:string}}|null>{
    const started=performance.now(),workspace=options.workspace_id,original=structuredClone(options.original_swap),source=structuredClone(swapSource),expected=structuredClone(initial),clock=options.clock??(()=>String(Math.floor(Date.now()/1000))),signal=options.signal,guard=options.check,ownerCheck=options.owner_check,approve=options.approve,captured=Object.freeze(Object.fromEntries(Object.entries(wasm).filter(([,v])=>typeof v==='function'))) as unknown as MakerOrderVerifier & EmergencyRefundVerifier;
    if(![wallet,parent,id,namespace,workspace].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||typeof ledger!=='string'||encoder.encode(ledger).length>MAX||!(key instanceof CryptoKey)||key.extractable||key.type!=='secret'||key.algorithm.name!=='AES-GCM'||(key.algorithm as AesKeyAlgorithm).length!==256||key.usages.slice().sort().join()!=='decrypt,encrypt'||!(swapKey instanceof Uint8Array)||swapKey.length!==32||typeof approve!=='function'||typeof ownerCheck!=='function')throw fail();
    const sourceKey=new Uint8Array(swapKey),stop=new AbortController(),cancel=()=>stop.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();const timer=setTimeout(cancel,30000);let owner:BrowserMakerOrderJournal|undefined,scope:BrowserOrderRecoveryImportScope|undefined,handles:BrowserSwapJournal|undefined,adopted=false,refused=false,last:bigint|undefined;
    const now=()=>{const raw=clock();if(typeof raw!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(raw)||BigInt(raw)>18446744073709551615n||last!==undefined&&BigInt(raw)<last)throw fail();last=BigInt(raw);return last;};let at:bigint;
    const check=()=>{if(guard?.()!==undefined||ownerCheck()!==undefined)throw fail();if(owner)owner.#active();if(stop.signal.aborted||performance.now()-started>=30000||now()>=at+30n)throw fail();};
    try{at=now();if(at>18446744073709551585n)throw fail();check();const review=await BrowserSwapJournal.inspectSealedRecoveryWalletLedger(namespace,sourceKey,source,expected,captured,{wallet_id:wallet,parent_session_id:parent,order_id:id,ledger_json:ledger,original_swap:original,retain_history:true,clock,check});if(review.history_retained!==true)throw fail();check();const context=canonicalJson({format:'purity-wallet-ledger-reconstruction-v1',workspace_id:workspace,wallet_id:wallet,parent_session_id:parent,order_id:id,namespace,ledger_digest:review.ledger_digest,original_checkpoint:review.source_sdk_checkpoint,source_checkpoint:review.sdk_checkpoint,source_order_revision:null,target_order_revision:'0',wallet_transport_retained_separately:true}),registration={scope:await migrationDigest([wallet,parent,id,namespace],'Purity/WalletLedgerRecoveryScope/v1'),context};check();owner=new BrowserMakerOrderJournal(await database(),id,key,captured,clock);owner.#walletProjection={wallet,parent,check:ownerCheck};owner.#storageKey='wallet-order:'+wallet+'/'+parent+'/'+id;
      return await navigator.locks.request(owner.#lock(),{mode:'exclusive',signal:stop.signal},async()=>{check();const storage={document_json:ledger,attempts:[]},next=await owner!.#encrypt(ledger,'0'),absent=async()=>{check();if((await readRow(owner!.#db,'journals',owner!.#storageKey)).present||(await readRow(owner!.#db,'journals',namespace)).present)throw fail();check();};await absent();scope=new BrowserOrderRecoveryImportScope(recoveryToken,owner!.#storageKey,stop.signal,{check,source:(name,value)=>{if(name!==namespace)throw fail();marketPair(storage,value);},record:()=>next,before:async()=>{await absent();const request=Object.freeze({operation:'IMPORT_RECONSTRUCTED_WALLET_LEDGER',workspace_id:workspace,wallet_id:wallet,parent_session_id:parent,order_id:id,namespace,ledger_digest:review.ledger_digest,source_order_revision:null,target_order_revision:'0',registration_scope:registration.scope,registration_context:context,source_checkpoint:structuredClone(review.sdk_checkpoint),nonce:hex(crypto.getRandomValues(new Uint8Array(32))),issued_at_utc:String(at),expires_at_utc:String(at+30n),funds_authorized:false,signing_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false});let rejectAbort=()=>{};const aborted=new Promise<never>((_r,reject)=>rejectAbort=()=>reject(fail()));stop.signal.addEventListener('abort',rejectAbort,{once:true});let approved:unknown;try{approved=await Promise.race([Promise.resolve().then(()=>{check();return approve(request,stop.signal);}),aborted]);}finally{stop.signal.removeEventListener('abort',rejectAbort);}check();if(typeof approved!=='boolean')throw fail();if(!approved){refused=true;throw fail();}await absent();}});
        handles=await BrowserSwapJournal.importSealedRecoverySource(namespace,sourceKey,source,expected,captured,{signal:stop.signal,check,pair:scope,expected_checkpoint:review.sdk_checkpoint,registration});check();await owner!.read();check();adopted=true;return {order:owner!,swap:handles,registration:Object.freeze(registration)};
      });
    }catch(e){if(refused)return null;throw e;}finally{sourceKey.fill(0);scope?.close();clearTimeout(timer);signal?.removeEventListener('abort',cancel);if(!adopted){handles?.close();owner?.close();}}
  }
  static async importWalletProjectionPair(wallet:string,parent:string,id:string,key:CryptoKey,projection:unknown,namespace:string,swapKey:Uint8Array,swapSource:unknown,initial:BrowserSwapSnapshot,wasm:MakerOrderVerifier & EmergencyRefundVerifier,options:{clock:()=>string;signal:AbortSignal;check:()=>void;owner_check:()=>void;before_commit:(revision:string)=>Promise<void>;registration?:{scope:string;context:string}}):Promise<{order:BrowserMakerOrderJournal;swap:BrowserSwapJournal}>{
    const {clock,signal,check,owner_check,before_commit}=options,registration=options.registration===undefined?undefined:structuredClone(options.registration);check();if(![wallet,parent,namespace].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||!(key instanceof CryptoKey)||key.extractable||key.type!=='secret'||key.algorithm.name!=='AES-GCM'||(key.algorithm as AesKeyAlgorithm).length!==256||key.usages.slice().sort().join()!=='decrypt,encrypt')throw fail();if(typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id))throw fail();const source=record(structuredClone(projection),id);if(counter(source.revision)===1048575n)throw fail();const owner=new BrowserMakerOrderJournal(await database(),id,key,wasm,clock);owner.#walletProjection={wallet,parent,check:owner_check};owner.#storageKey='wallet-order:'+wallet+'/'+parent+'/'+id;let scope:BrowserOrderRecoveryImportScope|undefined,adopted=false;
    try{return await navigator.locks.request(owner.#lock(),{mode:'exclusive',signal},async()=>{check();const storage=await owner.#decrypt(source);const next=await owner.#encrypt(storage.document_json,String(counter(source.revision)+1n),storage.attempts);check();const absent=async()=>{check();if((await readRow(owner.#db,'journals',owner.#storageKey)).present||(await readRow(owner.#db,'journals',namespace)).present)throw fail();check();};await absent();scope=new BrowserOrderRecoveryImportScope(recoveryToken,owner.#storageKey,signal,{check,source:(id,value)=>{if(id!==namespace)throw fail();marketPair(storage,value);},record:()=>next,before:async()=>{await absent();await before_commit(source.revision);await absent();}});const swap=await BrowserSwapJournal.importSealedRecoverySource(namespace,swapKey,swapSource,initial,wasm,{check,pair:scope,registration});try{check();await owner.read();check();adopted=true;return {order:owner,swap};}catch(e){swap.close();throw e;}});}finally{scope?.close();if(!adopted)owner.close();}
  }
  #lock(): string { return this.#walletProjection?`${BROWSER_ORDER_JOURNAL_DB}:${this.#storageKey}`:`${LEGACY_BROWSER_ORDER_JOURNAL_DB}:${this.#id}`; }
  close(): void { this.#key = undefined; this.#expected = undefined; this.#db.close(); }
  async read(): Promise<MakerOrderSnapshot> {
    const r = await this.#readRecord(), storage = await this.#decrypt(r), ledger = storage.document_json, decoded = object(JSON.parse(ledger));
    if (decoded.order_id !== this.#id || !Array.isArray(decoded.entries)) throw fail();
    const outbox = decoded.entries.filter(value => object(value).kind !== 'Resolution').map(value => {
      const entry = object(value), raw = entry.kind === 'Accept' ? entry.accept_json : entry.event_json;
      if (typeof raw !== 'string') throw fail(); const event = object(JSON.parse(raw));
      return { action_id: event.event_id + ':' + event.message_type, event_json: raw, kind: event.message_type as string, transport_authorized: false as const };
    });
    return { ledger_json: ledger, transport: storage.attempts, revision: r.revision, recovery_only: this.#expected === undefined || JSON.stringify(this.#expected) !== JSON.stringify(r), funds_authorized: false, outbox };
  }
  async #prepare(make: (ledger: string, now: string) => string): Promise<Prepared> {
    this.#active(); if (this.#walletProjection||!this.#expected) throw fail();
    return navigator.locks.request(this.#lock(), { mode: 'exclusive' }, async () => {
      const previous = await this.#readRecord();
      if (!this.#expected || JSON.stringify(previous) !== JSON.stringify(this.#expected)) throw fail();
      const storage = await this.#decrypt(previous), ledger = storage.document_json, result = object(JSON.parse(make(ledger, this.#now()))) as Prepared;
      if (typeof result.ledger_json !== 'string' || result.funds_authorized !== false) throw fail();
      if (result.duplicate) { if (result.ledger_json !== ledger) throw fail(); return result; }
      const revision = counter(previous.revision) + 1n; if (revision > 1048575n) throw fail();
      const next = await this.#encrypt(result.ledger_json, revision.toString(), storage.attempts);
      await this.#cas(previous, next, () => {
        if (!this.#expected || JSON.stringify(this.#expected) !== JSON.stringify(previous)) throw fail();
        const current = this.#now();
        // Recheck deadlines without changing the frozen entry's initial UTC.
        make(ledger, current);
        if (this.#wasm.validate_browser_order_ledger(result.ledger_json, current) !== result.ledger_json) throw fail();
      });
      this.#active(); this.#expected = next; return result;
    });
  }
  accept(take: string, accept: string): Promise<Prepared> { return this.#prepare((ledger, now) => this.#wasm.prepare_browser_order_accept(ledger, take, accept, now)); }
  control(event: string): Promise<Prepared> { return this.#prepare((ledger, now) => this.#wasm.prepare_browser_order_control(ledger, event, now)); }
  resolveActiveWalletInventory(writer:BrowserWriter,options:InventoryApprovalOptions|UnreleasedInventoryApprovalOptions|CancelledInventoryCommitOptions){return this.#resolveInventory(writer,options,false,true);}
  resolveSwapInventory(swap:BrowserSwapJournal,options:InventoryApprovalOptions){return this.#resolveInventory(swap,options,false);}
  resolveRecoveredSwapInventory(swap:BrowserSwapJournal,options:InventoryApprovalOptions){return this.#resolveInventory(swap,options,true);}
  resolveUnreleasedSwapInventory(writer:BrowserWriter,options:UnreleasedInventoryApprovalOptions){return this.#resolveInventory(writer,options,false);}
  resolveCancelledSwapInventory(writer:BrowserWriter,options:CancelledInventoryCommitOptions){if(options.mode!=='CancelConfirmed')throw fail();return this.#resolveInventory(writer,options,false);}
  async #resolveInventory(swap:BrowserSwapJournal|BrowserWriter,options:InventoryApprovalOptions|UnreleasedInventoryApprovalOptions|CancelledInventoryCommitOptions,recovered:boolean,activeWallet=false){
    this.#active();if(this.#walletProjection&&!activeWallet||activeWallet&&(!this.#walletProjection||swap instanceof BrowserSwapJournal||'mode' in options&&!['UnreleasedAborted','CancelConfirmed'].includes(options.mode))||(recovered?this.#expected!==undefined:!this.#expected)||this.#db.name!==BROWSER_ORDER_JOURNAL_DB||(!(swap instanceof BrowserSwapJournal)&&(!BrowserSwapJournal.ownsWriter(swap)||!activeWallet&&(!('mode' in options)||!['UnreleasedAborted','CancelConfirmed'].includes(options.mode)))))throw fail();
    return navigator.locks.request(this.#lock(),{mode:'exclusive',...(swap instanceof BrowserSwapJournal?{}:{ifAvailable:true})},async lock=>{
      if(lock===null)throw fail();
      const previous=await this.#readRecord(),storage=await this.#decrypt(previous);
      const check=()=>{this.#active();if(recovered?this.#expected!==undefined:!this.#expected||JSON.stringify(this.#expected)!==JSON.stringify(previous))throw fail();};check();
      const scope=new BrowserOrderInventoryScope(inventoryToken,this.#storageKey,this.#db.name,{read:()=>this.read(),check,
       prepare:async(ledger,gate)=>{
        check();gate();if(JSON.stringify(await this.#readRecord())!==JSON.stringify(previous)||this.#wasm.validate_browser_order_ledger(ledger,this.#now())!==ledger)throw fail();
        const revision=counter(previous.revision)+1n;if(revision>1048575n)throw fail();
        const next=await this.#encrypt(ledger,String(revision),storage.attempts);check();gate();return {previous:structuredClone(previous),next};
       },complete:next=>{check();const saved=record(next,this.#id);if(!recovered)this.#expected=saved;}});
      try{return await (swap instanceof BrowserSwapJournal?swap.resolveInventoryResolution(scope,options as InventoryApprovalOptions):swap.commitInventoryResolution(scope,options));}finally{scope.close();}
    });
  }
  async createSwap(action: string, material: string, key: Uint8Array, wasm: NegotiatedSwapVerifier, options: SwapCreationOptions = {}) {
    this.#active(); if (this.#walletProjection||!this.#expected) throw fail();
    return navigator.locks.request(this.#lock(), { mode: 'exclusive' }, async () => {
      const previous = await this.#readRecord(), state = await this.#decrypt(previous);
      const check = () => { this.#active(); if (!this.#expected || JSON.stringify(previous) !== JSON.stringify(this.#expected)) throw fail(); };
      check();
      return createNegotiatedSwap('maker', state.document_json, action, material, key, wasm, { now: () => this.#now(), check,
        refresh: async () => { if (JSON.stringify(await this.#readRecord()) !== JSON.stringify(previous)) throw fail(); check(); } }, options);
    });
  }
  async withPrivateSender<T>(id: string, job: (port: NegotiationPort) => Promise<T>): Promise<T> {
    this.#active(); if (this.#walletProjection||!this.#expected) throw fail();
    return navigator.locks.request(this.#lock(), { mode: 'exclusive' }, async () => {
      let previous = await this.#readRecord(); if (!this.#expected || JSON.stringify(previous) !== JSON.stringify(this.#expected)) throw fail();
      const state = await this.#decrypt(previous);
      return withNegotiationSession(state, id, this.#wasm, {
        now: () => this.#now(), check: () => { this.#active(); if (!this.#expected || JSON.stringify(previous) !== JSON.stringify(this.#expected)) throw fail(); },
        refresh: async () => { if (JSON.stringify(await this.#readRecord()) !== JSON.stringify(previous)) throw fail(); },
        view: (doc, now) => object(JSON.parse(this.#wasm.check_browser_maker_private_action(doc, id, now))) as NegotiationView,
        write: async (next, gate) => {
          const revision = counter(previous.revision) + 1n; if (revision > 1048575n) throw fail();
          const sealed = await this.#encrypt(next.document_json, revision.toString(), next.attempts);
          await this.#cas(previous, sealed, () => { this.#active(); gate(); if (!this.#expected || JSON.stringify(previous) !== JSON.stringify(this.#expected)) throw fail();
            const now = this.#now(); decodeNegotiationStorage(encodeNegotiationStorage(next), now, doc => this.#wasm.validate_browser_order_ledger(doc, now), (doc, action, at) => BrowserMakerOrderJournal.#historical(doc, action, at), this.#wasm); });
          this.#active(); previous = sealed; this.#expected = sealed;
        },
      }, job);
    });
  }
}
