# Native funding CPFP / cancellation history (experimental regtest v1)

REQ-006 / TASK-009. The [protocol index](../../../docs/protocol/README.md)
is the version entry; this document defines a selected-family, pure historical
consistency interface. It does not authenticate historical chain headers,
current UTXOs, wallet ownership, external antirollback or network delivery.
Existing held-writer, complete-source validation, fresh chain checks and separate
user approval remain mandatory. It MUST NOT expand recovery source allowlists.

## Input and output

`validate_browser_funding_fee_history(snapshot_json, journal_revision,
writer_epoch)` MUST consume the complete snapshot with the strict archive parser
(8 MiB, bounded depth, duplicate-key rejection). Current counters MUST be
canonical positive decimal strings <= 1048575. Original signed context, local
actor/role, control flags, frozen funding template/signatures and original local
and peer READY MUST be reconstructed with the shared history-source rules.
Missing/null ordinary recovery origin MAY be retained; non-null and supported
zero-source origins MUST pass their existing strict checks. This interface MUST
NOT weaken emergency origin requirements or discard unrelated history.

The result format MUST be `purity-browser-native-funding-fee-history-v1`, with
trade/agreement/actor/role/leg, current revision/epoch, candidate/attempt/delivery
counts and `history_digest`. All six permissions MUST be false:
funds_authorized, broadcast_authorized, secret_exposure_authorized,
recovery_reactivated, inventory_release_authorized, receipt_authorized.
No secrets, signatures or transaction bytes MAY be returned. The interface MUST
perform no IO, signing, journal mutation or broadcasting.

`history_digest = tagged_hash("Purity/BrowserFundingFeeHistory/v1", JCS({
"snapshot": snapshot, "journal_revision": journal_revision,
"writer_epoch": writer_epoch }))`.

## Candidates and termination

Private `funding_fee_candidates` MUST contain 1..128 complete existing candidate
records, each exactly review/context/record/signatures. Review fields MUST be the
existing `purity-browser-funding-fee-review-v1` schema. Trade/agreement/actor/leg
MUST bind the original source. Candidate revision MUST be positive, strictly
increasing and less than current revision. Epoch MUST be positive and no greater
than current epoch. Nonce and state digest MUST be lowercase 32-byte hex. Context
MUST be the tagged JCS digest under `Purity/BrowserFundingFeeCandidate/v1`, unique
within the family. A state digest commitment alone MUST NOT prove ownership or
external freshness. Review UTC interval MUST be ordered and at most its declared
1..30-second quote age.

Native MUST reconstruct each exact unsigned transaction and signing request,
verify all original ECDSA signatures and compare the complete signed candidate
object, including txid/wtxid, fee/cap, actual/worst-case vsize and false flags.
Actual vsize MUST be positive and no greater than the reconstructed maximum.
The candidate kind MUST equal the review kind. CPFP termination MUST be null.
CANCEL termination MUST be LOCAL_ABORT or CUTOFF_PASSED. CPFP after a CANCEL
candidate MUST fail.

The first CANCEL MUST bind exactly the existing funding termination record's
format/context/reason/UTC. Cancellation MUST retain recovery quarantine or its
existing authorization history; that history is not a new grant. No CANCEL
means no termination record. Unknown or misplaced `funding_fee_*` fields in the
root/runtime/private material MUST fail.

## Quote and fee semantics

The complete existing quote MUST have exactly parameters, required_fee_sat,
effective_sat_per_kvb, max_vsize, funding_observation, tips, pool, inputs,
ancestors, package_hint, change and fee_hint. Native MUST independently validate:

- Both tips' agreed chain profile, canonical hash/work, positive height and
  canonical MTP. Own-chain hint tip/sequence/version/RBF fields MUST agree.
  Fixed v1 versions are BTC 310100 and BTC1 290400 according to the signed asset
  profile, not a caller-selected version. Pool MUST declare RBF `always`, have
  <=256 sorted unique txids and carry three false permissions.
- Recorded funding observation MUST be exactly `not_observed` with original
  txid/wtxid and own tip. This record MUST NOT be treated as absence proof or
  current permission to cancel.
