# Experimental protected maker order controls v1

`createOrderControl(parent_session, kind, reason_code, duration_seconds, options)` signs only existing purity-order v1 ORDER_UPDATE or CANCEL, through independent SIGN_ORDER_CONTROL approval. `getOrderControls(parent)` reads authenticated prepared/signed originals. Original maker identity/ORDER and the current Native inventory ledger MUST be authenticated; initial ORDER counters MUST NOT replace current reservations.

The body builder derives the next revision and previous_update_id from the current ledger's last verified Control (revision one points to ORDER ID). ORDER_UPDATE carries exactly Native-stamped remaining_amount and reserved_amount; status derives from those quantities and the original amount. Caller-provided fills/price/amount changes are not accepted by this API. CANCEL contains the original order reference, chained revision and bounded reason code. Neither message changes the original ORDER or a signed settlement agreement. Expiry is clamped to original ORDER; nonce/aux are local CSPRNG and integers remain canonical bounded decimal strings. Existing Native event signing/schema and order-control semantic validation are reused.

## Atomic history

One 30-second UTC/monotonic/real scope starts at queue entry and is clamped to control expiry. Refusal leaves no record. A strict transaction MUST store the approved prepared intent before private signing and initialize maker-state if absent, comparing exact parent session, ORDER and state predecessors. After signature/body and Native control validation, one strict transaction MUST install the completed original and next ledger/history/outbox. Failure cannot silently overwrite the prepared intent or re-sign.

The maker-state encrypted format retains its original keys and original untagged WalletAcceptRecord entries. It additionally permits a `{kind:"Control", nonce}` reference in the same ordered history. Each reference MUST resolve to an authenticated signed control record whose ledger_before_json equals the immediately replayed prefix. The Native ledger itself remains the existing Accept/Control schema. Public outbox MUST follow that same history order; separate ACCEPT and control arrays cannot reorder messages. Existing ACCEPT bytes/bindings/quantities MUST remain unchanged.

Control records use AES-GCM with the existing local JSON-record domain, root ciphertext digest, wallet/parent-session ID, distinct order-control format and nonce in AAD. At most 128 records/history entries and 1 MiB record bodies are retained. Reader MUST reconstruct the unsigned body, verify signed originals and replay Native control semantics at recorded UTC. It MUST reject missing/changed references and older valid state snapshots omitting any locally signed control. This is local consistency, not a whole-environment anti-rollback proof.

A prepared unresolved control MUST block new ACCEPT, REJECT, ACCEPT delivery and later control creation until independently recovered/resolved. Passive state/history reading and existing bindings remain available. Rewriting a marker or declaring it absent is not a recovery mechanism.

## Cancellation boundary

CANCEL closes new acceptance through the Native ledger. It MUST NOT release reservations, erase an ACCEPT, reassign a fill session, cancel a funded HTLC or drop watch/refund/recovery obligations. Those require the existing verified settlement/inventory-resolution paths and their independent approvals. ORDER_UPDATE merely announces the current maker view; relays do not become authoritative inventory databases. Other peers may temporarily retain stale views.

Separate public publication approval/ACK history and actual controls UI are still required. Complete terminal inventory/funds/recovery UI and Phase8/9 gates remain open; mainnet remains disabled.
