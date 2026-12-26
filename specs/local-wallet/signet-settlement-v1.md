# Native Signet double-chain settlement risk review v1

REQ-006 / REQ-009 / TASK-010. Group [Original contract HTLC cost](signet-contract-spend-v1.md), [Declaration of history](signet-history-review-v1.md) With existing capability-swap SettlementPolicy. This capability is not a wallet final Writer or source/separation authorization. Public Signet funds received and accepted delayed.

## Enter border with original

```text
new BrowserSignetSettlementReview(request_json, first_spend, second_spend,
                                 first_history, second_history, now_utc)
review.finish(now_utc) -> JSON
```

Two of the spend MUSTs are the real BrownerSignetConfirdSpend, and two of the first two husts are the true and completed BrownerSignetHistoryRevision of the full statement. MUST NOT accepts copy of JSON, calls fill in a summary or mempool hint to replace them. Object owned by the caller, builder only borrowed during call without releasing/take over the original handle. Failure cannot replace the original send_semantics with a closed one.

Request_json is a strict local JSON, with maximum use of 1MiB budget for parse_local_strict. Repeat, add or error type fields must be rejected. In the following cases:

```text
{context_json, actor, bindings:{first,second},
 policy:{first:ChainPolicy,second:ChainPolicy,max_clock_uncertainty,
         max_first_amount,max_second_amount}, utc_lower,utc_upper}
ChainPolicy={min_confirmations,min_chainwork_delta,max_recent_reorg_depth,max_age}
```

Contact_json for original full contracting string. Bindings reuse original notice/frozen scheme, without creating a second settlement template. The actual must be made to be a marker or a taper under the same contract. All policy integers/UTC/value of the norm u64 decimal string, except min_chainwork_delta, whose decimal string can reach 2^128 - 1. Confirm and reorganisation depth is further limited to u32. Ban Float. Now_utc must equal the request. utc_upper, lower not later than super. UTC is only used to observe the time limit, and the maturity of the refund is still rigorously verified by the original spending parent MTP.

## Prove it as history.

Review of the original Native Contract/HTLC call per leg to check for accuracy atoutpoint, wtxid, amount/script, ECDSA signature, 32 byte Hashlock or refund branch, agreed output/fee and strict father MTP. The legs must be the same context, actual, trade/agrement/ACCEPT first and second. No swapping places, copying legs or mixing contracts.

Each headry MUST and corresponding sends match chain, unpoint, current tiphashi/high/cumulative security work and same observation UTC. MUST firstfinish verify all declared paths/blocks. Missing or expired shall not be interpreted as zero reorganization. Native calculated conservative_reorg_depth must enter the risk review as it is and callers cannot report a smaller depth.

observation_fault = true or unanchored_send_count_zero MUST refused. Full statement proves that old spending anchors are not included. Current cost has been certified by independent confirmed-send. Empty anchors does not mean the wallet is complete, no secrets are revealed or there's no other deal on the Internet.

## Visible risk policy

Min_conformations, min_chainwork_delta, max_recent_reorg_depth and max_age for each chain, with no default values for same chain confirmations. Recognition, time limits must be correct. Cumulative workload retained 256 bits of evidence, u128 policy floor zero extension comparison, prohibition of cut-off or saturation. The amount of both legs must not exceed the maximum amount of each.

Min_confirrations and min_chainwork_delta MUST are not weaker than the lower limit of the signature of the original contract, max_clock_uncertancy may not exceed the permitted value of the original contract. UTC sector width should not exceed local max_clock_uncertancy. No observation after the super, no observation of UTC beyond the corresponding max_age. Adding, non-prescriptive or narrow-wide spills must be rejected.

MUST reuses evaluate_settlement, requires different chains of product, non-zero transactions/block identities, sufficient stender identification/cumulative work and no more than the depth of the reorganization to be established. Redeem produces reeemed, or refunded with both legs. Mixed branches, lack of funds or failure to spend legs to export these two types of results. Unfunded/one-legged cancellations are other processes and cannot be forged to fit this interface.

## Output and duration

Outputformat=purity-signet-settlement-review-v1, consisting of network, request_id, original trade/agrement/ACCEPT/actor, uncome, bilegged Native contract abstracts, two Native historical summaries, former policy/UTC section, two verifed_reorg_floor, checked_at_utc and extirres_at_utc. Request_id = Purity/SignetSettlementReview/v1 Existing tangled request for full and rigorous resolution. JSON's Digest is not a new subject to forgel.

Expicres takes the minimum value of two contracts/historical original periods and observed_at_utc+max_age per leg. Finish must refuse to return or expire UTC, successfully maintain the width of the original UTC window, advance the UTC window and checked_at and re-expire risk verification, not renew or change the original request commitment. The same request should be made with the same request. Any policy/original binding/actor or UTC request for change is a different commitment.

Decision text is passes_declared_signet_setlation_assumptions. MUST maintains source_authpiced=false, history_completeness_proved = false and funds/broadcast/ secret_exposure  /  recovery_reactivated  /  inventory_release /receipt six permission false. Output contains only public summaries, excluding raw transactions, preimage, feeds, private keys or originals request/context/bindings.

This capability does not prove the origin of the wallet to be complete, externally anti-rolled or entered in isolation, does not remove any hidden history of exposure/reorganization and does not replace current review of the chain. Wallet must be bound to the original source, complete history and current double-chain tip before final strict resolution and implement independent inventory/privileged authorization. This is not the only way to release inventory or sign a receipt. Synthesis of cfg(test) containing models to be settled with real public chain HTLC.
