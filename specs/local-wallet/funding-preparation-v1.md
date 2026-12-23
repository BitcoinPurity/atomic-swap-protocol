# Experimental owned funding preparation v1

`runSwapWatch` exposes `prepareFunding(options)` only during its active callback round. This operation prepares a locally signed candidate and freezes it through the existing swap runtime. It MUST NOT queue or broadcast a transaction, publish a notice, reveal a secret, release maker inventory or reactivate recovery.

## Inputs and authority

The options contain one to thirty-two `IsolatedInputLocator` paths; integer-string `fee_sat`, `local_fee_cap`, `local_cpfp_reserve`; the existing seven-field local funding risk policy; an optional `first_funding_height`; and an independent signing approval callback. Inputs MUST be native SegWit v0 outputs belonging to the original trade session's selected chain key. Root-wallet balance is not session balance. The application must provide locators for funds sent to that session; this API is not an automatic transfer or ancestry indexer.

The local policy contains `max_own_amount`, `min_root_depth`, `min_first_confirmations`, `min_first_chainwork_delta`, `max_fee_sat`, `max_tip_age_seconds` and `min_refund_headroom_seconds`. All are canonical positive u64 decimal strings. Monetary values are asset smallest units; depths/counts are block counts; chainwork is accumulated work; ages/headroom are seconds. The existing Native funding review remains authoritative for complete policy semantics.

The original role selects first or second leg. The caller MUST NOT supply another actor, mutable settlement, READY event or candidate raw transaction. The API takes the exact durable local/peer READY pair, authenticated bound context and current owned order/taker source. It derives input amount and script from current positive isolation and confirmed consumption evidence. Duplicate, absent, spent, immature or foreign-script paths MUST be rejected before signing approval. The observation is of a configured confirmed path: no mempool or global UTXO authority is inferred.

The Participant additionally requires the SDK's authenticated, durably received `private_peer_funding_notice` and its explicit confirmed height. The first leg MUST NOT accept a first-funding height. Full first-leg containment, confirmation/work and timelock conditions for second-leg freezing are checked by the original Native funding review. This path has not yet received owned second-leg end-to-end acceptance.

## Approval, clocks and persistence

One UTC/monotonic/real thirty-second preparation scope starts before reading evidence and is clamped to the original leg funding deadline. The existing signer keeps its own nested scope, never extending the outer scope. UTC seconds govern approval/deadlines; chain MTP governs refund headroom. These clocks MUST NOT be substituted for one another.

The Native constructor derives the unsigned P2WSH funding template, participant destinations and controlled change/CPFP reserve. The independent `SIGN_FUNDING` approval shows the existing exact signing body/template, positive input evidence, the local risk policy and a current chain fee hint for a six-block estimation request. The fee hint is advisory, may contain no estimate, and is not mempool acceptance or a fee approval for later broadcast. The explicit fee/cap are fixed in the signing body.

Root, immutable session/binding, authenticated origin and signed READY original MUST be rechecked, including pending maker controls/taker conflicts. Exact captured encrypted source predecessors and both READY bytes are checked before approval, after approval, after strict signing intent commit, after signing, and before/after SDK freezing. Source changes MUST stop the operation; committed intent/signature/frozen facts are retained rather than erased. These are separate databases; no cross-database atomicity is claimed.

Risk/evidence are attached to the approval descriptor; this reference does not change the existing signing-body digest format. The transaction commits its inputs, amounts, scripts and fee, and the successful frozen Native review retains its policy/evidence. An interrupted signing intent alone is not a durable funding-risk authorization or permission to release funds.

The original signer MUST reconstruct and verify the complete template, persist an encrypted strict approved intent before signing, verify returned signatures and persist the completed record. Secrets and private keys MUST NOT enter the public approval descriptor. The API finalizes the signed transaction internally and invokes the existing `freezeFunding`, which rechecks fresh dual-watch/READY, positive input evidence and complete Native local risk/contract conditions and persists the exact frozen candidate. It returns only txid, leg/profile and false action-authority flags. The frozen snapshot conservatively retains the runtime's funds-release marker; this is not a broadcast fact.

Any existing SIGN_FUNDING intent (including interrupted approved-only history), frozen candidate, recovery isolation, paused watch, missing peer READY or expired scope MUST prevent automatic re-preparation. Failure after signing requires explicit future recovery; it MUST NOT silently re-sign. A refusal creates no signing/frozen record.

## Queue and broadcast

Preparation reads current Electrum snapshots for both chains. After signing, local queue and approved broadcast follow [funding-transport-v1](funding-transport-v1.md). The original candidate and attempts remain available for reconciliation when the service response is unknown. Public acceptance requires observing transactions on the configured services. Mainnet remains disabled.
