# Browser refund fee assessment and raw upload boundary v1

This local regtest contract supplements [managed refunds](browser-managed-refunds.md), [isolated emergency refunds](browser-emergency-refund.md) and [replacement](browser-refund-replacement.md). Mainnet remains disabled. It does not change signed wire messages, swap agreements, scripts or consensus rules.

## Current assessment

`BrowserChainBackend.withCheckedRefund` MUST independently validate the exact Native refund record, funding proof, signature, maturity and explicit local fee policy. Before an independent broadcast approval and durable attempt, it MUST use only the existing `fee_policy` request, which contains blocks and no raw, txid, signature or private material. Read-only consumers and revalidation callbacks MUST NOT upload refund raw or claim transaction admission.

New CheckedRefundAssessment records retain the existing top-level fields. `node_hint` MUST be the strictly parsed `core_fee_policy_hint` with exactly `{source,requested_blocks,tip_hash,tip_height,tip_mtp,tip_chainwork,mempool_min_sat_per_kvb,relay_min_sat_per_kvb,estimate,funds_authorized,broadcast_authorized,secret_exposure_authorized}`. All permissions MUST be false. The hint MUST match the owned verified tip, Native refund record tip MTP and the declared target. It MUST NOT include mempool_acceptance, txid, wtxid, vsize or fee_sat and MUST NOT imply that the transaction was tested or admitted.

The effective rate MUST be the maximum of the local minimum, mempool minimum, relay minimum and available estimate. Values MUST be canonical u64 decimal strings within the local ceiling and money range. A required but missing estimate MUST fail; estimate blocks MUST be positive and at most the requested target. Exact required fee is `ceil(rate * record.vsize / 1000)`, using bounded integer arithmetic; size MUST be 1..400000 and the signed fee MUST meet this requirement. Assessment UTC MUST lie within the original Native proof lifetime. Scope, owned tip, clock, cancellation and local writer checks remain mandatory.

## Protected upload

The ordinary or dedicated dispatcher MUST obtain a new independent literal-true broadcast approval and revalidate current policy, chain/outpoint, writer, deadlines and exact bytes. It MUST finish the existing encrypted protected attempt CAS before invoking a sender. All encryption, cancellation and storage failures before this boundary MUST prevent raw preflight and broadcast.

The single-use scoped sender MUST execute its beforeSend revalidation and synchronous local checks before its first raw `funding_preflight`. That request MUST contain only the exact persisted candidate, fee and block target. The response MUST match txid/wtxid/vsize/fee, target and verified tip and MUST explicitly allow admission with bounded estimates. The sender MUST then reread no-raw current fees, recheck tip/lifetime, execute beforeSend and local checks again, and only then broadcast the same raw once. A preflight does not authorize broadcast by itself.

A remote service can publish raw received during preflight. Any response loss, refusal, malformed response or post-upload fee/chain/writer/clock change therefore MUST preserve the durable attempt and MUST NOT cause automatic retry or deletion. The sender MAY return unknown while its scope remains valid; a later scope failure MAY leave the attempt unresolved without a delivery record. Both outcomes require reconciliation and fresh approval for a new send. No outcome grants an ACK, settlement, inventory release, secret exposure or new trading authority.

## Historical compatibility

Historical CheckedRefundAssessment.node_hint MAY be the old strictly parsed `core_policy_hint` with exact transaction identity/fee/size, tip/target, estimate, mempool_acceptance=allowed and false permissions. The complete historical Native record and integer fee calculation MUST still validate. Old records MUST remain unchanged; readers MUST NOT invent new minimum-rate fields or reinterpret old admission as a fresh permit. Unknown or mixed hint schemas MUST fail. New live assessment production MUST always use core_fee_policy_hint, and current sending MUST always obey the protected upload boundary regardless of historical format.

Shared validation of ordinary and emergency attempt history MUST enforce the same schema, tip bindings and arithmetic. Independent actual-browser evidence SHOULD verify that both the first raw preflight and broadcast observe fresh approval and an already committed encrypted attempt, including current conflict and fresh positive-unspent replacement admission.