- Every original input MUST retain its amount/script, positive confirmations,
  boolean coinbase flag and bounded locator shape. Locator steps MUST have
  canonical hashes, positive heights and u32 output indexes. Supplied locators
  alone MUST NOT establish chain isolation. Outpoint hints MUST either retain
  the same unspent chain/mempool UTXO or reference one exact original/prior
  CANCEL transaction present in the pool. A conflict MUST consume all original
  inputs; mixed or unknown conflicts MUST fail.
- CPFP MUST reference the original funding conflict and vout 1 change. Ancestor
  base fee/vsize MUST equal the reconstructed original, count 1..256, totals at
  least base and size <= count * 1000000. A single ancestor MUST equal base.
  Change MUST be mempool-only, matching original amount/script, or consumed by
  an exact prior CPFP child present in the pool. CANCEL MUST have null ancestor
  and change fields.
- Fee policy target MUST be 1..1008, positive floor <= ceiling <= 2100000000000000
  sat/kvB, and boolean estimate requirement. Fee hint MUST bind own tip/target,
  exact source and three false permissions. Estimate, if present, MUST have
  positive rate and target no greater than requested. Required estimates MUST
  not be absent. Effective rate MUST be max(local, mempool, relay, estimate),
  with every component no greater than the ceiling.

All protocol numbers MUST be canonical u64 decimal strings; native arithmetic
MUST use u128 intermediates. Transaction sizes MUST be positive <=400000.
Required fee MUST equal the maximum of:

1. `ceil(rate * max_vsize / 1000)`;
2. CPFP increment, or original funding fee + increment for CANCEL;
3. if CPFP ancestors exist, the positive deficit between
   `ceil(rate * (ancestor_vsize + max_vsize) / 1000)` and ancestor fee;
4. if a predecessor exists, its package fee + increment and
   `floor(predecessor_fee * max_vsize / predecessor_vsize) + 1`;
5. every earlier same-kind candidate fee + increment.

Package hints MUST bind the exact known conflict/child, own shared hint context,
its base fee, package fee >= base and count 1..256. Without a predecessor the
package hint MUST be null. Candidate fee MUST equal required fee; dispatch fee
MAY exceed its refreshed requirement but MUST cover it. Required fee MUST not
exceed signed candidate cap. Candidate CANCEL increment MUST equal its template
increment; dispatch increment MAY be larger. CPFP review UTC + signed clock
uncertainty MUST be strictly before its funding UTC deadline; CUTOFF_PASSED MUST
be at or after deadline + uncertainty. These are UTC checks, not refund MTP.

## Attempts and delivery

If present, attempts MUST contain 1..128 review/context objects of the existing
`purity-browser-funding-fee-dispatch-v1` schema. They MUST reference an existing
candidate, retain its identity/kind/termination/locators, follow its revision,
precede the next candidate revision and increase strictly within attempt history.
Nonce/state digest/epoch/UTC/quote age MUST obey the same bounds. Dispatch context
MUST be unique and recomputed under `Purity/BrowserFundingFeeDispatch/v1`.
Increment MUST not decrease; max fee MUST cover the signed candidate and remain
<=2100000000000000. Review UTC MUST not precede candidate UTC. Native MUST
re-evaluate the refreshed complete quote using only candidates preceding the
selected candidate. A retry MUST retain the original signatures.

Deliveries without attempts MUST fail. Pending durable attempts MAY have no
delivery. Present deliveries MAY be empty and MUST not exceed attempt count.
Each MUST contain exactly attempt_context/observed_at_utc/result, reference a
unique known attempt, not precede its UTC, and bind that candidate's exact txid.
Result MUST be accepted/rejected/unknown, with exact state/txid fields and only
rejected additionally carrying a JavaScript-safe signed integer code. Existing
non-prefix or reordered unique delivery references MAY be retained; the Native
checker MUST NOT invent a stronger ordering contract than this family stores.
Transport acceptance MUST NOT acknowledge funding, settlement or inventory.

## Verification boundaries

Every family field, signature, quote arithmetic and retained reference MUST be
checked independently of TypeScript. Checks MUST include incomplete crash
histories, retries, both parties/assets/legs, coherently rehashed inconsistent
quotes, duplicate/orphan/misplaced records, integer/UTC bounds and exact original
READY. Independent Node/browser JCS and Native digests SHOULD agree. This pure
family check MUST NOT be described as a complete-source or fresh funds approval.
