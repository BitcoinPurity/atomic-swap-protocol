# Native input quarantine and complete funding binding v1

REQ-006 / REQ-009 / TASK-010. Local Rust/WASM capability, without modification of wirre, chain rules, wallet storage or old verivy_input_solation. Association [It was already a cost of input review](signet-spent-input-isolation-v1.md).

## Single Input Object

`BrowserSignetHeaderPath.review_input_isolation(opposite, observed_at_utc, now_utc, request_json)` MUST first calls the full existing Native Separation Validation, and repeats its strict schema/byte budget, fixed chain, maturity, root/coinbase and ancestral/point validation. Keep_json old verivy_input_solation scheme. Brownser SignetInputIsolation is only possible after success. MUST check two paths for header clocks and original observation window. Policy projection only reads four original policy fields after full validation and does not parse a caller statement proof.

The object is not known about the Native Constructor, JSON Recovery or arbitrary factmatter. JavaScript may create empty shell with prototype. MUST NOT determines the active native handle with instaceof or common object appearance. Empty shell cannot be proven, not get into a valid funding cover.

Native evidence only maintains certified public summaries and fixed metadata, without copying two complete header paths or retaining raw blocks. Tips.intended/opposite containing tip_hash/head/ segment_work/mtp. Work is complete 256 bit hex, integer to specify a decimal string. _min_depth/ opposite_min_depth/ intended_max_age_seconds/ opposite_max_age_seconds.

observed not earlier than any tip MTP,now not earlier than observed. Expicres =min (two tip MTP plus max_age), spill-out rejection. Finnish (now) must be monotonous and not later than the original expires. MUST NOT update or renew. Unknown Legacy summary field must be rejected and no automatic transmission of possible additional Raw/Secret Fields.

Outputformat=purity-signet-native-input-isolation-v1, containing network, request_id, original lgacy proof, policy, Tips, observed_at_utc, checked_at_utc, extirres_at_utc and read-only permission fields. Request_id is already tagged SHA256: domain `Purity/SignetInputIsolation/v1`, JCS object corresponding to proof/policy/tips/observed_at_utc/ expires_at_utc, excluding checked_at or request_id itself. This is a symmetrical identification. It's not a byte summary of original raw requests. Update checked time cannot change the ID.

## Full Funding Construct

`new BrowserSignetFundingIsolationReview(request_json, now_utc)` Accepts a strict local JSON (continue 1MiB limit) field for chaain, context_json, actor, binding, policy.

Binding allows only existing frozen forms: type=frozen, request_json, wallet_pubkey, signed_tx_hex, frozen_at_utc. MUST reuse signature authentication for signature of signature_contract: bind and full original. Notice-only must refuse. Full 1 – 32 unpoint, amount, script and original input index of different inputs obtained by the verified original request of Native. MUST Not create an overwhelm set from the other pager reported_inputs.

policy is amen_input_depth/intended_min_depth/ opposite_min_depth/max_tip_age_seconds for positive instructionu64,min_input_depth, except u32. The policy is to call the Equinox statement. This independent category does not read the AEAD source, which does not prove to be weaker than the original wallet entry policy and still has to enforce the existing frozen/signed source threshold guard.

`Purity/SignetFundingIsolation/v1` Down to `{request:<complete strictly parsed request>,created_at_utc:<construction UTC time>}`. Contact_json and binding string commit to original bytes without creating a second set of specifications. Request_id () may be obtained before the coverage is completed or upon historical reading, MUST NOT is interpreted as valid or financial authority.

## Ownership and full coverage

`review.add_input(proof, now_utc)` Only actual Native objects are received. Wasm floor accepted nulla/undefined for security failure, and Native must reject the empty handle. No use of false prototype objects to contaminate effective binders. JS None of the empty shell or copyed JSONs from the new show is proven.

Effective Native input parameter transferred by ownership. Once the connection is called, the caller MUST considers it moved even if Native subsequently refuses. MUST NOT refinish or reuse the handle. The binder keeps a copy of the authentication. Caller to recreate another object with complete authentication, not recover handle from old JSON.

Each MUST meets: the chain is correct, outpoint belongs to the original signature entered and not received, the amount and exact script equal, two root depths stated by proof are not weaker than this policy, actual source input meets the input_depth, two tip/head/work/MTP is fully consistent with all this input. MUST does not require original input to be unsustained. We must not use Utxo's missing as evidence of isolation.

Before the connection, MUST checked the original period of Native and this MTP time limit. The MUT itself does not partially submit, replace existing items or advance time when repeating/not matching/expire input. The object of the transferred input is still consumed. Successfully saved evidence checked at least for this UTC connection.

