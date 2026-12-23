# Lineage historical review v1

Status: experimental candidate. Native G/S/browser/funded acceptance is pending.
REQ-006 / REQ-009 / TASK-010 / Phase 8 A10.

`BrowserWalletRecoveryLineage.reviewLineageHistory({signal?})` MUST capture its
verifier functions, profiles, source metadata, signal and one UTC second before
awaiting. It MUST authenticate the held immutable container before and after
review, using only its existing readonly quarantine store. It MUST NOT open
active wallet or SDK stores, acquire a writer/lease, sign, use a chain backend,
restore an installation or grant any trading authority.

The `purity-wallet-recovery-lineage-history-v1` report MUST enumerate every
reachable v1/v2 lineage and v3 snapshot node once, and each provided source
workspace once. All history views MUST use the same entry UTC. Source workspaces
and current node views MUST reuse the shared complete wallet history validation;
cryptographic or historical inconsistencies MUST reject, not become empty
successful views. Unknown/orphan/missing data MUST remain explicit. A v3
`recovery_rows` entry with an explicit null reference MUST appear as
`missing` with reason `missing-current-record`. Its route MUST still be
validated. The reader MUST retain the prior node's view separately. A missing
installation record MUST have `source_graph_verified: false`.
An explicit null in a v3 `migration_rows` entry MUST be reported as
`missing` with reason `missing-current-migration`. The reader MUST validate
its route, keep the affected maker group or taker session incomplete and
withhold current migration and SDK registration-graph claims for that
lineage. Earlier authenticated nodes MAY still report their original proof.

For known G routes, exact route/AAD/document validation MUST precede any source
chain claim. The existing full owned-group graph validator MUST bind target SDK
checkpoints to the current wallet-view checkpoints. Known S routes MUST bind the
immutable taker agreement, source chain, intent and current checkpoint through
the existing taker validator. All recovered private SDK keys MUST be cleared in
finally paths. Unmigrated or incomplete groups MUST remain explicit. A graph
whose latest authenticated attempt is prepared can be validated without being
completed: `migration_graph_validated` and `migration_completed` are separate.

A current SDK row's `registration_lineage_verified` MUST only become true after
its corresponding G/S source proof and exact checkpoint comparison succeeds.
A sealed SDK history or a container signature is insufficient for that flag.
Orphan routes lacking the immutable owner remain unresolved; no missing owner,
source or target is evidence of no funds or released inventory.

Installation rows MUST first pass their original sealed v1/v2 validator. If the
referenced lineage node is provided, the recovered root MUST match the original
root, and session/recovery manifests MUST match that node's actual historical
contents. A v2 baseline MUST retain and validate its exact SDK rows. A v1
baseline MAY be reconstructed only when the provided immutable source's SDK
manifest exactly matches; otherwise `missing-v1-sdk-baseline` remains pending.
Every owned created SDK MUST be represented, and every baseline SDK/projection
claim MUST pass the shared authentication and retained-history checks. An
opaque SDK entry does not become authenticated because its hash is in a valid
manifest. Such rows MUST remain `unverified-sdk-baseline` and graph-unverified.

An installation baseline with an additional recovery registration MAY become
source-graph verified when the containing node has the corresponding completed
v2 migration and its source-chain proof passes. The migration MUST bind the
referenced installation source and the exact maker group or taker session.
For each affected journal, the installation baseline MUST retain the
authenticated migration completion checkpoint. The containing node's journal
MUST retain the installation baseline. Exactly one registration may be added
between the source and the installation baseline. The migration completion
and installation baseline MUST have the same registration history. A containing
node with later registrations MAY retain the older proof when an authenticated
prior node already verified the exact sealed installation row and the
containing node's journal retains the installation baseline. A maker
installation MUST also retain the corresponding order projection through
these source and successor views.

An additional registration without this evidence MUST remain
`unresolved-baseline-registration`. The report MUST keep installation status
and source-graph verification separate, and preserve the read-only authority
flags. Funded new-device acceptance is tracked in TASK-010 A10.

`retained_bundle_frame_rows` inventories retained storage keys. It MUST NOT be
presented as a separate semantic proof for every private frame family. Bundle
AEAD/manifest/graph validation uses the original bundle module. Complete funded
record-family and frame coverage still requires the original A10 acceptance.

The report MUST NOT expose seeds, keys, secret/preimage fields, signed contexts,
raw transactions, ledger JSON, ciphertext records or raw row values. All
`records_validated`, runtime/latestness, funds/signing/broadcast/exposure,
inventory/receipt and reactivation authority flags MUST remain false.
Authentication of a prepared install intent is not an approved or completed
installation. Historical graph verification is not current chain security.
