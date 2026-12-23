# Registered owned taker retained sources v1

Status: local registered-taker regression increment passed; original candidate timeout root cause remains open for the full Phase8 matrix. This extends [taker bootstrap](recovery-taker-bootstrap-v1.md) and [flat bundle integration](recovery-flat-bundle-integration-v3.md). It changes no wire messages, encrypted file schemas, signing domains or transaction rules.

## Selected graph and independent sources

A registered taker review MUST first validate the existing unique selected migration path, exact intent/request, Native registration scope/context/source checkpoint and completed checkpoint lower bound. The current target MUST then retain every relevant source present in the authenticated current file, including sources outside that selected path. A selected path alone is insufficient evidence of complete retained knowledge.

For every retained workspace the reviewer MUST authenticate the wallet, original TAKE author and session, archive, namespace, trade, agreement and exact immutable initial snapshot. Both the original archived SDK and current workspace SDK MUST pass `BrowserSwapJournal.inspectSealedRecoveryHistory` against the selected final SDK. Every transitively retained legacy or flat prior file MUST supply a nonnull SDK record for that namespace; the final SDK MUST pass the same proof against it. Workspace or prior omission, opaque data, counter rollback, inconsistent equal-counter ciphertext, lost public secret or lost protected history MUST reject the review and migration before approval or target SDK creation.

Original selected-chain validation MUST still run for every selected ancestor. The additional complete-source check runs at the current root against the actual final target. Rechecking identical sealed source values MAY be deduplicated by exact canonical value within this one operation. Such deduplication MUST NOT skip workspace ownership/route authentication, cross an operation boundary, persist a permission or claim global latestness.

The original pure Native-authenticated retained-history rules remain authoritative: monotonic funding/exposure flags, public secret knowledge across mempool/confirmed forms, outbox/ACK, protected records/registrations/origin, watch outputs/spends/reorg/pause and counters MUST NOT regress. This extension MUST NOT merge, rewrite or truncate independent branches. Incompatible independently valid sources fail conservatively, even when one branch has a numerically larger counter.

## Bootstrap and authority

Bootstrap reuses the same complete-source proof and additionally MUST reject an existing same-session S migration intent or S registration in any source. Registered recovery permits the registrations already proven by its selected graph; it MUST NOT drop them to make independent histories compatible. Existing R validation, standalone workspace S rejection and physical/logical graph bounds remain unchanged.

The review MUST report `validated_source_workspaces` and `validated_prior_backups` as authenticated file IDs. These are local review evidence, not a public index or proof that unavailable copies have been found. All existing authority/latestness flags remain false. File import alone may preserve an incompatible branch as quarantined ciphertext; it MUST NOT make that branch eligible for SDK installation.

Approval, strict prepared intent, absent-only import, separately durable completion, explicit retry/reconcile, cold no-activation and source refresh/check fences MUST remain unchanged. Existing UTC/monotonic 30-second operation budgets MUST NOT be increased. This contract applies equally to legacy v2 and flat v3 consumers. It does not prove maker-group all-source retention, whole-wallet installation or protective runtime completion.

## Required verification

Tests MUST construct a genuine funded owned S registration before public-secret observation in a separate original copy. The registered source without an extra branch and the later public source by itself MUST both remain valid. Adding only a workspace or only an unselected prior with later public knowledge MUST reject both read-only review and installation before any approval or target write, in v2 and v3. BUY/SELL and both Initiator assignments MUST be covered.

Normal legacy migration/bootstrap, retry, prepared cold/reconciliation, maker compatibility and funded multi-generation fresh-device flat recovery MUST continue to pass. Tests and reports MUST distinguish synthetic local chain services from real Core/TLS acceptance. No mainnet or full Phase8/9 approval follows from these local regressions.
