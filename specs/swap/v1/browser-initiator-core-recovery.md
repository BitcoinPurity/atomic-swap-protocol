# Actual browser Initiator protection after inventory

Status: experimental regtest acceptance contract; complete Phase 7 approval remains open. Supplements [the public-secret runtime](browser-initiator-runtime.md).

The separate `--post-inventory-initiator-redeem` mode MUST require plain `--browser-swap-only`, exclude the other recovery/fee modes, and run both BUY/SELL and maker/taker Initiator mappings. The existing Participant protection mode MUST retain its role and first-leg target constraints.

Each configuration MUST first execute both funding and redeem legs through real Chrome encrypted journals and the product SDK against independent Bitcoin Core/Bitcoin Purity regtest nodes. Maker inventory resolution MUST be obtained through the existing authenticated product flow before either journal is cold reopened. Test wallets/signers and supplied signed agreement/READY fixtures MUST be identified as fixtures, not complete wallet integration or live negotiation.

Only the second redeem tip block MUST be removed in this bounded test. The target node MUST restart without its saved mempool and mine an empty competing block; Core MUST positively show the original second HTLC available. This is a one-block local reorg and pool-clear test, not general deep reorg or mempool replacement evidence.

Both original encrypted journals MUST be reopened without fabricating an active control state or new inventory checkpoint. Initiator protective preparation/dispatch MUST use the second target, independent current approvals, a secret-free signer request and an encrypted exact send attempt before the first raw upload. Core MUST independently inspect the original input, payout, amount, fee, RBF sequence and redeem witness before mining the SDK-broadcast transaction. The controller MUST NOT broadcast the protective transaction on the SDK's behalf.

The original maker checkpoint and ledger MUST remain unchanged in all configurations. The Initiator's own checkpoint exists only when it is maker; a taker Initiator MUST NOT receive a fabricated checkpoint. Both original state copies, public knowledge, material histories, outbox and recovery-only isolation MUST remain preserved, including the original READY/watch/funding/exposure flags. Both watchers MUST advance to the final Core tips and retain the second-chain reorg history.

The independent result validator MUST reject mismatched role/native format, target profile, authority flags, original outpoint/payout, missing accurate history, altered checkpoint/ledger, missing public knowledge, missing stage/broadcast approval, incorrect upload order or stopped watches. Native and Core cryptographic checks are separate evidence; a structural report validator MUST NOT be described as proving consensus correctness.

Every run MUST capture technical input, artifact and executable digests before execution and verify them afterward. Public evidence MUST include only reviewed summaries, log outcomes and original private report hashes. Raw fixture keys, journal material, witnesses containing secrets, browser profiles and decoded attachments MUST NOT be archived. One confirmation is an explicit isolated regtest test policy, not production finality.

Passing this mode MUST NOT authorize mainnet, complete Native recovery projection/antirollback, deeper or other terminal reorgs, full receipt/negotiation/READY exit, normal TLS or the comprehensive Phase 7 gate.
