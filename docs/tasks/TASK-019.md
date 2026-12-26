# TASK-019 Browser swaps on mainnet

Requirement [REQ-015](../../input/requirements.md). Affected contracts: [REQ-003, REQ-007, REQ-008, REQ-009, REQ-013](../../input/requirements.md).

## Scope

Add Bitcoin Core mainnet and Bitcoin Purity mainnet to the browser wallet. The native runtime stays on regtest. The [chain evidence specification](../../specs/local-wallet/mainnet-chain-evidence-v1.md) defines header authentication, inclusion proofs and network separation.

The project owner removed the external audit and the second chain source from the enablement conditions on 2026-12-23. One Electrum service per chain is used. The local gateway defaults to the official Bitcoin Purity service that [bitcoinpurity.org](https://bitcoinpurity.org/users/) publishes. The operator supplies the Bitcoin Core service, because mempool.space offers mainnet Electrum only to approved sponsors.

## Stages

| Stage | Content | State |
| --- | --- | --- |
| 0 | Requirements, product, architecture, contract and specification documents | Done |
| 1 | Rust header, difficulty and Merkle verification | Done |
| 2 | WASM bindings, chain profiles, key derivation and proof-carrying rows | Done |
| 3 | Local gateway endpoints, header pages and Merkle branches | Done |
| 4 | Browser chain reader | Done |
| 5 | Wallet, trading flow, keyed slot names and interface | Done |
| 6 | Enablement and documentation closure | Done |

Mainnet is enabled in the [specification status](../../specs/status.json). The manual acceptance below is still open.

## Validation

- Verify both checkpoint paths against the 117 recorded mainnet headers per chain, including the Bitcoin Core retarget at height 961632 and 101 ASERT blocks.
- Reject broken linkage, changed targets, insufficient work, early and future timestamps, wrong activation blocks, wrong Merkle branches, wrong positions, 64-byte transactions and false inner Merkle nodes. Accept honest nodes that look like a transaction when the coinbase proves the tree depth.
- Refuse second funding, the first redemption and a settlement review when one mainnet-sized block does not reach a local minimum of several blocks.
- Follow the service between competing blocks of equal work, and report a chain with less work as a moved tip.
- Read, retain and reopen a contract script history with hundreds of small payments from strangers. Evaluate the first redemption when these reads take longer than the signed clock uncertainty.
- Refuse Signet orders, records and backups on mainnet, and the reverse.
- Run the existing Signet and regtest suites without behavior changes.

Read-only results from 2026-12-23, using public explorer data:

- The verifier accepted all 17,132 Bitcoin Purity mainnet headers from height 961637 to 978768.
- The Bitcoin Core rule reproduced the recorded target at all nine retargets from height 963648 to 979776.
- The browser reader synchronized those Bitcoin Purity headers through a modeled gateway, found a coinbase at height 961638, and reopened its evidence after a reload.

Network separation sample from 2026-12-23: 604 tests of the Signet browser suite ran in a throwaway build that carries the mainnet network and skips header proof of work. It covered orders, funding, redemption, refunds, receipts and recovery. 584 tests passed. Three timed out under load, and refund replacement passed when repeated with a longer limit. The other 17 depend on fixed Signet vectors, endpoints, message texts or the demo. This build and its tests are not in the repository.

Automated tests cannot build mainnet headers with valid proof of work above the recorded ones. No automated test therefore completes a mainnet swap in the browser. The recorded headers cover the chain reader, the wallet and the network separation.

## Manual acceptance

The project owner runs these steps with real services and coins and records the results here. None has been run yet.

1. Start the web server with a Bitcoin Core mainnet service as shown in the [README](../../README.md#use-the-mainnet-wallet). Open the mainnet wallet and verify both chain tips. Compare the heights and hashes with a public explorer.
2. Create one wallet in each of two browser profiles. Export the encrypted backup, and restore one of them in a third profile.
3. Send a small amount of each coin that descends from a post-activation coinbase. Check that both wallets find it on the right chain.
4. Complete one swap at a low value, with confirmation counts and deadlines that you choose for real funds.
5. Start a second swap, fund only the first leg, wait for the refund time, and refund it.
6. During a swap, export the recovery file and open it in an empty profile. Check that it shows the same trade.

## Known limits

- A wallet can fund only with coins that descend from a post-activation coinbase, or that were combined with such a coin.
- A service can withhold blocks and transactions.
- A service can branch from an old Bitcoin Purity block with a first block dated now. The difficulty of the blocks after it then falls quickly, so such a branch costs little more than one block. The minimum added chain work in the local risk policy is the defense, and only when it requires several blocks. The user sets it for second funding, the first redemption and settlement reviews. One block adds about its difficulty times 4,294,967,296. Take the difficulty from an independent explorer. The chain work in the signed terms gives no protection on mainnet, because its largest value is 18,446,744,073,709,551,615 and every block exceeds it.
- Anyone can pay small amounts to a contract script. The wallet reads them all, and one read can hold about 5,000 ordinary payments on mainnet, because the rows with their proofs are limited to 8,000,000 bytes. Some Electrum services stop at fewer rows. One read is limited to 18 seconds, and the first redemption repeats its reads within 30 seconds, so a slow service lowers this number. Each payment also enlarges the retained evidence, and the recovery file is limited to 32 MiB.
- The mainnet page accepts a chain tip with a median time age of up to 21,600 seconds. In the 14 days before height 978768, the Bitcoin Purity tip was older than the Signet limit of 7,200 seconds for 15.2% of the time and never older than 21,600 seconds. A higher limit gives a service more time to hide new blocks. The user can change it.
- Bitcoin Purity mainnet has far less proof of work than Bitcoin Core, so a given confirmation count protects less.
- No independent external audit has taken place.
