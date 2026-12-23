# Browser Participant protective redeem (experimental regtest)

REQ-006 / TASK-009. This local extension changes no wire message, SettlementTermsV1, HTLC or frozen Phase 0 baseline. Mainnet remains disabled. It permits an explicitly approved protective **first-leg** redeem by the signed Participant after durable knowledge of the public second-leg preimage. It does not reactivate ordinary trading or complete Phase 7.

## Inputs and trust boundaries

`BrowserParticipantRedeemPlan(context, own_second_request, owner_json, public_knowledge, parameters_json, owned_first_scan, now_utc)` MUST validate the signed agreement, frozen funding, actor and READY pair. Owner MUST contain exactly `local_author_pubkey` and `frozen_at_utc`. The author MUST be the agreement's Participant regardless of BUY/SELL or maker/taker; the frozen funding MUST be its second leg. Its signed `first_notice` MUST bind the first outpoint, trade/agreement and agreed READY IDs. JSON summaries MUST NOT substitute for Native-owned scans.

The first notice's signed `created_at` MUST be checked against the Participant's
own second funding `frozen_at_utc`, not the earlier agreement-context `now_utc`.
A notice received after agreement but no later than that freeze MUST remain valid
for this check. A notice signed after the freeze MUST be rejected. Current target,
knowledge, approval and refund-headroom checks still use their respective current
UTC / chain evidence; the historical freeze does not extend any current permission.

Knowledge MUST be one exact independently rebuilt `purity-browser-mempool-preimage-v1` or `purity-browser-funding-spend-v1` record for that second funding, with a matching 32-byte SHA256 preimage. The browser MUST already have atomically encrypted the knowledge, its observation flag and matching control checkpoint. Confirmed knowledge MUST additionally match saved `observed_secret` source IDs and block metadata. Conflicting secrets MUST fail; source admission, branch and agreed payment remain separate facts.

Source disappearance, unavailable source reader or source reorg MUST NOT erase knowledge or require another source read for this protective action. Target proof, current fees, signer and writer gates MUST still pass. A Participant with either persisted public-knowledge flag or record MUST NOT prepare or dispatch its own-leg emergency refund through the browser refund API.

Local knowledge/completed-record parsers MUST reject duplicate keys and be bounded to 1 MiB. Wire/context/frozen-request limits remain unchanged; existing block, matched-output and source-raw quotas remain in force. This is not a promise to accept every consensus-valid transaction or unlimited history.

## Target and time policy

Parameters MUST have exactly `policy`, `clock_uncertainty`, `allow_refund_race`, `fee_sat`, `local_fee_cap`, `local_min_net_amount`. Policy uses exactly the existing local chain-risk fields: `min_confirmations`, `min_chainwork_delta`, `mtp_advance`, `mtp_lag`, `confirmation_budget`, `observation_budget`, `reorg_margin`, `fee_bump_margin`, `max_age`, `require_mempool`, `require_replacement`. Numeric fields MUST be canonical unsigned decimal strings in existing u64/u32 bounds; flags MUST be booleans. Confirmation minimum MUST be positive; max_age MUST be 1–30 seconds. Signed risk minima, including the clock-uncertainty floor, MUST still apply.

Target MUST contain exactly:

```
chain_profile, tip_hash, tip_height, tip_chainwork, mtp, observed_at_utc,
funding_txid, funding_vout, funding_block, funding_height,
amount_sat, script_pubkey, confirmations, chainwork_delta,
refund_locktime, declared_fee_budget
```

Hashes/work MUST be lowercase 64-hex; numeric fields MUST be canonical decimal strings. Target MUST match the signed first profile, amount, script and T1, notice txid and vout `0`. Creation height MUST be positive and at most tip height; confirmations MUST equal tip height minus creation height plus one, with sufficient depth/work and no confirmed spender. MTP MUST fit u32; observed UTC MUST not exceed current UTC. Declared fee budget MUST equal parameters.fee_sat.

Headroom MUST be the checked u64 sum of clock uncertainty, both MTP deviations, confirmation/observation budgets, reorg and fee-bump margins. `MTP + headroom` MUST also use checked addition; overflow MUST fail even with allow_refund_race. Normally this sum MUST be strictly below T1. Explicit `allow_refund_race=true` MAY permit a still-available target with insufficient headroom, recording `refund_race=true`. This is best-effort late protection, not a guarantee of replacement/payment/confirmation. UTC freshness/approval bounds MUST NOT be interchanged with chain MTP refund timing.

Expiry MUST be no later than scan expiry, observed UTC + max_age, and prepared UTC + 30 seconds. Approval/signing/assembly MUST reject expiry, UTC rewind, cancellation and escaped handles. Late callbacks MUST NOT revive authority.

## Plan, signer and assembly

Plan has exactly `format=purity-browser-participant-redeem-plan-v1` and:

```
trade_id, agreement_id, local_author_pubkey,
frozen_funding_txid, frozen_funding_wtxid, frozen_at_utc,
knowledge_id, secret_hash, first_notice_event_id,
parameters, target, spend_request_json, template,
required_headroom_seconds, refund_race, max_vsize,
prepared_at_utc, expires_at_utc,
funds_authorized, broadcast_authorized, secret_exposure_authorized
```

All three authority flags MUST be false. Knowledge ID uses the common canonical tagged digest `Purity/BrowserPublicKnowledge/v1` over the entire validated knowledge. Plan MUST NOT contain preimage, carrier raw or actual redeem witness. Spend request MUST bind first/redeem, exact outpoint, fee/cap/minimum payout. Native swap builder MUST reconstruct the template. Max vsize MUST conservatively size a 73-byte signature, 32-byte secret, branch selector and agreed script.

