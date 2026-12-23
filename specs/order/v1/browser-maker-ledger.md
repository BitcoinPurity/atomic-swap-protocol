# Experimental browser maker ledger

REQ-003 / REQ-006 / TASK-009. Local persistence contract, not a new wire message or an approval of Phase 7, production wallets or mainnet. [Order v1](README.md), [wire](../../common/wire.md) and [SettlementTerms](../../common/settlement.md) remain authoritative for signed events.

## Boundary and native APIs

An ORDER precedes any trade journal. A maker MUST keep its inventory independently of `BrowserSwapJournal`; a fabricated trade ID MUST NOT stand in for an order ID. Rust/WASM coordinates the independent order and swap libraries. `purity-order-protocol` does not depend on swap or generate HTLCs. The binding applies order/asset/price/role/revision validation and swap's signed settlement semantics before reserving inventory.

Four pure APIs return JSON strings and have no persistence, network, signer or funds side effects:

- `create_browser_order_ledger(order_json, asset_limits_json, maker_pubkey, now_utc)` creates one empty ledger from a currently valid, strictly verified ORDER and locally approved asset limits. Maker MUST equal the signed author; profile IDs MUST match the ORDER context.
- `validate_browser_order_ledger(ledger_json, now_utc)` replays the original signed history and recomputes all inventory fields. Expired historical acceptance remains an obligation; it is not new permission.
- `prepare_browser_order_accept(ledger_json, take_json, accept_json, now_utc)` returns `{ledger_json,take_json,accept_json,duplicate,funds_authorized:false}`. Both events MUST pass current verification, referenced order and settlement validation. Reservation deadline MUST be strictly after current UTC. The maker supplies an already signed proposal; this API neither selects a taker nor signs ACCEPT.
- `prepare_browser_order_control(ledger_json, event_json, now_utc)` returns `{ledger_json,event_json,funds_authorized:false}` for valid next CANCEL / ORDER_UPDATE only. Revision 1 references ORDER; subsequent control references the preceding control. Missing, duplicate or equivocal revisions are rejected without modifying committed history. UPDATE remaining / reserved MUST equal the locally reconstructed inventory.

All integer inputs MUST be canonical decimal strings parsed with checked u64 arithmetic; signed prices and amounts use the core's checked arithmetic. Local ledger format is `purity-browser-maker-ledger-v1` with exactly `format,order_id,maker_pubkey,order_json,asset_limits_json,entries,remaining_amount,reserved_amount,available_amount,closed`. Unknown / duplicate fields are rejected. Maximum encoded UTF-8 size is 524288 bytes and history length 128 entries; exhaustion MUST stop new preparation rather than prune obligations.

Each entry is exactly one of:

```json
{"kind":"Accept","take_json":"original signed bytes","accept_json":"original signed bytes","recorded_at_utc":"1800000001"}
{"kind":"Control","event_json":"original signed bytes","recorded_at_utc":"1800000001"}
```

These are alternative entry shapes, not a concatenated JSON wire document. Entry UTC MUST be nondecreasing, no earlier than ORDER creation and no later than validation UTC. Replay validates every signed event at its recorded time; signatures and references remain necessary even inside authenticated storage. Original event strings MUST remain unchanged. Derived remaining / reserved / available / closed MUST exactly match replay. Each new accepted TAKE ID and secret hash MUST be unique within this ledger. This local reuse safeguard does not prove global secret freshness, secret ownership or cross-order key isolation.

Same active TAKE returns the original ACCEPT, even when caller supplies a different proposed ACCEPT; it MUST NOT create another reservation or replace signed bytes. An expired original ACCEPT or reservation cannot be renewed by replay. CANCEL closes new acceptance without deleting old obligations. Reservation TTL, order expiry, relay views, refund claims or public UPDATE MUST NOT release inventory. Settled/refunded resolution uses the separately authorized protected inventory interface described below; remaining MUST NOT decrease merely because ACCEPT was committed.

## Browser persistence

`BrowserMakerOrderJournal.create` accepts original ORDER, local limits, maker public key, user-controlled 32-byte local encryption key, verifier and optional UTC clock. New records use IndexedDB `purity-swap-browser-v1`, version 1, store `journals`, keyed by `order:<ORDER.event_id>`, with the unchanged maker-specific sealed format and AAD. The old `purity-order-browser-v1` / `orders` namespace is preserved for cold reads and compatible-writer fencing as defined by [protected inventory commit](../../swap/v1/browser-inventory-commit.md). It MUST NOT overwrite an existing key, including an undefined value, or silently replace a real legacy record. `open` is history/recovery-only and MUST NOT acquire new acceptance authority. `close` drops this instance's local authority and closes its connection; pending crypto / transaction work MUST recheck closure before returning authority.

