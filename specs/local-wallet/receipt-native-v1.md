# Owned Native receipt signing v1

`BrowserSettlementReview.prepare_wallet_receipt_event` and `sign_wallet_receipt_event` MUST operate on the original Native object whose verified dual-chain redeem evidence, recorded paths and complete journal source are bound. They MUST NOT accept an arbitrary digest or caller-generated substitute proof object. The supplied snapshot/request MUST reconstruct exactly through existing local/public receipt request builders at the request issue time; the current review MUST retain the same receipt body, identities, network, source revision/epoch/digests and tips.

Only RECEIPT_PROPOSE and the peer-proposal-bound TRADE_RECEIPT templates MAY be signed. Unknown formats, reused public requests, refunds/mixed outcomes, altered amounts/txids/price/context, missing or mismatched peer proposals MUST fail. The proof and event MUST remain unexpired; exact expiry MUST be rejected. The current signer identity and two-chain derived redeem/refund keys/scripts MUST match the original validated wallet binding and regtest profiles. Private identity bytes MUST be zeroized, never returned in preflight or event output.

The signer MUST sign the exact canonical event ID with BIP340 and immediately revalidate the resulting event with the existing Native local/public receipt verifier. Preflight returns no authority: funds, broadcast, secret exposure, recovery reactivation, inventory release and receipt publication MUST remain false. No event is sent or a journal mutated by these methods.

Application approval, encrypted strict signing intent/completion and original SDK persistence/transport remain separate required wallet steps. A successful primitive is not private proposal delivery, public privacy consent, a double-signed trade record, current global chain safety or mainnet approval. Receipts remain optional and link both chain settlements when disclosed. Inventory checkpoint recovery does not automatically grant receipt signing or publication authority.


## SDK signing callback lifetime

The private proposal and public signature SDK callbacks receive the immutable `request_json`, `snapshot_json`, recursively frozen `unsigned_event` and the original live `review` that constructed the request. The SDK MUST await the callback inside that review's lifetime and MUST retain its original source, writer and 30-second action budget. The signer MUST NOT free, retain for later use or transfer ownership of the borrowed review. Existing event/context-only signers MAY ignore the additional fields. No secret/key is introduced into this callback by the SDK.

After signing, the SDK MUST recheck the original journal/source and independently verify the event before its protected commit. Callback completion MUST NOT authorize receipt transport/publication, inventory release, funds or recovery reactivation. The protected wallet adapter MUST still add independent approval and encrypted strict intent/completion; this SDK interface alone does not implement those wallet steps.
