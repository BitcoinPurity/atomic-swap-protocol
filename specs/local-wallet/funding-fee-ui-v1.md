# Owned funding fee UI v1

The static reference UI MUST execute STAGE_FUNDING_FEE, SIGN_FUNDING_FEE, DISCLOSE_SIGNED_FUNDING_FEE and BROADCAST_FUNDING_FEE through the original held wallet watch APIs, with independent approvals. It MUST NOT accept a caller signer, private key or raw signed transaction form.

The fee form MUST use canonical positive integer limits, bounded quote lifetime (at most 30 seconds), explicit fee rate policy and original positive input locators. CANCEL MUST require explicit local termination consent. Original common input locator validation MUST remain shared with funding. Current chain, owner, source, package/RBF and signing checks remain the wallet/SDK authority.

Approval dialogs MUST display exact template/candidate identifiers, fee and return constraints, current evidence, original trade/role and deadlines. SIGN MUST use the wallet's authenticated signing-body digest. DISCLOSE MUST warn that the service can broadcast immediately; later refusal cannot retract disclosure. Node accepted MUST NOT be displayed as confirmation, settlement or inventory release.

Form edits, wallet lock, session change and watch stop MUST revoke unfinished UI requests/dialogs. No asynchronous result MAY repopulate a different wallet/session. The original wallet and SDK deadline/strict intent/attempt-before-raw gates MUST remain unchanged. Errors and unknown results MUST retain authenticated histories and MUST NOT automatically retry or re-sign.

History reads MAY display authenticated fee signatures and disclosure results while cold. They MUST NOT populate a new actionable candidate or recover funds permissions. A candidate remains actionable only in its original live wallet watch. Cancelling funds MUST retain monitoring and refund/reorg obligations. This UI does not itself decide cancellation inventory release.
