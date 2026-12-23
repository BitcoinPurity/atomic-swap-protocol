# Browser pre-agreement PRIVATE negotiation (experimental v1)

REQ-003 / REQ-006 / TASK-009. This local adapter reuses [wire](../../common/wire.md), [HPKE](../../common/private.md), order v1 and swap v1. It does not change signed schemas. Only experimental regtest is supported; it is not a complete Phase 7 trading runtime or mainnet permission.

## Pinned context and native APIs

`context_json` MUST be strict JSON with exactly the three required string fields `order_json,asset_limits_json,local_author_pubkey`, and optional string `take_json`. Null is not absence. Signed strings MUST independently pass strict parsing and current BIP340 verification, with zero future tolerance. The complete context is bounded by the wire parser's 32768 UTF-8 bytes. UTC MUST be a canonical u64 decimal string.

`asset_limits_json` uses the existing independently approved local limits schema. ORDER MUST match its market, assets and both chain profile IDs. The local author MUST be the signed maker, or the author of the supplied TAKE. TAKE MUST bind this ORDER, match exact amount/price/profile/capability constraints, and have valid compressed secp256k1 points for both redeem/refund keys on both chains. The optional TAKE pins a specific proposal; it is not an acceptance or durable taker intent.

- `browser_order_mailbox(context_json,private_key,now_utc)` validates current context and returns `format="purity-browser-order-mailbox-v1",order_id,local_author_pubkey,local_party,peer_pubkey,recipient_mailbox,recipient_key_id,network_context`. The maker without a selected TAKE has null peer; with TAKE the peer is that taker. The taker MUST supply TAKE and its peer is the maker. Local X25519 key MUST be lowercase 64-character hex and derive the exact signed recipient key ID. Key bytes MUST NOT appear in results.
- `open_browser_order_message(context_json,outer_json,private_key,now_utc)` authenticates PRIVATE, pinned peer when present, network context, recipient key and signed mailbox before HPKE opening. The existing canonical plaintext, author/time equality, domain/AAD, padding and no-nesting requirements remain mandatory.
- `seal_browser_order_message(context_json,inner_json,signing_key,randomness_json,now_utc)` accepts only the taker's exact frozen signed TAKE or the maker's linked ACCEPT/REJECT. Both paths MUST supply TAKE. Contact MUST come exclusively from signed ORDER/TAKE, never an unsigned relay address or caller-selected mailbox. The current inner author MUST be local and the key MUST match it. Randomness is the existing exact `{nonce,entropy,aux}` schema; each field MUST be fresh local CSPRNG output. This API returns ciphertext only, not delivery or storage authority.

## Candidate validation and demultiplexing

Maker intake recognizes TAKE; taker intake recognizes ACCEPT/REJECT for its frozen TAKE. Other authenticated message families and other order/TAKE references return `disposition="unrelated"`, with no inner JSON or signed context. Shared contacts MAY carry READY and other active swap traffic; negotiation intake MUST NOT mistake them for a new candidate.

A matching TAKE MUST pass order semantic and compressed-key validation, and its latest-first-funding UTC MUST be strictly after current UTC. Intake MUST NOT reconstruct authoritative available inventory from public ORDER: minimum fill/tail eligibility, cancellation, race resolution and actual reservation belong to the maker's durable local ledger.

A matching ACCEPT MUST pass `validate_signed_agreement` with the same approved local limits. This checks linked signed ORDER/TAKE/ACCEPT, deterministic roles, amount/price, settlement digest, scripts, lock relationships, deadlines, capability/risk/fee constraints and keys. Its reservation deadline MUST be strictly after current UTC. A matching REJECT MUST bind the same ORDER/TAKE/context and maker author. A signature alone is insufficient.

A candidate returns `disposition="candidate",order_id,take_id,message_type,peer_pubkey,inner_event_id,inner_event_json`; inbound results also include `outer_event_id`. Inner JSON is the verified canonical signed event, retaining its ID/signature. ACCEPT additionally returns `trade_id,agreement_id,signed_context_json`, with the existing `{order,take,accept,asset_limits,now_utc}` shape accepted by `BrowserSwapState`. This conversion is not persistent trade linkage or active swap authorization.

