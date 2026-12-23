# Chain profile evidence

Bitcoin Purity inspected commit: `501cff308d6fc2db7b0b70cd9484401837117874`. The original assessment was source-only. Subsequent isolated regtest execution and binary provenance are recorded separately in implementations.lock.json; no dependency source was modified.

| Fact | Source / function |
| --- | --- |
| SHA256 / CLTV / P2WSH | src/script/interpreter.cpp EvalScript / CheckLockTime / VerifyWitnessProgram |
| reduced limits | src/script/script.h, src/consensus/consensus.h, src/policy/policy.* |
| activation 961637 | src/consensus/params.h MAINNET_PURITY_ACTIVATION_HEIGHT |
| anchor 0000000000000000003ea74f4dafdda7ed4e02c4c1ccb9768e0ca4f9e1a35159 | src/kernel/chainparams.cpp hashPurityActivationBlock |
| 600s spacing / 86400s ASERT half-life | src/kernel/chainparams.cpp, src/pow.cpp GetNextASERTWorkRequired |
| coinbase maturity 100 | src/consensus/tx_verify.cpp, consensus.h |
| default full RBF, configurable Always/OptIn/Never | src/kernel/mempool_options.h:34, src/node/mempool_args.cpp:228 |
| replacement policy / fullrbf RPC | src/validation.cpp:896, src/rpc/mempool.cpp |
| strict locktime < tip MTP | src/consensus/tx_verify.cpp:21, src/validation.cpp |
| future time 7200 seconds relative to node clock | src/chain.h:29, src/validation.cpp:4714 |
| wallet funding / PSBT | src/wallet/rpc/spend.cpp walletcreatefundedpsbt / walletprocesspsbt |
| getchaintips no parked status | src/rpc/blockchain.cpp getchaintips |
| BIP34 height-only coinbase commitment | src/validation.cpp contextual block checks; transaction.cpp txid has no parent header |

Genesis/address conventions and history are shared; require fork identity. ASERT uses prior block time, not guaranteed wall-clock decay during a stall. Source feasibility is not standardness or mempool acceptance evidence.

## Mainnet branch point

Bitcoin Core and Bitcoin Purity mainnet share blocks up to height 961631. Their blocks at height 961632 differ: Bitcoin Core has `00000000000000000000d1e0…`, Bitcoin Purity has `0000000000000000000169eb…`. The Bitcoin Purity source names 961632 as `MAINNET_ASERT_ANCHOR_HEIGHT` and 961637 as `MAINNET_PURITY_ACTIVATION_HEIGHT`. Heights 961632–961636 are Bitcoin Purity-branch blocks under Bitcoin Core's difficulty. The recorded [Bitcoin Purity](purity-mainnet-activation-headers.json) and [Bitcoin Core](bitcoin-mainnet-boundary-headers.json) headers cover this range. A mainnet header checkpoint is therefore specific to one chain. See [mainnet chain evidence](../local-wallet/mainnet-chain-evidence-v1.md).

## Reproducible baseline

implementations.lock.json separates binary/source provenance from immutable wire profile digest. bitcoin-31.1-SHA256SUMS.txt was fetched from official distribution; manifest hash, the tested arm64 archive checksum and verified builder signatures are recorded. Isolated regtest primitive execution is now recorded; this is not full application or mainnet acceptance. Never download/execute a binary solely because this document contains a version.

Controlled Bitcoin Purity regtest fixture MUST use `-vbparams=reduced_data:-1:999999999999:0 -acceptnonstdtxn=0`, plus separate datadirs/ports and mocktime per node. Source fixture in test/functional/feature_rdts.py uses acceptnonstdtxn=1 for its own purpose; do not inherit it. Shared-history isolation fixtures need explicit fork construction and anchors; ordinary regtest alone does not prove mainnet identity.

