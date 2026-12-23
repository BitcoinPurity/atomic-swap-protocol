// The relay session interface implemented locally over a NIP-01 Nostr relay.
export type NostrVerifier = {
  nostr_wrap(event: string, key: string, aux: string): string;
  nostr_filter(filter: string): string;
  nostr_receive(event: string, filter: string, now: string): string;
};
type Frame = Record<string, unknown>;
type Subscription = { request: string; filter: string; stored: Frame[] | null; seen: Set<string> };
const encoder = new TextEncoder();
const random = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
const order = (a: Frame, b: Frame) => {
  const x = BigInt(a.created_at as string), y = BigInt(b.created_at as string);
  return x < y ? -1 : x > y ? 1 : (a.event_id as string) < (b.event_id as string) ? -1 : 1;
};

export class NostrRelaySocket {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  #ws: WebSocket;
  #wasm: NostrVerifier;
  #clock: () => string;
  #epoch = BigInt('0x' + random(8)).toString();
  #sequence = 0n;
  #published = new Map<string, { request: string; event_id: string }>();
  #subscriptions = new Map<string, Subscription>();

  constructor(url: string, wasm: NostrVerifier, clock: () => string = () => String(Math.floor(Date.now() / 1000))) {
    this.#wasm = wasm; this.#clock = clock;
    this.#ws = new WebSocket(url);
    this.#ws.onopen = event => this.onopen?.(event);
    this.#ws.onerror = event => this.onerror?.(event);
    this.#ws.onclose = event => this.onclose?.(event);
    this.#ws.onmessage = event => this.#receive(event.data);
  }

  get readyState(): number { return this.#ws.readyState; }

  close(): void { this.#ws.close(); }

  send(raw: string): void {
    const frame = JSON.parse(raw) as Frame, request = frame.request_id as string;
    if (frame.type === 'HELLO') {
      this.#emit({ type: 'WELCOME', request_id: request, version: '1',
        limits: { frame_bytes: '32768', subscriptions: '16', events: '10000' }, capabilities: ['snapshot', 'mailbox', 'fetch'] });
    } else if (frame.type === 'PUBLISH') {
      const event = frame.event as Frame, wrapped = JSON.parse(this.#wasm.nostr_wrap(JSON.stringify(event), random(32), random(32)));
      this.#published.set(wrapped.id, { request, event_id: event.event_id as string });
      this.#ws.send(JSON.stringify(['EVENT', wrapped]));
    } else if (frame.type === 'SUBSCRIBE') {
      if (frame.after_cursor !== undefined) return this.#emit({ type: 'ERROR', request_id: request, code: 'CursorExpired' });
      const id = frame.subscription_id as string, filter = JSON.stringify(frame.filter);
      let nostr: string;
      try { nostr = this.#wasm.nostr_filter(filter); } catch { return this.#emit({ type: 'ERROR', request_id: request, code: 'UnsupportedFilter' }); }
      this.#subscriptions.set(id, { request, filter, stored: [], seen: new Set() });
      // The live relay can return an empty mailbox snapshot when tags precede kinds.
      const { kinds, ...tags } = JSON.parse(nostr);
      this.#ws.send(JSON.stringify(['REQ', id, { kinds, ...tags }]));
    } else if (frame.type === 'CLOSE') {
      this.#subscriptions.delete(frame.subscription_id as string);
      this.#ws.send(JSON.stringify(['CLOSE', frame.subscription_id]));
    }
  }

  #emit(frame: Frame): void {
    const data = JSON.stringify(frame);
    queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
  }

  #cursor(): string { return `${this.#epoch}:${++this.#sequence}`; }

  #receive(data: unknown): void {
    // Anyone can publish to a public relay, so an unusable message is dropped without failing the session.
    if (typeof data !== 'string' || encoder.encode(data).length > 65536) return;
    let message: unknown;
    try { message = JSON.parse(data); } catch { return; }
    if (!Array.isArray(message) || typeof message[1] !== 'string') return;
    const [type, id] = message;
    if (type === 'OK') {
      const published = this.#published.get(id);
      if (!published || typeof message[2] !== 'boolean' || typeof message[3] !== 'string') return;
      this.#published.delete(id);
      const accepted = message[2] || message[3].startsWith('duplicate:');
      this.#emit({ type: 'ACK', request_id: published.request, event_id: published.event_id, accepted,
        code: accepted ? 'Accepted' : message[3].startsWith('rate-limited:') ? 'RateLimited' : 'Rejected' });
      return;
    }
    const subscription = this.#subscriptions.get(id);
    if (!subscription) return;
    if (type === 'EVENT') {
      let event: Frame;
      try { event = JSON.parse(this.#wasm.nostr_receive(JSON.stringify(message[2]), subscription.filter, this.#clock())); } catch { return; }
      if (subscription.seen.has(event.event_id as string)) return;
      subscription.seen.add(event.event_id as string);
      if (subscription.stored) subscription.stored.push(event);
      else this.#emit({ type: 'EVENT', request_id: 'live', subscription_id: id, cursor: this.#cursor(), event });
    } else if (type === 'EOSE' && subscription.stored) {
      const events = subscription.stored.sort(order), base = { request_id: subscription.request, subscription_id: id };
      const boundary = `${this.#epoch}:${this.#sequence + BigInt(events.length)}`;
      subscription.stored = null;
      this.#emit({ type: 'SNAPSHOT_BEGIN', ...base, boundary_cursor: boundary });
      for (const event of events) this.#emit({ type: 'SNAPSHOT_EVENT', ...base, cursor: this.#cursor(), event });
      this.#emit({ type: 'SNAPSHOT_END', ...base, boundary_cursor: boundary });
    } else if (type === 'CLOSED') {
      this.#subscriptions.delete(id);
      this.#emit({ type: 'ERROR', request_id: subscription.request,
        code: typeof message[2] === 'string' && message[2].startsWith('rate-limited:') ? 'RateLimited' : 'UnsupportedFilter' });
    }
  }
}