Finish (now) can only succeed if all original inputs are just covered. Enter output sorted by the index requested by the original funding. MUST check all original deadlines, current policy MTP time limits and single-modern clocks, not renewed. Failed to complete, different views, extra input, wrong amount/script, invalid policy or backtracking of MUST. Constructor authenticate original signature, does not prove that the funding is contained in the chain.

Outputformat=purity-signet-funding-isolation-review-v1, containing network/ request_id, active binding, policy, input_count, input_index/solation, fixedtips, created_at_utc/ checked_at_utc/expicres_at_utc and funding_confird=false. Expires takes the minimum values of the original Native input period and the current limit of the two MTPs. Output should not contain complete reqest/content, raw transaction, preimage or feed.

## Borders and subsequent consumption

Two types of results source_authpicated, history_completeness_proved signing_authorized and six-actions MUST allfarse. I'm not sure if you want to do anything, but I'll take care of it. The original wallet identity/AEAD payload floor/latest source, the actual HTLC inclusion, complete retention of historical/reorganization risks and stict inventory/ receipt authorization must be separately bound. Reader/Wallet still needs to check the current doubletip and implement UTC/uniform execution budget. The Native object only keeps a fixed declaration view and cannot query future reorganizations.

Sequenced summary MUST NOT as transferable native privileges. After restarting or crossing the example of a WASM, raw materials must be rebuilt and validated. Reader/Wallet only consumes ownership through the following domain interface. The final combination is still pending, and no access to funds has been claimed.

Host is testing pre-valid root/tip fact is a cfg (test) model, full funding signature authenticating the real execution. Open short history fixture only rejects borders. No real public chain matured into isolation or funding final credit. Publicly postpone the receipt and inspection of Signet funds, Phase8 - 9 not completed, independent audit not scheduled, offlined.


## Reader domain and wallet consumption (2026-11-10)

`BrowserSignetReader.withInputIsolation(snapshot, opposite, other, locator, policy, consume, signal?)` UST Reuse complete old materials preparation and summary verification. Old plea-basedInput semantics maintained. The new interface MUST requires the same primary plant and receiver capability in the namespace of the letter WASM, capture of the original factory, receiver constructor and add_input/request_id method. MUST NOT replaces the missing capability with old JSON. The unmoved boundary of the letter WASM/host's memory and no commitment to a hostile isolation from the memory of JS with the process.

Consume only obtains a full summary of the freeze, associated cancellation signal and one-time `transfer(receiver): void`, MUST NOT gets nudity entry handle. Summary of MUTS accurate match for old proof, two tip/head/ work/ MTP, normative policy, max (two originals observing UTC), this check on UTC and Min (two former MTP+ configuration max_age) to check spills, unknown fields and all read-only privileges. Embedded proof/policy/tips MUST freeze. ID is an identity, and no funds are authorized.

Reader MUST check execution scope before handover, two current snapshots, single-twirl UTC/perform30 seconds budget and original Native period. Receiver must be checked from the captured case constructor, calling the original request_id to confirm survival, and refinish original input. Instantof is not a valid proof of that. Transfer of ownership when entering the captured add_input, even if original refusal is the original MUST NOT refree handle. The anomaly, cancellation, untransferred or Callback failed MUST just to release the handle that Reder still holds. Late handover and de-depositance of MUST rejected.

Return to former Reader MUST to review and recheck the time limit by both sources. The review failed to undo the facts that had been transferred, the caller MUST abandoned and released the receiver, and could not use part of the result to continue the financial movement. When the recall is cancelled, do not wait for its random work to be completed. Late callback still doesn't allow for a handover. Restart and cross-example do not restore the handle.

Wallet reviewSwapFundingInstitution MUST complete signature in original source lock, consult/actor and original policy lower limit to complete Native input binder. Each is guarded by original point/value/script/maturity/dual root/ancestor and declared source, then synchronized through Reader. Wallet MUST accurately check the final binding/request_id/overwrite original index/full-set segregated summary/policy/same tip/original duration and read-only privileges, and review the original vault, watch and frozen/signed secret. MUST release after successful or arbitrary failure.

The wallet method maintains the original V1 result field and does not output the Native capability or original rraw material. Validity subject to 30 seconds local budget. Output_authenticated/ history_completeness_proved/signing_authorized and six-actions MUST Allfalse. Keep the cold and quarantine copies open and read-only. The above does not prove that UTXO is currently available, that the funding is contained or that the two-chain HTLC finals are not released and that no inventory/authorization receipts are released. Public Signet funds acceptance is deferred. Chain model is scoring border MUST with actual Native rejection.
