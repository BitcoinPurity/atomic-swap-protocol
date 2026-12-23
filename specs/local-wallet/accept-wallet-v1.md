# Experimental protected wallet ACCEPT v1

The local wallet adapter MUST use its authenticated original maker ORDER, a candidate opened by the existing PRIVATE receiver, the original maker identity's independently allocated per-fill session and the current local maker ledger. A caller-provided settlement signature or initial ORDER ledger MUST NOT reset current reservations. Mainnet remains disabled.

## API and consent

`createAccept(parent_session_id, fill_session_id, take_id, draft_json, options)` requires independent `SIGN_ACCEPT` approval. The request exposes original TAKE, complete prepared signed body, fill session and a deadline no later than the original expiry/reservation or the single 30-second approval budget. UTC, monotonic clock, real timeout, closure and caller cancellation MUST apply from queue entry through completion. A false approval returns null without intent, binding or reservation.

The Native prepare/sign preflight is defined in [accept-v1](accept-v1.md); original profiles/limits MUST come from the authenticated maker ORDER. The adapter MUST reject used/bound identities, mismatched maker origins, stale/used TAKE or insufficient current inventory. Only the public secret hash enters ACCEPT signing material. The preimage remains encrypted local session material.

## Persistence

Root-scoped Web Locks serialize normal writers. The session database has a separate encrypted maker-state record and a per-fill encrypted ACCEPT record. Both use AES-GCM with AAD binding root ciphertext digest, wallet ID, session ID and record format. The original ORDER record is immutable history and keeps its initial ledger.

Before private signing, a strict transaction MUST store the approved prepared ACCEPT intent and initialize maker state if necessary. Exact parent session, child session, original ORDER, inbox candidate and current state predecessors MUST match. Intent already present retires the fill session from automatic ACCEPT retries; failure cannot silently re-sign it. Generic binding MUST NOT bypass an uncompleted ACCEPT intent.

After Native signing and signature/body/owned-binding verification, one strict transaction MUST replace the intent with the signed original, install the next Native reserved ledger and retained ACCEPT entries, and wrap the original fill session with the exact signed agreement binding. All predecessor records, including prepared intent and current state, MUST match. No signed ACCEPT is returned before commit. An aborted transaction leaves the prepared intent, no binding and no reservation; if commit occurs but the caller is interrupted, authenticated cold readers recover the original rather than re-signing.

`getMakerState(parent)` returns the replayed current ledger and signed ACCEPT outbox with `transport_authorized:false`, `funds_authorized:false`. The adapter MUST reconstruct ledger sequentially from original ORDER and retained ACCEPTs using Native validation. It MUST cross-check every local signed ACCEPT for that parent: an older valid state which omits one is rejected. Missing state with any local ACCEPT intent is rejected. Prepared intents do not reserve inventory. This is bounded local record consistency, not an external anti-rollback guarantee when the entire environment is rolled back or erased.

`getAccept(fill_session)` authenticates the exact stored original, repeats the Native prepared body and signed proposal at its recorded UTC, checks the original order/maker origin and bound agreement, then checks the maker ledger. History reads MAY validate expired events at their recorded time, but MUST NOT renew deadlines or authorize funding or transport.

## Limits and remaining integration

At most 128 retained ACCEPT entries/records per wallet are scanned and encrypted bodies are limited to 1 MiB. Signed ACCEPTs are only a local acceptance/reservation and pending transport original; they are not READY, funding, a settled trade or a price record. Separate private send consent/current checks, actual ACCEPT/REJECT UI, taker reply intake and complete trading/recovery UI remain required. Inventory resolutions and order controls must extend the same ledger through their verified interfaces in subsequent integration, never by rewriting counters.
