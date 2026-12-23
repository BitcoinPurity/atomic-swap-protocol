# Native ordinary funding history (experimental regtest v1)

REQ-006 / TASK-009. The [protocol index](../../../docs/protocol/README.md) is
the version entry. This selected-family interface establishes recorded
consistency, not authenticated historical headers, current UTXOs, wallet
ownership or external antirollback. It MUST NOT expand complete-source recovery
allowlists or replace held-writer, fresh chain and separate approval checks.

## API and commitment

`validate_browser_funding_history(snapshot_json, journal_revision, writer_epoch)`
MUST parse the complete snapshot with the shared strict archive parser (8 MiB,
duplicate-key/depth restrictions). Current counters MUST be positive canonical
u64 decimal strings <=1048575. Root fields MUST be trade/agreement IDs, state,
private material, runtime and outbox. Original signed context, local actor/role,
control flags, frozen funding/signatures and original local/peer READY MUST be
reconstructed with shared source rules. Ordinary missing/null origin MAY be
retained; non-null and supported zero-source origins MUST retain strict original
validation. Emergency origin requirements MUST NOT be weakened.

The result format MUST be `purity-browser-native-funding-history-v1`, containing
only identity/role/leg, current counters, frozen/queue/attempt/delivery counts,
history digest and six false permissions: funds_authorized, broadcast_authorized,
secret_exposure_authorized, recovery_reactivated, inventory_release_authorized,
receipt_authorized. Frozen count MUST be one; queue count MUST be zero or one.
No secrets, signatures, witnesses or transaction bytes MAY be returned. The
interface MUST perform no IO, signing, writes or broadcasting.

`history_digest = tagged_hash("Purity/BrowserFundingHistory/v1", JCS({
"snapshot": snapshot, "journal_revision": journal_revision,
"writer_epoch": writer_epoch }))`. A digest is not a recovery grant.

## Original frozen review and recorded risk

Frozen funding MUST retain the exact Native original schema: format,
trade_id/agreement_id/accept_event_id/local_author_pubkey/leg/chain_profile,
request_json, signed_tx_hex, txid/wtxid, review, frozen_at_utc, and two false
permissions. Format MUST be `purity-browser-frozen-funding-v1`; its review check
UTC MUST equal frozen UTC. Native MUST reconstruct the original unsigned plan,
all input prevouts and signatures from the retained exact request. The frozen
review MUST pass the same independent historical rules as every queue/attempt
review; it MUST NOT be ignored because a later record looks consistent.

Each review MUST retain the exact existing `BrowserFundingReview.finish` schema:
decision, trade_id/agreement_id/leg/chain_profile/txid/wtxid, fee_sat/vsize,
inputs, first/second tip, first_funding, policy, checked_at_utc/expires_at_utc,
mempool_status/utxo_status and two false permissions. Decision MUST be
`passes_declared_fixed_path_funding_assumptions`; statuses MUST remain unknown.
Identity, transaction, fee, vsize and policy MUST be independently reconstructed.
Policy MUST equal the original request's canonical typed policy; numbers MUST be
canonical u64 strings. Local amount/fee bounds, READY/cutoff and signed settlement
rules MUST be re-evaluated at the original review UTC.

Both tips MUST have exactly chain_profile/tip_hash/height/mtp/chainwork/
observed_at_utc, bind the corresponding signed profile, contain canonical hashes
and positive height. Observed UTC MUST not be future and age MUST obey original
policy. Signed funding UTC reserve and each chain's MTP headroom MUST pass the
original settlement methods. Fixed-path confirmed-scan capability remains true;
mempool/replacement capabilities remain false. Signed requirements unsupported
by those capabilities MUST fail. Expiry MUST equal the minimum of funding UTC
cutoff minus one, both observed UTC plus original maximum tip age, and both READY
expiry minus one. Review UTC MUST be within it. READY start heights MUST not
exceed retained tips; a start at tip height MUST match its hash. Earlier anchor
hashes cannot be authenticated from this stored summary alone.

