# Experimental protected wallet dual watch and READY v1

`BrowserLocalWallet.runSwapWatch(session_id, {bitcoin,purity}, options)` connects the original owned journal to the existing confirmed-block SDK watcher. `options.signal` controls its foreground lifetime; `observe(status, actions)` receives no private material. `actions.queueReady({expires_seconds,approve})` is scoped to that current callback round. `getReadyRecord(session_id)` reads historical protected READY metadata and the public signed original, never private keys or secret.

## Watch ownership

The wallet MUST authenticate its bound session and original encrypted journal origin, namespace and initial immutable private material. Config profile JSON MUST equal the stored profile under JCS and its expected ID MUST equal the corresponding first/second signed chain profile. Endpoints remain user-configured under existing browser backend rules. The profile/asset mapping comes from the agreement, not buyer/seller assumptions. Only one watch job per wallet session is allowed; a duplicate MUST fail before joining the active SDK writer lock.

The wallet lock MUST be held only for bounded owner/source operations, not the entire watcher lifetime. The SDK exclusive writer is held for the watch job. Public callbacks MUST await their action promises and handle action errors so the SDK can continue observation. The action port MUST expire when its callback round ends and cannot be reused in a later round. The wallet closes/aborts its watch jobs on lock. A warm creator may continue its existing SDK watch; a cold/opened journal remains recovery-only and can observe but cannot create READY. Stop does not clear old READY, history or script/refund duties; resuming funds still needs existing SDK gates and later integration.

## READY body and explicit consent

READY MUST describe the original trade/agreement, local owned identity and fixed role. The body MUST use `purity-swap/1`, original network context, a fresh 256-bit hex nonce, UTC creation/expiry and empty extensions. Expiry is positive and no later than first-funding UTC cutoff. Observation starts MUST come from both authenticated durable SDK watch legs, sorted by chain profile, with the original height-one birthday hashes. Missing, paused, reorg-marked, failed, expired or future observations fail before approval.

The reference confirmed-block reader MUST advertise only its implemented capabilities: `mempool=false`, `history=block-hint`, `rbf=Unknown`. This is not a promise about replacement propagation. READY is not a funds/confirmation/risk approval. Current maker ledger or taker binding decision/reply source MUST be revalidated before approval/signing; pending controls or conflicts block new READY. This must not prevent continuing already-required observation.

Independent `SIGN_READY` consent exposes the public binding and exact unsigned event, never the seed, identity/encryption/HTLC private keys or secret. A UTC/monotonic/real 30-second budget starts with this request and is clamped to event expiry. Callback validity, exact writer revision/snapshot, current root/origin/session and source records MUST remain unchanged before signing and SDK queuing. Refusal or pre-intent expiry creates no record.

## Durable signing and queuing

There is one encrypted `purity-local-wallet-ready-v1` row at `ready/<wallet_id>/<session_id>`, using existing root/wallet/session/format/trade-bound record AAD. Exact plaintext fields are `status, prepared_json, event_json, created_at_utc, source_kind, source_json, watch_json`. The source and watch are local protected creation evidence, not public fresh-chain proof.

The wallet MUST:

1. Strictly persist the prepared intent and exact current source predecessors before invoking the signer.
2. Sign the original body with its owned identity and fresh BIP340 auxiliary bytes, verify exact unsigned equality and strictly persist `status=signed` before SDK queue mutation.
3. Queue the same signed original through `BrowserSwapWatcher.queueLocalReady`, which checks installed/current observation starts and Native agreement/state rules and atomically saves local READY/state/outbox in its journal.
4. Verify the same original is in the SDK journal and strictly persist `status=queued` against the original source and signed record.

The wallet and SDK databases are separate; no cross-database atomicity is claimed. Failure preserves the last durable status. Any existing intent/signature blocks automatic re-signing. A signed record alone is not proof of SDK queuing; queued metadata alone does not prove current journal/chain/transport state. SDK queuing may have succeeded before a later metadata failure, so the observer MUST preserve the corresponding duties and original history. This subtask does not automatically repair or resend an interrupted READY.

Historical reads MUST reconstruct the owned Native source at creation UTC, rebuild the exact unsigned event from saved watch and expiry, and verify the original signature at historical validity. They do not renew expiry or authorize funds. Source/watch JSON and private material MUST not be returned by public getters.

## Static UI

The page uses its independently entered chain profile JSON and saved user chain endpoints. Start watch, sign READY and read original READY are separate actions. The signature dialog MUST show trade/agreement, role, identity, sorted observation starts, implemented capabilities, expiry and ongoing observation duties. Signature refusal continues observation. Stop/lock/profile changes abort the foreground watch and any pending consent. The UI MUST distinguish a locally signed/queued READY from relay delivery, peer READY, funding or secret exposure. Cold observation MUST display isolation and disable new READY. Wallet-session selection is disabled while that foreground job is running.

No READY is relayed in this subtask. Private fanout/ACK, peer READY intake, subsequent continuous source-to-funds gates, full funding/refund/receipt/inventory/recovery UI and actual dual-Core user flows remain required before Phase8 completion. Synthetic header/block fixture success is not actual Core settlement or production finality. Phase8/9 remain open; mainnet remains disabled.
