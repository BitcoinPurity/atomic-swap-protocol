# Owned wallet dual Core redeem acceptance v1

The isolated regtest acceptance driver MUST keep independent Bitcoin Core and Bitcoin Purity
nodes with zero peers and fresh data directories. User wallet keys MUST originate
in the browser wallet and MUST NOT be imported into Core. The driver MUST record
actual profiles, RPC versions and hashes of all exercised web source/compiled
artifacts and programs before execution and reject changed inputs afterward.
An observed checkout commit is not binary build provenance.

`--swap` MUST be an explicit mode, mutually exclusive with refund
and first-redeem modes. Funding-only remains the default; existing modes MUST
retain their original boundaries.
Swap mode MUST execute the original active wallet/watch, both READY exchanges,
both funding signatures/disclosures/broadcasts and authenticated notices. Funding
must be positively confirmed against the exact original signed HTLC and native
SegWit input ownership before settlement proceeds.

The Initiator MUST use its actual UI to independently approve signature, reveal
queue, service disclosure and broadcast. After the second-chain redeem confirms,
the Participant MUST obtain the public secret through its original SDK chain
observation and use its own UI to independently approve candidate, secret-free
signature, service disclosure and broadcast. No controller-provided preimage,
reopened funded watch, clearing of isolation or shortcut to a signer is allowed.
Mining MUST occur between original observation callbacks to avoid replacing a
chain snapshot during a proof read.

The confirmation controller MUST accept only public chain/txid requests. Redeem
confirmation MUST be ordered: second HTLC first, then first HTLC. A first-only
mode MUST reject a second redeem; a swap mode MUST reject duplicate, replayed or
wrong-chain requests. Each redeem MUST have an actual mempool entry/base fee,
positive original HTLC UTXO, unchanged txid/wtxid on mining, confirmed consumption
of the exact parent and a positive payout UTXO.

An independent post-verifier MUST reconstruct both HTLC witness scripts and
validate original outpoints, v2/locktime0, RBF sequence, empty scriptSig,
four-element witness, selector01, exact 32-byte preimage/SHA256 and the original
payout script, amount and fee. Both redeemed transactions MUST use the same
preimage and their respective original contract; one redeem is incomplete.
Core independently verifies ECDSA and script execution. Synthetic oracle vectors
MUST NOT be described as signature verification.

Reports MUST contain only public metadata, secret hash/length and commitments;
they MUST NOT contain raw transactions, the preimage or private keys.
`both_redeems_confirmed:true` means both actual chain payouts have been verified.
It MUST NOT imply Native terminal/checkpoint, inventory release, a receipt,
price publication, mainnet readiness or protection against a deep reorg.
The current attachment retains `settlement_completed:false` for that explicit
application boundary. HTTP, reduced_data fixtures and low regtest confirmation
requirements MUST NOT be extrapolated to production policy.

BUY/SELL and maker/taker Initiator mappings MUST all pass, as must independent
funding-only, first-redeem-only and double-refund compatibility runs. Each run MUST
use a fresh directory, unchanged input/program hashes and a zero-failure Chrome
result. Failures MUST remain separately recorded, never relabeled as passing.
