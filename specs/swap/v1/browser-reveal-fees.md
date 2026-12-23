# Browser reveal fee policy (experimental regtest)

This local chain-access and preparation extension does not modify signed wire messages. It MUST NOT authorize secret exposure, broadcast, or settlement.

## Current Electrum fee observation

The regtest gateway accepts `{"op":"electrum_fee","blocks":"6","expected_tip_hash":"<snapshot tip hash>"}`. It returns `regtest-electrum-fee-v1` with the requested block target, the bound tip, and an estimate or null. The browser uses this observation for supported funding signing fee checks. `getFeePolicyHint` reports that node-wide fee policy is unavailable through Electrum. A preparation path requiring the old floors must fail closed.

## Historical raw-free Core query

The following request and response shapes describe the former Core gateway and preserved reveal preparation records.

The only request fields are `{"op":"fee_policy","blocks":"6"}`. `blocks` MUST be a canonical decimal string in 1..1008. Raw transactions, preimages, private keys and arbitrary RPC methods MUST be rejected as extra fields.

The historical service checked its configured chain/anchor identity before and after reading `getmempoolinfo`, `estimatesmartfee(target,"conservative")`, and `getmempoolinfo` again. It MUST reject a changed tip hash, height, MTP or chainwork, or changed normalized mempool/relay floors. The fee operation MUST NOT call `testmempoolaccept`, transaction broadcast, wallet RPC or a signer.

The historical experimental-1/profile/regtest response envelope contained:

| Field | Meaning |
| --- | --- |
| source | `core_fee_policy_hint` |
| requested_blocks | Original target as decimal string |
| tip_hash, tip_height, tip_mtp, tip_chainwork | Stable Core tip bindings; integer height/MTP are decimal strings |
| mempool_min_sat_per_kvb | Normalized `mempoolminfee`, decimal string, zero allowed |
| relay_min_sat_per_kvb | Normalized `minrelaytxfee`, decimal string, zero allowed |
| estimate | `null`, or `{blocks, sat_per_kvb}` with decimal strings |
| funds_authorized, broadcast_authorized, secret_exposure_authorized | Always boolean `false` |

Native BTC/kvB decimals MUST be converted exactly to integer sat/kvB with the existing decimal parser. Missing, nonnumeric, negative, sub-satoshi or overflowing floors MUST fail. Each rate MUST be at most 2,100,000,000,000,000 sat/kvB; a present estimate MUST be positive. An estimator's documented lack of data MUST remain `null`, not a fabricated fee. A quote is a node's policy hint, not admission, a proof of global mempool state or a guarantee of confirmation. Policy can change immediately after the final read.

## Historical owned browser read and fee gate

`getFeePolicyHint(snapshot, blocks, signal?)` requires a snapshot owned by that reader. It MUST recheck current service tips before/after, match all tip fields to the independently verified snapshot, enforce exact fields/types/rate limits, cancellation, monotonic UTC and snapshot freshness. Present estimate blocks MUST be in 1..requested_blocks. Quote and estimate MUST be immutable. No raw is sent.

`prepareCheckedSwapReveal` uses the native owned-scan preparation scope from [browser-reveal-preparation](browser-reveal-preparation.md). Its explicit local fee policy has exactly `target_blocks`, `min_sat_per_kvb`, `max_sat_per_kvb`, `require_estimate`. All integer fields are canonical decimal strings; target is 1..1008, local minimum is positive, and minimum <= maximum <= the rate bound. `require_estimate` MUST be a boolean. Unknown fields MUST fail.

Before signing, the second-leg reader obtains a raw-free quote and the held preparation MUST recheck both tips, UTC, proof expiry and cancellation. The effective rate is the maximum of the local minimum, node mempool floor, node relay floor and any available estimate. Any node rate above the local ceiling MUST fail. A missing estimate MUST fail if required; otherwise the explicit local minimum and current floors are the fallback.

Required fee is exactly `ceil(max_vsize * effective_sat_per_kvb / 1000)`, using arbitrary-precision integer arithmetic. The native conservative `max_vsize` includes a 73-byte signature and fixed 32-byte secret witness; it is not a transmitted transaction. Actual requested fee MUST meet this requirement and all existing signed/local caps and minimum payout rules. The user-controlled signer gets the immutable secret-free plan and fee assessment. After signing, a new quote and the held risk gate MUST be checked again before the exact signature can be returned.

The result format is `purity-browser-checked-reveal-preparation-v1`: native `signature` preparation, `initial_node_hint`, `final_node_hint`, exact `fee_policy`, `fee_vsize_limit`, effective rate, required fee and `checked_at_utc`. All three authorization flags remain false. Recursive immutability does not make this result a live permit; a rejected preparation may still leave a valid secret-free signature in the local signer.

## Exposure and subsequent transmission

Applications MUST NOT transmit raw spend bytes containing a real preimage until the monotonic exposure marker and its evidence are durably encrypted and committed. This fee-only preparation does not implement that commit, watch/writer approval, outpoint/RBF gates, real witness assembly or redeem dispatch. Its node quote cannot satisfy those missing gates. Future raw preflight is already secret exposure even if the node rejects the transaction.
