import { checkedPrivateRelayEndpoint, type PrivateMailboxSource } from './private-relay.js';
import { decodeNegotiationStorage, encodeNegotiationStorage, withNegotiationSession, type NegotiationAttempt, type NegotiationPort, type NegotiationStorage, type NegotiationVerifier, type NegotiationView } from './negotiation-transport.js';
import { createNegotiatedSwap, type NegotiatedSwapVerifier, type SwapCreationOptions } from './swap-binding.js';
export const BROWSER_TAKER_INTENT_DB = 'purity-taker-browser-v1';
export type TakerIntentVerifier = NegotiationVerifier & {
  create_browser_taker_intent(context: string, material: string, now: string): string;
  validate_browser_taker_intent(intent: string, now: string): string;
  prepare_browser_taker_reply(intent: string, outer: string, key: string, source: string, now: string): string;
  check_browser_taker_intent_current(intent: string, now: string): string;
  check_browser_taker_reply_current(intent: string, now: string): string;
};
type Sealed = { format: string; id: string; revision: string; iv: string; ciphertext: string };
type PreparedReply = { intent_json: string; candidate: Record<string, unknown>; duplicate: boolean; conflicted: boolean; funds_authorized: false };
export type TakerIntentSnapshot = { intent_json: string; transport: NegotiationAttempt[]; revision: string; recovery_only: boolean; funds_authorized: false };
const encoder = new TextEncoder(), MAX = 524288;
const fail = () => Error('browser taker intent conflict');
function object(value: unknown): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail(); return value as Record<string, unknown>; }
function hex(value: Uint8Array): string { return [...value].map(n => n.toString(16).padStart(2, '0')).join(''); }
function bytes(raw: string): Uint8Array<ArrayBuffer> { return Uint8Array.from(raw.match(/../g) ?? [], n => parseInt(n, 16)); }
function counter(value: unknown): bigint { if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,6})$/.test(value) || BigInt(value) > 1048575n) throw fail(); return BigInt(value); }
function record(value: unknown, id: string): Sealed {
  const r = object(value);
  if (Object.keys(r).sort().join() !== 'ciphertext,format,id,iv,revision' || r.format !== 'purity-browser-taker-journal-v1' || r.id !== id || typeof r.iv !== 'string' || !/^[0-9a-f]{24}$/.test(r.iv) || typeof r.ciphertext !== 'string' || r.ciphertext.length < 32 || r.ciphertext.length > (MAX + 16) * 2 || !/^(?:[0-9a-f]{2})+$/.test(r.ciphertext)) throw fail();
  counter(r.revision); return r as Sealed;
}
function capable(id: string, key: Uint8Array): void { if (!globalThis.isSecureContext || !navigator.locks || !indexedDB || !crypto.subtle || !/^[0-9a-f]{64}$/.test(id) || !(key instanceof Uint8Array) || key.length !== 32) throw fail(); }
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => { let blocked = false; const r = indexedDB.open(BROWSER_TAKER_INTENT_DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('intents'); r.onsuccess = () => { if (blocked) r.result.close(); else resolve(r.result); }; r.onerror = () => reject(fail()); r.onblocked = () => { blocked = true; reject(fail()); }; });
}
async function importKey(key: Uint8Array): Promise<CryptoKey> { const copy = new Uint8Array(key); try { return await crypto.subtle.importKey('raw', copy, 'AES-GCM', false, ['encrypt', 'decrypt']); } finally { copy.fill(0); } }
export class BrowserTakerIntentJournal {
  #db: IDBDatabase; #key?: CryptoKey; #wasm: TakerIntentVerifier; #clock: () => string; #id: string; #expected?: Sealed; #lastUtc?: bigint;
  private constructor(db: IDBDatabase, id: string, key: CryptoKey, wasm: TakerIntentVerifier, clock?: () => string) { this.#db = db; this.#id = id; this.#key = key; this.#wasm = wasm; this.#clock = clock ?? (() => String(Math.floor(Date.now() / 1000))); }
  #active(): CryptoKey { if (!this.#key) throw fail(); return this.#key; }
  #now(): string {
    const raw = this.#clock(); if (typeof raw !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(raw) || BigInt(raw) > 18446744073709551615n || this.#lastUtc !== undefined && BigInt(raw) < this.#lastUtc) throw fail(); this.#lastUtc = BigInt(raw); return raw;
  }
  #aad(r: Sealed): Uint8Array<ArrayBuffer> { return encoder.encode(JSON.stringify(['Purity/BrowserTakerJournal/v1', this.#id, r.revision])); }
  async #encrypt(intent: string, revision: string, attempts: NegotiationAttempt[] = []): Promise<Sealed> {
    const data = encoder.encode(encodeNegotiationStorage({ document_json: intent, attempts }));
    const r: Sealed = { format: 'purity-browser-taker-journal-v1', id: this.#id, revision, iv: hex(crypto.getRandomValues(new Uint8Array(12))), ciphertext: '' };
    try { if (data.length > MAX) throw fail(); r.ciphertext = hex(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bytes(r.iv), additionalData: this.#aad(r) }, this.#active(), data))); this.#active(); return record(r, this.#id); } finally { data.fill(0); }
  }
  #historical(intent: string, id: string, at: string): NegotiationView {
    const doc = object(JSON.parse(intent)), context = object(JSON.parse(doc.context_json as string));
    if (doc.take_id + ':TAKE' !== id || typeof doc.created_at_utc !== 'string' || BigInt(doc.created_at_utc) > BigInt(at)) throw fail();
    return { context_json: doc.context_json as string, inner_json: context.take_json as string, action_id: id };
  }
  async #decrypt(r: Sealed): Promise<NegotiationStorage> {
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(r.iv), additionalData: this.#aad(r) }, this.#active(), bytes(r.ciphertext)));
    try { this.#active(); if (plain.length > MAX) throw fail(); const now = this.#now(), state = decodeNegotiationStorage(new TextDecoder('utf-8', { fatal: true }).decode(plain), now,
      raw => this.#wasm.validate_browser_taker_intent(raw, now), (doc, id, at) => this.#historical(doc, id, at), this.#wasm);
      if (object(JSON.parse(state.document_json)).take_id !== this.#id) throw fail(); return state;
    } finally { plain.fill(0); }
  }
  async #readRecord(): Promise<Sealed> {
    this.#active(); return new Promise((resolve, reject) => { const t = this.#db.transaction('intents'), r = t.objectStore('intents').get(this.#id); t.oncomplete = () => { try { this.#active(); resolve(record(r.result, this.#id)); } catch (e) { reject(e); } }; t.onabort = () => reject(fail()); });
  }
  async #cas(previous: Sealed | undefined, next: Sealed, validate: () => void): Promise<void> {
    this.#active(); await new Promise<void>((resolve, reject) => {
      const t = this.#db.transaction('intents', 'readwrite', { durability: 'strict' }); if (t.durability !== 'strict') { t.abort(); reject(fail()); return; }
      const store = t.objectStore('intents'), present = store.getKey(this.#id), r = store.get(this.#id);
      r.onsuccess = () => { try { this.#active(); validate(); if (previous === undefined ? present.result !== undefined : JSON.stringify(record(r.result, this.#id)) !== JSON.stringify(previous)) { t.abort(); return; } const put = store.put(next, this.#id); put.onsuccess = () => { try { this.#active(); validate(); } catch { t.abort(); } }; } catch { t.abort(); } };
      t.oncomplete = () => resolve(); t.onabort = () => reject(fail());
    });
  }
  static async create(context: string, material: string, keyBytes: Uint8Array, wasm: TakerIntentVerifier, options: { clock?: () => string } = {}): Promise<BrowserTakerIntentJournal> {
    const clock = options.clock ?? (() => String(Math.floor(Date.now() / 1000))), created = clock(), intent = wasm.create_browser_taker_intent(context, material, created), id = object(JSON.parse(intent)).take_id as string;
    capable(id, keyBytes); const key = await importKey(keyBytes), db = await database(), journal = new BrowserTakerIntentJournal(db, id, key, wasm, clock); journal.#lastUtc = BigInt(created);
    try { await navigator.locks.request(journal.#lock(), { mode: 'exclusive' }, async () => {
      const next = await journal.#encrypt(intent, '0'); await journal.#cas(undefined, next, () => { wasm.create_browser_taker_intent(context, material, journal.#now()); }); journal.#active(); journal.#expected = next;
    }); return journal; } catch (e) { journal.close(); throw e; }
  }
  static async open(id: string, keyBytes: Uint8Array, wasm: TakerIntentVerifier, options: { clock?: () => string } = {}): Promise<BrowserTakerIntentJournal> { capable(id, keyBytes); return new BrowserTakerIntentJournal(await database(), id, await importKey(keyBytes), wasm, options.clock); }
  #lock(): string { return `${BROWSER_TAKER_INTENT_DB}:${this.#id}`; }
  close(): void { this.#key = undefined; this.#expected = undefined; this.#db.close(); }
  async read(): Promise<TakerIntentSnapshot> {
    const r = await this.#readRecord(), state = await this.#decrypt(r), intent = state.document_json; if (object(JSON.parse(intent)).take_id !== this.#id) throw fail();
    return { intent_json: intent, transport: state.attempts, revision: r.revision, recovery_only: this.#expected === undefined || JSON.stringify(this.#expected) !== JSON.stringify(r), funds_authorized: false };
  }
  async #current(check: (intent: string, now: string) => string): Promise<Record<string, unknown>> {
    const value = await this.read(); if (value.recovery_only || !this.#expected || this.#expected.revision !== value.revision) throw fail(); this.#active(); return object(JSON.parse(check(value.intent_json, this.#now())));
  }
  pendingTake(): Promise<Record<string, unknown>> { return this.#current((raw, now) => this.#wasm.check_browser_taker_intent_current(raw, now)); }
  currentReply(): Promise<Record<string, unknown>> { return this.#current((raw, now) => this.#wasm.check_browser_taker_reply_current(raw, now)); }
  async createSwap(action: string, material: string, key: Uint8Array, wasm: NegotiatedSwapVerifier, options: SwapCreationOptions = {}) {
    this.#active(); if (!this.#expected) throw fail();
    return navigator.locks.request(this.#lock(), { mode: 'exclusive' }, async () => {
      const previous = await this.#readRecord(), state = await this.#decrypt(previous);
      const check = () => { this.#active(); if (!this.#expected || JSON.stringify(previous) !== JSON.stringify(this.#expected)) throw fail(); };
      check();
      return createNegotiatedSwap('taker', state.document_json, action, material, key, wasm, { now: () => this.#now(), check,
        refresh: async () => { if (JSON.stringify(await this.#readRecord()) !== JSON.stringify(previous)) throw fail(); check(); } }, options);
    });
  }
  async recordReply(outer: string, key: string, source: PrivateMailboxSource, options: { signal?: AbortSignal; check?: () => void } = {}): Promise<PreparedReply> {
    const active = () => { this.#active(); options.check?.(); if (options.signal?.aborted) throw fail(); };
    active(); if (!this.#expected || checkedPrivateRelayEndpoint(source.relay_url) !== source.relay_url) throw fail();
    return navigator.locks.request(this.#lock(), { mode: 'exclusive' }, async () => {
      active(); const previous = await this.#readRecord(); active(); if (!this.#expected || JSON.stringify(previous) !== JSON.stringify(this.#expected)) throw fail();
      const state = await this.#decrypt(previous), intent = state.document_json, sourceJson = JSON.stringify(source), make = (now: string) => object(JSON.parse(this.#wasm.prepare_browser_taker_reply(intent, outer, key, sourceJson, now))) as PreparedReply;
      active(); const result = make(this.#now()); if (typeof result.intent_json !== 'string' || result.funds_authorized !== false) throw fail();
      if (result.duplicate) { if (result.intent_json !== intent) throw fail(); active(); return result; }
      const revision = counter(previous.revision) + 1n; if (revision > 1048575n) throw fail(); const next = await this.#encrypt(result.intent_json, revision.toString(), state.attempts);
      await this.#cas(previous, next, () => { active(); if (!this.#expected || JSON.stringify(this.#expected) !== JSON.stringify(previous)) throw fail(); const now = this.#now(); make(now); if (this.#wasm.validate_browser_taker_intent(result.intent_json, now) !== result.intent_json) throw fail(); });
      active(); this.#expected = next; return result;
    });
  }
  async withPrivateSender<T>(id: string, job: (port: NegotiationPort) => Promise<T>): Promise<T> {
    this.#active(); if (!this.#expected) throw fail();
    return navigator.locks.request(this.#lock(), { mode: 'exclusive' }, async () => {
      let previous = await this.#readRecord(); if (!this.#expected || JSON.stringify(previous) !== JSON.stringify(this.#expected)) throw fail();
      const state = await this.#decrypt(previous);
      return withNegotiationSession(state, id, this.#wasm, {
        now: () => this.#now(), check: () => { this.#active(); if (!this.#expected || JSON.stringify(previous) !== JSON.stringify(this.#expected)) throw fail(); },
        refresh: async () => { if (JSON.stringify(await this.#readRecord()) !== JSON.stringify(previous)) throw fail(); },
        view: (doc, now) => { const v = object(JSON.parse(this.#wasm.check_browser_taker_intent_current(doc, now))); return { context_json: v.context_json as string, inner_json: v.take_json as string, action_id: v.action_id as string }; },
        write: async (next, gate) => {
          const revision = counter(previous.revision) + 1n; if (revision > 1048575n) throw fail();
          const sealed = await this.#encrypt(next.document_json, revision.toString(), next.attempts);
          await this.#cas(previous, sealed, () => { this.#active(); gate(); if (!this.#expected || JSON.stringify(previous) !== JSON.stringify(this.#expected)) throw fail();
            const now = this.#now(); decodeNegotiationStorage(encodeNegotiationStorage(next), now, doc => this.#wasm.validate_browser_taker_intent(doc, now), (doc, action, at) => this.#historical(doc, action, at), this.#wasm); });
          this.#active(); previous = sealed; this.#expected = sealed;
        },
      }, job);
    });
  }
}
