# Experimental Signet declared-history evidence

REQ-006 / REQ-009 / TASK-010. This normative definition already states the chain of history, which wallet does not authenticate the statement,
Nor does it prove that the statement contains the entire history of the wallet. MUST Not uses it directly as final inventory or receipt authority.

`SignetHeaderPath.transition_to(next)` MUST compares only the same primary authentication path for ChainKind, using
All block Hashi public prefixes after fixing checkpoint. Same path is Unchanged. Original path is new
Extended (added). Other is Reorganized(fork_height, removed,added), fork_height
Add public prefix length for checkpoint_head. The path must be returned to the old prefix and removed depth must also be preserved.
BTC1/BTC sharedcheckpoint does not constitute cross-chain compatibility. This compares not to which tip is the best chain of the moment.

Path MUST maintains fixed 11 block checkpoint windows and all subsequent verified header maximumtimesamp.
`check_header_clock(observed_at_utc)` MUST rejects cases with a maximum value greater than observed_at_utc+ 7200.
The border is acceptable. Batch failed/form MUST to retain the original branch data. This interface only supplements back-to-back observations
The future time frame check by the header does not change the PoW, difficulty, Signet resolution or header consensus rule.
No claim that UTC declarations or network history have been certified.

`new BrowserSignetHistoryReview(current_path,funding_txid,funding_vout,request_json,
observed_at_utc, now_utc, max_age_seconds `MUST accepts real Native Paths and Non-null
Outpoint, not to accept JSON path. Current must have crossed the fixedcheckpoint. All times are the UTC seconds.
gg MUST positive, extires=min (observed+age, current_tip_MTP +age), spilling MUST refused.
MUST requires the current_tip_MTP < =observed < = now < = expires and check the header clock boundary.

Request is a strict object, not exceeding 1MiB in size, no repetition/unknown field, all counted as the norm decimal string:

```
{
  prior_tips: [Tip, ...],
  timeline?: [Tip, ...],
  anchors: [{spending_txid,spending_block,spending_height,tip:Tip}, ...],
  prior_reorg_depth,
  observation_fault,
  unanchored_spend_count
}
Tip = {tip_hash,tip_height,segment_work,observed_at_utc}
```

prior_tips MUST has 1 – 256 Divisions, observed as UTC is not decreasing and no later than fixedobserved. No repetition of the same.
(tip_hash,observed_at_utc). Segment_work is 32 byte hex of the workload after checkpoint,
Not the cumulative workload of gensis. Height must cross checkpoint. Achors up to 256 points, table MUST
Same as the pprior_tips. No repetition (spender, block, tip_hash, tip_observed_at). Hash must.
32 Byte lowercase hex. Prior_reorg_depth /unanchored_send_count must be within the range of u32.
Empty, missing or incomplete observation statements cannot be defaulted to zero reorganization.

Optional Timeline MUST is an orderly Tip array of non-empty, up to 256 items, MUST NOT is null. Every one must be...
Prior_tips is a whole equal and pprir_tips must be present in the timeline. UTC still has to be non-deductible.
Timeline May repeats the same Tip, specifically to keep the same symmetrical order of A→B→A etc. No UTC can be rewritten to make a unique value.
Prior_tips remains the only collection of proofs, and the original repeated rejection rule is maintained. Use original pprior_tips when no timline is provided
Order. When provided,finish compares the entire prior path to curent and compares each continuous path of Timeline.


`add_path(native_path)` MUST accepts only the cascadetip required in a statement, and refuses to repeat/additional paths.
MUTS check each tip height/segment work, tip MTP no later than UTC, Maxhead
Timestamp observation time frame. Keep the invertable branch of the path after authentication is passed. No ordinary JSON doubles.

`add_block(block_hash,block_hex)` MUST verify that the block is a statement after all required paths have been completed
The whole block of the anchor in its historical path, containing transactions and Witness promises. MUST is the anchor point for each reference to this block
Check history height/hash, only spnder txid and transaction correctly quotes fixed funding outpoint.
spending_wtxid MUST was derived from a certified transaction and does not trust caller string. Reject unquoted/repeated blocks.
The result of the block and anchor is submitted with all success at a time, and the previously verified record cannot be erased.

`finish(now_utc)` MUST requires that all routes and block anchors be verified and that the original fixed extirres,
Now not earlier than observed or before checked_at. MUST compares each historical path to the current path, and
Timeline (drior_tips) for each pair of continuous paths, path_reorg_depth is the maximum removed depth. Current Path Restore To
The old branch can't erase the middle. Conservative_reorg_depth is at least the maximum value of this value with prior_reorg_depth.
observation_fault = true, unanchored_spend_count > 0 or different spend blocks exceeding 1 at least 1.
This is not an independent authentication of local statements, and it cannot be reduced to a level of risk that has been consistently recorded.

Abstract format is `purity-signet-history-review-v1`, containing network/chain, funding_txid/vout,
request_id, current tip_hash/health/security work, prior_tip/arch/block count,
path/prior/conservative depth of reorganization, breakdown and unlocating count, summary of anchor points in the order of declaration, and
observed / checked / expires UTC. Occurate summaries of original txid, derivative wtxid, block/head, tip, and
Is the block not on current path? MUST NOT Output Raw Transactions, Preimage, Private Keys or Signing Candidate.
♪ Declared_proofs_complete for true. History_completeness_proved, source_authenticated and
Six rights for funds/broadcasts/secret exposure/renewal/store release/ receipt.

Summary of request for timline additionally containing tilmeline_count. Maintain original output shape when not provided.
BrowserSignetHeaderPath. review_history (txid, vout, request, observed, now, age) MUST directly by itself
Native path construction review, same construction/duration rule, not to accept JSON path double. This is a new local method.
SDK capacity. MUST failed when old realization was incompetent or unknown, and cannot be ignored to declare complete.
This is not a new version of the Order/Relay/swapwire, and it does not grant any funding authority.

request_id is `purity_wire::digest("Purity/SignetHistoryRequest/v1",body)`, reuse JCS and
tagged-hash. The body is precisely:

```
{chain,funding_txid,funding_vout,tip_hash,tip_height,tip_segment_work,
 observed_at_utc,expires_at_utc,history:request}
```

These scales are used for the same name in the summary, and they are not included in the summary commitment and read out for non-renewal.

`BrowserSignetConfirmedSpend.review_history(request_json,now_utc)` MUST first check original content
Proof time, return to the historical review subject that is fixed to its original point/path/observed/expires. MUST
It's not a way to change points or extend the duration. Object has a copy of the path, which can only be read after release.

The final review of the MUTS' complete, certified and unrolled local observation sources, originals of contracts/funds and ownership rights is being conducted.
Validation of cross-chain risk, financial segregation and rigorous clearance for sustained coordination. No trust to copy JSON abstracts. Historical Path/ Blocks
If not, the collection or maintenance of artificial recovery must continue and records cannot be deleted and claims for zero reorganizations cannot be removed. This stage remains unchanged
Wallet for a permanent format or achieve cross-restoration storage/ long-range solo retrieval of historical evidence. These lines are still waiting to be completed. Phase8–9
Keep open, mainnet disabled.
