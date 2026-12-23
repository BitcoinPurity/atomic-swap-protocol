# Relay transport v1: Purity events over Nostr (draft)

Relays are public Nostr relays speaking [NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md). The project ships no relay of its own. A relay stores and forwards opaque Nostr events; it does not verify Purity events, match orders, hold funds or settle trades. Event signatures remain end-to-end. The browser demo uses `wss://relay.bitcoinpurity.org` by default. Development and tests use a local Nostr relay.

Remote endpoints MUST use WSS with normal certificate validation; WS is permitted only for `localhost`, `127.0.0.1` and `::1`. URL credentials, queries and fragments are rejected. A client MAY accept permessage-deflate when a relay negotiates it, because browsers always offer it and many relays enable it by default. Compressed frame lengths depend on content, so a network observer may learn more than from uncompressed frames; compression hides and authenticates nothing.

## Wrapping

Each complete signed Purity event travels as the `content` of one Nostr event.

| Field | Value |
| --- | --- |
| `kind` | `8788` for `PRIVATE`, `8787` for every other message type |
| `content` | RFC 8785 canonical JSON of the complete signed Purity event |
| `created_at` | The Purity event's `created_at` |
| `tags` | In this order: `["c", network_context]`, `["y", message_type]`, `["u", author_pubkey]`; then `["b", payload.recipient_mailbox]` for `PRIVATE`, or `["o", order_id]` when an order ID applies (the event ID of an `ORDER`, otherwise a string `payload.order_id`); then `["expiration", expires_at]`, except on a cancellation tombstone |
| `pubkey`, `sig` | A fresh random secp256k1 key for each wrap, used once and discarded |

