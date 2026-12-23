# Durable negotiation to browser swap journal (experimental v1)

REQ-003 / REQ-006 / TASK-009. This application adapter coordinates the independent order and settlement libraries. It MUST NOT give the order core HTLC construction, signer or chain duties. Mainnet remains disabled.

## Current Native preparation

`prepare_browser_negotiated_swap(source_kind,source_json,action_id,material_json,now_utc)` accepts `maker` or `taker` only. Maker source MUST be a validated committed [maker ledger](browser-maker-ledger.md); the exact `accept.event_id + ":ACCEPT"` MUST select a stored acceptance using the current selector. Taker source MUST be a validated [intent](browser-taker-intent.md) with exactly one currently valid authenticated ACCEPT; pending, rejected, conflicting or another ACCEPT action MUST fail. Signatures, asset limits, role, settlement and reservation deadlines MUST be revalidated at current canonical u64 UTC. First funding cutoff MUST still be in the future. An order cancellation does not delete an already accepted maker obligation.

Material MUST have exactly `identity_key_hex,encryption_key_hex,swap_keys` and, for Initiator only, `secret_hex`. Null, unknown/duplicate fields, unsupported purposes, malformed keys and scalars MUST fail. Scalars and the 32-byte secret MUST be 64 lowercase hex characters. Identity public key MUST equal the local BIP340 author. The local X25519 key ID MUST equal the signed local ORDER/TAKE contact. Identity MUST be separate from the active HTLC keys; HTLC private scalars MUST NOT reuse the encryption scalar.

`swap_keys` MUST have two entries in first/second leg order. Each entry is exactly `chain_profile,purpose,key_hex`. Initiator owns first refund and second redeem; Participant owns first redeem and second refund. The chain and compressed ECDSA public key MUST equal the signed settlement leg and purpose. These are the two active HTLC keys, not the unused counterpart of every TAKE capability keyset, nor the future funding wallet input keys. External/hardware signers and deterministic derivation are separate future integrations.

Initiator MUST provide a 32-byte local secret matching the signed SHA256 commitment. A taker Initiator MUST also preserve exactly the secret already frozen in its intent. Participant MUST NOT provide an unobserved secret. No material from this adapter may be sent to a relay or an external signer.

Result is an initial swap snapshot with `trade_id,agreement_id,state,private_material,runtime,outbox`. State role MUST come from the signed agreement; all booleans are false, runtime is empty and outbox is empty. Private material contains:

- `signed_context_json`: validated ORDER/TAKE/ACCEPT, approved asset limits and creation UTC;
- `local_author_pubkey`;
- `negotiation_keys`: identity/encryption keys and the two swap keys, without a secret field;
- `local_secret={secret_hash,secret_hex}` for Initiator only;
- `negotiation_binding` with exactly `format="purity-browser-negotiated-binding-v1",source_kind,source_id,action_id,created_at_utc,source_json`.

Source ID is maker order ID or taker TAKE ID. `source_json` MUST be the exact validated native document from encrypted local storage; transport wrappers/ACKs are not settlement commitments. It preserves a historical source view. It does not certify all future inventory decisions or the continuing absence of conflicting peer messages.

## Historical validation and storage

`validate_browser_negotiated_binding(snapshot_json)` MUST reconstruct preparation at the binding's original UTC, compare trade/agreement/role, the complete binding and each bound private field, and return only IDs with false funds/secret permissions. It MAY accept later runtime/history and recovery state; this API does not validate those state transitions or grant current actions. Expiry does not erase recovery obligations. Participant MUST NOT gain a fabricated `local_secret`.

Bound snapshots MUST use the local strict JSON parser (<=1 MiB, <=32 nesting levels, no numeric tokens or duplicate keys), not the network event size limit. Wire messages MUST retain their original 32 KiB limit and all existing validation. String integer conventions also apply to later bound snapshot additions. Existing unbound experimental snapshots remain supported and acquire no binding automatically.

`BrowserMakerOrderJournal.createSwap` and `BrowserTakerIntentJournal.createSwap` take the exact action, local material, independent encryption key, Native verifier and optional AbortSignal. A live source owner and exact sealed predecessor MUST be required. Source Web Lock MUST be held until the awaited creation completes; current Native preparation MUST run before encryption and at target transaction read/write checks. After target encryption, the exact source predecessor MUST be reread. Close, cancellation, time rollback, source change or deadline loss MUST refuse pending creation. Cold source objects MUST refuse this operation.

Target creation MUST use existing strict durability/CAS and MUST NOT overwrite any existing trade key, even a key containing undefined. Duplicate/concurrent creation MUST preserve one record. The source ledger/intent and transport history MUST remain unchanged; no inventory is released. Target source and swap stores are different databases: this is ordered, checked creation, **not** a cross-database atomic commit. Cooperative source writers serialize through Web Locks. An uncooperative write after the final source reread cannot be eliminated by those locks. The stored binding is a historical commitment, not proof of persistent anti-rollback or present owner authority.

The swap journal MUST validate a bound snapshot with the Native verifier when creating/decrypting it; a missing verifier MUST fail. Existing private-field immutability MUST prevent replacing/dropping bound keys or context. Native checks do not substitute for the journal's structural/state checks or the watcher's current money/secret gates. A write that completed before cancellation/close may persist despite local failure; reopening MUST stay recovery-only and never assume failure means no record.

## Verification and remaining integration

Compiled WASM MUST cover all eight BUY/SELL x Initiator-party x local-party configurations, valid historical recovery, wrong identity/contact/chain/key/purpose/secret, unsupported kind, exact action, expired/pending/rejected/conflicting source and tampered bound fields. Shared parser tests MUST prove local capacity does not widen wire limits. Actual Chrome MUST verify encrypted one-record creation, unchanged source, cold recovery, immutable keys, wrong key, expired/cancelled/closed source during encryption, source-record changes and concurrent creation. Actual native relay TAKE/ACCEPT/reply persistence MUST feed the product creator without using transient candidate metadata as its durable source.

Creation MUST NOT start READY, publish, fund, expose a secret, settle or release inventory. Actual chain watch/READY, fresh risk approval and independent signing/broadcast gates remain necessary. Complete browser first-secret redemption/refunds/fee recovery, chain-proved inventory finalization, backup/reactivation, TLS/disappearance and Phase 7 final acceptance remain open.
