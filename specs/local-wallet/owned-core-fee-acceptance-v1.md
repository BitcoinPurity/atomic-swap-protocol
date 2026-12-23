# Owned wallet fees against actual Core regtest nodes

REQ-006 / REQ-009 / TASK-010. Acceptance infrastructure, not mainnet or fee UI approval.
Use fresh independent Bitcoin Core/Bitcoin Purity regtest datadirs, disabled external networking,
standard policy, actual chain profiles and the existing Bitcoin Purity reduced_data fixture.
Record exact executable hashes and isolated RPC versions; dependency source is read-only.

The original CSPRNG browser wallets, signed negotiation, encrypted journals, READY
and held watch/writer MUST remain in use. Payer Core sends ordinary confirmed
transactions to their public addresses; browser keys MUST NOT be imported into Core.
Existing funding UI may be used. Fee stage and dispatch invoke the original wallet
APIs in their current observer callback; this MUST NOT be represented as completed
fee form/dialog UI. Each STAGE, SIGN, BROADCAST and DISCLOSE grant is distinct.

Test BUY/SELL × maker/taker Initiator × first/second leg × CPFP/CANCEL. For second
leg, independently confirm first funding and deliver its original authenticated
notice before Participant funding. Retain the exact unconfirmed original parent from
Core before fee dispatch. The controller MUST NOT broadcast or sign fee transactions.
It MUST reject private/unknown request fields and conflicting repeated confirmation.

Independent Python oracle MUST bind version 2, locktime 0, opt-in RBF sequence,
empty scriptSig, native funding witness public-key ownership, SIGHASH_ALL selector,
all input outpoints, exact owned output script/amount and actual Core base fee.
CPFP MUST spend only original change vout 1 and return change minus fee; cancellation
MUST spend exactly original inputs and return their total minus fee. Core verifies
actual ECDSA and policy; structural unit fixtures MUST NOT be claimed as ECDSA tests.

Observe exact pool membership and replacement, then mine using the original observer
barrier and independently check txid/wtxid, actual vsize/base fee, confirmations and
positive return UTXO. CPFP MUST retain the original HTLC; cancellation MUST confirm
the conflicting input spend. Every report MUST retain inventory_released=false.
A low-depth conflict is not a universal proof that original funding cannot recur;
original refund/reorg observation obligations and future inventory gates remain.

Every run MUST hash all used source, dist/WASM and Core/access/relay/Chrome programs
before execution and verify them again after terminal success. Do not change technical
inputs while processes are live. Save public reports only; no cookie, seed, unlock,
backup, raw or preimage in acceptance artifacts. Preserve failed runs separately.
Full order form clicks, fee UI, confirmed inventory/recovery/receipts, TLS/browser
matrix and independent audit remain later requirements. Mainnet remains disabled.
