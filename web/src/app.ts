import init, { validate_event, quote_amount, nostr_wrap, nostr_filter, nostr_receive } from "../wasm/purity_wasm.js";
import { NostrRelaySocket } from "./nostr-relay.js";
type Event = {
  event_id: string;
  message_type: string;
  author_pubkey: string;
  created_at: string;
  expires_at: string;
  payload: Record<string, unknown>;
};
const element = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const text = (id: string, value: string) => {
  element(id).textContent = value;
};
const value = (id: string) => element<HTMLInputElement>(id).value;
const now = () => String(Math.floor(Date.now() / 1000));
const sockets = new Map<string, NostrRelaySocket>();
const ready = new Set<string>();
const events = new Map<string, Event>();
let database: IDBDatabase;
let sequence = 0;
const requestId = () => `ui-${++sequence}`;
function endpoint(raw: string, ws: boolean): string {
  const u = new URL(raw);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (
    u.username ||
    u.password ||
    !(ws
      ? u.protocol === "wss:" || (local && u.protocol === "ws:")
      : u.protocol === "https:" || (local && u.protocol === "http:"))
  )
    throw Error("Remote endpoints require TLS and URLs without credentials");
  return u.href;
}
function verified(raw: string): Event {
  return JSON.parse(validate_event(raw, now())) as Event;
}
function showEvents() {
  const list = element("events");
  list.replaceChildren();
  for (const e of events.values()) {
    const li = document.createElement("li");
    li.textContent = `${e.message_type} · ${e.event_id}`;
    list.append(li);
  }
}
function connections() {
  text(
    "status",
    ready.size
      ? `Connected to ${ready.size} relays · local verification enabled`
      : "WASM ready · no services connected",
  );
  const list = element("connections");
  list.replaceChildren();
  for (const [url, ws] of sockets) {
    const li = document.createElement("li");
    li.textContent = `${url} · ${ready.has(url) ? "Subscribed" : ws.readyState === WebSocket.OPEN ? "Negotiating" : "Connecting"}`;
    list.append(li);
  }
}
async function remember(e: Event) {
  if (events.has(e.event_id) || e.message_type === "PRIVATE") return;
  const tx = database.transaction("events", "readwrite");
  // A shared relay carries every network's traffic: keep the newest 1,000 events.
  if (events.size >= 1000) {
    const oldest = [...events.values()].reduce((a, b) => (BigInt(b.created_at) < BigInt(a.created_at) ? b : a));
    events.delete(oldest.event_id);
    tx.objectStore("events").delete(oldest.event_id);
  }
  events.set(e.event_id, e);
  tx.objectStore("events").put(e);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(Error("Could not write to the public event cache"));
  });
  showEvents();
}
function disconnect() {
  for (const ws of sockets.values()) ws.close();
  sockets.clear();
  ready.clear();
  connections();
}
async function connect() {
  disconnect();
  const urls = [
    ...new Set(
      value("relays")
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
  if (urls.length > 8) throw Error("Connect to at most 8 relays");
  for (const raw of urls) {
    const url = endpoint(raw, true);
    const ws = new NostrRelaySocket(url, { nostr_wrap, nostr_filter, nostr_receive });
    sockets.set(url, ws);
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: "HELLO",
          request_id: requestId(),
          versions: ["1"],
        }),
      );
      connections();
    };
    ws.onclose = () => {
      if (sockets.get(url) === ws) {
        ready.delete(url);
        sockets.delete(url);
        connections();
      }
    };
    ws.onerror = () => text("status", `${url} Connection failed`);
    ws.onmessage = async (message) => {
      try {
        if (
          typeof message.data !== "string" ||
          new TextEncoder().encode(message.data).length > 65536
        )
          throw Error("Invalid message size or type");
        const frame = JSON.parse(message.data);
        if (frame.type === "WELCOME") {
          if (frame.version !== "1") throw Error("Unsupported relay protocol version");
          ready.add(url);
          ws.send(
            JSON.stringify({
              type: "SUBSCRIBE",
              request_id: requestId(),
              subscription_id: "public",
              filter: {
                message_types: [
                  "ORDER",
                  "ORDER_UPDATE",
                  "CANCEL",
                  "TRADE_RECEIPT",
                ],
              },
            }),
          );
          connections();
        } else if (frame.type === "EVENT" || frame.type === "SNAPSHOT_EVENT") {
          await remember(verified(JSON.stringify(frame.event)));
        } else if (frame.type === "ERROR") {
          throw Error(`relay: ${String(frame.code)}`);
        } else if (frame.type === "ACK") {
          text(
            "verification",
            frame.accepted
              ? "The relay acknowledged receipt. The trading party still needs to accept the order."
              : `Relay rejected the event:${String(frame.code)}`,
          );
        }
      } catch (error) {
        text("status", `Message rejected:${String(error)}`);
      }
    };
  }
  connections();
}
function action(id: string, fn: () => unknown) {
  element<HTMLButtonElement>(id).onclick = async () => {
    try {
      await fn();
    } catch (error) {
      text("status", String(error));
    }
  };
}
action("disconnect", disconnect);
action("connect", connect);
action("verify", () => {
  const e = verified(value("event"));
  text(
    "verification",
    `Signature and structure verified:${e.message_type}\n${e.event_id}\nThe order history, transaction terms or chain status has not yet been validated. `,
  );
});
action("publish", () => {
  const e = verified(value("event"));
  if (
    !["ORDER", "ORDER_UPDATE", "CANCEL", "TRADE_RECEIPT", "PRIVATE"].includes(
      e.message_type,
    )
  )
    throw Error("Encrypt private negotiation messages in a PRIVATE envelope first");
  if (ready.size === 0) throw Error("No relays connected");
  for (const url of ready)
    sockets
      .get(url)
      ?.send(
        JSON.stringify({ type: "PUBLISH", request_id: requestId(), event: e }),
      );
});
action("clear", () => {
  const tx = database.transaction("events", "readwrite");
  tx.objectStore("events").clear();
  events.clear();
  showEvents();
});
action("quote", () =>
  text(
    "quote-result",
    `${quote_amount(value("price-n"), value("price-d"), 8, value("base-amount"))} quote smallest units`,
  ),
);
action("tip", async () => {
  const profile = value("profile");
  if (!/^[0-9a-f]{64}$/.test(profile)) throw Error("Enter the expected profile ID first");
  const response = await fetch(endpoint(value("chain"), false), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op: "tip" }),
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error(`Chain endpoint returned ${response.status}`);
  const body = await response.json();
  if (
    body.network !== "regtest" ||
    body.profile !== profile ||
    body.result?.chain !== "regtest"
  )
    throw Error("Chain identity mismatch");
  text("chain-result", JSON.stringify(body.result, null, 2));
});
try {
  await init();
  database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("purity-public-events-v1", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("events", { keyPath: "event_id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(Error("Browser storage is unavailable"));
  });
  const request = database
    .transaction("events")
    .objectStore("events")
    .getAll(undefined, 1000);
  request.onsuccess = () => {
    for (const raw of request.result) {
      try {
        const e = verified(JSON.stringify(raw));
        events.set(e.event_id, e);
      } catch {}
    }
    showEvents();
  };
  for (const id of ["connect", "verify", "publish", "quote"])
    element<HTMLButtonElement>(id).disabled = false;
  text("status", "WASM ready · no services connected");
} catch (error) {
  text("status", `Initialization failed:${String(error)}`);
}
window.addEventListener("pagehide", disconnect);
