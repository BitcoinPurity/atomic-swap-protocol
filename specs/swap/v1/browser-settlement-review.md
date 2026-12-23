# Browser confirmed settlement review

REQ-006 / TASK-009. Experimental regtest only. This is a read-only chain/risk primitive; maker inventory integration is a separate gate.

## Native proof boundary

`create_browser_electrum_settlement_leg(context, actor, binding, proof, now_utc)` MUST create an opaque `BrowserSettlementLeg` from fresh Electrum script history, outpoint and position records. It reuses [recovery contract observation](browser-recovery-contract.md). Both funding and spending MUST be confirmed on the selected service’s current chain. The exact spend txid, wtxid, HTLC signature, branch, agreed destination, minimum net amount and fee cap MUST pass. Refunds use the spend’s parent MTP and require it to exceed the locktime. Unknown branches, absent funding and mismatched payments MUST fail. Work uses the fixed regtest work per block from the reported spend height through the tip.

The leg MUST retain the canonical original context digest, actor, leg name, verified observation, work and scan expiry privately. It MUST NOT retain or return raw transactions or a preimage. Its context digest uses `Purity/BrowserSettlementContext/v1` tagged hash of the strictly decoded, canonical `Context`; it is a local comparison identifier, not a wire message or new agreement identifier.

`BrowserSettlementReview(context,actor,request,first_leg,second_leg)` MUST verify identical original contexts and local actor, exact first/second order, and agreement/accept/network/profile bindings. It MUST accept only two redeem legs or two mature refund legs. The legs remain reusable read-only proofs; neither consumes funds nor mutates the swap. Freed objects and ordinary JS objects MUST NOT substitute native proof handles.

## Request and risk

Request is a strict object with `policy`, `first_recent_reorg_depth`, `second_recent_reorg_depth`, `utc_lower`, `utc_upper`. All integers are canonical decimal strings within u64; counts/depths additionally fit u32. Unknown fields and duplicate keys MUST fail.

Policy is `{first,second,max_clock_uncertainty,max_first_amount,max_second_amount}`. Each chain is `{min_confirmations,min_chainwork_delta,max_recent_reorg_depth,max_age}`. Confirmations and max_age MUST be positive. Per-chain confirmations and work MUST meet the corresponding signed agreement floors; local clock uncertainty MUST NOT exceed the signed bound. Both trade amounts MUST fit explicit local maxima. UTC interval MUST be ordered and within the chosen uncertainty. Leg observations MUST be no later than UTC upper and fresh at that upper. Local reorg inputs MUST satisfy their respective maximum policies.

Recent reorg depths are application declarations. The review binds current indexed inclusion and work. Output initially reports `reorg_history="caller_must_verify"`. Before inventory approval, match recorded tips and spend anchors against Electrum positions under the same current tip and apply the persisted reorg-risk floor. A tip or spend anchor that cannot be matched MUST leave history approval pending, even if the current settlement is confirmed.

`finish(now_utc)` MUST reject time before original UTC upper or beyond either scan/local-policy expiry, and MUST rerun freshness risk checks. It advances the returned UTC interval preserving its original width, rather than silently widening clock uncertainty. Expiry is the minimum of both scan expiries and both observation UTC + local max_age, with checked arithmetic. Expiry is inclusive, matching header freshness semantics.

Output format `purity-browser-settlement-review-v1` includes context digest, trade/agreement/accept/actor, `outcome=redeemed|refunded`, first/second safe contract observations with spend `chainwork_delta` as 64 lowercase hex characters, the exact policy/depth declarations, UTC interval/checked/expiry, `decision=passes_declared_fixed_path_settlement_assumptions` and `reorg_history=caller_must_verify`. It MUST contain false `funds_authorized`, `broadcast_authorized`, `secret_exposure_authorized`, `recovery_reactivated`, `inventory_release_authorized`, and `receipt_authorized`. No raw, preimage, signing key or transport credential may appear.

The JSON summary is diagnostic evidence, not an independently authenticated chain proof. It MUST NOT be imported to recreate the native object or authorize inventory release. Current endpoint tips, persisted histories, maker/swap revisions, approval and atomic encrypted inventory commit remain future integration requirements. Passing this review MUST NOT imply irreversible finality or completion of Phase 7.

## Paired browser reader

`BrowserChainBackend.withSettlementReview(first_snapshot,second_backend,second_snapshot,context,actor,bindings,start_heights,parameters,consume,signal?)` MUST use two distinct readers sharing the same native WASM module. Bindings and start heights each have exactly `first` and `second`; parameters contain policy and both reorg declarations, without UTC fields. The reader MUST clone these application inputs before asynchronous operations. It MUST validate both signed bindings, chain membership, exact leg ordering and owned snapshots before any endpoint query.

Both confirmed script and exact outpoint queries share one cancellation window, bounded by the smaller reader timeout, and one cumulative 32,004,096-byte response budget. The reader sends the script and public outpoint identities. It checks both endpoint tips before collecting observations, after preparing both legs and after the consumer returns. Freshness and monotonic clock checks apply throughout. The native UTC interval is `[max(reader UTC)-uncertainty,max(reader UTC)]` with checked subtraction. Missing, stale or inconsistent evidence MUST fail.

The two chains are observed concurrently through their selected Electrum sources. Both responses debit the shared budget. A failed leg cancels and drains the peer read before cleanup. The callback receives a borrowed opaque native review and deeply immutable summary. Both legs and the review MUST be freed on success, cancellation, expiry, endpoint error or callback failure. The callback is read-only and cannot extend the handle lifetime. Later approval and inventory actions require their protected action fence.

The callback receives a borrowed opaque native review and deeply immutable safe summary. All script scanners, legs and reviews MUST be freed on success, cancellation, expiry, endpoint error and callback failure, including expiry immediately after leg construction. The callback MUST NOT use this read-only scope to release inventory or act on funds. It MUST NOT retain/use the borrowed native handle afterward. An asynchronous callback exceeding the deadline MUST NOT yield a successful return. Later approvals/commits need a dedicated protected action fence; the final tip recheck cannot undo callback side effects.
