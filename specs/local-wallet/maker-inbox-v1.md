# Experimental owned maker TAKE inbox v1

`receiveMakerTakes(original_session_id, relay_urls, options)` polls signed original maker ORDER mailbox using BrowserPrivateReceiver.receiveOrder. Only an unbound original session with its authenticated signed ORDER is eligible; a maker-fill child is not an inbox identity. Existing configured2–8 distinct public WSS or loopback WS relays are used. No peer private key leaves the wallet.

The root Web Lock and a UTC/real30second operation budget cover source authentication and sequential bounded receiver sessions (1500ms per endpoint). The SDK pins native mailbox metadata, validates handshake/snapshot/live/request/cursor scope, decrypts PRIVATE using the local encryption key and validates both signatures/context/TAKE fields. Unknown/unrelated ciphertext is not an acceptance. Native candidate must have TAKE type and all funds/inventory/secret-exposure permissions false.

## Persistence

Storage: `maker-inbox/<wallet_id>/<session_id>/<take_id>` in the existing sessions database, maximum128 distinct candidates per original order/session. Each sealed envelope has exact format=`purity-local-wallet-maker-inbox-v1`, wallet_id, session_id, order_id, take_id, iv, ciphertext. AES-GCM AAD is JSON array `["Purity/LocalWalletMakerInbox/v1", root_hash, wallet_id, session_id, order_id, take_id]`.

Plaintext is the public MakerTakeCandidate: original order_id, take_id, canonical signed take_json, observations and funds_authorized/inventory_authorized:false. Each observation retains outer_json, received_at_utc and SDK source `{relay_url,subscription_id,cursor}`. Maximum32 observations per candidate and bounded1MiB plaintext. Identical source/outer observations are idempotent. New subscriptions may yield new provenance observations, but identical signed inner TAKE always remains one candidate.

Strict create-only/exact-predecessor CAS MUST compare the original session ciphertext and original maker ORDER ciphertext atomically before storing each candidate. Capacity/validation/storage failures preserve earlier entries and prevent treating that source snapshot as complete. No marker or inventory amount is rewritten by reception. Receive results report source snapshot/unknown, received and changed; partial retained records remain historically readable even when an endpoint later fails.

## Read and UI

`getMakerTakes` authenticates original root/session/order/AAD and exact bounded candidate schema, validates source URLs/cursors/subscriptions, chronological recorded UTC, and reopens every PRIVATE at its recorded receipt time. Every observation must reproduce the same original signed TAKE/order_id/take_id. Duplicate identical observation keys, changed ciphertext/source/inner or overflow fail closed. Historical read is readonly and does not sign or decrypt a new peer message as a current negotiation grant.

Current ORDER expiry prevents new valid polling; it does not erase prior authenticated history. The current reference UI shows exact minimal-unit amounts, observed revision, taker identity and source count as a historical proposal only, clears display/aborts operation on wallet lock or identity change, and exposes no accept/reject or reserve action yet.

A received TAKE does not establish globally authoritative order state, current inventory, current risk or an agreed trade. Maker local acceptance must later validate current revision/amount availability, retire/reject duplicates and atomically persist reservation/ACCEPT/outbox. This inbox does not perform those actions, activate recovery or give mainnet permission. Full encrypted recovery export/import and independent latestness remain separate Phase8/9 work.