A cancellation tombstone is a `CANCEL`, or an `ORDER_UPDATE` whose payload status is `CANCELLED`. It carries no `expiration` tag, so a relay that honors [NIP-40](https://github.com/nostr-protocol/nips/blob/master/40.md) does not delete it before the order it cancels. The Nostr key carries no authority. A fresh key per wrap keeps wraps unlinkable and leaves deletion requests to the publisher alone. Re-publishing the same Purity event produces a different Nostr event; receivers merge by Purity `event_id`.

A receiver MUST check the Nostr event ID and BIP340 signature, that `content` is canonical, the Purity event ID and signature, that `kind` matches the message type, and that the tags equal those derived from the content. A Nostr event that fails any check is dropped. Anyone can publish to a public relay, so a dropped event does not fail the relay connection.

Purity size limits are unchanged: 16 KiB per event, 32 KiB per `PRIVATE` event. A Nostr message carrying one wrapped event fits in 65536 bytes; clients reject larger incoming messages.

## Session adapter

Clients keep one session interface per relay connection and implement it locally on top of NIP-01. The interface uses JSON frames with `type` and `request_id` (printable ASCII, 1–64 bytes); timestamps, limits and cursors are strings. These frames never leave the client.

| Frame | Fields beyond type/request_id | Nostr mapping |
| --- | --- | --- |
| HELLO | versions (sorted string array) | Answered locally once the WebSocket opens |
| WELCOME | version, limits, capabilities | Local: version `1`, limits `frame_bytes` 32768, `subscriptions` 16, `events` 10000, capabilities `snapshot`, `mailbox`, `fetch` |
| PUBLISH | event (complete SignedEvent) | `["EVENT", wrap]` |
| ACK | event_id, accepted (bool), code | From `["OK", id, ok, message]`: `ok`, or a `duplicate:` message, gives accepted `Accepted`; a `rate-limited:` message gives rejected `RateLimited`; any other gives rejected `Rejected` |
| SUBSCRIBE | subscription_id, filter | `["REQ", id, nostr_filter]` |
| SNAPSHOT_BEGIN, SNAPSHOT_EVENT, SNAPSHOT_END | subscription_id, boundary_cursor / cursor, event | Stored events before `EOSE` |
| EVENT | subscription_id, cursor, event | Events after `EOSE`, with request_id `live` |
| FETCH | filter, optional after_cursor, limit | `["REQ", id, nostr_filter]`, closed after `EOSE` |
| CLOSE | subscription_id | `["CLOSE", id]` |
| ERROR | code | `UnsupportedFilter`, `CursorExpired`, `RateLimited` |

A filter has optional arrays `message_types`, `authors`, `order_ids` and `mailboxes`: OR within a field, AND between fields. Public subscriptions use `kinds` `[8787]` and map message types, authors and order IDs to `#y`, `#u` and `#o`. Private subscriptions use `#b` as their only tag filter. The browser requests a `limit` of 1024 and the native runtime requests pages of 100. Some relays return incomplete snapshots when a mailbox filter includes `kinds` or additional tags. The client verifies kind 8788 locally. For public subscriptions, the adapter serializes `kinds` before tag filters for compatibility with relays that return empty snapshots when tags come first. An empty filter matches public events only. Other filter fields, including the former `markets` and `sides`, produce `UnsupportedFilter`. The adapter applies the complete session filter to every verified, unwrapped event, including message type, author, order ID and mailbox.

On SUBSCRIBE the adapter buffers stored events until `EOSE`, drops invalid and duplicate events, drops `PRIVATE` events created more than 120 seconds and public events created any time after current UTC, and drops events whose `expires_at` is at or before current UTC unless they are cancellation tombstones, because relays need not honor NIP-40. Clients ignore `NOTICE` and NIP-42 `AUTH` messages and skip relay messages over 65536 bytes or that are not JSON, without failing the exchange. It sorts the rest by `created_at` and then event ID, and emits SNAPSHOT_BEGIN, one SNAPSHOT_EVENT each, and SNAPSHOT_END. Session cursors are `epoch:sequence`, with a random decimal epoch per connection and sequences counting from 1; the boundary is the last snapshot sequence. Live events continue the sequence. Session cursors have no meaning outside their connection: a SUBSCRIBE `after_cursor` produces `CursorExpired`, and the client takes a fresh snapshot.

FETCH cursors persist across connections. A FETCH cursor is `created_at:event_id` of the last delivered event, so a page always moves past events that share one second. FETCH requests stored events with `since` 120 seconds before the cursor and `limit` 100, then repeats with `until` set to the oldest returned `created_at` until a relay answer holds fewer than 100 events, because a relay that caps a request returns its newest matches; relays must serve at least 100 events per request. More than 100 matches within one second cannot be paged past the relay cap. A page delivers, in `created_at` and event ID order, the events at or before the cursor within that window, which do not move the cursor, and then at most `limit` events after it. The boundary cursor is the last delivered event after the cursor, or the request cursor (`0:` followed by 64 zeros without one) when none follows. A cursor in any other form, such as an `epoch:sequence` cursor or a decimal cursor saved by an earlier client, produces `CursorExpired`, and the client fetches again without a cursor. Events within the window are redelivered, so receivers MUST treat a repeated Purity event ID as a duplicate. A fetch that needs more than 20 requests fails.

ACK is transport acceptance only. A Nostr relay assigns no arrival order and promises neither completeness nor retention: a relay may drop, delay, reorder or keep expired events, and may return fewer stored events than exist. Clients merge events from several relays by event ID. A cursor does not order trades or create global consensus. Do not select a winner by relay count. Re-publish on another relay; a maker online TAKE is still required.

## Metadata and abuse

The tags repeat signed fields that the Purity event already exposes: network context, message type, author, order ID and the recipient mailbox of a `PRIVATE` envelope. The relay also sees client addresses and timing. Relays apply their own rate limits, sizes and retention; the project cannot enforce per-source, per-mailbox or retention budgets on a public relay. Clients bound what they accept per connection and verify every event before use, and recipients authenticate `PRIVATE` senders after decryption. Mailbox read authorization is not available: anyone can read a mailbox's ciphertext. No matching, swap decisions, wallet calls or chain-settlement assertions take place at the relay.

The experimental durable READY-only browser client is specified in [browser-private-publisher.md](browser-private-publisher.md). Its ACK is transport metadata and its cold journal remains recovery-only; it does not implement negotiation or private intake.
