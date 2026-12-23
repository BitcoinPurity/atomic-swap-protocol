# Native preserved recovery metadata (experimental regtest v1)

REQ-006 / TASK-009. This component verifies managed-refund projection, maker
inventory checkpoint and original negotiated binding. It does not prove current
chain facts, genuine storage ownership or external antirollback.

## API and result

`validate_browser_preserved_metadata(snapshot_json,journal_revision,writer_epoch)`
MUST use the strict archive parser (8 MiB, duplicate/depth restrictions) and exact
six-field browser snapshot. Private material/runtime MUST be objects and outbox
an array <=1024. Revision MUST be canonical decimal 0..1048575 and epoch canonical
positive decimal <=1048575. Exact root state fields MUST retain boolean flags.
Signed context, original actor, trade/agreement and derived local role MUST be
reconstructed. Known metadata belongs in private material; runtime copies MUST
fail. Absent metadata MAY produce zero counts; absence is not a chain claim.

Result format MUST be purity-browser-native-preserved-metadata-v1 with identity,
current counters, decimal managed_refund_count/inventory_checkpoint_count/
negotiation_binding_count, metadata_digest and six false permissions:
funds_authorized, broadcast_authorized, secret_exposure_authorized,
recovery_reactivated, inventory_release_authorized, receipt_authorized. Digest
MUST be tagged_hash("Purity/BrowserPreservedMetadata/v1", JCS({snapshot,
journal_revision,writer_epoch})). No keys, signatures, ledger or transaction bytes
MAY be returned. The interface MUST perform no IO, signing, writes or activation.

## Managed refunds

managed_refunds MUST have exactly format/entries, format
purity-browser-managed-refunds-v1, and 1..129 entries. Native MUST independently
validate complete control/origin/authorization history. Original frozen funding
MUST be reconstructed and every returned original field equal retained data.
A present emergency family MUST pass its full Native history verifier.

Sources MUST be the ordinary queued refund, if any, followed by emergency records
in original array order. Every exact refund record MUST independently pass Native
refund template/signature/MTP/amount/fee validation. Source txids MUST be unique
and there MUST be <=129 sources. An ordinary candidate context MUST be null;
an emergency context MUST be canonical 32-byte hex and independently validated
by its history verifier.

Projection entries MUST have exactly source/candidate_context/action_id/txid/
wtxid/authorization_context. They MUST equal the corresponding source prefix
with action_id refund:<txid>. Active state MUST cover all sources; isolated state
MAY retain a shorter nonempty prefix. Each canonical authorization context MUST
reference an existing valid ordinary/watch authorization for the same retained
origin, original context/actor and current counter bounds. All authorization
history ordering/uniqueness/preserved flags remain independently checked.

Each entry MUST have one exact BROADCAST_REFUND outbox action containing type,
txid and original signed bytes. Acknowledged MUST be boolean; either value MAY
be retained, because acknowledgement is metadata, not confirmation. All refund
outbox actions MUST belong to the projection; a missing/unbound action MUST fail.
This projection does not replace complete queue/attempt/delivery and current
input checks required by the corresponding spending path.

## Inventory checkpoint

inventory_resolution MUST have exactly format/ledger_json; format MUST be
purity-browser-inventory-checkpoint-v1 and root recovery_only MUST be true.
Ledger entries MUST be nonempty and end with Resolution containing record_json
and recorded_at_utc. Native MUST replay the original ledger at that historical
recorded UTC using validate_browser_order_ledger, including the resolution's
original three-key proof, context/review bindings and ledger state arithmetic.
Returned encoded ledger MUST equal the retained ledger JSON exactly.

Resolution context_json MUST semantically equal original signed_context_json;
trade/agreement IDs, order ID and maker identity key MUST match the snapshot and
ledger. Bound swap_revision + 1 MUST be <= current revision without overflow;
bound writer_epoch MUST be positive and <= current epoch. This validates the
recorded checkpoint, not current chain finality or permission to clear quarantine.

## Negotiation and runtime integration

A present negotiation_binding MUST pass the existing Native negotiated-binding
validator, including original durable maker/taker source, contact/identity,
local HTLC material and secret-hash commitment. Returned identity and false
permissions MUST match the snapshot. Its snapshot parser MUST use the shared
8 MiB archive limit so legitimate opaque historical metadata does not shrink
this boundary to 1 MiB. Existing inner source/material parser and wire bounds
MUST remain unchanged. Whole-snapshot input is still committed, not truncated.

Actual cancellation-source binding MUST invoke this validator when any of the
three metadata members exists, before producing a bound inventory request.
Journal decryption of a protected v2 record with these members MUST require the
Native method and check its exact identity/counters and six false permissions;
missing/inconsistent verifiers MUST fail authentication. Existing client history,
negotiation/checkpoint checks and held-owner/paired persistence MUST remain.
Unknown other financial families, complete composition and fresh chain/user
approval still have their separate gates; this integration MUST NOT expand them.

## Adapter result binding

An adapter using this result MUST invoke the trusted compiled verifier for each
authenticated snapshot read. It MUST verify the result identity, role, revision,
epoch, false permissions, and negotiation_binding_count against presence in the
current plaintext. It MUST independently compare metadata_digest with the exact
complete plaintext and counters under the domain above. Missing or stale results
MUST fail closed. After this binding, the adapter MAY use this invocation's
complete negotiated-binding validation instead of repeating that same validation
for the same plaintext in the same read. It MUST NOT cache this result across
reads, grant any permission from it, or omit other family/source/CAS checks.
Initial journal creation MUST retain its independent negotiation validation.
