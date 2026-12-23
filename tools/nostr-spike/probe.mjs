// Feasibility spike: probes how Nostr relays treat wrapped Purity events.
//
//   node tools/nostr-spike/probe.mjs [--browser] [--public-write] <relay url>...
//
// Signed Purity fixtures (public test keys) go to loopback relays only. Any other
// relay is read only unless --public-write is given, and then receives random
// bytes of the same kinds, tags and sizes under a throwaway key.
// --browser repeats the exchange in Chromium (PURITY_CHROMIUM_EXECUTABLE as in
// playwright.config.mjs).
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import http from "node:http";
import tls from "node:tls";
import canonicalize from "canonicalize";
import WebSocket from "ws";
import { schnorr } from "@noble/curves/secp256k1.js";
import { CipherSuite, HkdfSha256 } from "@hpke/core";
import { DhkemX25519HkdfSha256 } from "@hpke/dhkem-x25519";
import { Chacha20Poly1305 } from "@hpke/chacha20poly1305";
import { KIND_PRIVATE, KIND_PUBLIC, purityId, signNostr, unwrap, wrap } from "../../tests/helpers/nostr.mjs";

const args = process.argv.slice(2);
const relays = args.filter(arg => !arg.startsWith("--"));
const loopback = url => ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
const now = () => Math.floor(Date.now() / 1000);
const random = () => randomBytes(32).toString("hex");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ids = events => events.map(event => event.id).sort();

// --- transport -------------------------------------------------------------

async function tunnel(url) {
  const target = new URL(url), proxy = process.env.HTTPS_PROXY;
  if (!proxy || target.protocol !== "wss:" || loopback(url)) return null;
  const via = new URL(proxy);
  const socket = await new Promise((resolve, reject) => http
    .request({ host: via.hostname, port: via.port, method: "CONNECT", path: `${target.hostname}:${target.port || 443}` })
    .once("connect", (response, socket) => response.statusCode === 200 ? resolve(socket) : reject(Error(`proxy answered ${response.statusCode}`)))
    .once("error", reject).end());
  return tls.connect({ socket, servername: target.hostname });
}

async function session(url, { deflate = false } = {}) {
  const connection = await tunnel(url);
  const ws = new WebSocket(url, { perMessageDeflate: deflate, maxPayload: 1 << 20, ...(connection && { createConnection: () => connection }) });
  const frames = [], waiters = [];
  ws.on("message", data => {
    const frame = JSON.parse(data), i = waiters.findIndex(waiter => waiter.match(frame));
    if (i < 0) frames.push(frame); else waiters.splice(i, 1)[0].resolve(frame);
  });
  await new Promise((resolve, reject) => ws.once("open", resolve).once("error", reject));
  const next = (match, ms = 10000) => {
    const i = frames.findIndex(match);
    if (i >= 0) return Promise.resolve(frames.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("relay response timeout")), ms);
      waiters.push({ match, resolve: frame => { clearTimeout(timer); resolve(frame); } });
    });
  };
  const request = async filter => {
    const id = randomBytes(8).toString("hex"), events = [];
    ws.send(JSON.stringify(["REQ", id, filter]));
    for (;;) {
      const frame = await next(frame => frame[1] === id);
      if (frame[0] === "EOSE") return { id, events };
      if (frame[0] !== "EVENT") throw Error(`${frame[0]} ${frame[2]}`);
      events.push(frame[2]);
    }
  };
  return {
    extensions: ws.extensions,
    async publish(event) {
      ws.send(JSON.stringify(["EVENT", event]));
      const [, , accepted, message] = await next(frame => frame[0] === "OK" && frame[1] === event.id);
      return { accepted, message };
    },
    async query(filter) {
      const { id, events } = await request(filter);
      ws.send(JSON.stringify(["CLOSE", id]));
      return events;
    },
    // Resolves to a function that waits for the first event after the stored ones.
    async live(filter) {
      const { id } = await request(filter);
      return async () => (await next(frame => frame[0] === "EVENT" && frame[1] === id, 5000))[2];
    },
    close: () => ws.close(),
  };
}

