# Browser Native first private reveal history (experimental regtest v1)

REQ-006 / TASK-009. The [protocol index](../../../docs/protocol/README.md) remains
the version entry. This pure selected-family interface establishes recorded
consistency only; it does not authenticate historical headers, establish current
UTXO status, ownership or antirollback, or authorize recovery/secret exposure.
Existing encrypted journal, TypeScript watcher and independent fresh approval
boundaries remain mandatory.

## API and commitment

`validate_browser_first_reveal_history(snapshot_json, journal_revision,
writer_epoch)` MUST consume the complete local snapshot via the shared strict
archive parser (8 MiB, duplicate-key/depth restrictions). Current revision and
epoch MUST be canonical positive decimal strings <= 1048575. The root MUST have
exactly trade/agreement IDs, state, private material, runtime and outbox.
Original signed context, actor, local role, control state, frozen funding and
original local/peer READY MUST be reconstructed. Role MUST be Initiator, original
funding MUST be first leg, and the monotonic secret-exposure-possible flag MUST
remain true. Missing/null ordinary origin MAY be retained; non-null and supported
zero-source origins MUST obey the same strict shared history-source rules. This
MUST NOT weaken emergency refund origin requirements.

The result format is `purity-browser-native-first-reveal-history-v1`. It MUST
contain only role/trade/agreement/actor, current revision/epoch, history digest,
marker/candidate/attempt/delivery counts and six false permissions:
funds_authorized, broadcast_authorized, secret_exposure_authorized,
recovery_reactivated, inventory_release_authorized, receipt_authorized.
Marker count MUST be one; candidate count MUST be zero or one. It MUST NOT return
secrets, witnesses, transaction bytes or signatures. It MUST perform no I/O,
signing, journal mutation or broadcasting.

`history_digest = tagged_hash("Purity/BrowserFirstRevealHistory/v1", JCS({
"snapshot": snapshot, "journal_revision": journal_revision,
"writer_epoch": writer_epoch }))`. A hash commitment is not recovery authority.

## Exposure and risk

The exposure journal MUST contain exactly format, context_json, record,
writer_epoch, base_revision, policy, preparation, first_fee_hint, second_fee_hint,
initial_outpoints, final_outpoints, approved_at_utc. Format MUST be
`purity-browser-first-reveal-exposure-journal-v1`. Its positive bounded epoch
MUST NOT exceed current epoch; base revision MUST be smaller than current.
The retained marker itself MUST pass Native exposure reconstruction unchanged;
a verifier MUST NOT repair its marked/signature-check timestamp before checking
it. Context MUST retain identical order/TAKE/ACCEPT/asset limits, allowing only a
later canonical UTC preparation time. Approval MUST lie between preparation
signature-check time and actual marker time.

Native historical exposure validation MUST independently re-evaluate stored
risk using the same signed settlement risk floors and `evaluate_reveal` rules.
Exact risk/request/policy/leg schemas, UTC interval/expiry, confirmation counts,
canonical hashes, funding-height arithmetic, bounded positive cumulative work
delta, amounts/scripts/outpoints/locktimes, fee budgets and fixed-path false
capabilities MUST agree. Original signed FUNDING_NOTICEs MUST be reverified at
their original times, bind their corresponding funding outputs, and retain the
same original valid READY pair. Notice IDs in the summary MUST be recomputed.
Native spend MUST be second-leg redeem against the risk's outpoint, within the
declared fee budget. Sizing, signature, fee/vsize and exact template MUST be
reconstructed. Historical expiry MAY be earlier than the policy/observation
ceiling; it MUST NOT exceed that ceiling or precede the UTC upper bound.

Historical fixed-path risk retains `decision = passes_declared_fixed_path_assumptions`,
unknown mempool/UTXO status, declared-budget-only fee assumption and false
permissions. Mempool/replacement requirements unsupported by this historical
fixed-path evidence MUST fail. Structural coherence and declared-budget success
MUST NOT be described as current safety or authenticated historic PoW evidence.

Preparation MUST retain exact format/signature/initial-final fee hints/policy,
worst-case size, integer fee summary, check time and three false permissions.
Preparation and marker signatures MUST have identical bodies except their
explicit signature-check times. Fee hints MUST bind the relevant risk tip,
profile-associated leg, source `core_fee_policy_hint`, target, floors/estimate,
ceiling and false permissions. Rates and fees MUST use bounded integer arithmetic
and ceiling division. Both legs' positive unspent Core hints MUST bind exact
risk outpoint/tip/amount/script/confirmations, policy-selected nonzero u32 node
version, positive mempool sequence, permitted RBF status, null spender and false
permissions. Initial/final hints MUST agree. These are recorded node hints, not
guarantees of propagation or network-wide replacement.

When a retained private peer funding notice exists, its inner signed second
notice MUST equal the notice used by the marker and attempts. Full encrypted
outer/inner PRIVATE authentication remains a separate required family check.
A retained local secret MAY be omitted for historical verification. If present
it MUST have exactly secret_hash/secret_hex, canonical 32-byte secret, and match
the agreed SHA256 hash. This optionality MUST NOT grant a future reveal capability
or claim a marker-only recovery contains all required secret material.

## Queue and dispatch

Marker-only crash history MAY exist. It MUST have no redeem action, send attempts
or delivery field. A queued first redeem MUST retain exact queue format/epoch/time
and Native reconstructed signed record. Its epoch MUST be no earlier than the
marker epoch and no greater than current; time MUST be no earlier than assembly
and no later than risk expiry. Exactly one BROADCAST_REDEEM outbox action MUST
bind `redeem:<txid>`, the exact raw/txid and acknowledged=false. Redeem assembly
MUST bind the original exposure ID, 32-byte preimage and agreed hash. Secret
exposure and redeem confirmation MUST remain distinct.

`first_redeem_attempt_1..N` MUST be contiguous, <=64, with exact format/index,
action ID, writer epoch, base revision, attempted UTC, preparation, policy,
outpoints and first fee hint. Epochs MUST be bounded/nondecreasing; base revisions
MUST strictly increase from marker revision and stay below current revision.
Times MUST be nondecreasing, no earlier than queue/assembly/check and within the
reconstructed risk's UTC and expiry bounds. Each fresh preparation MUST retain
the original template/signature/spend/actor/fee/sizing and same original funding
contracts while independently validating refreshed risk, fees and both hints.

Deliveries MAY be absent/empty for pending attempts. When present they MUST be
an ordered prefix, with exact index/observed UTC/result. UTC MUST be nondecreasing
and no earlier than its attempt. Results MUST contain exact state/txid, and only
for rejected state, a safe integer code in [-9007199254740991,9007199254740991].
Allowed states are accepted/rejected/unknown. Node acceptance is not confirmation
or settlement. Unknown/misplaced selected fields, orphan references, altered
signatures/scripts/risks/fees, stale counter lineage or erased exposure MUST fail.
Other families and full captured-source/held-journal authority MUST be verified
before this summary can participate in complete protected recovery.
