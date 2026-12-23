# Browser Native ordinary refund history (experimental regtest v1)

REQ-006 / TASK-009. This is a pure historical consistency interface, not a
recovery authorization, proof of journal ownership or current chain evidence.
The [protocol index](../../../docs/protocol/README.md) locates the other v1
specifications. Existing encrypted-journal, watcher and independent user
approval boundaries remain mandatory.

## Interface and result

`validate_browser_ordinary_refund_history(snapshot_json, journal_revision,
writer_epoch)` MUST parse the complete supplied local snapshot using the shared
strict archive parser (8 MiB, duplicate-key and nesting limits). The two current
counters MUST be canonical positive decimal strings no greater than 1048575.
The root MUST contain exactly `trade_id`, `agreement_id`, `state`,
`private_material`, `runtime`, `outbox`. The original signed context, actor,
control state, frozen funding and original local/peer READY pair MUST be
independently reconstructed and bound to the same trade, agreement and role.
The refund MUST spend the local role's original funding: first for Initiator,
second for Participant. The regtest chain profile MUST match the signed context.

Ordinary active history MAY omit `recovery_origin` or retain null. A non-null
origin MUST satisfy the existing origin format, hash and counter bounds. A
zero-source origin MUST retain an independently validated supported unfunded
recovery/watch authorization. This does not establish ownership or external
antirollback. The separate emergency/refund-replacement interface MUST continue
to require a valid non-null origin; ordinary-history rules MUST NOT weaken it.

The result MUST contain only format
`purity-browser-native-ordinary-refund-history-v1`, role, trade/agreement/actor,
current revision/epoch, `history_digest`, `candidate_count` (always `"1"`),
`attempt_count`, `delivery_count`, and the following six false permissions:
`funds_authorized`, `broadcast_authorized`, `secret_exposure_authorized`,
`recovery_reactivated`, `inventory_release_authorized`, `receipt_authorized`.
It MUST NOT return signed transaction bytes, witnesses or secrets. It MUST NOT
perform I/O, sign, mutate a journal, broadcast or release inventory.

`history_digest = tagged_hash("Purity/BrowserOrdinaryRefundHistory/v1", JCS({
"snapshot": snapshot, "journal_revision": journal_revision,
"writer_epoch": writer_epoch }))`, using the shared wire JCS and tagged SHA256.
A matching digest is only an input commitment, not authority.

## Queue, transaction and retained funding

`private_material.queued_refund` MUST have exactly `format`, `writer_epoch`,
`queued_at_utc`, `record`; format MUST be `purity-browser-refund-queue-v1`.
Its positive bounded epoch MUST NOT exceed the current epoch. Queue time MUST be
at least record preparation time and no later than its observation expiry.
The record MUST equal the independently reconstructed Native refund record:
original contract, target amount/script/outpoint, refund branch, signature,
exact transaction, fee and strict maturity (`tip_mtp > refund_locktime`).

The corresponding financial outbox action MUST equal:

```
{action_id: "refund:" + record.txid, kind: "BROADCAST_REFUND",
 payload: {type: "BROADCAST_REFUND", txid: record.txid,
           raw_hex: record.signed_tx_hex}, acknowledged: false}
```

Without `managed_refunds`, exactly one BROADCAST_REFUND action is allowed.
When a managed refund catalogue exists, this family selects exactly one action
with the original queue's action ID, preserving other families for their own
validators. This interface does not validate the managed catalogue itself.

Retained `funding_confirmation_1..N` MUST be contiguous, at most 256, have exact
`format`, `observation` fields and format
`purity-browser-funding-confirmation-v1`. Creation block hashes MUST be unique.
Every confirmation MUST bind the original funding/profile/amount/script and
have a well-formed confirmed observation. Confirmed spent records MAY be
retained; their spend hash/height/confirmation count MUST be consistent with
the recorded tip. The queue and each fresh refund assessment MUST reference a
retained creation block. This is recorded consistency, not authentication of
current headers or of a recorded spender's actual inclusion.

Refund observations MUST be confirmed and unspent, non-coinbase, regtest
`browser_header_proof`, with canonical tip/creation hashes, nonzero chainwork,
height/confirmation arithmetic, exact amount/script/outpoint, correct false
permissions and historical UTC chronology. Their checked time MUST NOT precede
funding freeze time. Optional `confirmed_wtxid` MUST be canonical when present;
a differing confirmed witness ID MAY be retained, without altering the frozen
transaction or granting authority. Current chain/UTXO verification remains a
separate mandatory funding-action boundary.

## Attempts and outcomes

`refund_attempt_1..N` MUST be contiguous and at most 64. Each MUST contain exactly
`format`, `index`, `action_id`, `writer_epoch`, `attempted_at_utc`, `assessment`.
Format MUST be `purity-browser-refund-attempt-v1`; index MUST equal its canonical
suffix and action ID MUST match the original queue. Epochs MUST be positive,
bounded, nondecreasing from queue epoch and no greater than current epoch.
Attempt times MUST be nondecreasing and fall within their historical assessments.

Each assessment MUST independently reconstruct the same signed refund and
original request. Fresh preparation MUST NOT precede queue time. Its exact fee
policy, Core raw-preflight or no-raw fee hint, tip bindings, integer fee ceiling,
rate/estimate bounds, preparation/check/expiry times and false permissions MUST
be checked. Expiry MUST equal the fresh observation's expiry. Chain MTP and UTC
seconds MUST NOT be substituted for one another.

`runtime.refund_deliveries` MAY be absent or empty, including pending attempts.
When present it MUST be an ordered prefix of attempts, with exact `index`,
`observed_at_utc`, `result` fields. Time MUST be at least its attempt time and
nondecreasing. Result MUST contain exactly `state`, `txid`, and only when
`state == "rejected"`, `code`. States are `accepted`, `rejected`, `unknown`.
The txid MUST match the queue; a rejected code MUST be a safe JSON integer in
[-9007199254740991, 9007199254740991]. Acceptance is a recorded node response,
not confirmation or finality. Pending/rejected/unknown histories MUST be retained.

Unknown or misplaced selected refund-family fields, orphan references, altered
scripts/signatures/fees, malformed counters or contradictory histories MUST
fail. Unrelated financial/control families remain in the input commitment but
require their own semantic validators. This selected-family result MUST NOT be
used to authorize complete protected-source recovery or clear isolation.
