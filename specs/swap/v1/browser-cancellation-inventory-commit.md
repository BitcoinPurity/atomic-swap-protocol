# Protected browser cancellation inventory commit

REQ-006 / TASK-009. Experimental regtest only; mainnet MUST remain disabled. This entry extends the [protected paired transaction](browser-inventory-commit.md) with the [cancellation approval producer](browser-cancellation-inventory.md). Actual-node cancellation and continuing-observation acceptance MUST be recorded separately from late original-funding and post-release reorg acceptance.

## Held owner and session

`BrowserMakerOrderJournal.resolveCancelledSwapInventory(writer, options)` MUST require `options.mode="CancelConfirmed"`, an actual active warm maker owner in the shared database and a genuine currently held `BrowserWriter`. Arbitrary ports, legacy owners and cold first decisions MUST fail. A writer session that started cold or with recovery isolation MUST NOT gain first-decision authority by decrypting, importing or constructing approval JSON.

The writer MUST have begun the same continuous exclusive session before isolation, without takeover or recovery origin. Protected CANCEL staging MAY isolate that session while retaining its eligibility for this local accounting operation. Releasing the writer and starting another session MUST revoke that eligibility. The underlying journal checkpoint MUST still forbid new funds, signing, broadcasting, secret exposure, recovery activation or receipt authority.

Because this entry is called while holding the swap lock, it MUST request the compatible maker lock with `ifAvailable:true`. A busy maker MUST fail promptly instead of waiting in the opposite lock order. The internally minted maker scope MUST bind the actual key, full sealed predecessor, revision, storage namespace and preserved transport attempts. Closing either owner MUST invalidate the operation.

## Proof and approval

The writer MUST invoke the existing cancellation producer under its genuine maker scope. Every complete snapshot/source/history comparison, Native original-source binding, current chain assessment, fixed deadline, random nonce, independent three-key ownership proof and strict boolean consent specified by that producer MUST remain enforced. Application history validation remains mandatory; source digest equality is not a substitute for semantic validation of every financial family.

Proof and consent MUST remain distinct callbacks. A false decision returns null without writes; a non-boolean decision or invalid proof MUST reject. No supplied unsigned request, approved JSON, ABORT, absent transaction or mempool result is a persistence capability. The producer remains permission-free until the protected transaction commits.

## Exact paired transaction

After encrypting both successors, the writer MUST revalidate the same original source and exact frozen resulting ledger against current chain evidence. It MUST compare both complete sealed predecessors and write both records in the existing single strict IndexedDB transaction. All existing request-success, lifetime, deadline and post-durability checks remain mandatory. Pre-durability failure MUST retain both predecessors; post-durability owner loss MAY reject the response but MUST retain and authenticate both committed records.

CancelConfirmed MUST reduce only reserved amount, preserving remaining amount. The swap MUST retain the complete funding candidate lineage, READY/control history, watch and outbox and install the protected inventory checkpoint. It MUST remain recovery-only. Only a successful first commit returns `inventory_release_authorized:true`; all other action flags MUST be false. This flag authorizes the local accounting result only.

An identical held-session retry MAY return the validated historical duplicate with no new permission, proof or consent. A cold historical retry MAY use the existing recovered duplicate entry after validating the checkpoint and maker-ledger prefix. Cold loading MUST NOT authorize a first CancelConfirmed decision or reactivate trading.

## Continuing obligations and remaining gate

Local reservation release MUST NOT imply that original funding can no longer confirm. Exact original funding, all conflicts and HTLC watches MUST remain available for continuing observation, late funding/refund recovery and post-release reorg handling. This transaction MUST NOT acknowledge or remove their outbox records. Independently approved old-HTLC refunds after a later original-funding appearance MUST follow [post-inventory refund](browser-post-inventory-refund.md), without restoring general action authority. Completion of those runtime paths, full protected Native semantic integration and actual dual-Core/browser cancellation lifecycle remain separate acceptance requirements before real-funds use. Normal TLS, independent receipt exchange, READY safe exit, official-server disappearance and the complete Phase 7–9 gates remain open.

The bounded actual-node cancellation acceptance MUST exercise BUY/SELL × maker/taker initiator with two independently running Core nodes, two Chrome clients, multiple relays and real chain readers. The original held maker/writer MUST freeze, queue and broadcast its own funding, then construct/sign/dispatch CANCEL through product APIs. For maker-as-Participant, the peer's first funding MUST be confirmed and its authentic FUNDING_NOTICE received before the maker funds. A fixture signer MAY sign test transactions, but the controller MUST NOT substitute its own broadcast or install a synthetic funded journal.

After positive conflicting-input confirmation, the maker MUST obtain the existing independent key proof/consent and commit both inventory records once. Evidence MUST retain the original signed reservation, amounts, funding/watch/outbox history and exact paired predecessor revisions. Both clients MUST continue observing both actual chain tips after both nodes advance. Cold reopen MUST validate a historical duplicate at its current post-observation revision without changing that revision or granting new permission. This bounded case MUST NOT be counted as proof of late original funding, post-release reorg handling, full negotiation, external signing or global finality.
