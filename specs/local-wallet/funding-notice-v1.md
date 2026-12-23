# Experimental owned funding notice v1

The active `runSwapWatch` callback adds `queueFundingNotice`, `sendFundingNotice` and `getFundingNoticeHistory`; `getFundingNoticeRecord(session)` is a passive owned-wallet historical read. The original SDK control receiver used by `receiveReady` continues to receive authenticated peer notices. These APIs do not grant funding, secret exposure, inventory release or recovery reactivation.

## Exact original announcement

The constructor derives role/leg from the immutable binding. It requires a warm, unpaused original observer, original READY pair and an exact Native-validated frozen candidate. The common signed agreement derives the P2WSH script; the notice binds original trade/agreement, txid, vout zero, exact amount, script hash, and READY events ordered Initiator then Participant. The caller supplies only lifetime and separate approval; it cannot replace settlement/output/READY fields.

Notice creation must occur at or after original freezing, before the original leg funding UTC cutoff, and while the original READY pair verifies at creation. Lifetime is a canonical positive integer up to 3600 seconds; expiry is creation plus requested lifetime with overflow rejected, following the existing Native notice semantics. An already signed notice may remain valid after its creation cutoff; later sending is bounded by its own immutable expiry and the original SDK validation. UTC seconds govern creation/expiry and consent; they do not determine chain confirmation or MTP refund maturity.

The signed message is a claim about an immutable frozen candidate, not evidence that it was broadcast, accepted into mempool, confirmed or still unspent. The original SDK permits creating it after freezing even before broadcast. Applications MUST distinguish that announcement from chain facts; a Participant MUST use the authenticated original notice plus fresh independent first-leg containment/UTXO/confirmation/work and risk policy before second-leg action.

## Independently approved signature and queue

`queueFundingNotice({expires_seconds, approve})` requires an independent `SIGN_FUNDING_NOTICE` approval exposing original binding and prepared public body. One UTC/monotonic/real thirty-second scope is clamped to original leg creation cutoff and event expiry. Refusal or expiry creates no record, signature or queue.

The wallet authenticates the current root/session/binding, original encrypted origin and current maker/taker source. It MUST recheck source predecessors, original READY pair and frozen candidate before/after approval, after strict intent commit, after signing, and before/after original SDK queue. Root and SDK stores are separate; cross-database atomicity MUST NOT be claimed.

The encrypted owned slot is `funding-notice/<wallet>/<session>` with format `purity-local-wallet-funding-notice-v1` and trade route AAD. It contains status (`prepared`, `signed`, `queued`), original prepared/event JSON, creation UTC, authenticated original source kind/JSON and a minimal reconstructable snapshot. That projection contains trade/agreement, state, frozen funding and READY pair only; no SDK private keys or preimage are duplicated.

The strict prepared intent MUST commit before local identity signing. CSPRNG supplies nonce/aux entropy. The result MUST pass wire and Native notice validation and match the approved prepared body exactly. The signed original MUST commit before `queueLocalFundingNotice`; queued status is written only after SDK persistence. Any existing owned intent/original or SDK notice prevents automatic new approval/re-sign. Interruptions retain the last committed fact; a failed final root commit may leave signed status while SDK already queued. Future explicit recovery must reconcile those facts, rather than erase/recreate them.

`getFundingNoticeRecord` authenticates AES-GCM identity/AAD/current ciphertext predecessor, original owned source/binding, minimal frozen/READY projection, reconstruction and original signature. It returns public prepared/event JSON, status/time and funds_authorized:false. It does not prove current SDK queue availability or chain facts, renew expiry or activate recovery.

## Independently approved private send

`sendFundingNotice(relays, {approve})` requires exact queued owned original and identical SDK local notice. Two to eight distinct canonical browser-compatible relays are supported. `SEND_FUNDING_NOTICE` is separate from signing approval, with one thirty-second UTC/monotonic/real scope clamped to original notice expiry. Refusal sends no PUBLISH.

The adapter wraps the existing `BrowserPrivatePublisher.publishFundingNotice` writer to authenticate root/session/origin/source and original notice around read/commit, including reloading after strict relay attempt commit before PUBLISH. The unchanged SDK handles original peer contact, HPKE, signature/domain, handshake/size limits, exact ACK and durable attempt/delivery. Each endpoint gets a fresh PRIVATE envelope with the same inner original. Each endpoint has the existing three-second budget; accepted endpoints are skipped only under another explicit approved repeat, partial success remains, and no automatic retransmission or re-sign occurs.

Relay ACK is a protected local delivery claim about an unsigned relay response; it does not prove peer receipt, funding, confirmation or settlement. Unknown/started attempts cannot imply non-delivery. Paused/cold observers cannot sign or send notices. Peer control intake may retain original notices during isolated observation without authorizing second-leg funding.

## Passive SDK history

`getFundingNoticeHistory` first runs Native `validate_browser_private_history` against current snapshot/revision/epoch. It returns original local/peer event IDs, public peer inner original, per-relay authenticated source history, encrypted outer publication attempts and delivery facts. All funding/secret action flags remain false; no keys, preimage or private source material are returned. Cold history is readable without reactivation.

The wire format, original frozen funding, SDK publisher/receiver and Native history schema remain unchanged. This owned adapter does not replace the original swap state machine or chain checks. Actual owned second-leg funds acceptance, notice/funds UI, full recovery/export/import, real dual-Core/TLS/browser matrix and Phase8/9 gates remain separate. Mainnet remains disabled.