All dispositions MUST contain `inventory_authorized:false,funds_authorized:false,secret_exposure_authorized:false`. Decoding MUST NOT select a taker, reserve/release inventory, write a journal, send READY, sign funding or reveal a secret. Applications explicitly choose an accepted proposal and use the maker ledger's atomic acceptance operation. Callers MUST separately preserve original signed history and obtain durable send/trade/watch/recovery permissions.

## Bounded browser reception

`BrowserPrivateReceiver.receiveOrder(context,key,relayUrl,sink,options)` uses the same fresh HELLO → SUBSCRIBE → snapshot → live pump as READY intake. It MUST authenticate current context/key before opening a socket. Remote endpoints MUST be WSS; WS is restricted to loopback. Userinfo/query/fragment are rejected.

The filter MUST request PRIVATE and the signed mailbox. Authors MUST be pinned to the peer if known; maker discovery without a selected TAKE MUST omit authors. A relay filter is not an authentication boundary. The receiver MUST not supply a cached after-cursor to suppress potentially unseen events.

Control frames, request/subscription IDs, snapshot boundary, epoch, bounded cursor sequence, PRIVATE signature and raw event bytes MUST be checked. The shared limits are 1024 frames and 32 MiB cumulative UTF-8, past which event frames are dropped without ending the session, 65536 characters per frame, and 1–10000 ms monotonic session budget (default 1000 ms). Native context preparation consumes the same budget. Clock must be nondecreasing before preparation and throughout processing; current signed deadlines use UTC, not chain MTP.

Each order message is opened and semantically validated before `sink(candidate,outer_json,source,check)`. Authenticated unrelated messages and rejected HPKE/semantic candidates MUST NOT reach sink. A schema-valid signed but invalid TAKE MUST NOT prevent a later valid candidate within the bounded session. Context expiry/key failure, malformed relay/control frames, clock rewind, budget/cancellation and sink/storage failures still fail the session; they MUST NOT be hidden as harmless messages. A malicious relay can interrupt availability; users can replace it.

Source is `{relay_url,subscription_id,cursor}` and does not prove trade or inventory state. Applications MUST call `check` before/after asynchronous storage. The pump drains any entered sink work on cancellation/timeout before returning/rejecting. Durable completion may precede cancellation; callers MUST reconcile storage rather than assume a thrown call never committed. Timeout only reports successful delivery after an exact SNAPSHOT_END. Earlier valid writes are not rolled back when a later frame fails.

`{snapshot_complete:true,received,changed}` counts processed PRIVATE frames (including ignored candidates) and sink-reported changes, not transactions. Snapshot/live and multi-relay copies MUST be authenticated even when a cursor or inner ID repeats; sink is responsible for durable deduplication by signed inner identity. The receiver never publishes or grants funds permission.

## Required checks and remaining integration

Compiled WASM MUST cover all BUY/SELL × maker/taker Initiator roles, exact frozen TAKE, wrong actor/key/contact/context, duplicates/null/unknown input, current expiry, malformed compressed keys, signature-valid wrong prices/settlement/destinations/risk and unrelated shared traffic. Browser pump checks MUST cover snapshot/live, poison followed by valid TAKE, current preflight budget, clock/expiry, wrong frame/epoch/boundary, cancellation and drained storage errors.

Actual Chrome tests MUST use both replaceable Rust relays, native HPKE, explicit durable maker acceptance/dedup, ACCEPT conversion to a separate initial swap journal, encrypted inventory and cold read-only reopening. Fixture publication is not a product durable publisher or persistent taker intent. No test in this adapter alone establishes chain-proved inventory resolution, watch installation, first-secret release, complete browser settlement, backup/anti-rollback reactivation, normal HTTPS/WSS deployment or the official-server-disappearance acceptance gate.
