# The old funding has already cost input quarantine review v1

REQ-006 / REQ-009 / TASK-010. Local read-only interface. Do not change chain/wire/signature/encrypt. Association [Freezing of sources](signet-frozen-inputs-v1.md) and [Wallet Double Chain](signet-wallet-settlement-v1.md).

`reviewSwapFundingIsolation(tradeId, readers, policy, signal?)` MUST uses original watch ownership, its own frozen/complete funding and two user controls Reder. Caller MUST NOT to specify another fund point, raw transaction, location, context or Wallet key. Native original funding template/full signature validation maintained. This interface does not sign transactions.

## Original Input Overwrite

MUST has a modern v2 freeze input_source. MUST validates it with the only existing source checker and location resolver. Original logators/input_policy MUST corresponds to the word-for-word of the frozen payload and the fee/cap/CPFP reserve must be consistent with the original signature request. The real legacy gap, missing or deformity load must be rejected for new review and does not automatically migrate, invent origin or hide the protective signature history that remains valid.

Localators MUST accurately overwrites all inputs of the confirmed signature request of Native: the same unpoint exactly once, in a quantity 1 - 32, enter scripts that belong to the original wallet and value/vout is the norm integer. The consistency of the two supporting sources is still not sufficient to replace the coverage check for original signature input. The result is input_index as the original request order, not an index to another transaction.

## Isolation and semantics are being spent.

Every MUST input calls a reader-based verify isolatedInput, excluding from two fixed chains the positive root block, different coinbase, complete ancestral path correction fork. MUST NOT is positive as evidence that another chain could not be traced, that RPC claims to be missing, mempool observation or the old JSON summary. The original funding input can be spent at this time. MUST NOT calls for pre-financing serviceability checks, getConfird Outlook or getOutpointStatusHints and does not require it to remain UTXO.

MUT accurate check field of declaration proof, Signet identity, two tips, root height and two blocks, different root block/coinbase, original unpoint/value/script, creation of height and current validated block Hash. The ancestral end must be the original input point, with an orderly path. First time spent at least 100 blocks from root. Direct coinbase enters allowed empty ancestors, and at this point root_vout/root_txid must be the original input point. Specific activation of boundary and complete blocks/grandma password validation is still carried out by the original fixed file Native Reader, not redefinition of wallets.

policy is a min_input_depth/ intended_min_depth/ opposite_min_depth/max_tip_age_seconds string of positive instruction u64, min_input_depth except u32. Three depths MUST is not weaker than the original freezer input policy. The current chain root depth must also be at least 100 with both root and source input currently meeting the visible lower limit. MUTS does not set the default for unified BTC1/BTC confirmations.

## Currentity, Time and Source

Reader quotes and policies MUST first capture before. Two snapshots must be in the original fixed active status with a norm Tip/ 256 bitwork/ MTP/observation UTC. Observation cannot be after the current UTC or earlier than MTP, MTP cannot be future and must meet max_tip_age_seconds. Process all inputs with the same pair snapshot. The chain of the other side must fail before it reaches the required root height.

Waiting for the original source lock, Native original signature validation, chain reading and final secret source review 30 second UTC/single budget. UTC has been unable to reverse, reach start 30 seconds, cancel/close or expire MUST. MUTT reviews the two-chain tip and original vault/watch/frozen/signed secret text before checking the time with current snapshot after final source reading. Constructed return result does not delay the declaration of expires. No originals may be covered, suspension lifted, re-signed or sent.

## Output and Permissions

Format is strategy-signet-wallet-funding-isolation-review-v1, including original wallet/trade/chain/leg, funding_txid/local_wtxid citation, policy, doubletip abstract, input index/proof summary and reviewed_at_utc/ expires_at_utc. Outer layer, policy, tip, input list, type-in and proof MUST freeze. Do not include original raw transactions, context/requests, locating ancestors, seeds or secrets.

Expices are the smaller value of this statement for MTP time limits and 30 seconds budget, describing only local declaration review windows. It does not extend the stricter statute of limitations within Reader, nor does it allow for the cache of funds that can be used to operate. Any follow-up funding/strict final action must retake and bind the original evidence.

source_authenticated, history_completeness_proved, signing_authorized and six actions MUST Allfails. The current journal quarantine summary of Reader returns is not a transferable Native terminal certificate, and this interface does not prove that the current funding goes up/HTLC settlement, full historical integrity or external antirolling, does not release inventory or authorized receipts. Only the quarantines I entered. The other party shall not be required to provide the source of its wallet as a prerequisite for success of this interface.]. Cold and fully encrypted restored copy. May read call only, cannot regain Writer eligibility.

The wallet is being tested using model double-chain root/grandfather/tip, but MUTS signed with real Native/authentication of records. The model must not be classified as a public chain isolated or fully restored. Open Signet funds acceptance and inspection extension, Phase8 – 9 Open, external audit not scheduled, mainnet banned.