// The same publish and query exchange, run inside a page with the browser's own WebSocket.
function pageSession([url, steps]) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url), results = [], pending = [...steps];
    let events = [], subscription = 0;
    const timer = setTimeout(() => reject(Error("browser relay timeout")), 20000);
    const advance = () => {
      const step = pending[0];
      if (!step) { clearTimeout(timer); socket.close(); resolve({ extensions: socket.extensions, results }); }
      else if (step[0] === "publish") socket.send(JSON.stringify(["EVENT", step[1]]));
      else { events = []; socket.send(JSON.stringify(["REQ", `s${++subscription}`, step[1]])); }
    };
    socket.onopen = advance;
    socket.onerror = () => reject(Error("browser WebSocket error"));
    socket.onmessage = message => {
      const frame = JSON.parse(message.data);
      if (frame[0] === "EVENT") { events.push(frame[2]); return; }
      if (!["EOSE", "OK", "CLOSED"].includes(frame[0])) return;
      results.push(frame[0] === "EOSE" ? events : frame);
      pending.shift(); advance();
    };
  });
}

// --- payloads --------------------------------------------------------------

const vectors = JSON.parse(readFileSync(new URL("../../test-vectors/events.json", import.meta.url))).map(vector => vector.event);
const scalar = n => { const key = Buffer.alloc(32); key[31] = n; return key; };
const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Chacha20Poly1305() });
const makerEncryptionKey = scalar(21);

const header = ({ payload, event_id, signature, ...rest }) => rest;

// Signs with the public test key of the author.
function sign(body) {
  const key = [1, 2].map(scalar).find(key => Buffer.from(schnorr.getPublicKey(key)).toString("hex") === body.author_pubkey);
  const event_id = purityId(body);
  return { ...body, event_id, signature: Buffer.from(schnorr.sign(Buffer.from(event_id, "hex"), key, randomBytes(32))).toString("hex") };
}

// A current copy of a public test vector.
const current = (event, payload = {}) => sign({ ...header(event), created_at: String(now()), expires_at: String(now() + 300), nonce: random(), payload: { ...event.payload, ...payload } });
const encryption = ({ enc, ciphertext, ...rest }) => rest;
const info = (context, M) => Buffer.from(canonicalize({ domain: "Purity/Private/v1", network_context: context, ...M }));

async function seal(inner, contact) {
  const H = { ...header(inner), protocol: "purity-wire", message_type: "PRIVATE", nonce: random(), extensions: [] };
  const M = { encryption_version: "1", kem_id: "32", kdf_id: "1", aead_id: "3", padding_mode: "bucket-1024", recipient_mailbox: contact.recipient_mailbox, recipient_key_id: contact.recipient_key_id };
  const recipientPublicKey = await suite.kem.importKey("raw", Buffer.from(contact.encryption_pubkey, "hex"), true);
  const sender = await suite.createSenderContext({ recipientPublicKey, info: info(H.network_context, M) });
  const enc = Buffer.from(sender.enc).toString("hex"), bytes = Buffer.from(canonicalize(inner));
  const plain = Buffer.alloc(Math.ceil((4 + bytes.length) / 1024) * 1024);
  plain.writeUInt32BE(bytes.length); bytes.copy(plain, 4);
  const ciphertext = Buffer.from(await sender.seal(plain, Buffer.from(canonicalize({ header: H, encryption: M, enc })))).toString("base64url");
  return sign({ ...H, payload: { ...M, enc, ciphertext } });
}

async function open(outer) {
  const M = encryption(outer.payload), H = header(outer);
  const recipient = await suite.createRecipientContext({ recipientKey: await suite.kem.importKey("raw", makerEncryptionKey, false), enc: Buffer.from(outer.payload.enc, "hex"), info: info(H.network_context, M) });
  const plain = Buffer.from(await recipient.open(Buffer.from(outer.payload.ciphertext, "base64url"), Buffer.from(canonicalize({ header: H, encryption: M, enc: outer.payload.enc }))));
  return JSON.parse(plain.subarray(4, 4 + plain.readUInt32BE()));
}

const opaque = (key, kind, tags, size, ttl = 600) => signNostr({ kind, tags: [...tags, ["expiration", String(now() + ttl)]], content: randomBytes(size).toString("base64").slice(0, size) }, key);

// Three public events of one order and one private message, as wrapped Nostr events.
async function purityCase() {
  const vector = type => vectors.find(event => event.message_type === type);
  const order = current(vector("ORDER")), link = { order_id: order.event_id };
  const update = current(vector("ORDER_UPDATE"), { ...link, previous_update_id: order.event_id });
  const cancel = current(vector("CANCEL"), { ...link, previous_update_id: update.event_id });
  const ready = current(vectors.find(event => event.message_type === "READY" && event.author_pubkey !== order.author_pubkey));
  const outer = await seal(ready, order.payload.contact);
  return {
    context: order.network_context, order: order.event_id, mailbox: order.payload.contact.recipient_mailbox, types: ["ORDER", "ORDER_UPDATE", "CANCEL"],
    events: [order, update, cancel, outer].map(event => wrap(event)), purity: [order, update, cancel, outer], ready,
  };
}

