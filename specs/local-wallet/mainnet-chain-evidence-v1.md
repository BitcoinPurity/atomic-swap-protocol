# Mainnet chain evidence v1

REQ-007 / REQ-013 / REQ-015 / TASK-019. This document defines how the browser wallet authenticates Bitcoin Core mainnet and Bitcoin Purity mainnet chain facts, and how it keeps mainnet state apart from the test networks. It does not change the wire format, the order protocol, HTLC scripts or any Signet rule.

## Network parameters

| Parameter | Bitcoin Core | Bitcoin Purity |
| --- | --- | --- |
| Genesis hash | `000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f` | same |
| Last shared height | 961631 | 961631 |
| Activation height | 961637 | 961637 |
| Block hash at the activation height | `00000000000000000002188327f2e64d8fceede5b727e8bb6e7bd21617ca12bb` | `0000000000000000003ea74f4dafdda7ed4e02c4c1ccb9768e0ca4f9e1a35159` |
| Proof-of-work limit | `2^224 - 1` | `2^224 - 1` |
| Difficulty rule from the activation height | 2016-block retarget | aserti3, half-life 86400 seconds |
| Bech32 prefix | `bc` | `bc` |

The two chains separate at height 961632, five blocks before Bitcoin Purity activation. Height 961632 is the first block of the Bitcoin Purity branch and the ASERT anchor. A header checkpoint therefore belongs to one chain and MUST NOT be shared. [The checkpoint file](../chain-profiles/mainnet-header-checkpoint.json) holds the eleven headers 961626–961636 for each chain.

