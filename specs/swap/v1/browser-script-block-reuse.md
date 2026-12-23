# Browser public script-block byte reuse

This is a local reader implementation constraint for REQ-006 / REQ-009. It does not change wire events, signed settlement terms, confirmation policy or wallet authority. Mainnet MUST remain disabled. This document does not claim a complete Phase 8 or security audit pass.

## Bytes and validation

A reader MAY retain public raw block bytes after its native script scanner has successfully advanced that complete block at the exact verified-path height. A concurrent candidate scanner, when present, and the original cancellation/deadline gate MUST also pass before insertion. A failed block MUST NOT enter the retained set.

Reuse MUST be scoped to one backend instance with its fixed chain profile, and indexed by the requested block hash. Every scan MUST create a new native scanner for the current owned snapshot and requested script. Every retained block MUST again pass native advancement, including exact header-path binding, full transaction Merkle and witness commitment validation, bounded amounts, scan order and target-script processing. A retained block is not a cached observation, validity decision or permission.

Both original live tip queries, snapshot age, UTC and monotonic deadlines, cancellation and native handle cleanup MUST remain in force. A changed tip, unavailable provider, expired observation or cancelled operation MUST fail even when every block is already retained. A different fork MUST be evaluated using its actual block hashes. A valid block from an operation that later fails MAY remain as public bytes, but no partial observation or authorization may be returned.

## Limits and quota windows

The reference implementation MUST retain at most 256 blocks and at most 16 MiB of block string payload, accounted as two bytes per JavaScript UTF-16 code unit. This accounts for retained strings, not all JavaScript engine overhead. It MUST evict old entries before exceeding either limit. Native input and network response limits remain unchanged. Blocks MUST NOT be persisted by this optimization.

Operations declaring a cumulative streamed-byte quota MUST continue fetching all blocks under their original quota. They MUST NOT use retained bytes to bypass that observation's streamed-byte accounting. They MAY contribute successfully validated public bytes for later operations without such a quota. No recovery byte quota or deadline is increased.

## Security boundary

Tip, UTXO, mempool, fee, authorization, source-freshness and settlement decisions MUST NOT be cached by this mechanism. Existing source guards MUST remain around every actual network request and every protected action. No private keys, unpublished preimages, signing plans or private wallet/source proofs may enter this retained set. Already public confirmed transaction bytes do not replace the journal's monotonic knowledge of secret exposure.

This mechanism is optional for interoperable implementations. Other clients may refetch all blocks; no compatible peer or relay can infer or require a client's cache policy.