Each recorded isolated-input proof MUST retain the exact existing output schema,
regtest/browser_header_proof source, unknown UTXO status and false permission.
It MUST match the reconstructed input outpoint/amount/script and intended versus
opposite tip/profile. Root IDs/block hashes MUST be canonical; opposing root
blocks MUST differ. Root height MUST be positive and no greater than either tip;
depths MUST equal tip height minus root height plus one and meet original local
minimum. Proof UTC MUST be between both observed UTC and review UTC; expiry MUST
equal minimum observed UTC plus original maximum tip age. Inputs MUST have exact
count and original order. These checks MUST NOT be called cryptographic coinbase,
ancestry, maturity or no-spend proofs; the full blocks/transactions were not
retained here. Authenticated evidence remains required before funds actions.

First-leg `first_funding` MUST be null. Second leg MUST retain its exact
first-funding txid/vout/block_hash/height/confirmations/chainwork_delta/notice_id.
Vout MUST be zero, height positive and within first tip; confirmations MUST equal
tip height minus creation height plus one. A creation at tip height MUST match
tip hash. Native MUST verify the original signed first FUNDING_NOTICE, outpoint,
same READY pair and recomputed notice ID. Confirmation minimum MUST be the
maximum of signed and local thresholds; u256 work MUST meet both minima and not
exceed recorded first-tip cumulative work. Work/confirmation coherence does not
authenticate historic PoW or current chain safety.

## Queue, attempts and deliveries

A missing queue MAY represent a frozen-only crash history, but MUST have no
BROADCAST_FUNDING action, attempts or funding delivery field. Present queue MUST
contain exactly format/action_id/writer_epoch/queued_at_utc/assessment; format
MUST be `purity-browser-funding-queue-v1`. Action ID MUST be `funding:<original
txid>`. Epoch MUST be positive and no greater than current; UTC MUST not precede
frozen UTC. Exactly one funding action MUST retain exact Native action fields,
false acknowledged and the original raw funding bytes/txid/type. Other families
remain supplied and are not granted authority by this selected checker.

Private attempts MUST be contiguous `funding_attempt_1` .. `funding_attempt_N`,
N<=64, with no aliases, gaps or malformed suffixes. Each MUST contain exactly
format/index/action_id/writer_epoch/attempted_at_utc/assessment; format MUST be
`purity-browser-funding-attempt-v1`. Index/action MUST agree, epoch MUST be positive
and no greater than current, attempted UTC MUST not precede queue UTC. Original
queue/attempt fields contain no historical revision or nonce; a verifier MUST NOT
invent those missing commitments or infer external latest-state ownership.

Every assessment MUST have exact review/node_hint/fee_policy/
effective_sat_per_kvb/required_fee_sat/checked_at_utc/expires_at_utc and two false
permissions. Native MUST re-evaluate its review and exact Core policy hint.
Review UTC MUST not precede frozen UTC; assessment UTC MUST be between review UTC
and queue/attempt UTC. Use UTC MUST not exceed the original review expiry, which
MUST equal assessment expiry. Hint MUST bind exact txid/wtxid/vsize/fee, own
recorded tip, target, source `core_policy_hint`, allowed mempool acceptance and
false flags. Historical allowed acceptance is not a current broadcast grant.
Fee policy MUST have target 1..1008, positive floor<=ceiling<=2100000000000000,
and boolean estimate requirement. Optional estimate MUST have positive rate
within ceiling and blocks<=target; required estimate MUST be present. Effective
rate MUST equal max(floor, estimate); required fee MUST equal
`ceil(rate * exact_signed_vsize / 1000)` using u128 intermediates. Vsize MUST be
positive <=400000, original positive fee within asset bounds and cover required
fee. This historical family uses exact finalized funding size, not an unsigned
worst-case template bound or fabricated missing mempool floors.

Runtime deliveries MAY be absent or empty, MUST be no longer than attempts,
and MUST retain an ordered contiguous prefix. Each MUST have exactly
index/observed_at_utc/result; index MUST match its corresponding attempt and UTC
MUST not precede that attempt. Result MUST bind original txid, exact accepted /
unknown state fields, or rejected with one additional JavaScript-safe signed
integer code. Pending attempts MAY lack delivery; a retry is still a new live
approval obligation. Accepted delivery MUST NOT mean funding confirmation,
settlement or inventory consumption. Queue/attempt fields outside private
material and deliveries outside runtime MUST fail.
