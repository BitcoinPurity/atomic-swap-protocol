# Signet original cancellation signature recovery UI v1

Status: local static-wallet integration. REQ-006 / REQ-009 / TASK-010. Uses [the existing original-signature evidence recovery API](signet-cancel-signature-recovery-v1.md); no new wallet, transaction or wire format. Public funded Signet acceptance remains deferred; mainnet disabled and Phase 8–9 open.

## Selection and local file handling

The actual status wall cancellation Panel MUST expose a labelled single-file intoput and a separate `Verify and save the original cancellation signature` button.  Both MUST remain disabled until an owned watch, exact local signed funding and authenticated cancellation history have been read, and the selected candidate is the root/latest `prepared` entry.  Earlier candidates and completed/recovered signatures MUST NOT be eligible.  The control MAY operate in an active wallet or read-only recovery copy; ordinary controls MUST keep their existing writable/current-risk gates.

The file MUST be nonempty and at most 800000 bytes before reading. Its text MAY have surrounding whitespace removed for text-file presentation, but MUST then be lowercase, even hexadecimal, at most 800000 characters. It MUST be submitted unchanged to `recoverSwapFundingCancelSignature`; the UI MUST NOT generate a new signature, modify the transaction, infer signing time or substitute another candidate. Empty, oversized, malformed or Native-rejected artifacts MUST leave the original intent unknown with no consent/save/retry. The file and raw bytes MUST NOT be persisted in UI settings/storage, inserted into rendered records/dialogs or sent to chain/relay services. The existing wallet API alone retains the verified artifact in encrypted storage after independent approval.

File reads and approval MUST bind the original wallet object, trade, candidate, immutable `File` reference and operation epoch/cancellation signal. Wallet lock/switch, trade/candidate/file replacement, relevant source edits and explicit cancellation MUST invalidate pending consent. Duplicate input/change notifications for the same immutable selected File MUST NOT cancel a newly opened consent dialog. Other existing field-edit invalidation rules MUST remain unchanged.

The UI MUST clear the file input and temporary selection on wallet/trade/candidate/source changes, explicit stop, pagehide and history reload. After a completed, declined or failed operation it MUST re-read durable records where the original context is still active and clear file selection. No path MAY automatically re-sign, retry saving, preflight or broadcast.

## Independent local evidence approval

The callback MUST accept only `RECOVER_SIGNET_CANCEL_SIGNATURE` with the selected wallet/trade/request digest, exact original `prepared` record and verified candidate, matching chain/leg/funding IDs, cancellation txid, fee, net amount, return script and original approval/deadline. The candidate raw bytes MUST equal the selected file bytes. Recovery-only mode, `signature_time = not_proved`, `prior_propagation_possible = true` and six false permission flags MUST match the original API contract.

Before consent the dialog MUST show:

- wallet identity and active/read-only mode, trade and candidate sequence;
- original request digest, original funding txid/wtxid and verified cancellation txid/wtxid;
- leg/chain, exact integer fee/net amount, own return script and original input count;
- original approval/deadline explicitly labelled as not proving signing time;
- current local source digest, operation nonce and new approval deadline in UTC seconds.

It MUST say that this action only saves local encrypted evidence; it does not sign again, read chains, disclose, broadcast or release inventory. The original signing time is unproved and prior propagation remains possible. Original HTLC watching, unknown/reorg/secret risks and read-only restrictions remain in force. The dialog MUST use the existing independent consent timeout, Escape/refusal and keyboard focus handling. Native verification MUST precede the consent callback; durable changes MUST remain governed by the existing API's strict full-journal CAS and cancellation checks.

## Rendering and recovery

A recovered candidate MUST be labelled as recovered local signature evidence, with original signing time unproved and possible prior propagation. It MUST NOT be described as newly signed or never disclosed. The public metadata view MUST omit transaction raw bytes and private keys. Original family `unverified`/mismatch/confirmation history and pauses MUST remain visible and continue to gate ordinary actions. Saving evidence alone MUST NOT enable ordinary controls in a recovery copy.

Cold open and complete encrypted recovery import MUST preserve the original history and recovered metadata. A newly imported unknown copy MAY use this local evidence control without a chain reader; it MUST remain read-only for ordinary signing and transport after adoption. This interface does not complete recovery of every prepared intent type or the overall recovery/visual/accessibility acceptance.

## Verification

Tests MUST exercise the actual product entry and wallet host, both order sides and both parties/Initiator–Participant roles, pre-consent original state, independent refusal/Escape/context cancellation, strict-write failure, malformed/oversized files, same-file duplicate events, expired original approval, root/latest-only selection, retained unverified family history, cold reads and read-only import. Narrow/desktop screenshots and native keyboard checks MUST distinguish limited inspected views from complete accessibility acceptance. Local chain facts and captured original artifacts in fixtures MUST be labelled models, not public funded validation.
