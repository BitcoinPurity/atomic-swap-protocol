import {terminalAction,type TerminalVerifier} from './terminal-controls.js';
import {checkLocalFundingNotice,type FundingNoticeVerifier} from './funding-notice.js';
import type { BrowserWriter, BrowserSwapSnapshot } from './journal.js';
import { NostrRelaySocket, type NostrVerifier } from './nostr-relay.js';

type Control = { snapshot(): string; record_local_ready(raw: string, installed: boolean, now: string): void; free(): void };
export type PrivateRelayVerifier = FundingNoticeVerifier & TerminalVerifier & NostrVerifier & {
  BrowserSwapState: new (context: string, author: string) => Control;
  validate_event(raw: string, now: string): string;
  validate_relay_control(raw: string): string;
  seal_event(inner: string, recipient: string, key: string, randomness: string, now: string): string;
};
export type PrivateDelivery = { status: 'accepted' | 'rejected' | 'unknown' | 'already_acknowledged'; request_id: string | null; event_id: string | null };
type RecordValue = Record<string, unknown>;
const encoder = new TextEncoder();
const failure = () => Error('private relay publication rejected');
function object(value: unknown): RecordValue {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw failure();
  return value as RecordValue;
}
function utc(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > 18446744073709551615n) throw failure();
  return BigInt(value);
}
export function checkedPrivateRelayEndpoint(raw: string): string {
  const url = new URL(raw), local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !(url.protocol === 'wss:' || (local && url.protocol === 'ws:'))) throw failure();
  return url.href;
}
function random(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function exchangePrivatePublication(options: {
  url: string; nostr: NostrVerifier; deadline: number; signal?: AbortSignal;
  request: string; eventId: string; publication: string;
  check: () => void; validate: (raw: string) => string;
  beforePublish: () => Promise<void>; beforeSend: () => void;
}): Promise<{ status: 'accepted' | 'rejected' | 'unknown'; code: string }> {
  const {url, nostr, deadline, signal, request, eventId, publication, check, validate, beforePublish, beforeSend} = options;
  let attempted = false, processing = Promise.resolve();
  const exchange = new Promise<{ status: 'accepted' | 'rejected' | 'unknown'; code: string }>((resolve, reject) => {
    const socket = new NostrRelaySocket(url, nostr);
    let done = false, welcomed = false;
    const finish = (status: 'accepted' | 'rejected' | 'unknown', code = 'TransportUnknown') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancelled);
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      try { socket.close(); } catch { /* A connecting socket may reject close. */ }
      if (attempted) resolve({status, code});
      else reject(failure());
    };
    const cancelled = () => finish('unknown');
    const timer = setTimeout(cancelled, Math.max(1, deadline - performance.now()));
    signal?.addEventListener('abort', cancelled, {once:true});
    socket.onopen = () => {
      try {
        check();
        socket.send(JSON.stringify({type:'HELLO', request_id:'hello', versions:['1']}));
      } catch { finish('unknown'); }
    };
    socket.onclose = socket.onerror = cancelled;
    socket.onmessage = message => {
      processing = processing.then(async () => {
        if (done) return;
        check();
        if (typeof message.data !== 'string' || message.data.length > 8192) throw failure();
        const frame = object(JSON.parse(validate(message.data)));
        if (!welcomed) {
          if (frame.type !== 'WELCOME' || frame.request_id !== 'hello' || !Array.isArray(frame.capabilities) ||
              !frame.capabilities.includes('mailbox') || encoder.encode(publication).length > Number(object(frame.limits).frame_bytes))
            throw failure();
          welcomed = true;
          await beforePublish();
          attempted = true;
          if (done) return;
          check();
          beforeSend();
          socket.send(publication);
        } else {
          if (!attempted || frame.type !== 'ACK' || frame.request_id !== request || frame.event_id !== eventId) throw failure();
          finish(frame.accepted === true ? 'accepted' : 'rejected', frame.code as string);
        }
      }).catch(() => finish('unknown'));
    };
  });
  try { return await exchange; }
  finally { await processing; }
}

export class BrowserPrivatePublisher {
  #writer: BrowserWriter;
  #wasm: PrivateRelayVerifier;
  #clock: () => string;
  #budget: number;
  #lastUtc?: bigint;
  #busy = false;
  constructor(writer: BrowserWriter, wasm: PrivateRelayVerifier, options: { clock?: () => string; timeout_ms?: number } = {}) {
    const budget = options.timeout_ms ?? 10000;
    if (!Number.isSafeInteger(budget) || budget < 1 || budget > 60000) throw failure();
    this.#writer = writer; this.#wasm = wasm; this.#clock = options.clock ?? (() => String(Math.floor(Date.now() / 1000))); this.#budget = budget;
  }

