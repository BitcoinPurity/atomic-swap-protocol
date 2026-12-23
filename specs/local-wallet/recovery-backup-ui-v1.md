# Workspace and lineage recovery UI v1

Status: local selected-order data recovery UI regression gate passed. Regtest only; whole-wallet and funds recovery remain separate gates.

## Owned order directory

Workspace `listOrderGroups(verifier,{signal?})` and lineage `listOrderGroups({signal?})` MUST authenticate their immutable owner root before and after reading. Directory membership MUST derive from authenticated original wallet/session/origin records, never caller snapshots or local active SDK databases. Group candidates comprise all created maker children under the same parent/order; grouping and member order are deterministic. Public market/side labels MUST come from the authenticated signed context.

A workspace candidate uses that exact workspace file ID. A lineage candidate MUST have a unique structurally complete terminal source under the existing selected-order ancestry rules; unresolved/ambiguous routes MUST remain visible as blocked groups. Listing MUST NOT promote candidates to Native group validation, grant authority, write records, acquire a SDK writer or contact chain services. Unrepresented original sessions MUST be counted explicitly; the directory does not claim taker/whole-wallet installation.

The directory format is `purity-wallet-backup-order-directory-v1`: `{file_id,groups,unrepresented_sessions,order_groups_validated:false,records_validated:false,runtime_restored:false,source_latestness_verified:false,...authority_flags:false}`. Each group is `{parent_session_id,order_id,session_ids,market,side,source_file_id,status}`. `status` is `candidate` or `blocked`; a blocked group has null `source_file_id`. A candidate is eligible for further checking only; opaque intent contents, SDK histories and target records are not promoted to valid by this directory. Authority flags cover funds, signing, broadcast, secret exposure, inventory release, receipts and reactivation. Groups sort by parent/order ASCII identifiers; sessions sort by their IDs.

## Actual static frontend

The UI MUST accept existing workspace and lineage files, select the parser only from the envelope's declared format and then authenticate the complete file with the original independent backup/unlock keys and configured profiles. Optional externally retained file digest MUST be checked. Cold open MUST require explicit type and file ID and MUST NOT migrate, sign, broadcast or automatically select an order.

Users MUST choose an order from the authenticated candidate directory. Source review, initial migration, explicit retry, cold reopening and independent reconciliation MUST call the existing high-level APIs. Workspace source review checks every represented session; lineage source review checks the complete selected-order ancestry. Only the existing migration approval request provides the final complete Native group basis. A listing or preliminary review MUST NOT substitute for it.

Every migration/retry/reconciliation request MUST display a separate accessible approval dialog committing the exact operation, route, source/member digests, attempt/predecessor and deadline provided by the original API. Reject, Escape, dialog close, source selection/edit, wallet lock, settings change and page exit MUST revoke pending approval. Dialog expiry MUST follow the original UTC deadline, never extend it.

SDK/order handles returned by isolated installation MUST be held only by the corresponding recovery source and closed when it closes. The UI MUST NOT expose them as a normal wallet or grant funds, signing, broadcast, secret revelation, inventory release or receipt authority. Failure MUST retain prepared/completed/unknown records; retry and reconciliation MUST remain explicit and never clear a conflicting store.

## Portable backup and lifecycle

Download original MUST use `exportEncrypted` and return exactly the imported file. Download current MUST use the existing complete `exportLineage` capture, including new intents and SDK targets; its new file ID MUST NOT replace the currently open immutable source ID. The UI MUST distinguish successful local data restoration from a completed trade or restored funds runtime.

Keys MUST remain password inputs and local memory only, never localStorage, URL, request, log or public report. Key byte copies MUST be cleared on all paths. Closing, wallet lock, settings change and page exit MUST clear key inputs and displays, abort operations, close the original source and discard pending file selection. Late asynchronous completion MUST NOT restore stale UI state or leak a newly opened handle.

The new flow MUST remain usable by keyboard and at 375px width. Old archive protective refund/public-secret redemption UI remains independent. Whole wallet/taker/sidecar installation, protected runtime and full market/Core/TLS/browser/accessibility matrices remain required before Phase8 completion; Phase9 audit/release gates remain open.