Records have exactly `format="purity-browser-order-journal-v1",id,revision,iv,ciphertext`. Revision is canonical decimal 0..1048575, IV random 12 bytes lowercase hex. Ciphertext is AES-256-GCM including its 16-byte authentication tag. AAD is the UTF-8 encoding of JSON array `["Purity/BrowserOrderJournal/v1",order_id,revision]`. Keys are imported non-extractable; temporary import copies are zeroized. Signed event history and local limits MUST be inside ciphertext, not stored in cleartext. Key provisioning, backup and protection from compromised same-origin code remain application responsibilities; JavaScript/WASM cannot promise erasure of every copy.

Fresh owner authority binds to the exact committed sealed record. `accept` and `control` MUST acquire the same-origin exclusive Web Lock for this order, decrypt / replay the predecessor, then prepare with current UTC. New inventory, original ACCEPT/control and pending outbox MUST commit in one strict-durability IndexedDB readwrite transaction with exact predecessor CAS. Crypto work happens before the transaction. Key presence MUST be checked before reading its result; missing/changed predecessors, quota/errors, close and abort MUST reject. UTC MUST remain canonical u64 and nondecreasing for this instance.

After encryption and again after the put request succeeds, the transaction MUST re-run preparation at current UTC and validate the frozen proposed ledger. It MUST retain the initial recorded acceptance UTC; a valid one-second clock advance is not a different trade. Expiry or rewind before those checks MUST abort. This is a bounded local freshness check, not an atomic guarantee about the wall clock after transaction completion or subsequent network send. Any future sender MUST separately check its current deadlines.

Preparation results MUST NOT escape before transaction completion. Pure preparation failure and an aborted write do not mutate persistent inventory. Closure or a crash after durable completion can prevent the caller from receiving the result even though ACCEPT was committed. Such uncertainty MUST retain the committed reservation and original outbox for recovery, MUST NOT assume the write failed, and MUST NOT grant new acceptance or delivery authority on reopening. Multiple concurrent TAKE calls share the same CAS owner; competing creation attempts across tabs yield at most one fresh owner. A duplicate active TAKE returns authenticated original bytes without a new write. A cancellation remains readable after order expiry.

`read` returns `{ledger_json,revision,recovery_only,funds_authorized:false,outbox}`. Outbox entries are derived from exact signed committed history: `{action_id:event_id+":"+message_type,event_json,kind,transport_authorized:false}`. These are pending records only, with no ACK status, automatic publish, secret disclosure, READY, funds or inventory-release permission. Future PRIVATE sender/receipt integration is separately required. The snapshot is not a relay truth source.

Cold reopening is always recovery-only. A changed authenticated record fences the former owner; even restoring an older valid ciphertext MUST NOT let that still-live owner prepare another ACCEPT. This is not persistent anti-rollback protection: cold reading may display authentic older history. External backup import, durable anti-rollback checkpoint, resumed signing authority and trade resolution are separate gates. Applications MUST NOT treat this history display as spend or reservation-release authority.

## Required checks

Compiled WASM MUST test strict replay, all BUY/SELL and fixed Initiator mappings, exact integer limits, active duplicate TAKE, independent partial fills and overbooking, semantic settlement failures, secret-hash reuse, coherent control revisions and cancellation retention. Actual browser checks MUST exercise strict encrypted commits, concurrent takers, original bytes/outbox, wrong key / AAD / ciphertext, authenticated rollback, independent tabs, valid clock advance, expiry / rewind / close during crypto, transaction abort and cold recovery-only. These signed fixtures do not constitute complete peer negotiation, secret possession, wallet signing or settled swaps.

## Durable negotiation transport extension

The local [durable negotiation transport](browser-negotiation-transport.md) contract additionally applies: encrypted plaintext may wrap the unchanged native document and append-only attempts; `read` returns a `transport` array alongside the document. Empty legacy histories remain readable; cold open remains recovery-only. The scoped publisher implements TAKE/ACCEPT attempts and ACK observations, without changing native signed history, inventory or funds permissions. Its current action gate and exact encrypted predecessor MUST be independently checked.

An explicitly cold owner in the shared store MAY call the dedicated `resolveRecoveredSwapInventory` entry under the [protected inventory contract](../../swap/v1/browser-inventory-commit.md). Fresh current Native chain/history review, three-key proof and independent approval are required for a new Resolution. The returned owner MUST remain recovery-only and MUST NOT accept new orders or send PRIVATE messages; legacy database obligations remain read-only until their separately verified migration.

Legacy accepted obligations MAY enter the shared store only through [explicit retained-ciphertext migration](browser-order-migration.md). Migration returns a cold owner without inventory or funds authority; incomplete staging keeps the original legacy cold owner. A migrated marker MUST NOT permit fresh empty allocation.