Signer request MUST contain exactly `context_json`, `spend_request_json`, `unsigned_tx_hex`, `signing_pubkey`, `sighash`, `secret_hash`, `approval_context`, without preimage or actual witness. Signer MUST independently rebuild/verify template, key, outputs and fees under its existing contract. Native verify_signature MUST independently verify the returned signature. Local Native runtime may then assemble the exact witness and independently verify the complete HTLC spend.

Completed record has exactly `format=purity-browser-participant-redeem-v1`, `plan`, `signature_hex`, `signed_tx_hex`, `txid`, `wtxid`, `secret_hash`, `fee_sat`, `vsize`, `assembled_at_utc` and three false flags. Actual raw MUST remain encrypted locally until separately approved dispatch. Historical validator MUST reconstruct knowledge, bindings, plan, signature and complete bytes; unknown/changed fields or out-of-window assembly MUST fail. Historical validation MUST NOT become current proof or a fresh grant.

## Current reader and writer

Dedicated BrowserWriter stageParticipantRedeem/dispatchParticipantRedeem MUST require live exclusive ownership and exact encrypted revision. Active and recovery-only Participants MAY use fresh explicit approval when their own frozen second funding, READY/watch/control and public knowledge match. Historical settled markers MUST NOT preempt current positive target proof or grant authority. A current spent/missing target MUST fail before approval/signing. The dedicated inventory checkpoint exception MUST follow [post-inventory protection](browser-post-inventory-redeem.md), preserving historical state and quarantine. These APIs MUST preserve recovery-only, pauses, control, knowledge and ordinary outbox.

BrowserChainBackend.withCheckedParticipantRedeem MUST own the current target snapshot and complete first-outpoint scan. Header/block evidence MUST remain separate from Core hints. Positive chain and mempool-inclusive UTXOs MUST match exact amount/script/depth/non-coinbase status/tip, with no spender. Expected pinned versions MUST match the target profile: BTC 310100, BTC1 290400. Required replacement MUST report always; this is not a network guarantee. Current raw-free fee policy MUST meet local floors/ceilings, conservative sizing, fee cap and signed budget. Target tip/UTC/UTXO/fee and writer checks MUST run before/after approval/signing and before commit. Native handles MUST be invalidated on completion/cancellation.

Staging approval MUST use operation STAGE_PARTICIPANT_REDEEM, context and immutable secret-free review. Review has exactly kind=purity-browser-participant-redeem-stage-v1, trade_id, agreement_id, local_author_pubkey, journal_revision, writer_epoch, origin, state_digest, nonce, assessment, reviewed_at_utc, expires_at_utc. Origin is null or immutable authenticated recovery origin. State digest uses Purity/LocalRecoveryState/v1 over the exact snapshot. Nonce MUST be fresh 32-byte CSPRNG lowercase hex. Assessment has exactly plan, node_hint, fee_hint, fee_policy, effective_sat_per_kvb, required_fee_sat and three false flags; bindings/rates/ceiling-divided size and fee MUST be independently checked.

Candidate is exactly `{review, context, record}`, with context the canonical tagged digest Purity/BrowserParticipantRedeemStage/v1 over review. Literal true from the current callback MUST be required. Candidate append MUST atomically encrypt and strict-CAS after final fresh target/writer checks. Staging MUST NOT upload raw.

## Dispatch, lineage and recovery

Dispatch MUST select the last validated candidate, enforce a new max_fee_sat, rebuild a fresh owned plan, verify the old signature and require identical raw/txid/wtxid. It MUST NOT request another signature. New immutable secret-free approval MUST use BROADCAST_PARTICIPANT_REDEEM. Local dispatch body extends review with candidate_context, record, max_fee_sat and kind=purity-browser-participant-redeem-dispatch-v1. Public approval MUST omit record. Context uses Purity/BrowserParticipantRedeemDispatch/v1 over the full local body.

Before ANY raw-containing request, including funding_preflight, the writer MUST encrypt an exact `{body, context}` attempt, complete strict-CAS and reread the committed revision. Attempt-save failure MUST prevent all raw uploads. Current target proof/UTXO/UTC/fee/writer gates MUST run before preflight and again before broadcast, without another source read. Exact preflight/fee/three-outcome rules follow [first redeem dispatch](browser-redeem-dispatch.md). Network reads and broadcast are not atomic and do not guarantee confirmation.

Private arrays participant_redeems, participant_redeem_attempts, participant_redeem_deliveries MUST each be bounded to 128, with deliveries no more numerous than attempts. Ordinary commit MUST NOT inject/delete/change them. Delivery MUST be exactly `{attempt_context, observed_at_utc, result}`, with UTC at least attempt time. Result MUST be exactly `{state, txid}` for accepted/unknown or `{state, txid, code}` for rejected; code is a safe integer and txid MUST bind the attempt. Uncertain/invalid responses MUST be unknown, never fabricated acceptance. Delivery-save failure MUST retain the unresolved encrypted attempt.

Before writer takeover, recovery MUST check exact schemas, native records, knowledge, target version, false flags, recomputed review digests, unique contexts, increasing candidate/attempt revisions, epoch/revision bounds, candidate lineage and unique deliveries. Invalid authenticated history MUST NOT be overwritten. Cold reopen MUST stay recovery-only without automatic signing/upload/resend/ordinary authority. Admission, delivery or knowledge MUST NOT ACK outbox, settle, release inventory or create a receipt.

Current limitations: an existing pending spender fails the positive unspent gate; submitted-candidate replacement/reconciliation needs additional dedicated recovery work. Encrypted browser tests and actual Core primitive tests do not jointly prove a full browser financial lifecycle. Backup, terminal evidence and complete actual-browser swap acceptance remain separate gates.