bitcoin-vector.json / purity-vector.json are synthetic **runtime_enabled=false** profiles for bytes only, not usable chain configs. Regtest runtime shape is specified below; full chain capability and funding-action validation remain Phase 3 work. The [mainnet profiles](#signet-market-context) are separate files.

[Regtest runtime chain profile v1](regtest-runtime.md) now fixes the local configuration shape, canonical ID and anchor binding used by the experimental Core backend. Its anchor comes from an independently approved local fixture; parsing a profile cannot promote an untrusted node response to an authority. The native runtime accepts regtest profiles only.

The mainnet activation and difficulty-boundary files preserve historical header bytes and coinbase Merkle branches collected on 2026-09-23. The Bitcoin Purity activation header is at height 961637. The corresponding Bitcoin Core fixtures include the same-height coinbase and the earlier retarget-window start at height 959616. These files are retained as reference data. The [mainnet verifier](../local-wallet/mainnet-chain-evidence-v1.md) uses them as test data.

The 2026-10-25 local_rebuilds entry records a clean build of the same locked Bitcoin Purity source and its isolated backend/HTLC gates. The original tested_local_binary_sha256 remains a historical record. These operational binary hashes do not change any immutable wire chain profile or approve mainnet use.


## Public Signet chain evidence (trusted Electrum index)

Since commit `5149aa4a` (2026-11-27) Signet chain facts come from one pinned Electrum service per chain. Under REQ-013 this service is trusted for acceptance demonstrations only. The verifiers this section used to specify were removed in that commit: `verify_public_signet_coinbase`, `BrowserSignetHeaderPath.extend`, Rust and WASM `verify_full_block`, and `start_script_scan`. Nothing replaces them yet.

What the current code checks:

- `SignetHeaderPath::from_electrum_headers` requires the first imported header to hash to the pinned block at height 327022 for its chain and each header target to be non-zero. It does not check parent linkage, proof of work, the retarget rule, the BIP325 block signature or timestamp rules.
- `SignetHeaderPath::from_electrum_window` accepts the median-time window and a claimed height. Its chain work is a floor derived from the claimed height alone.
- Transaction inclusion is a row of txid, height, block hash and raw transaction reported by the same service. The block hash is compared with what that service reported for the height. No Merkle branch is verified. WASM recomputes the txid and wtxid from the raw transaction.
- The browser gateway connects to the pinned host over TLS with hostname verification and checks that the tip is unchanged around every multi-call read.

What this means for callers:

- Values named `verified_block_hash`, `VerifiedInclusion`, `tip_chainwork`, `chainwork`, segment work, depth and confirmations, and the page control labelled "Verify both Signet chain tips", report what the trusted service returned. They are not authenticated.
- Every chainwork, depth and confirmation threshold on the Signet path is non-protective against the service operator, anyone who compromises the service, or a network attacker holding a certificate for its name. Such a party can confirm a transaction that does not exist and can hide one that does.
- Review summaries carry `source_authenticated: false`. Callers MUST NOT present Signet chain facts as proof to the user and MUST NOT relax this flag.
- Both service operators learn every queried script hash and txid together with the client's IP address.

Mainnet does not use any part of this trusted path. It authenticates headers and inclusion under [mainnet chain evidence](../local-wallet/mainnet-chain-evidence-v1.md). The Signet results stay unauthenticated. Presenting them as authenticated would additionally require the BIP325 challenge and the Signet difficulty rules.

The recorded vectors remain in the repository and are used by tests as recorded chain data: [activation vectors](signet-activation-coinbases.json) hold the two real blocks at height 327022, [the checkpoint fixture](signet-header-checkpoint.json) holds the eleven linked headers used for MTP and the Bitcoin Core period-start header at height 326592, and [successor vectors](signet-header-successors.json) hold two real successors per network and the Bitcoin Core retarget boundary at 328608. The raw [Bitcoin Purity activation block](../../tests/fixtures/purity-signet-327022.bin), [Bitcoin Purity successor block](../../tests/fixtures/purity-signet-327023.bin) and [Bitcoin Core block at the same height](../../tests/fixtures/bitcoin-signet-327022.bin) are kept for the authenticated path. [BIP325](https://github.com/bitcoin/bips/blob/master/bip-0325.mediawiki) [Bitcoin Core v31.1 difficulty rules](https://github.com/bitcoin/bitcoin/blob/v31.1/src/pow.cpp) [Bitcoin Purity v1.1.0 difficulty rules](https://github.com/saltduck/bitcoinpurity/blob/v1.1.0/src/pow.cpp)

### Signet wallet receive identity

For a 32-byte seed, the Signet v1 receive paths are `m/707552'/1'/2'/2'` for Bitcoin Core Signet and `m/707552'/1'/2'/3'` for Bitcoin Purity Signet. Both use native P2WPKH and the `tb` Bech32 HRP. The stable identity includes the chain and its pinned block hash at height 327022. An address prefix by itself cannot select between these two networks. Existing regtest receive paths use branch `0'`; regtest session paths use branch `1'`. [Bitcoin Purity v1.1.0 Signet chain parameters](https://github.com/saltduck/bitcoinpurity/blob/v1.1.0/src/kernel/chainparams.cpp)

The reference browser's Signet swap session uses branch `m/707552'/1'/3'` and a fresh, nonzero, uniformly random 32-byte session nonce. The path appends the nonce as ten consecutive three-byte big-endian hardened indices followed by one two-byte hardened index. Then append a hardened slot. Slot 1 is the x-only event identity, slots 4 and 5 are compressed Bitcoin Core redeem and refund keys, and slots 6 and 7 are compressed Bitcoin Purity redeem and refund keys. The Initiator preimage is SHA256 of the 32-byte scalar at slot 8. The hashlock commits SHA256 of that preimage. Derivation APIs MUST expose public keys and the hashlock commitment only. Wallet identity and recovery MUST preserve the nonce with the signed settlement. The reference wallet uses its receive script as its own payout and refund destination on each respective chain.

Slot 9 supplies the 32-byte input to X25519 for the session mailbox. Slot 10 supplies the public 32-byte mailbox salt. Derive the remaining contact fields according to [wire v1](../common/wire.md). The mailbox scalar remains local. Signed ORDER or TAKE contacts for the reference Signet wallet MUST bind these recovered fields. Transport hints remain independent of the derivation.

### Signet market context

The [Bitcoin Core Signet profile](bitcoin-signet-v1.json) and [Bitcoin Purity Signet profile](purity-signet-v1.json) supply the fixed profile bodies for public Signet. Their IDs, the corresponding asset IDs and the BTC1/BTC network context use the existing tagged JCS hashes. The base asset is BTC1 and the quote asset is BTC. The asset bodies use version `1` and 8 decimals. The local template limits are 2,100,000,000,000,000 atomic units and a 546-unit dust floor per asset. `public_signet_market_profile()` returns the profiles, assets, context, network context hash and asset limits. The profile pins a network for verification and template construction. Historical verification may call `public_signet_market_profile_for_context(network_context)` to resolve the exact current or legacy Signet context. The returned asset IDs and market must agree with the signed context. Funding actions require separate authorization.

The [Bitcoin Core mainnet profile](bitcoin-mainnet-v1.json) and [Bitcoin Purity mainnet profile](purity-mainnet-v1.json) have the same form, assets and limits, with the mainnet network and the activation blocks at height 961637. Their profile IDs, asset IDs and context hash therefore differ from the Signet ones. A verifier instance returns only the profiles of its selected network.
