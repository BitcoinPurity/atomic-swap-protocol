# Experimental owned maker ORDER and public relay publication v1

REQ-006 / REQ-009 / TASK-010. This is a local application coordinator for the existing
order/wire interfaces. It MUST NOT construct HTLCs, custody assets, match takers or
infer settlement from ORDER or relay ACK. Only runtime-enabled BTC1/BTC regtest profiles
are accepted. No funding/private-key interface is added to the order protocol library.

Draft is exactly `{side,price:{N,D},amount,min_fill,expires_at}`. Values are canonical
u64 decimal strings except side BUY/SELL. Native preparation MUST validate both actual
runtime profile IDs, independent local asset limits, fixed BTC1-base/BTC-quote v1 asset
profiles with decimals=8, reduced price, exact quote, fill quantum and maximum amounts.
Expiry MUST be after creation and at most 86400 seconds later (reference-client local
policy). Unknown fields MUST fail. Contact MUST be the original local identity/HPKE/
mailbox with empty transport_hints; transport remains configurable independently.

`prepare_wallet_maker_order(profiles,limits,public_session,draft,nonce,now)` returns
`{body,quote_amount,fill_step,funds_authorized:false}`. It constructs the existing
ORDER envelope/context/capabilities with one CSPRNG raw32 nonce and no HTLC public
keys or secret hash/preimage. Initiator session sets initiator_party=maker;
Participant sets taker. `sign_wallet_maker_order(seed,session_nonce,material,
contact_material,profiles,limits,draft,entropy,now)` derives local public identity,
rebuilds its contact/body and signs that exact ORDER using BIP340 over event_id.
contact_material is exactly `{encryption_key_hex,mailbox_salt}`; entropy exactly
`{nonce,aux}`, both independent CSPRNG raw32 lowercase hex in the application.
It MUST repeat semantic validation and verify the resulting native maker-ledger root.
No preimage may enter the signing arguments or public ORDER.

`BrowserLocalWallet.createMakerOrder(session_id,profiles_json,asset_limits_json,
draft_json,options)` MUST authenticate the root/unbound session, check root profile
pins and native preview and require an explicit strict boolean approval. A single
UTC/monotonic/real 30-second scope covers lock queue and all awaits; expiry is also
bounded by ORDER expiry. Callback receives frozen `{operation:"SIGN_ORDER",session_id,
prepared,expires_at_utc,funds_authorized:false}` and scope signal. false returns null
without consuming the identity. Closure/cancellation/expiry/invalid values MUST fail.

The original order identity is reserved create-only before signing. Store/key are
sessions / `order/wallet_id/session_id`. Exact envelope is
`{format:"purity-local-wallet-maker-order-v1",wallet_id,session_id,iv,ciphertext}`;
raw12 IV and AES-GCM key are as the root. AAD is UTF-8 JSON.stringify of
`["Purity/LocalWalletMakerOrder/v1",root_hash,wallet_id,session_id]`.
Plaintext is exactly `{status,session_id,profiles_json,asset_limits_json,draft_json,
prepared_json,order_json,ledger_json,created_at_utc,funds_authorized:false}`.
prepared has null order/ledger; signed contains exact validated signed ORDER and
initial native ledger. Both writes MUST be strict transactions comparing the exact
session and original record; completed signature MUST not return before signed state
commits. Existing order identity MUST NOT sign a different or renewed ORDER.

`getMakerOrder(id)` MUST authenticate/decrypt and rederive the original preview,
verify signature and exact initial ledger and recheck storage before returning frozen
data. Prepared interruption is retained without automatic re-sign/publication.
The initial ledger is a reconstructable root, NOT current inventory. Later mutable
inventory MUST use the existing independently validated maker journal/state interfaces.

An order identity session MUST NOT bind directly to a funds agreement. The application
must allocate a separate per-fill session with fresh nonce/branch keys/Initiator secret
while retaining the order's identity/contact as appropriate. Allocation uses [maker-fill-v1](maker-fill-v1.md); full
TAKE/ACCEPT/partial-fill/update/cancel UI remain subsequent tasks. This coordinator
does not silently limit the protocol to one fill or reuse one secret across fills.

`publishMakerOrder(id,relay_urls,options)` MUST require separately approved frozen
`{operation:"PUBLISH_ORDER",order_json,relay_urls,expires_at_utc,funds_authorized:false}`.
URLs are 2–8 unique normalized WSS or loopback WS endpoints with no credentials/query/
fragment. Client MUST use the exact configured path. The same root scope holds through approval and delivery;
current ORDER expiry/signature is checked. Per-endpoint exchange budget is three seconds.

Client HELLO versions=[1] MUST precede validated WELCOME/version/frame-limit checking.
Relay-negotiated permessage-deflate is accepted; control frames are bounded to 8192 bytes.
Before PUBLISH, a strict encrypted attempt MUST commit against exact session and order
predecessors. ACK MUST match request_id/event_id and native relay schema. Relay accepted
means message reception only. Malformed ACK cannot upgrade a result; unavailable
endpoints return unknown. One endpoint's failure MUST not discard another's accepted
fact. No automatic republish occurs; every new call requires fresh explicit approval.

Attempt key is `publication/wallet_id/session_id/request_id`. Envelope is exact
`{format:"purity-local-wallet-order-publication-v1",wallet_id,session_id,iv,ciphertext}`.
AAD is UTF-8 JSON.stringify of
`["Purity/LocalWalletOrderPublication/v1",root_hash,wallet_id,session_id,request_id]`.
Plaintext is exact `{event_id,relay_url,request_id,started_at_utc,completed_at_utc,status,
ack_json,funds_authorized:false}`. status started has null completion/ACK; accepted/
rejected require exact ACK; unknown has null ACK. Completion compare-and-write retains
the attempt and exact ACK. Failure before handshake/PUBLISH has no claimed durable send.
`getMakerPublications(id,afterNonce?)` authenticates and rechecks up to 128 records in
nonce order, not chronological/global/latest order. Continue after the last request_id;
short/empty page ends traversal. Selected pages are not current availability proof.

The reference form parses BTC1 decimals and sat/BTC1 decimal prices into exact integers/
reduced fractions without Number arithmetic. Independent local profile/asset JSON is
still expert configuration. Signing and public disclosure have distinct dialogs/buttons;
keys/secrets never enter them. Lock/selection/settings clear display and late callbacks
are generation guarded. Export/import of maker/publication history, cancellation/update,
discovery/negotiation, fill allocation and current chain-risk/funds UI remain required.
Mainnet stays disabled. Encryption does not prove external anti-rollback or physical
durability, and no receipt/index can treat these messages as a completed trade.

Independent local fill allocation is specified in [maker-fill-v1](maker-fill-v1.md). This does not itself accept TAKE or implement inventory/funds UI.
