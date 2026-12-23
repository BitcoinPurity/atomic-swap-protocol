# Actual Core funding UI acceptance v1

This is an engineering acceptance fixture specification, not a wire protocol or
production risk policy. Bitcoin Core/Bitcoin Purity source dependencies MUST remain read-only.

Each role/market case MUST use isolated regtest datadirs, no external peers and
standardness-enabled nodes. Genesis/anchor/profile IDs MUST come from those
actual nodes before allocating wallet material and signing the test agreement.
Browser private keys MUST NOT be imported into the Core payer wallets or sent
to the control service. Only public addresses and confirmation locators MAY be
sent to that test service.

The browser MUST use the original actual UI for owned journals, paired READY,
funding sign/freeze, independent signed-raw disclosure, queue/broadcast and
funding notices. Participant MUST verify the actual confirmed first HTLC before
the second funding approval. The original two writers/watches MUST be retained.

An independent Core oracle MUST verify both mempool and confirmed exact txid and
wtxid, base fee, positive output, original funded input, empty scriptSig, native
witness public-key ownership and RBF sequence. A second implementation of the
classic HTLC script MUST match the actual P2WSH commitment to the signed secret
hash, redeem/refund keys and absolute timestamp lock; a script prefix alone is
insufficient. Pre/post source/artifact/program captures MUST remain identical.

A controlled-mining fixture MAY wait until both original observer callbacks have
finished their current read round before producing a block. It MUST NOT rewrite
responses, suppress a production pause, clear isolation, restart a watcher or
invoke financial actions outside original callback authority. A tip-race pause
MUST be retained as a failed case rather than relabelled as success. This stable
fixture MUST NOT imply ordinary network races recover automatically.

The reference risk policy uses fixed low regtest limits and confirmed-only
proofs. Passing this fixture MUST NOT imply production/mainnet chain security,
complete order UI, secret revelation, swap settlement, recovery/inventory/receipt
completion, all browser/TLS matrices or independent audit approval.

## Actual Core refund extension

The optional refund acceptance mode MUST retain the original two wallet writers
and watchers through funding and refund. Only public locktime/transaction locators
may reach the test control service. That service MUST advance isolated regtest
Core mocktime and mine blocks; it MUST NOT hold browser wallet private keys,
construct/sign its refund or broadcast on behalf of the UI.

For each own leg, Core tip MTP equal to the exact signed locktime MUST produce no
wallet refund signature or approval dialogue. After a further controlled block
sequence makes MTP strictly greater, the actual UI MUST independently approve
SIGN_HTLC_SPEND, QUEUE_REFUND, disclosure and BROADCAST_REFUND. Every confirmation
step MUST independently observe the exact refund in the real mempool before
mining it, then prove the original parent was spent and the positive destination
UTXO exists.

An independent Python transaction oracle MUST bind version 2, exact original
funding txid/vout, empty scriptSig, RBF sequence, original absolute locktime,
three-item witness with empty refund selector and exact full classic HTLC script,
fee 1000 in this fixture, and gross-minus-fee payment to the exact signed own
refund script. Core confirmation establishes script execution; a unit test of
this structural oracle does not independently validate ECDSA. A revealed
preimage/redeem branch MUST NOT be relabelled as a refund. Confirming both refunds
MUST NOT by itself grant inventory/receipt/recovery authority or claim mainnet
risk approval. The default funding-only mode MUST remain compatible.
