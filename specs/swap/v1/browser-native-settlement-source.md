# Native complete local settlement source binding

REQ-006 / TASK-009, experimental regtest. This extends the journal-bound paired
settlement review. It is a read-only local history boundary, not funds authority,
remote storage ownership, unseen-chain history or external antirollback proof.

BrowserSettlementReview.verify_journal_source(snapshot_json,source_json,now_utc)
MUST parse the complete exact six-field snapshot and exact settlement-source schema
with the strict 8 MiB archive parser. Source counters MUST be canonical positive
values <=1048575. Source checked UTC + 30 MUST equal its original expiry without
overflow; current UTC MUST remain in that interval. Complete state/source tagged
JCS digests MUST be recomputed. Original signed Context MUST semantically equal the
opaque review's Context; actor, trade/agreement IDs and role MUST match.

Native MUST repeat control/origin, PRIVATE/terminal and ordinary funding semantics.
Presence of any funding-fee, ordinary refund, emergency-refund, first-reveal/
first-redeem, Participant public redeem, Initiator public redeem or preserved
managed/checkpoint/negotiation family member MUST trigger that family's independent
Native verifier. Orphan or empty members MUST NOT bypass it. An absent fee family
is allowed for normal settlement; a present empty fee family MUST fail. Every known
financial record MUST retain exact transaction/kind/action binding; unknown financial
private/runtime prefixes and unbound broadcast actions MUST fail. Only the declared
fixed-role public redeem family is allowed. This does not widen cancellation's
existing Initiator family restriction or any signing/broadcast permission.

Exported watch, pause causes, original recovery authorizations, sequential own
funding confirmations/spends, funding status and monotonic state MUST equal their
retained snapshot values. Sequential sources MUST be contiguous and bounded at
256. Original confirmed spend records MUST independently validate against frozen
funding. Watch/pause UTC and round MUST not exceed source checked UTC/watch round.
Six exported permission fields MUST be false; original READY/watch/funding flags
MUST retain their required values.

Own binding MUST equal the original frozen request and frozen UTC. Peer notice MUST
be independently recovered from each present saved peer notice, Participant first
notice or Initiator reveal-risk second notice; all copies and original READY pair
MUST agree. Both bindings MUST be rebuilt by the Native agreement verifier. Exact
contract summaries and both opaque current settlement outpoints/profiles MUST match.
Missing or substituted notices/bindings/contracts MUST fail.

Native MUST independently implement the full two-leg insertion-ordered history
projection in browser-journal-settlement-review.md. Current and signed archived
watch sources, all authorization chain/risk/scan/contract/pool tips, sequential own
funding observations/spends and loss/error flags MUST retain their recorded order,
quotas, deduplication, uncertainty and faults. Only exact agreed outpoints produce
spend anchors. No first_tip MAY be backfilled; mempool facts MUST NOT become block
anchors. Native MUST compare its projected history digest with the immutable
recorded_history_digest already validated by the opaque dual-chain review. A
successfully validated reduced projection MUST fail the complete-source binding.

Returned format MUST be purity-browser-native-settlement-source-v1 with original
identity/counters/state/source digests, independent history, original source issue/
expiry and six false permissions. It MUST not contain keys, raw transactions or
unrevealed secrets. Rebinding an already bound review to different complete source
MUST fail without replacing its previous binding. Bound inventory request/preparation
MUST enforce original swap revision, epoch, state/source digest and source deadline;
finish MUST clip expiry to the original source deadline. Pure source-free reviews
retain their low-level contract and MUST NOT be treated as protected journal authority.

Actual watcher.withSettlementReview MUST invoke this method after historical chain
validation and before the consumer, and check every returned identity/counter/digest,
projected history and false permission. The method MAY receive a final optional
retainedSource argument, cloned before awaits. Such JSON is not trusted: Native
MUST bind it to the exact currently held complete snapshot and current chain review.
The independent inventory approval producer MUST capture one original complete
source and retain it across all fresh risk reviews; UTC advances MUST NOT replace
its digest or extend its deadline. Existing writer checks, independent key proof/
approval, paired protected persistence, cold quarantine and all final tip checks
MUST remain. Complete phase approval, genuine mixed-family actual tests, external
antirollback and remaining lifecycle/browser gates remain separate requirements.
