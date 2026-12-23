# Wallet-routed SDK order projection v1

`BrowserMakerOrderJournal.openWalletProjection(wallet,parent,ledger,key,verifier,
{clock,check})` is a local SDK storage adapter for the owned wallet inventory
commit path. It MUST NOT make this projection the authoritative wallet ledger.
The wallet caller MUST authenticate its original parent/order and current ledger,
fence conflicting decisions before paired settlement, and close the projection
when the wallet's operation scope ends. That wallet fence/writeback/recovery
integration remains a separate required deliverable.

Wallet and parent MUST be canonical 32-byte lowercase hex IDs. The key MUST be a
non-extractable AES-GCM 256-bit CryptoKey with exactly encrypt/decrypt usages.
The captured `check` MUST be synchronous and return undefined; asynchronous checks
MUST fail rather than become an unawaited guard. It MUST enforce the caller's
current wallet/operation lifetime. Clock and check function references MUST be captured before the first await.
Every active operation MUST invoke this guard.

The order ID MUST come from the Native-validated supplied ledger. Storage uses
`wallet-order:<wallet>/<parent>/<order>` in the SDK shared `journals` store. The
AAD is exactly JSON.stringify of
`["Purity/BrowserWalletOrderProjection/v1",wallet,parent,order,revision]`.
Its exclusive lock is `<shared database>:<storage key>`; legacy/global order
namespaces and their migration fences MUST remain unchanged. A record copied
between wallet/parent routes MUST NOT decrypt under the new AAD.

A new projection starts at physical revision 1, which satisfies the Native
nonzero inventory binding requirement. This revision is independent of the
wallet ledger's append generation. An existing identical ledger MUST preserve
its ciphertext and physical revision. A valid supplied extension MAY append
only after Native validation and exact retained-prefix checks. Existing entry
history and transport records MUST remain; truncation, rewriting or replacing a
committed resolution MUST fail. Extensions increment the physical revision once.
All writes MUST use strict durability and compare exact predecessors.

The returned handle is limited to reads and inventory resolution. Generic
accept/control, private sending and swap creation MUST be disabled on a wallet
projection. Existing ordinary/legacy order APIs MUST retain their behavior.
Other inventory entry points MUST NOT silently accept this projection.

`resolveActiveWalletInventory(writer,options)` MUST accept only this projection
and a genuine currently held SDK writer; copying a writer's public fields MUST
NOT confer ownership. It MUST NOT acquire a second swap writer while the wallet's
original watch holds one. Limit initial support to the existing settlement
approval path for Settled/RefundConfirmed; UnreleasedAborted/CancelConfirmed
remain explicitly unsupported here pending their wallet integration.

The existing SDK approval sequence MUST perform fresh complete source/history
and Native dual-chain risk review, bind the exact projection/swap physical
revisions and writer epoch, verify three ownership signatures, and obtain an
independent inventory approval. It MUST NOT reuse the previous wallet signature's
body or substitute a local append count for the projection's revision.

The existing strict single-store paired transaction MUST compare both encrypted
predecessors and write the next projection plus swap checkpoint together. Failure
on either write MUST preserve both records. Success MUST preserve all funding/
message history and force the original checkpoint's recovery-only quarantine.
A repeated matching checkpoint MAY return duplicate with false release authority;
it MUST NOT request new signatures or approval. A revoked scope after durability
may refuse the current result while retaining both committed records.

SDK result authority pertains only to the paired SDK records. It MUST NOT be
reported as actual wallet inventory release until its encrypted intent/fence,
wallet ledger writeback and interrupted/reopened recovery protocol are complete.
No two-database atomicity, funds signing/broadcast, receipt authority or mainnet
permission is granted by this adapter. Synthetic fixture signatures/proofs are
SDK compatibility evidence and MUST NOT be called owned-wallet/Core settlement.
