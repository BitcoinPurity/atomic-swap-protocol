# Signet Wallet Base Segregation and Double Chain Settlement Unified Review v1

REQ-006 / REQ-009 / TASK-010. Dependency [Native group](signet-isolated-settlement-v1.md), [Original input review](signet-spent-input-isolation-v1.md) and [Wallet double-chain settlement](signet-wallet-settlement-v1.md). Local read-only interface, without changing wre, database v2 or restoring package format, without authorizing terminal Writer.

## API and Capture

`reviewSwapIsolatedSettlement(tradeId, readers, settlementPolicy, isolationPolicy, clockUncertaintySeconds, signal?)` MUST selects only original trade and user-controlled reader, not to import replacements for context, funding point, Raw or old JSON results. Parameters and two Reader quotes must be captured before the first await, and policies are reproduced in depth. IsolationPolicy must be visible and not downgraded to an old settlement interface by undesired.

Both policies follow the strict fields, bit width, positive values and signature thresholds of the previous norm. The input policy must not be weaker than the original sources of frozen/signed, and the ceiling on amounts, confirmation/work, reorganization and UTC uncertainty constraints must not be weakened. Do not provide a default for UA. Native three types of constructors and binding authentication functions must be captured when the wallet is open, missing capability directly fails and does not return to JSON.

Share 30 seconds UTC/uni-directed budget from call, including source lock queues, source authentication, evidence assembly, chain reading, Native validation, stept summary verification and final fence. UTC has to go backwards, reach the starting point + 30 seconds/ untemperate 30 seconds, cancel or lock off must fail. The father ' s MTP/UTC period is subject to the local budget and is not renewed. Any step after the procedure must be followed by another verification of the time limit.

## Unique source, lock and fixed snapshot

MUST certifies original watch ownership, original context, full-signed funding and modern frozen input load, former notice and both READY. Full encrypted header/blob, observation status maintained with original reorganization/suspension/fault history. Missing, legacy, unproven or incomplete sources shall not produce positive conclusions. Protective signature history is still accessible.

All torrent authentications must be completed and zero by the established feed lock field before final chain reading. Then consume the proven source within the original wallet ' s source lock and avoid re-entry of the torrent ' s lock when holding the final source lock. MUST reverts to old review's input/contract/historical verification, not getting JSON back-up by calling two open reviews.

Select the current snapshot only once per chain, checking the original Signet activates the watch anchor. Current complete script archive, accurate Peer wtxid discovery, input quarantine and both parties Native end must re-use both snapshots. No grouping after updating between phases as another path. Enter only the original signature transaction, which cannot be required to remain in UTXO collection or lack a basis for isolation.

Keep the real Native full input binder at the input stage and call back to receive each input through Reder 's one-time transfer of ownership. Full personal signature, double root/grandma/maturity, amount/script/outpoint, policy, double tip and fixed-term check-up. The Native parent summary must be accurate enough to meet local expectations of reconstruction by origin, and only after coverage is completed will it enter the follow-up phase.

## Native combinations and ownership

Both the real Native spend and each other have to say their history must live together to produce the original Native twin-chain settlement object. MUTS retains the original HTLC syntax, agreed payment, strict refund parent MTP and original risk judgement. Accept double redeem or double-refund only. You can't fake a second leg for the one leg.

Both father objects must move through ownership into Brownser SignetSettlementReview, not recoverable from summary. Move original field not to be free or finish again. Arbitrary construction/validation failure must also release the actual holder by the original moving boundary and unmoved parent object by the original field.

Wallet MUST check for full frozen binding, double tip Hash/ head/ 256 bitwork. Each source input must create heights no later than the funding and must be equal to the same height. The results of the Native combination must be complete as expected for the father summary, original identity/local leg/chain, local_funding_only range, former outside and former short expiri. Unknown field, extra Raw/priimage or permission upgrade denied.

request_id MUST independently checked JCS tagged SHA256 from the original Native norm: Tag is Purity/SignetIsolatedSettlement/v1, body is the two original father ID and constructed UTC, cannot accept any form of a rash only. That identity does not constitute independent funding.

## Final fence.

The group object, MUST, survived until the final source fence was completed and cannot return to the Native inspection time just before the fence. After the borrowed send/history domain is closed, the combination holds only the original Native and must remain bound by the original deadline.

Within the source lock, originalvault,watch, frozen/signed, perer notice/ READY, observation, head of evidence and each blob must be kept secret. The private final consumption echo of the common evidence entry must first review the fixed double tip, then the same source pool and then re-call the latest UTC combination to finish. MUTC accurately checked the " checked/UTC " window propulsion only allowed by Native norms: predated/ID/ original observation/term/contract/historical syntax, input sequestered sub-project. Final time check failed to return the result.

Success, failure, cancellation and locking down must be the exact same as releasing the final combination. We can't release the transposed. Cold-open and quarantine recovery copies can be read-only and not re-advertised as Writer, observer writing, signing or broadcasting qualifications. Cross-chain observation is not a global atomic snapshot, but may be reorganised afterwards.

## Output & Compatibility

Returning frozen objects: format=purity-signet-wallet-isolated-settlement-review-v1, wallet_id, trade_id, first/second funding_sources, last_record_ids, Canonical isolated_settlement_json, latest reviewed_at_utc and this expicres_at_utc. Two references must be frozen. Outer expiri is the smaller value of Native's original minimum duration and local starting + 30 seconds, with the embedded Native expiri remaining the original value. MUST maintains source_authpicated/ history_completeness_proved/signing_authorized and six-action privileges.

No writing, signing, broadcasting, releasing inventory, signing receipts, deleting suspensions or restarting recovery. Former reviewSwapSettlement and reviewSwapFundingInsolation/v1 output maintained, shared verification not allowing the weakening of old paths. Behave when the old evidence entry does not specify private final consumption return.

High chaintip/maturity root/include and Native completion for testing is a visible model. Full original signature, AEAD and short history re-playable for real execution. The real Native Constructor must reject the model as a spend, not treat the model as a physical public chain certificate. Public Signet funds acceptance and acceptance was postponed as requested by users, Phase8 – 9 Open, not scheduled for external independent audit, offline. Script final inventory receipts, complete source/antiroll, prepared and all recovered/A10 – A12 still pending.
