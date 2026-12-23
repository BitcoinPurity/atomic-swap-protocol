# Legacy archive isolation after workspace migration v1

Status: local regression gate passed. Regtest-only; not full workspace recovery or Phase8–9 approval.

## Existing durable intent is the isolation record

The strict prepared `order-migration/<workspace>/<parent>/<order>` intent already written before any SDK group installation MUST also act as a one-way local fence for the corresponding maker order's legacy `BrowserWalletRecoveryArchive` restoration APIs. No second mutable index or independently committed marker is introduced.

The source parent/order MUST come from the original authenticated wallet/session/origin, not a caller-supplied fence route. A legacy source is blocked by any present key whose literal prefix is `order-migration/` and literal suffix is `/<parent>/<order>`. Workspace component format and record body are deliberately not used to grant permission: prepared, completed, expired, null, undefined, corrupt and future/opaque matching records all block fallback. A same-order archive with a different encrypted archive ID is also blocked. A non-matching parent/order or unrelated key family does not fence this source. Invalid source IDs or non-string candidate keys MUST fail closed.

This is an authority-reducing rule; key presence never proves a trade, balance, source latestness, settlement, or permission to activate another workspace. A declined workspace import writes no intent and does not create this fence. Unknown/pending obligations MUST NOT be silently cleared to restore old access.

## Checks and bounded I/O

The updated legacy `migrateSession` MUST check before processing its SDK source, before and after independent approval, and before and after the SDK installation through the existing refresh path. `openMigratedSession` and the shared private opener used by protected recovery/history APIs MUST check before opening the SDK and again before delivering handles. Protected recovery/observation/refund/public-redeem flows MUST also attach the same check to their existing writer source guard and refresh before lease/CAS, approval, signing and raw disclosure boundaries. An earlier no-match result MUST NOT be cached across awaits, writer scope acquisition or approvals.

Read-only key cursors MUST use the bounded prefix range `["order-migration/","order-migration/\uffff"]` in `purity-wallet-recovery-workspaces-v1/workspaces`, use no key material or intent decryption, stop on a matching key, and inspect at most the existing workspace row quota (65536). Lookup/open/cursor/transaction errors, quota exhaustion, source close, and cancellation MUST reject; they MUST NOT be interpreted as absence. Database handles MUST close on every path. No intent, archive, SDK, epoch, key or authorization may be changed by this guard.

SDK installation still uses its existing Web Locks and absent-only strict transaction. A queued legacy installer MUST recheck after it obtains its SDK scope; deleting a target while a newer intent remains MUST NOT reopen the old-source path. Existing prepared/completed workspace intent keys persist without TTL; normal workspace retry/cold/reconciliation remains available under its own authenticated rules.

## Availability and scope

Pure archived-source export/session/root/history inspection remains available. SDK-backed legacy inspection/observation/proof/sign/stage/send paths that use the shared opener are fenced. Other orders and taker sessions without a migrated maker-order route retain their existing rules. The guard MUST NOT disable all recovery because an unrelated workspace container was merely imported.

This rule governs the updated high-level archive APIs and retained local browser state. It does not revoke keys, force older downloaded software to obey new rules, establish global latestness across devices, or prevent an owner from deleting all databases or deliberately invoking lower-level SDK/key APIs. Portable preservation and validation of all generation sources/intents, taker/whole-workspace installation, protected runtime/UI, Core/TLS/browser matrices and Phase8–9 whole gates remain mandatory.