The Bitcoin Purity values come from `src/consensus/params.h`, `src/kernel/chainparams.cpp` and `src/pow.cpp` of [Bitcoin Purity v1.1.0](https://github.com/saltduck/bitcoinpurity/tree/v1.1.0).

## Header authentication

A mainnet path starts at the activation height and extends the checkpoint. The verifier MUST process headers in height order and MUST reject the whole input when any header fails a check:

1. The header at the activation height hashes to the pinned value for its chain.
2. `prev_blockhash` equals the hash of the preceding header.
3. The timestamp is greater than the median of the eleven preceding timestamps.
4. The compact target equals the required target defined below.
5. The block hash does not exceed that target.

The verifier takes the caller's clock with each page of headers. It MUST reject the page, and keep its known chain unchanged, when any timestamp is more than 7200 seconds ahead of that clock.

For Bitcoin Core the required target changes only when the height is a multiple of 2016. The new target is the previous target multiplied by the timespan between the first and last header of the period, clamped to a quarter and four times 1209600 seconds, divided by 1209600, and capped at the limit. The checkpoint contains height 961632, the first header of the current period.

For Bitcoin Purity the required target is `aserti3` relative to the anchor at height 961632, with the anchor's target as reference and the timestamp of height 961631 as anchor time. The exponent is `((T - T_anchor) - 600 * (H - 961632 + 1)) * 65536 / 86400`, where `T` and `H` are the timestamp and height of the preceding block, and the division truncates toward zero. The activation block is pinned by hash, so its target needs no separate rule.

A path MAY be extended with later headers. Extension applies the same checks from the current tip. A reorganization is represented by a new path. Chain work is the sum of the work of the authenticated headers. The verifier keeps one authenticated header chain for each of the two chains and never replaces it with one that has less work. Competing blocks at one height have equal work, so the chain that the service currently reports is used. A service whose chain has less work is treated as a moved tip, and the read is repeated later. A window of retained headers is valid only when it connects to that chain, so an evidence record can be reopened after a page load only when the headers have been read again. The wallet reads them before it opens such a record. A window holds at most 144 headers and starts at the activation height or a multiple of 64 blocks above it, so that windows at later tips share stored chunks. The trusted-window import used by the Signet demo MUST be refused for mainnet.

## Inclusion proofs

Every transaction that the wallet treats as confirmed MUST carry its zero-based block position and its Merkle branch. This covers coinbase roots, ancestry, funding, spends and script history. The verifier MUST:

- recompute the txid from the raw transaction;
- refuse a transaction whose serialization without witness data is exactly 64 bytes;
- refuse a branch longer than 32 hashes, or a position that does not fit the branch length;
- require a coinbase proof, as described below, when a node pair on the branch has the form of a 64-byte transaction;
- compare the computed root with the Merkle root of the authenticated header at that height.

A mined 64-byte transaction could pass for an inner node above a transaction that is in no block. The only such transaction that can be mined has one input, one output and four script bytes. A pair of nodes has this form when byte 4 is 1, byte 41 is a script length `s` of at most 4, byte `46 + s` is 1 and byte `55 + s` is `4 - s`. Senders can choose transaction IDs that give an honest pair this form, so the form alone MUST NOT refuse a row. The row then also carries `coinbase`, with the raw first transaction of the block as `tx_hex` and its `branch`. The verifier MUST check that this transaction is a coinbase, that its branch at position 0 leads to the same root, and that both branches have the same length. The length is the depth of the tree, and a false inner node makes the branch longer than that. The coinbase at position 0 itself needs no such proof, because half of a 64-byte transaction cannot match its fixed first bytes.

A row without a branch MUST be refused on mainnet. A branch MUST be refused on Signet, whose rows are trusted service reports.

## What the service can still do

One Electrum service per chain reports all facts. The local gateway has a default service for Bitcoin Purity only. That service gets no extra trust, and every check in this document applies to it. A service cannot invent a confirmation without mining on the pinned chain. It can withhold a transaction, a spend, or newer blocks. The wallet therefore keeps the tip freshness limits (the interface starts at a median time age of 21600 seconds on mainnet), treats a missing row as unknown rather than absent, and never releases a reservation on absence alone. The service also learns every queried script and txid with the client's address. Summaries keep `source_authenticated: false`, because authentication covers headers and inclusion and not completeness.

A branch from an old Bitcoin Purity block with a first block dated now costs little more than one block, because the difficulty of the later blocks falls quickly. Confirmation counts do not reveal it. The local minimum of added chain work does when it exceeds the work of one block. The wallet MUST accept a local minimum of up to 2^128 - 1 for second funding, the first redemption and settlement reviews, and MUST compare it with the full work of the authenticated headers. It MUST NOT cap or truncate either value. The `min_chainwork_delta` in the signed terms stays a u64 string, which every mainnet block exceeds.

## Network separation

- One verifier instance serves one network. The first use fixes the network, and a later change MUST be refused.
- Mainnet seeds derive under `m/707552'/0'`. Test networks keep `m/707552'/1'`.
- Mainnet addresses use the `bc` prefix. Both chains use the same prefix, so the interface MUST name the chain next to every address.
- The chain profiles, asset profiles and network context differ, so a signed order, take or accept from one network fails validation on another.
- Every stored record and every reviewed summary carries `network`. The wallet MUST refuse a record, backup or recovery bundle whose network differs from the selected one.
- Mainnet uses the browser database `purity-mainnet-wallet-v1` and the `/electrum/mainnet/` routes. Its record names MUST NOT be readable without the unlock key. Test networks keep readable names.

A mainnet record name `type/wallet/key…` is stored as `wallet/s0/s1…`, where `s0` covers the type and each later `s` covers one key segment. The name key is HKDF-SHA256 of the unlock key with the wallet ID as salt and `Purity/SignetWallet/v1/slot-names-v1` as info. Each segment is padded with zero bytes to 64 bytes. Its tag is the first 16 bytes of HMAC-SHA256 over `tag`, the readable segments before it joined with `/` and starting with the wallet ID, a zero byte, and the padded segment. The padded segment is then XORed with the two HMAC-SHA256 blocks over `mask`, the tag, and a counter byte 0 or 1. The stored segment is the hex form of tag and result. The encoding is deterministic, so rows that share a prefix can be queried together, and a changed or moved segment fails to open. Encrypted record values and backups keep the readable name, so a restored wallet stores the same records under different names.

## Shared wallet specifications

The browser wallet documents in this directory and in [swap v1](../swap/v1/README.md) whose names start with `signet-` or `native-signet-` also define the mainnet wallet. On mainnet, read them with these substitutions:

- The network name is `mainnet`, the activation height is 961637, and the activation blocks are those listed above.
- Chain facts come from authenticated headers and proven rows. Rules that rest on the trusted Signet service or on demo caches do not apply.
- Interfaces keep their `signet` names, and record formats keep their `purity-signet-` prefix. The `network` field tells the networks apart.

## Input isolation

The rule in [native input isolation](native-signet-funding-isolation-v1.md) applies unchanged. Bitcoin Core and Bitcoin Purity mainnet share their history up to height 961631 and have no transaction-level replay protection. Each funding input MUST descend from a coinbase above the activation height on its own chain, with an inclusion proof for that coinbase, for the coinbase at the same height on the other chain, and for each ancestor.
