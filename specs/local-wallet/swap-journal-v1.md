# Experimental protected wallet swap journal creation v1

`BrowserLocalWallet.createSwapJournal(session_id, options)` independently approves creation of the original negotiated SDK journal. `getSwapJournalInfo(session_id)` returns authenticated local creator metadata without private material. `openSwapJournal(session_id)` opens the exact original journal under the SDK's existing recovery isolation. None of these operations installs a watch, sends READY, signs or broadcasts a transaction, releases inventory or approves secret exposure.

## Source and approval

A session MUST have an owned immutable binding. A maker fill MUST authenticate the original parent session, ORDER, accepted record, inbox TAKE and current ordered maker ledger, with no unresolved control intent. A taker MUST authenticate its original signed TAKE, protected reply history and matching independently approved binding decision; conflicting replies fail before approval. Generic binding without these protected negotiation originals is insufficient.

The wallet MUST use [the owned Native constructor](negotiated-snapshot-v1.md) with the original source and internal private material. Its public binding MUST exactly equal the stored owned binding. A new `CREATE_SWAP_JOURNAL` approval exposes session and public binding only, with `funds_authorized=false`. It MUST NOT expose the seed, encryption key, HTLC private keys, secret or raw snapshot. One UTC/monotonic/real 30-second budget starts at queue entry and is clamped to ACCEPT expiry, reservation deadline and first-funding UTC deadline. Refusal, non-boolean approval, and cancellation/expiry before intent persistence create no new intent. Cancellation/expiry after a durable write MUST retain the last persisted status and never return an active creator handle.

Current root/session and exact negotiation sources MUST be authenticated before approval, reloaded after approval and before and after journal creation. Reloading MUST also detect new pending maker controls or taker conflicts which may not alter the earlier source record. Captured source records MUST match at origin-intent and completion CAS. A changed source cannot return an active journal. SDK chain/risk/fee and subsequent action permissions remain separate.

## Local namespace and encrypted origin

Protocol trade ID remains unchanged. The SDK storage namespace is lowercase hex SHA256 of UTF-8 JCS serialization of:

`["Purity/LocalWalletSwapNamespace/v1", wallet_id, session_id, trade_id]`

The namespace MUST be recomputed when reading the origin. Independent wallets/parties may share a protocol trade without sharing encrypted journal storage. The existing SDK supports local namespace IDs distinct from protocol trade IDs; its journal AAD, locks and recovery checkpoints retain that namespace.

The wallet stores one encrypted `purity-local-wallet-swap-origin-v1` row at `swap-origin/<wallet_id>/<session_id>`. Existing wallet record AAD binds root ciphertext digest, wallet/session, format and trade ID. The exact plaintext fields are:

`status, session_id, binding_id, trade_id, agreement_id, namespace, source_kind, source_json, created_at_utc, key_hex, snapshot_digest`

`key_hex` is a fresh CSPRNG 32-byte SDK journal encryption key, never a public field. `snapshot_digest` is lowercase hex SHA256 of UTF-8 JCS serialization of the initial Native snapshot. `source_kind` is maker or taker and `source_json` is the original authenticated ledger or intent. Origin validation MUST reconstruct the initial Native snapshot at historical creation UTC using the owned session, original binding and saved source, compare its digest and validate the deterministic namespace. Unknown fields and invalid key/time/status fail. Creation metadata status is prepared or created; it does not prove journal availability, latestness or current chain state.

## Durable two-database creation

The wallet-session and SDK journal databases are separate. This API MUST NOT claim a cross-database atomic transaction. It MUST perform:

1. Strict create-only encrypted origin intent with `status=prepared`, capturing source predecessors.
2. Strict create-only SDK journal containing the original initial snapshot, with empty runtime/outbox and all action flags false. Current sources and exact prepared origin are rechecked before SDK commit and sources are reloaded afterward.
3. Strict replacement of the exact prepared origin with `status=created`, preserving key, source, namespace, digest and creation time. Sources are reloaded before returning the creator handle.

No creator handle is returned before all stages complete. Failure after a journal exists MUST close its internal handle. When completion has not persisted, the prepared origin remains. If completion persisted before a later freshness/expiry failure, the original created metadata remains but no active handle is returned. Failure MUST NOT cause deletion, key replacement or automatic journal reconstruction. Any existing origin, including prepared, blocks another create request before approval. Missing/uncertain journals require future recovery handling, never an assumption that no funding existed.

## Read, close and isolation

`getSwapJournalInfo` returns only format, session/binding/trade/agreement/namespace IDs, role, status, creation UTC and false authority flags. It is historical metadata, not a current chain proof or SDK activation token. Private source, key and snapshot remain internal.

Cold/opened origin records MUST be authenticated and reconstructible independently of current negotiation expiry. `openSwapJournal` MUST open the original namespace/key and verify protocol IDs, role and all immutable initial private material against the owned reconstructed snapshot. The SDK MUST persist `recovery_only=true`; no recovery reactivation is added. A missing or mismatched journal fails without recreating it. Reopening replaces/closes any earlier handle tracked for that session; wallet lock closes all tracked handles and aborts pending creates. This is not external antirollback or a substitute for current chain proof.

The production page selects a bound session, explicitly reads creation metadata, independently approves create, and exposes separate isolated open. Lock/selection changes clear display and cancel pending approval. Status MUST distinguish created metadata from READY, funding, settlement and recovery activation. The page MUST not render decrypted private snapshots. Private wallet/root exports do not yet contain the full origin and journal recovery graph; complete backup/import remains a later Phase8 requirement.

This subtask does not provide watch/READY/funds/receipt/inventory/recovery UI or complete actual dual-Core user flows. Their permissions and continuous source checks MUST be integrated before Phase8 completion. Phase8/9 and mainnet remain unapproved.
