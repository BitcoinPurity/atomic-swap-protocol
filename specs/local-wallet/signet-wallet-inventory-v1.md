# Signet Wallet inventory Resolution Persistence v1

REQ-006 / REQ-009 / TASK-010. Dependency [Native resolution](signet-inventory-resolution-v1.md) and [Wallet Unique Separation and Settlement Fields](signet-wallet-isolated-settlement-v1.md). Fixed local inventory exchange for two Signet ex-maker only. No changes to wirre or regtest, no public receipts or mainnet privileges. Public Signet funds acceptance is deferred.

## API and Ratification

```text
resolveSwapInventory(tradeId, readers, settlementPolicy, isolationPolicy,
                     clockUncertaintySeconds, approveSign, approveResolve, signal?)
getSwapInventoryResolution(tradeId)
resolveUnfundedSwapInventory(tradeId, approveSign, approveResolve, signal?)
```

`resolveUnfundedSwapInventory` releases the reservation of an accepted trade whose maker has a signed local ABORT, whose own-leg funding cutoff has passed and whose own leg has no signed funding, funding-signature recovery or funding signing intent. It needs no chain reader. It uses the same approvals, slot, states, capacity reserve, strict commits and history as the chain-reviewed resolution, and records the [unfunded maker abort](signet-inventory-resolution-v1.md#unfunded-maker-abort). Each commit also requires that the own-leg `signed/` slot is still absent.

Resolve MUST as active wallet. Restore copy MUST refused. Callers select only original trade, double chain Reder, visible policy and two approvals without passing on the funding point, Raw, signing, summary or private key. MUTC certifies the original watch/maker identity/receiving records and hybrid books, does not allow taper, resolutions or pending ACCEPT/ CONTROL / RESOLUTION. Only one resolution is retained for each transaction, and the result is not automatically re-signed, renewed or renewed.

ApproveSign received SIGN_SIGNET_INVENTORY, approveResolve received RésOLVE_SIGNET_INVENTORY. Both provide original record_json, ledger_before_json applicable ledger_candidate_json and former approval_deadline_utc, six-action privileges. You must strictly return the true. Cancel, not true or refuse over time. Authorize parameters to freeze and load unvariable strings, no feed. Authorize callback without waiting for SDK operation in the same wallet lock, displaying the original given and withdrawing by canceling the signal. Two approvals cannot be replaced by a single boolean.

Protocol lock, waiting source lock, current evidence/approval/signature/complete common call starting point 30 seconds UTC and one-way time budget. MUST capture caller policy, cannot be created by waiting, stept or Native. MUST maintains the same Native combination to the final source fence, with the original doubletip/source/vaault pre- and post-checks and the latest Native finish. Check both signature and submission. Request original issue/expiri and original chain of facts maintained, Native allowed only the normative time for inspection to advance.

## Source commitment and sustainability

New internal AEAD slot is signaturet-inventory/{ wallet_id }/{ trade_id }. Retain original AAD, database and restore package format to add protocol recorder. The exact number of hours_digest is SHA256 (the following series of JCS):

```text
[
 "Purity/SignetInventorySource/v1", wallet_id, JCS(original_sealed_vault),
 JCS(original_wallet_journal.map(([slot,value]) =>
   [slot, value === true ? true : [value.iv, lowercase_hex(value.ciphertext)]]))
]
```

The original journal was read in full order of the IndexedDB key, with all wallets and input occupied, not only protocol collections. Each stict service MUST CAS originalvault, full protocol collection, all visible sources and complete wallet journal. Allow only the precise secret replacement of this completed service to follow expectations and not accept other changes. Summaries of sources are not external integrity or antirolling certificates, source_authenticated/history_complete_proved to maintain.

Limited Native Signer holds three keys for short periods after verifying the original maker/twine branch, while JS sawd was cleared by existing withseed and could not cross-approve the food to remain. Any Signer that has not yet been handed over release of the MUST at cancellation/failure/closure. Sign parameters ready to move and no longer free after consumption. Use captured and captured with the capability of WASM, without downgrading to any digest signature.

Status order: signing_prepared signed → resolution_prepared →. Signed ex-MUST to keep unsigned record, complete original, original time, completed capacity reservation and local protection pause. Pause re-entry of already available local protection records, local_abort/local_ackinnull, pager_controls empty. Not ABOT, do not construct or send any termination messages. End record kept. The old client is bound by an unknown native refusal after the suspension and completion of protection even if it does not recognize the new interventory.

Signing_preparedcompletion_reserve for body to regulate UTF8 bytes x 8+ original ledger UTF8 bytesx4 + 8192 zero characters. The complete code of the actual post-signature record/candidacy must not exceed the intended pre-encumbrance. New state clearreserve. 32 MiB / 4096 Record the ceiling as it is implemented. Current source lock overwrites subsequent approval/service. Source change or insufficient capacity failed, history not cut. Unknown signature retention prepared, cannot be inferred that the signature did not occur.

Signed to save the three-sign and Native candidates, inventory books remain prefixed. The second time you're allowed to refuse, leave the state in place and don't release an appointment. Re-check the same Native after second approval and prepare for current candidate, allowing only updates at the time of original check. Save resolution_prepared, and complete the resolution line and original ledger projection with the same strict. Final business failure must not leave only the mark of completion or only new ledger. When the client returns failed, it must confirm the actual protracted state by historical reading and cannot automatically retry.

## History and protection

New line format=purity-signet-wallet-inventory-resolution-v1, precise fields bound by type of SignetInventoryResolution and the certifying officer, comprising Wallet/trade/order, independent sequence/ operation_nonce, original context/record, ledger_before_json/ ledger_candidate_json, fourth stage status, original creation/approval deadline/signature/resolution approval/complete UTC and capacity retention. Signing record returns in a separate Native format/domain, without using wallets as an event on line.

MUST validates the full candidate book and three signatures from real Native, checking candidates for only one original Resolution, full prefix and root. Not recosting amounts in JS as authority. Cold returns to the original record, signing records without renewal. Mixed ACCEPT/ CONTROL /RESOLUTION by single ledger_before string back and each one separates. Unfinished resolution retention of appointment and blocking of subsequent ACCEPT/CONTROL. Only candidate can be used for campaigning. Keep the old GetMakerLedger v1 shape when no resolution exists. Attached to existing.

Protection pauses maintained from the intended preservation, MUST blocking new READY/financing/first disclosure. No existing funds observation, refunds, protected exchange that has been permanently exposed to borders or that have been publicly disclosed and kept secret shall be cancelled. Newgetter checks original seed ownership, original acceptance/hymn history and preservation pause for read-only return. Full encrypted backup must save the original four-stage. Recovery of isolation shall be read-only and may not be signed, automatically renewed or suspended. The manual recovery and external rollback of prepared/signed are still pending under this item, and no release of inventory should be allowed.

Six Actions Permissions False does not mean that the candidate ledger has not changed in monetary terms, but that local records themselves do not provide the authority to sign, broadcast, secretly expose, activate or publish receipts. Native high chain/maturity isolation/included as test model, actual three key derivatives/signature, AEAD, Web Locks/special IDB and historical Native return to separate count. Not to pretend that the Signet funds were made public or that they had been fully funded for the resumption of receipt and inspection. Phase8 – 9 and external independent audits remain open, mainnet is disabled.