function opaqueCase(key) {
  const context = random(), order = random(), mailbox = random(), types = [random(), random(), random()];
  const sizes = vectors.filter(event => ["ORDER", "ORDER_UPDATE", "CANCEL"].includes(event.message_type)).map(event => canonicalize(event).length);
  return {
    context, order, mailbox, types,
    events: [...types.map((type, i) => opaque(key, KIND_PUBLIC, [["c", context], ["y", type], ["o", order]], sizes[i])), opaque(key, KIND_PRIVATE, [["c", context], ["y", random()], ["b", mailbox]], 6500)],
  };
}

// --- checks ----------------------------------------------------------------

async function nip11(url) {
  const response = await fetch(url.replace(/^ws/, "http"), { headers: { Accept: "application/nostr+json" }, signal: AbortSignal.timeout(15000) });
  const { software, version, supported_nips, limitation } = await response.json();
  return { software, version, supported_nips, limitation };
}

async function probe(url, page) {
  const report = {}, record = async (name, check) => { try { report[name] = await check(); } catch (error) { report[name] = `FAILED: ${error.message}`; } };
  const writable = loopback(url) || args.includes("--public-write");
  const key = randomBytes(32), published = [];

  await record("nip11", () => nip11(url));
  await record("extensions when the client offers permessage-deflate", async () => { const s = await session(url, { deflate: true }); s.close(); return s.extensions; });
  await record("extensions when the client offers none", async () => { const s = await session(url); s.close(); return s.extensions; });
  if (!writable) {
    await record("read-only query", async () => { const s = await session(url); const events = await s.query({ kinds: [KIND_PUBLIC], limit: 1 }); s.close(); return `EOSE after ${events.length} events`; });
    if (page) await record("browser", async () => {
      const result = await page.evaluate(pageSession, [url, [["query", { kinds: [KIND_PUBLIC], limit: 1 }]]]);
      return { extensions: result.extensions, query: `EOSE after ${result.results[0].length} events` };
    });
    return report;
  }

  const payload = loopback(url) ? await purityCase() : opaqueCase(key);
  const [order, update, cancel, sealed] = payload.events;
  const publicFilter = { kinds: [KIND_PUBLIC], "#o": [payload.order] };
  const mailboxFilter = { kinds: [KIND_PRIVATE], "#b": [payload.mailbox] };
  const contains = (events, expected) => expected.every(event => events.some(found => found.id === event.id));

  await record("publish", async () => {
    const s = await session(url), results = {};
    for (const [name, event] of [["public 1", order], ["public 2", update], ["public 3", cancel], ["private", sealed]]) {
      results[`${name} (${JSON.stringify(event).length} bytes)`] = await s.publish(event);
      published.push(event.id);
    }
    results["same event again"] = await s.publish(order);
    s.close();
    return results;
  });

  let stored = [];
  await record("stored events on a new connection", async () => {
    const s = await session(url);
    const byOrder = await s.query(publicFilter);
    const byOrderAndType = await s.query({ ...publicFilter, "#y": payload.types.slice(1) });
    const byContextAndType = await s.query({ kinds: [KIND_PUBLIC], "#c": [payload.context], "#y": [payload.types[0]] });
    const byMailbox = await s.query(mailboxFilter);
    const otherMailbox = await s.query({ kinds: [KIND_PRIVATE], "#b": [random()] });
    s.close();
    stored = [...byOrder, ...byMailbox];
    return {
      "by order": canonicalize(ids(byOrder)) === canonicalize(ids([order, update, cancel])),
      "by order and two types": canonicalize(ids(byOrderAndType)) === canonicalize(ids([update, cancel])),
      "by context and type": contains(byContextAndType, [order]) && byContextAndType.every(event => event.tags.some(tag => tag[0] === "y" && tag[1] === payload.types[0])),
      "by mailbox": contains(byMailbox, [sealed]) && byMailbox.every(event => event.tags.some(tag => tag[0] === "b" && tag[1] === payload.mailbox)),
      "another mailbox is empty": otherMailbox.length === 0,
      "bytes unchanged": [order, update, cancel, sealed].every(event => stored.some(found => canonicalize(found) === canonicalize(event))),
    };
  });

  if (payload.purity) await record("Purity verification of what the relay returned", async () => {
    const returned = payload.purity.map(event => unwrap(stored.find(found => JSON.parse(found.content).event_id === event.event_id)));
    assert.deepEqual(returned, payload.purity);
    const inner = await open(returned[3]);
    assert.deepEqual(inner, payload.ready);
    assert.equal(inner.event_id, purityId(inner));
    assert.ok(schnorr.verify(Buffer.from(inner.signature, "hex"), Buffer.from(inner.event_id, "hex"), Buffer.from(inner.author_pubkey, "hex")));
    return { unwrapped: returned.map(event => event.message_type), "opened inner": inner.message_type };
  });

  await record("live delivery after EOSE", async () => {
    const tag = random(), reader = await session(url), writer = await session(url);
    const next = await reader.live({ kinds: [KIND_PUBLIC], "#o": [tag] });
    const event = opaque(key, KIND_PUBLIC, [["o", tag]], 200);
    published.push(event.id);
    await writer.publish(event);
    const delivered = await next();
    reader.close(); writer.close();
    return delivered.id === event.id;
  });

  await record("largest PRIVATE size (32768 bytes of content)", async () => {
    const s = await session(url), tag = random(), event = opaque(key, KIND_PRIVATE, [["b", tag]], 32768);
    published.push(event.id);
    const result = await s.publish(event), back = await s.query({ kinds: [KIND_PRIVATE], "#b": [tag] });
    s.close();
    return { ...result, bytes: JSON.stringify(event).length, "returned unchanged": back.length === 1 && canonicalize(back[0]) === canonicalize(event) };
  });

  await record("expiration", async () => {
    const s = await session(url), tag = random();
    const soon = opaque(key, KIND_PUBLIC, [["o", tag]], 200, 4), past = opaque(key, KIND_PUBLIC, [["o", tag]], 200, -30);
    // strfry never deletes the newest stored event, so one more event follows the expiring one.
    const later = opaque(key, KIND_PUBLIC, [["o", tag]], 200);
    published.push(soon.id, past.id, later.id);
    const result = { "expiring in 4 s": await s.publish(soon), "already expired": await s.publish(past) };
    await s.publish(later);
    const served = async () => (await s.query({ ids: [soon.id] })).length;
    result["served before expiry"] = await served();
    await sleep(7000);
    result["served 3 s after expiry"] = await served();
    await sleep(12000);
    result["served 15 s after expiry"] = await served();
    s.close();
    return result;
  });

  if (page) await record("browser", async () => {
    const tag = random(), event = opaque(key, KIND_PRIVATE, [["b", tag]], 32768);
    published.push(event.id);
    const { extensions, results } = await page.evaluate(pageSession, [url, [["query", publicFilter], ["query", mailboxFilter], ["publish", event], ["query", { kinds: [KIND_PRIVATE], "#b": [tag] }]]]);
    return {
      extensions,
      "stored public events": canonicalize(ids(results[0])) === canonicalize(ids([order, update, cancel])),
      "stored private event": contains(results[1], [sealed]),
      "publish 32768 bytes": results[2].slice(2),
      "read back unchanged": results[3].length === 1 && canonicalize(results[3][0]) === canonicalize(event),
    };
  });

  if (!loopback(url)) await record("deletion request for the random test events", async () => {
    const s = await session(url);
    const result = await s.publish(signNostr({ kind: 5, tags: published.map(id => ["e", id]), content: "" }, key));
    s.close();
    return result;
  });
  return report;
}

let chromium = null, page = null, origin = null;
if (args.includes("--browser")) {
  const playwright = await import("playwright");
  chromium = await playwright.chromium.launch({
    ...(process.env.PURITY_CHROMIUM_EXECUTABLE && { executablePath: process.env.PURITY_CHROMIUM_EXECUTABLE }),
    ...(process.env.HTTPS_PROXY && { proxy: { server: process.env.HTTPS_PROXY } }),
  });
  // Chromium's Local Network Access check blocks a loopback WebSocket opened from
  // about:blank, so the page comes from a loopback origin.
  origin = http.createServer((_, response) => response.end("<!doctype html><title>probe</title>")).listen(0, "127.0.0.1");
  await new Promise(resolve => origin.once("listening", resolve));
  page = await chromium.newPage();
  await page.goto(`http://127.0.0.1:${origin.address().port}/`);
}
const reports = {};
for (const url of relays) reports[url] = await probe(url, page);
await chromium?.close();
origin?.close();
console.log(JSON.stringify(reports, null, 2));
