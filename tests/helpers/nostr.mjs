// Independent JavaScript implementation of the relay transport wrapping and
// the native inbox page rules, for test relays and fixtures.
import { createHash, randomBytes } from "node:crypto";
import canonicalize from "canonicalize";
import { schnorr } from "@noble/curves/secp256k1.js";

export const KIND_PUBLIC = 8787, KIND_PRIVATE = 8788, WINDOW = 120;

const sha256 = data => createHash("sha256").update(data).digest();
const hex = bytes => Buffer.from(bytes).toString("hex");
const verified = (signature, id, pubkey) => {
  try { return schnorr.verify(Buffer.from(signature, "hex"), Buffer.from(id, "hex"), Buffer.from(pubkey, "hex")); } catch { return false; }
};

export function purityId(event) {
  const { event_id, signature, ...body } = event;
  const tag = sha256(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`);
  return hex(sha256(Buffer.concat([tag, tag, Buffer.from(canonicalize(body))])));
}

export function nostrId(event) {
  return hex(sha256(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content])));
}

export const kindFor = purity => purity.message_type === "PRIVATE" ? KIND_PRIVATE : KIND_PUBLIC;
export const tombstone = purity => purity.message_type === "CANCEL"
  || (purity.message_type === "ORDER_UPDATE" && purity.payload.status === "CANCELLED");

export function tagsFor(purity) {
  const tags = [["c", purity.network_context], ["y", purity.message_type], ["u", purity.author_pubkey]];
  const order = purity.message_type === "ORDER" ? purity.event_id : purity.payload.order_id;
  if (purity.message_type === "PRIVATE") tags.push(["b", purity.payload.recipient_mailbox]);
  else if (typeof order === "string") tags.push(["o", order]);
  if (!tombstone(purity)) tags.push(["expiration", purity.expires_at]);
  return tags;
}

export function signNostr({ kind, tags, content, createdAt }, key = randomBytes(32), aux = randomBytes(32)) {
  const event = { pubkey: hex(schnorr.getPublicKey(key)), created_at: createdAt, kind, tags, content };
  const id = nostrId(event);
  return { id, ...event, sig: hex(schnorr.sign(Buffer.from(id, "hex"), key, aux)) };
}

export function wrap(purity, { key, aux } = {}) {
  return signNostr({ kind: kindFor(purity), tags: tagsFor(purity), content: canonicalize(purity), createdAt: Number(purity.created_at) }, key, aux);
}

// Checks everything a receiver checks except the clock.
export function unwrap(event) {
  if (Object.keys(event).sort().join() !== "content,created_at,id,kind,pubkey,sig,tags") throw Error("unexpected Nostr fields");
  if (event.id !== nostrId(event) || !verified(event.sig, event.id, event.pubkey)) throw Error("invalid Nostr id or signature");
  const purity = JSON.parse(event.content);
  if (canonicalize(purity) !== event.content) throw Error("content is not canonical");
  if (purity.event_id !== purityId(purity) || !verified(purity.signature, purity.event_id, purity.author_pubkey)) throw Error("invalid Purity id or signature");
  if (event.kind !== kindFor(purity) || event.created_at !== Number(purity.created_at)) throw Error("kind or time does not match");
  if (canonicalize(event.tags) !== canonicalize(tagsFor(purity))) throw Error("tags do not match the signed event");
  return purity;
}

const FILTER_TAGS = { message_types: "#y", authors: "#u", order_ids: "#o", mailboxes: "#b" };

export function nostrFilter(filter) {
  const out = {};
  for (const [name, values] of Object.entries(filter)) {
    if (!FILTER_TAGS[name] || !Array.isArray(values)) throw Error("unsupported filter");
    if (values.length) out[FILTER_TAGS[name]] = values;
  }
  if (out["#b"]) return { "#b": out["#b"], limit: 1024 };
  return { ...out, kinds: [KIND_PUBLIC] };
}

// Whether a relay would return the wrap of this signed event for a Nostr filter.
export function nostrMatches(filter, purity) {
  const tags = tagsFor(purity);
  return (!filter.kinds || filter.kinds.includes(kindFor(purity))) && Object.entries(filter).filter(([name]) => name.startsWith("#"))
    .every(([name, values]) => tags.some(([tag, value]) => tag === name.slice(1) && values.includes(value)));
}

export function matches(filter, purity) {
  const field = name => filter[name]?.length ? filter[name] : null;
  if ((purity.message_type === "PRIVATE") !== Boolean(field("mailboxes"))) return false;
  const order = purity.message_type === "ORDER" ? purity.event_id : purity.payload.order_id;
  return [["message_types", purity.message_type], ["authors", purity.author_pubkey], ["order_ids", order],
    ["mailboxes", purity.payload.recipient_mailbox]].every(([name, value]) => !field(name) || field(name).includes(value));
}

export function current(purity, now) {
  return Number(purity.created_at) <= now + (purity.message_type === "PRIVATE" ? WINDOW : 0) && (Number(purity.expires_at) > now || tombstone(purity));
}

async function connect(url) {
  const ws = new WebSocket(url), queue = [], waiters = [];
  ws.addEventListener("message", e => { const value = JSON.parse(e.data), waiter = waiters.shift(); if (waiter) waiter(value); else queue.push(value); });
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
  const next = () => queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("relay response timeout")), 5000);
    waiters.push(value => { clearTimeout(timer); resolve(value); });
  });
  return { ws, next };
}

export async function publish(url, purity) {
  const { ws, next } = await connect(url);
  try {
    const wrapped = wrap(purity);
    ws.send(JSON.stringify(["EVENT", wrapped]));
    for (;;) {
      const message = await next();
      if (message[0] === "NOTICE" || message[0] === "AUTH") continue;
      if (message[0] !== "OK" || message[1] !== wrapped.id) throw Error("unexpected relay response");
      return message[2] === true || String(message[3]).startsWith("duplicate:");
    }
  } finally { ws.close(); }
}

// One native inbox page: `created_at:event_id` cursors, re-reading WINDOW
// seconds before the cursor and paging backwards with `until` past relay
// result caps. Only events after the cursor are returned.
const REQUEST_EVENTS = 100, EMPTY_CURSOR = "0:" + "0".repeat(64);
const key = event => [Number(event.created_at), event.event_id];
const after = (a, b) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
export async function fetchPage(url, filter, { after: from = null, limit = 64, now = Math.floor(Date.now() / 1000) } = {}) {
  const parsed = typeof from === "string" && /^(0|[1-9][0-9]*):[0-9a-f]{64}$/.test(from) ? [Number(from.split(":")[0]), from.split(":")[1]] : null;
  const reset = from !== null && parsed === null, since = parsed === null ? null : Math.max(0, parsed[0] - WINDOW);
  const { ws, next } = await connect(url);
  const events = new Map();
  try {
    let until = null;
    for (;;) {
      ws.send(JSON.stringify(["REQ", "inbox", { ...nostrFilter(filter), limit: REQUEST_EVENTS, ...(since === null ? {} : { since }), ...(until === null ? {} : { until }) }]));
      let returned = 0, oldest = Infinity;
      for (;;) {
        const message = await next();
        if (message[0] === "NOTICE" || message[0] === "AUTH") continue;
        if (message[0] === "EOSE") break;
        if (message[0] !== "EVENT") throw Error("unexpected relay response");
        returned++; oldest = Math.min(oldest, Number(message[2].created_at));
        let purity;
        try { purity = unwrap(message[2]); } catch { continue; }
        if (current(purity, now) && matches(filter, purity)) events.set(purity.event_id, purity);
      }
      ws.send(JSON.stringify(["CLOSE", "inbox"]));
      if (returned < REQUEST_EVENTS) break;
      const lower = until === oldest ? oldest - 1 : oldest;
      if (lower < 0 || (since !== null && lower < since)) break;
      until = lower;
    }
  } finally { ws.close(); }
  const page = [...events.values()]
    .filter(e => (since === null || Number(e.created_at) >= since) && (parsed === null || after(key(e), parsed)))
    .sort((a, b) => Number(a.created_at) - Number(b.created_at) || (a.event_id < b.event_id ? -1 : 1))
    .slice(0, limit)
    .map(event => ({ cursor: `${event.created_at}:${event.event_id}`, event }));
  return { events: page, boundary: page.length ? page.at(-1).cursor : parsed ? from : EMPTY_CURSOR, reset };
}
