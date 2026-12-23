import { checkedPrivateRelayEndpoint, type PrivateDelivery } from './private-relay.js';
import {NostrRelaySocket,type NostrVerifier} from './nostr-relay.js';
export type NegotiationVerifier = NostrVerifier & {
  seal_browser_order_message(context: string, inner: string, key: string, random: string, now: string): string;
  validate_browser_negotiation_attempt(context: string, inner: string, outer: string, now: string): string;
  validate_relay_control(raw: string): string;
};
export type NegotiationView = { context_json: string; inner_json: string; action_id: string };
export type NegotiationAttempt = { action_id: string; request_id: string; relay_url: string; outer_json: string; started_at_utc: string;
  delivery: null | { ack_json: string | null; observed_at_utc: string } };
export type NegotiationStorage = { document_json: string; attempts: NegotiationAttempt[] };
export type NegotiationPort = {
  view(): NegotiationView;
  previous(): 'already_acknowledged' | 'retry_requires_consent' | null;
  attempt(outer: string, url: string, check: () => void): Promise<string>;
  transmit(request: string, send: (outer: string) => void, check: () => void): Promise<void>;
  complete(request: string, ack: string | null): Promise<PrivateDelivery>;
};
export type NegotiationJournal = { withPrivateSender<T>(id: string, job: (port: NegotiationPort) => Promise<T>): Promise<T> };
const fail = () => Error('browser negotiation transport rejected');
const encoder = new TextEncoder();
function object(v: unknown): Record<string, unknown> { if (!v || typeof v !== 'object' || Array.isArray(v)) throw fail(); return v as Record<string, unknown>; }
function fields(v: unknown, names: string[]): Record<string, unknown> { const r = object(v); if (Object.keys(r).sort().join() !== names.sort().join()) throw fail(); return r; }
function utc(v: unknown): bigint { if (typeof v !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(v) || BigInt(v) > 18446744073709551615n) throw fail(); return BigInt(v); }
function acknowledged(a: NegotiationAttempt, wasm: NegotiationVerifier): boolean {
  if (!a.delivery?.ack_json) return false;
  return object(JSON.parse(wasm.validate_relay_control(a.delivery.ack_json))).accepted === true;
}
export function encodeNegotiationStorage(s: NegotiationStorage): string {
  return s.attempts.length ? JSON.stringify({ format: 'purity-browser-negotiation-storage-v1', ...s }) : s.document_json;
}
export function decodeNegotiationStorage(raw: string, now: string, validate: (document: string) => string,
  resolve: (document: string, id: string, at: string) => NegotiationView, wasm: NegotiationVerifier): NegotiationStorage {
  const value = object(JSON.parse(raw));
  let s: NegotiationStorage;
  if (value.format === 'purity-browser-negotiation-storage-v1') {
    fields(value, ['format', 'document_json', 'attempts']);
    if (JSON.stringify(value) !== raw || typeof value.document_json !== 'string' || !Array.isArray(value.attempts)) throw fail();
    s = { document_json: value.document_json, attempts: value.attempts as NegotiationAttempt[] };
  } else s = { document_json: raw, attempts: [] };
  s.document_json = validate(s.document_json);
  if (s.attempts.length > 128) throw fail();
  const ids = new Set<string>(); let last = 0n;
  for (const a of s.attempts) {
    fields(a, ['action_id', 'request_id', 'relay_url', 'outer_json', 'started_at_utc', 'delivery']);
    if (typeof a.action_id !== 'string' || !/^[0-9a-f]{64}:(TAKE|ACCEPT|REJECT)$/.test(a.action_id) || typeof a.request_id !== 'string' || !/^[0-9a-f]{64}$/.test(a.request_id) || ids.has(a.request_id) || typeof a.outer_json !== 'string' || typeof a.relay_url !== 'string' || checkedPrivateRelayEndpoint(a.relay_url) !== a.relay_url) throw fail();
    const at = utc(a.started_at_utc); if (at < last || at > utc(now)) throw fail(); last = at; ids.add(a.request_id);
    const view = resolve(s.document_json, a.action_id, a.started_at_utc), bound = object(JSON.parse(wasm.validate_browser_negotiation_attempt(view.context_json, view.inner_json, a.outer_json, a.started_at_utc)));
    if (bound.action_id !== a.action_id || bound.request_id !== a.request_id || bound.funds_authorized !== false) throw fail();
    if (a.delivery !== null) {
      fields(a.delivery, ['ack_json', 'observed_at_utc']);
      const observed = utc(a.delivery.observed_at_utc); if (observed < at || observed > utc(now)) throw fail();
      if (a.delivery.ack_json !== null) {
        if (typeof a.delivery.ack_json !== 'string' || encoder.encode(a.delivery.ack_json).length > 8192) throw fail();
        const ack = object(JSON.parse(wasm.validate_relay_control(a.delivery.ack_json)));
        if (ack.type !== 'ACK' || ack.request_id !== a.request_id || ack.event_id !== bound.event_id) throw fail();
      }
    }
  }
  return s;
}
export async function withNegotiationSession<T>(initial: NegotiationStorage, id: string, wasm: NegotiationVerifier,
  adapter: { now(): string; check(): void; refresh(): Promise<void>; view(document: string, now: string): NegotiationView; write(next: NegotiationStorage, check: () => void): Promise<void> },
  job: (port: NegotiationPort) => Promise<T>): Promise<T> {
  let state = initial, alive = true, busy = false; const entered = new Set<Promise<unknown>>(), created = new Set<string>(), transmitted = new Set<string>();
  const active = () => { if (!alive) throw fail(); adapter.check(); };
  const current = () => { active(); const v = adapter.view(state.document_json, adapter.now()); if (v.action_id !== id) throw fail(); return v; };
  const run = <R>(fn: () => Promise<R>): Promise<R> => {
    active(); if (busy) return Promise.reject(fail()); busy = true;
    const work = Promise.resolve().then(fn); entered.add(work);
    void work.then(() => { busy = false; entered.delete(work); }, () => { busy = false; entered.delete(work); }); return work;
  };
  const find = (request: string) => { const a = state.attempts.find(a => a.request_id === request && a.action_id === id); if (!a) throw fail(); return a; };
  const port: NegotiationPort = {
    view: current,
    previous: () => { current(); const prior = state.attempts.filter(a => a.action_id === id); return prior.some(a => acknowledged(a, wasm)) ? 'already_acknowledged' : prior.length ? 'retry_requires_consent' : null; },
    attempt: (outer, url, check) => run(async () => {
      check(); const view = current(), now = adapter.now(), bound = object(JSON.parse(wasm.validate_browser_negotiation_attempt(view.context_json, view.inner_json, outer, now)));
      if (bound.action_id !== id || typeof bound.request_id !== 'string' || state.attempts.length >= 128 || state.attempts.some(a => a.request_id === bound.request_id) || checkedPrivateRelayEndpoint(url) !== url) throw fail();
      const next: NegotiationStorage = { document_json: state.document_json, attempts: [...state.attempts, { action_id: id, request_id: bound.request_id, relay_url: url, outer_json: outer, started_at_utc: now, delivery: null }] };
      const gate = () => { active(); check(); const fresh = current(); wasm.validate_browser_negotiation_attempt(fresh.context_json, fresh.inner_json, outer, adapter.now()); };
      await adapter.write(next, gate); gate(); state = next; created.add(bound.request_id); return bound.request_id;
    }),
    transmit: (request, send, check) => run(async () => {
      await adapter.refresh(); active(); check(); const a = find(request), view = current();
      if (!created.has(request) || a.delivery !== null || transmitted.has(request)) throw fail(); wasm.validate_browser_negotiation_attempt(view.context_json, view.inner_json, a.outer_json, adapter.now()); check(); transmitted.add(request); send(a.outer_json);
    }),
    complete: (request, raw) => run(async () => {
      active(); const a = find(request); if (!created.has(request) || a.delivery !== null || raw !== null && !transmitted.has(request)) throw fail();
      const event = object(JSON.parse(a.outer_json)); let status: 'accepted' | 'rejected' | 'unknown' = 'unknown';
      if (raw !== null) {
        if (encoder.encode(raw).length > 8192) throw fail(); const ack = object(JSON.parse(wasm.validate_relay_control(raw)));
        if (ack.type !== 'ACK' || ack.request_id !== request || ack.event_id !== event.event_id) throw fail(); status = ack.accepted === true ? 'accepted' : 'rejected';
      }
      const next = structuredClone(state); next.attempts.find(v => v.request_id === request)!.delivery = { ack_json: raw, observed_at_utc: adapter.now() };
      await adapter.write(next, active); active(); state = next; return { status, request_id: request, event_id: event.event_id as string };
    }),
  };
  current();
  try { return await job(port); } finally { alive = false; await Promise.allSettled([...entered]); }
}
export class BrowserNegotiationPublisher {
  #journal: NegotiationJournal; #wasm: NegotiationVerifier; #clock: () => string; #budget: number; #last?: bigint; #busy = false;
  constructor(journal: NegotiationJournal, wasm: NegotiationVerifier, options: { clock?: () => string; timeout_ms?: number } = {}) {
    this.#budget = options.timeout_ms ?? 10000; if (!Number.isSafeInteger(this.#budget) || this.#budget < 1 || this.#budget > 10000) throw fail();
    this.#journal = journal; this.#wasm = wasm; this.#clock = options.clock ?? (() => String(Math.floor(Date.now() / 1000)));
  }
  #now(): string { const n = this.#clock(), value = utc(n); if (this.#last !== undefined && value < this.#last) throw fail(); this.#last = value; return n; }
  publish(id:string,key:string,relay:string,options:{republish?:boolean;signal?:AbortSignal}={}){return this.#publish(id,key,relay,options);}
  publishPrepared(id:string,outer:string,relay:string,options:{republish?:boolean;signal?:AbortSignal}={}){if(typeof outer!=='string')throw fail();return this.#publish(id,'',relay,options,outer);}
  async #publish(id: string, key: string, relay: string, options: { republish?: boolean; signal?: AbortSignal }, prepared?:string): Promise<PrivateDelivery | { status: 'retry_requires_consent'; request_id: null; event_id: null }> {
    if (this.#busy || options.signal?.aborted || options.republish !== undefined && typeof options.republish !== 'boolean') throw fail();
    this.#busy = true; const deadline = performance.now() + this.#budget;
    try { return await this.#journal.withPrivateSender(id, async port => {
      const active = () => { this.#now(); if (options.signal?.aborted || performance.now() >= deadline) throw fail(); };
      active(); const previous = port.previous(); if (previous && !options.republish) return { status: previous, request_id: null, event_id: null };
      const url = checkedPrivateRelayEndpoint(relay), view = port.view(), random = () => [...crypto.getRandomValues(new Uint8Array(32))].map(v => v.toString(16).padStart(2, '0')).join('');
      const outer = prepared ?? this.#wasm.seal_browser_order_message(view.context_json, view.inner_json, key, JSON.stringify({ nonce: random(), entropy: random(), aux: random() }), this.#now());
      const meta = object(JSON.parse(this.#wasm.validate_browser_negotiation_attempt(view.context_json, view.inner_json, outer, this.#now()))), request = meta.request_id as string;
      const publication = JSON.stringify({ type: 'PUBLISH', request_id: request, event: JSON.parse(outer) });
      let attempted = false, processing = Promise.resolve();
      const exchange = new Promise<string | null>((resolve, reject) => {
        const socket = new NostrRelaySocket(url, this.#wasm); let done = false, welcomed = false;
        const finish = (ack: string | null) => { if (done) return; done = true; clearTimeout(timer); options.signal?.removeEventListener('abort', cancelled); socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null; try { socket.close(); } catch { /* No publication while connecting. */ } if (attempted) resolve(ack); else reject(fail()); };
        const cancelled = () => finish(null), timer = setTimeout(cancelled, Math.max(1, deadline - performance.now()));
        options.signal?.addEventListener('abort', cancelled, { once: true }); socket.onerror = socket.onclose = cancelled;
        socket.onopen = () => { try { active(); socket.send(JSON.stringify({ type: 'HELLO', request_id: 'hello', versions: ['1'] })); } catch { finish(null); } };
        socket.onmessage = message => {
          processing = processing.then(async () => {
            if (done) return; active(); if (typeof message.data !== 'string' || encoder.encode(message.data).length > 8192) throw fail();
            const frame = object(JSON.parse(this.#wasm.validate_relay_control(message.data)));
            if (!welcomed) {
              if (frame.type !== 'WELCOME' || frame.request_id !== 'hello' || !Array.isArray(frame.capabilities) || !frame.capabilities.includes('mailbox') || encoder.encode(publication).length > Number(object(frame.limits).frame_bytes)) throw fail();
              welcomed = true; const stored = await port.attempt(outer, url, active); attempted = true; if (stored !== request) throw fail(); if (done) return;
              await port.transmit(request, raw => socket.send(JSON.stringify({ type: 'PUBLISH', request_id: request, event: JSON.parse(raw) })), active);
            } else {
              if (!attempted || frame.type !== 'ACK' || frame.request_id !== request || frame.event_id !== meta.event_id) throw fail(); finish(message.data);
            }
          }).catch(() => finish(null));
        };
      });
      let ack: string | null = null, error: unknown;
      try { ack = await exchange; } catch (e) { error = e; } finally { await processing; }
      if (!attempted) throw error ?? fail();
      return port.complete(request, ack);
    }); } finally { this.#busy = false; }
  }
}
