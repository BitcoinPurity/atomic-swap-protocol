# Threat model

Assets: funds, private keys/secrets, inventory reservation, restoration log, identity and transaction metadata. Opposite control maker/taker, relay, chain service, partial network, low-calculable chain miners. No one-node strategy is assumed to represent consensus.

| Threats | Substrate and Mitigation | Residual risk |
| --- | --- | --- |
| Free option / griefing | Application: Short window, simultaneous/value cap. Swap: cut-off/recovery | HTLC Unable to be completely eliminated |
| spam / Sybil / maker DoS | client: per-connection frame, size and event bounds, end-to-end signature checks, dropping invalid Nostr events; order: signing budget; relay: its own rate limits | Public keys and Nostr keys are free; a public relay sets no Purity mailbox quota, so flooding a mailbox or a relay is not prevented. |
| stale / replay / double TAKE | Order: review, tombstone, random nonce/context, atomic reservation | Maker Signs Conflict Declaration, View Non-Global |
| ACCEPT Replay | Common: trade_id, role, terms, persistent slurry, etc. | Lost journal increases risk |
| secret leak / mempool exposure | Runtime: signer no secrets, first-down exposure, encrypted backup | Page/process broken and leakable |
| deep reorg | swap/policy: Double chain work/value/time door prohibition | No absolute |
| RBF/pinning | backend/swap: Capability, early recognition, fee, genre spectrometry | No bad opponent, signal. Miners are not controlled. |
| funding limbo | wallet/swap: change-output CPFP before the funding cutoff; a conflicting cancel only while the original funding is absent from the Electrum mempool | A low-fee funding transaction still in the mempool at the cutoff can be neither bumped nor cancelled through the Electrum path and may confirm late, locking the capital until the refund lock time. A late second leg stays redeemable by the Initiator, and the Participant can still claim the first leg once the secret appears. |
| fee spike / refund failure | wallet/swap: Reserves, reconstruction, RBF/CPFP | Limited budget, mature branch competition |
| Late disclosure and the issuance of refunds. | swap/policy: Discovery occurs before the sub-chain lock, and long-standing records have been kept secret and new refunds have been blocked and continue to observe old candidates | Refunds previously issued cannot be withdrawn. The enemy can broadcast secret deals late, and single-point sequencing does not prove the end result of the network. |
| chain stall / clock manipulation | rsk: Separation UTC/MTP/elapsed, advance/delayed budget | MTP Unconsensus upper bounds behind |
| malicious relay / censorship | Apply: Multiplay/direct transfer, end-to-end signature | The Division still affects timely action |
| eclipse / provider deception | Regtest backend: local nodes, certificates, source difference | Multisources don't automatically equal consensus |
| Signet chain index deception | None. Signet chain facts come from one pinned Electrum service per chain and are trusted under REQ-013 for demonstrations only. No header linkage, proof of work, Signet signature or Merkle branch is verified. Summaries carry `source_authenticated: false`. See [chain-profile evidence](../specs/chain-profiles/README.md#public-signet-chain-evidence-trusted-electrum-index) | The service operator, a compromised service or a network attacker with a certificate for its name can forge or hide any confirmation. Chainwork and depth thresholds on the Signet path give no protection. Both operators see every queried script hash and txid with the client IP. Mainnet does not use this path |
| Mainnet chain index deception | Browser: headers are checked for linkage, proof of work, difficulty and median time from a fixed checkpoint, and each confirmed transaction needs a Merkle branch. See [mainnet chain evidence](../specs/local-wallet/mainnet-chain-evidence-v1.md) | One service per chain can withhold blocks, transactions and spends, and sees every queried script and txid with the client IP. All users who keep the default Bitcoin Purity service are visible to the same operator. A miner with a large share of the Bitcoin Purity hash rate can build a short false branch and serve it through a colluding service. A branch from an old Bitcoin Purity block costs little more than one block and is caught only when the user sets the minimum added chain work in the local risk policy to several blocks. Many small payments to a contract script can still exceed the history limits |
| malformed scripts / wrong locktime | signer/swap: Complete template, integer, output check | Node validation is still required |
| transaction malleability | Funding: whole-grown P2WPKH, frozen | The signatory can still spend in conflict. |
| cross-chain replay | Signer: is spending on separators/conflicts. On mainnet each funding input needs a proven post-activation coinbase ancestor | I'm affected by the root reorganization. |
| overflow / ambiguous serialization | Common: u64/checked u128, JCS, repeat key rejection | It's a negative test across the language. |
| signature malleability | Password library strict verification, SIGHASH_ALL, low-S | No self-study of passwords |
| backup rollback / multiwriter | Runtime: closing, new epoch, reconciliation | Old backup may be missing transactions or secrets |
| Earmarked copy history approval to fake the resumption import | Runtime: Common recovery exception only accepts private submission rights after authentication declassified. Normal First Retaliation Mark Rejected. Import still isolated and re-check history | Non-retroactive authentication of old database sources. Controls local code/key attacker beyond API border |
| static frontend supply chain | Release: fixed, self-hosted, recapable. Separate signature and archive summary with an independent public key check. | Unlocked malicious JS access to funds |

Open receipt cannot prove economic independence, can't eliminate brushing. The evidence on the chain is not an official price, oracle.

## Signet Manual Risk Re-deployed Boundaries (2026-11-08)

Manual consent only allows for a fixed refund to be replaced by this protective action. Old confirmation/reorganization/mempool is not consistent and currently certified funding/expenditure, MTP chain anchors, candidate absences and fee door barriers cannot be replaced by human consent. Each pre-test and broadcast has new risks and operational approvals, this random attept ID is included in the risk body and summary, and sending atoms before they are permanently razed. Copying a decision to another attempt, changing policy/candidacy or mode must be rejected. The confirmed blocks are known to be still in the current chain, general refunds suspended, open and secret exchange and deep reorganizations destroying the anchor from which they are not being processed. The old API is not relaxed, the whole house is rolling back and there's no unconditional finality.