  #bound(snapshot: BrowserSwapSnapshot, id: string, current: boolean, kind: 'READY'|'FUNDING_NOTICE'|'ABORT'|'ABORT_ACK'): { inner: string; recipient: string } {
    const context = snapshot.private_material.signed_context_json, actor = snapshot.private_material.local_author_pubkey;
    if (typeof context !== 'string' || typeof actor !== 'string') throw failure();
    const control = new this.#wasm.BrowserSwapState(context, actor);
    try {
      const meta = object(JSON.parse(control.snapshot())), ctx = object(JSON.parse(context));
      if (meta.trade_id !== snapshot.trade_id || meta.agreement_id !== snapshot.agreement_id || object(meta.state).role !== snapshot.state.role) throw failure();
      const action = snapshot.outbox.find(a => a.action_id === id);
      if (!action || action.kind !== kind || Object.keys(action.payload).join() !== 'inner_event_json' || typeof action.payload.inner_event_json !== 'string') throw failure();
      const inner = action.payload.inner_event_json;
      if(kind==='READY'){
        if(inner!==snapshot.runtime.local_ready_json||!snapshot.state.ready_sent||!snapshot.state.watch_installed)throw failure();
        if(current)control.record_local_ready(inner,true,this.#now());
      }else if(kind==='ABORT'||kind==='ABORT_ACK'){
        if(terminalAction(snapshot,this.#wasm,id,current?this.#now():undefined).inner!==inner)throw failure();
      }else{
        const record=object(snapshot.private_material.local_funding_notice);
        if(checkLocalFundingNotice(snapshot,this.#wasm,current?this.#now():record.prepared_at_utc as string)!==inner)throw failure();
        if(current&&(object(snapshot.runtime.watch).paused===true||snapshot.private_material.funding_fee_termination!==undefined||snapshot.private_material.private_peer_abort!==undefined))throw failure();
      }
      if(current&&snapshot.state.recovery_only&&kind!=='ABORT'&&kind!=='ABORT_ACK')throw failure();
      if (id !== object(JSON.parse(inner)).event_id + ':'+kind) throw failure();
      const maker = object(ctx.order), taker = object(ctx.take);
      const recipient = actor === maker.author_pubkey ? taker : actor === taker.author_pubkey ? maker : undefined;
      if (!recipient) throw failure();
      return { inner, recipient: JSON.stringify(recipient) };
    } finally { control.free(); }
  }
  #now(): string {
    const value = this.#clock(), n = utc(value);
    if (this.#lastUtc !== undefined && n < this.#lastUtc) throw failure();
    this.#lastUtc = n; return value;
  }

  publishReady(id: string, signingKey: string, relayUrl: string, options: { republish?: boolean; signal?: AbortSignal } = {}): Promise<PrivateDelivery> {
    return this.#publish(id,signingKey,relayUrl,'READY',options);
  }
  publishFundingNotice(id:string,signingKey:string,relayUrl:string,options:{republish?:boolean;signal?:AbortSignal}={}):Promise<PrivateDelivery>{
    return this.#publish(id,signingKey,relayUrl,'FUNDING_NOTICE',options);
  }
  publishTerminalControl(id:string,signingKey:string,relayUrl:string,options:{republish?:boolean;signal?:AbortSignal}={}):Promise<PrivateDelivery>{
    const kind=id.endsWith(':ABORT')?'ABORT':id.endsWith(':ABORT_ACK')?'ABORT_ACK':undefined;
    if(!kind)return Promise.reject(failure());return this.#publish(id,signingKey,relayUrl,kind,options);
  }
  async #publish(id:string,signingKey:string,relayUrl:string,kind:'READY'|'FUNDING_NOTICE'|'ABORT'|'ABORT_ACK',options:{republish?:boolean;signal?:AbortSignal}):Promise<PrivateDelivery>{
    options=Object.freeze({republish:options.republish,signal:options.signal});
    const terminal=kind==='ABORT'||kind==='ABORT_ACK';
    if (this.#busy || typeof options.republish !== 'undefined' && typeof options.republish !== 'boolean' || options.signal?.aborted) throw failure();
    this.#busy = true;
    try {
      const url = checkedPrivateRelayEndpoint(relayUrl), started = this.#now(), deadline = performance.now() + this.#budget;
      const active = () => {
        this.#writer.check();
        if (options.signal?.aborted || performance.now() >= deadline || utc(this.#now()) < utc(started)) throw failure();
      };
      active();if(terminal){await this.#writer.checkTerminalControlPermission(id,this.#now());active();}
      active(); const current = await this.#writer.read(); active();
      const bound = this.#bound(current.snapshot, id, true, kind), action = current.snapshot.outbox.find(a => a.action_id === id)!;
      if (action.acknowledged && !options.republish) return { status: 'already_acknowledged', request_id: null, event_id: null };
      const nonce = random(), outer = this.#wasm.seal_event(bound.inner, bound.recipient, signingKey, JSON.stringify({ nonce, entropy: random(), aux: random() }), this.#now());
      const event = object(JSON.parse(this.#wasm.validate_event(outer, this.#now()))), request = nonce, field = 'private_relay_attempt_' + request;
      const publication = JSON.stringify({ type: 'PUBLISH', request_id: request, event });
      const exchange = await exchangePrivatePublication({
        url, nostr: this.#wasm, deadline, signal: options.signal, request, eventId: event.event_id as string, publication, check: active,
        validate: raw => this.#wasm.validate_relay_control(raw),
        beforePublish: async () => {
          const latest = await this.#writer.read(); active();
          const next = this.#bound(latest.snapshot, id, true, kind);
          if (next.inner !== bound.inner || next.recipient !== bound.recipient) throw failure();
          if (terminal) {
            await this.#writer.stageTerminalAttempt({action_id:id,request_id:request,relay_url:url,outer_json:outer,started_at_utc:started,now_utc:this.#now(),check:active});
          } else {
            if (latest.snapshot.private_material[field] !== undefined ||
                Object.keys(latest.snapshot.private_material).filter(k => k.startsWith('private_relay_attempt_')).length >= 128) throw failure();
            latest.snapshot.private_material[field] = {format:'purity-browser-private-send-v1',action_id:id,request_id:request,relay_url:url,outer_json:outer,started_at_utc:started};
            await this.#writer.commit(latest.revision, latest.snapshot);
          }
        },
        beforeSend: () => { this.#wasm.validate_event(outer, this.#now()); },
      });
      const latest = await this.#writer.read(); this.#writer.check();
      const savedAttempt=terminal?(latest.snapshot.private_material.terminal_attempts as RecordValue[]|undefined)?.find(a=>a.request_id===request):latest.snapshot.private_material[field];
      if(savedAttempt===undefined||this.#bound(latest.snapshot,id,false,kind).inner!==bound.inner)throw failure();
      if (exchange.status === 'accepted') {
        try { active(); this.#bound(latest.snapshot, id, true, kind); }
        catch { exchange.status = 'unknown'; exchange.code = 'TransportUnknown'; }
      }
      if(terminal){
        await this.#writer.stageTerminalDelivery({action_id:id,request_id:request,status:exchange.status,code:exchange.code,now_utc:this.#now(),check:()=>{
          this.#writer.check();if(exchange.status==='accepted'){active();this.#bound(latest.snapshot,id,true,kind);}
        }});
      }else{
        latest.snapshot.runtime['private_relay_delivery_'+request]={status:exchange.status,code:exchange.code,observed_at_utc:this.#now()};
        if(exchange.status==='accepted')latest.snapshot.outbox.find(a=>a.action_id===id)!.acknowledged=true;
        await this.#writer.commit(latest.revision,latest.snapshot);this.#writer.check();
      }
      return { status: exchange.status, request_id: request, event_id: event.event_id as string };
    } finally { this.#busy = false; }
  }
}

export type PrivateMailboxSource = { relay_url: string; subscription_id: string; cursor: string };
export type PrivateMailboxVerifier = NostrVerifier & {
  browser_swap_mailbox(context: string, author: string, key: string): string;
  browser_swap_private_disposition(context: string, author: string, outer: string, key: string, now: string): string;
  validate_private_mailbox_frame(raw: string, now: string): string;
  browser_order_mailbox?(context: string, key: string, now: string): string;
  open_browser_order_message?(context: string, outer: string, key: string, now: string): string;
};
export type PrivateMailboxResult = { snapshot_complete: true; received: number; changed: number };

export class BrowserPrivateReceiver {
  #wasm: PrivateMailboxVerifier;
  #clock: () => string;
  constructor(wasm: PrivateMailboxVerifier, clock: () => string) { this.#wasm = wasm; this.#clock = clock; }

  async receiveReady(context: string, actor: string, key: string, relayUrl: string,
    sink: (outer: string, source: PrivateMailboxSource, check: () => void) => Promise<{ changed: boolean }>,
    options: { timeout_ms?: number; signal?: AbortSignal; check: () => void }): Promise<PrivateMailboxResult> {
    return this.#receive(() => object(JSON.parse(this.#wasm.browser_swap_mailbox(context, actor, key))), relayUrl, async (outer, source, check, now) => {
      check(); const result = object(JSON.parse(this.#wasm.browser_swap_private_disposition(context, actor, outer, key, now()))); check();
      if (result.disposition === 'unrelated') return { changed: false };
      if (result.disposition !== 'candidate') throw failure(); return sink(outer, source, check);
    }, options);
  }

  async receiveOrder(context: string, key: string, relayUrl: string,
    sink: (candidate: RecordValue, outer: string, source: PrivateMailboxSource, check: () => void) => Promise<{ changed: boolean }>,
    options: { timeout_ms?: number; signal?: AbortSignal; check: () => void }): Promise<PrivateMailboxResult> {
    if (!this.#wasm.browser_order_mailbox || !this.#wasm.open_browser_order_message) throw failure();
    return this.#receive(now => object(JSON.parse(this.#wasm.browser_order_mailbox!(context, key, now()))), relayUrl,
      async (outer, source, check, now) => {
        check();
        this.#wasm.browser_order_mailbox!(context, key, now());
        let candidate: RecordValue;
        try { candidate = object(JSON.parse(this.#wasm.open_browser_order_message!(context, outer, key, now()))); }
        catch { check(); return { changed: false }; }
        check();
        if (candidate.disposition === 'unrelated') return { changed: false };
        if (candidate.disposition !== 'candidate') throw failure();
        return sink(candidate, outer, source, check);
      }, options);
  }

  async #receive(pin: (now: () => string) => RecordValue, relayUrl: string,
    sink: (outer: string, source: PrivateMailboxSource, check: () => void, now: () => string) => Promise<{ changed: boolean }>,
    options: { timeout_ms?: number; signal?: AbortSignal; check: () => void }): Promise<PrivateMailboxResult> {
    return receivePrivateMailbox(this.#wasm.validate_private_mailbox_frame.bind(this.#wasm), this.#wasm, this.#clock, pin, relayUrl, sink, options);
  }
}

export async function receivePrivateMailbox(
  validateFrame: PrivateMailboxVerifier["validate_private_mailbox_frame"], nostr: NostrVerifier, clock: () => string,
  pin: (now: () => string) => RecordValue, relayUrl: string,
    sink: (outer: string, source: PrivateMailboxSource, check: () => void, now: () => string) => Promise<{ changed: boolean }>,
    options: { timeout_ms?: number; signal?: AbortSignal; check: () => void }): Promise<PrivateMailboxResult> {
  const budget = options.timeout_ms ?? 1000, deadline = performance.now() + budget, url = checkedPrivateRelayEndpoint(relayUrl);
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > 10000) throw failure();
  options.check();
  const subscription = random(), request = subscription;
  let lastUtc = utc(clock()), stopped = false, ended = false, processing = Promise.resolve();
  const now = () => { const raw = clock(), value = utc(raw); if (value < lastUtc) throw failure(); lastUtc = value; return raw; };
  const active = () => { options.check(); now(); if (options.signal?.aborted || stopped || performance.now() >= deadline) throw failure(); };
  active(); const pinned = pin(now); active();
  let received = 0, changed = 0, count = 0, bytes = 0, phase = 'hello', boundary: string | undefined, epoch: string | undefined;
  const seen = new Map<string, string>();
  const cursor = (value: unknown): { epoch: string; sequence: bigint } => {
    if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,38}):(0|[1-9][0-9]{0,19})$/.test(value)) throw failure();
    const [origin, sequence] = value.split(':'); return { epoch: origin, sequence: utc(sequence) };
  };
  const session = new Promise<void>((resolve, reject) => {
    const socket = new NostrRelaySocket(url, nostr, clock);
    const finish = (error?: unknown) => {
      if (stopped) return; stopped = true; clearTimeout(timer); options.signal?.removeEventListener('abort', cancelled);
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      try { socket.close(); } catch { /* No protocol message is sent while connecting. */ }
      if (error) reject(error); else resolve();
    };
    const cancelled = () => finish(failure());
    const timer = setTimeout(() => finish(ended ? undefined : failure()), Math.max(1, deadline - performance.now()));
    options.signal?.addEventListener('abort', cancelled, { once: true });
    socket.onopen = () => { try { active(); socket.send(JSON.stringify({ type: 'HELLO', request_id: 'hello', versions: ['1'] })); } catch (error) { finish(error); } };
    socket.onclose = socket.onerror = cancelled;
    socket.onmessage = message => {
      // Drain entered validation/storage even if a deadline closes the socket.
      processing = processing.then(async () => {
        if (stopped) return;
        active(); if (typeof message.data !== 'string' || message.data.length > 65536) throw failure();
        // Anyone can write to a mailbox on a public relay: events past the budget are dropped, not fatal.
        if ((++count > 1024 || (bytes += encoder.encode(message.data).length) > 33554432) &&
          ['SNAPSHOT_EVENT', 'EVENT'].includes(object(JSON.parse(message.data)).type as string)) return;
        const checkedAt = now(); let frame: RecordValue;
        try { frame = object(JSON.parse(validateFrame(message.data, checkedAt))); }
        catch (error) {
          const retained = object(JSON.parse(message.data)), event = object(retained.event);
          if (utc(event.expires_at) > utc(checkedAt) || utc(event.created_at) > utc(checkedAt)) throw error;
          // Historical authentication permits discarding an expired row, never application intake.
          frame = object(JSON.parse(validateFrame(message.data, event.created_at as string)));
        }
        if (phase === 'hello') {
          const capabilities = frame.capabilities;
          if (frame.type !== 'WELCOME' || frame.request_id !== 'hello' || !Array.isArray(capabilities) || !['mailbox', 'snapshot'].every(c => capabilities.includes(c))) throw failure();
          const publication = JSON.stringify({ type: 'SUBSCRIBE', request_id: request, subscription_id: subscription,
            filter: { message_types: ['PRIVATE'], mailboxes: [pinned.recipient_mailbox], ...(typeof pinned.peer_pubkey === 'string' ? { authors: [pinned.peer_pubkey] } : {}) } });
          if (encoder.encode(publication).length > Number(object(frame.limits).frame_bytes)) throw failure();
          phase = 'begin'; active(); socket.send(publication); return;
        }
        if (frame.type === 'ERROR' || frame.subscription_id !== subscription) throw failure();
        if (phase === 'begin') {
          if (frame.type !== 'SNAPSHOT_BEGIN' || frame.request_id !== request) throw failure();
          boundary = frame.boundary_cursor as string; epoch = cursor(boundary).epoch; phase = 'snapshot'; return;
        }
        if (frame.type === 'SNAPSHOT_END') {
          if (phase !== 'snapshot' || frame.request_id !== request || frame.boundary_cursor !== boundary) throw failure();
          phase = 'live'; ended = true; return;
        }
        if (!((phase === 'snapshot' && frame.type === 'SNAPSHOT_EVENT' && frame.request_id === request) ||
          (phase === 'live' && frame.type === 'EVENT' && frame.request_id === 'live'))) throw failure();
        const position = cursor(frame.cursor);
        if (position.epoch !== epoch || phase === 'snapshot' && position.sequence > cursor(boundary).sequence || typeof frame.outer_event_json !== 'string') throw failure();
        const outer = object(JSON.parse(frame.outer_event_json)), id = outer.event_id as string, prior = seen.get(frame.cursor as string);
        if (prior !== undefined && prior !== id) throw failure();
        if (utc(outer.expires_at) <= utc(now())) { active(); seen.set(frame.cursor as string, id); return; }
        // A buffered live copy may repeat a snapshot cursor; it still needs native authentication.
        const outcome = await sink(frame.outer_event_json, { relay_url: url, subscription_id: subscription, cursor: frame.cursor as string }, active, now);
        active(); seen.set(frame.cursor as string, id); received++; if (outcome.changed) changed++;
      }).catch(error => finish(error));
    };
  });
  try { await session; } finally { await processing; }
  options.check(); if (options.signal?.aborted) throw failure();
  return { snapshot_complete: true, received, changed };
}
