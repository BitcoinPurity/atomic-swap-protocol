# Signet Funding Interface v1

Status: Test Web reference interface. REQ-006 / REQ-009 / TASK-010. The current wallet and Native door are blocked.
No changes to order, exchange or relay line protocols. Publicize the receipt and inspection of actual funds by Signet, extension as required by users.

## Original and Inputs

UI MUST Select the original exchange from `listSwapWatches()`, only those signed and bound from this wallet
`getMakerAccept` / `getTakerTake` Obtain original contract. ♪ trade, agreement, author, own leg and chain
MUST Match to registration watch. Without the original consultation, read only available funding, MUST NOT new preparation or signature.
Both parties READY MUST read from the original authentication journal, sorted by Initiator/Participant and not allowed to refill.

Local location file is JSON array with a maximum of 1 MiB, 1 – 32 different outpoints. Every object happens to have
`root_height,root_vout,outpoint_txid,outpoint_vout,ancestry`. (c) Maximum number of items 1024 distributed in the largest 128 ancestral blocks,
Every one of them. `height,txid,next_vout`. All integers are the norm for unsigned decimal strings and do not exceed u32,
txid is 32 byte lowercase hex. Unknown field, repeatoutpoint, floating point number, illegal UTF-8 or cross border MUST.
The location file is only a query tip, MUST NOT as evidence of positive isolation, ownership, confirmation or unexpenseed.

Fee, local fee cap, CPFP reserve, input confirmation/ root depth and total `WalletFundingRiskPolicy`
Field MUST Visible fillout, no silent default security threshold. Amount/limit to norm u64 positive integer string. The minimum new chain work can reach 2^128 - 1.
The fee shall not exceed the local ceiling, which may not exceed the current policy ceiling.
The final legality is still verified by the original Native and wallet, and the form is not a new financial authority.

## Funding Actions

1. UI MUST Reader echoes original prepare transaction, validation of trade/agrement/legs/chain binding
   Risks of review. Participant MUST uses a authenticated first leg notification and the creation height provided by the user.
   Prove by the former SDK that it contains, amounts/scripts, confirmation/chainwork, unsustained and current double-link status.
   After the input validation is completed MUST Reread verified chain tip. New observation time is only available if it has been proven that the path is consistent with the source.
   Revalidation of input when path changes. Original risk clearance 30 per second maximum maintained.
2. Freezing MUST Separately approved, displaying precise input review, txid, two-chain tip, amount, change/CPFP and fees.
   Freeze uses the original strict services and enters an appointment, without automatically overwhelming existing originals.
3. After freezing save, UI MUST re-check double-chain input and re-establish transactions that are fully consistent with frozen originals for reuse
   `stageFundingSignature` Independent approval recall. Keep freeze and appointment after refusal to sign.
   Reread records after interruption. A proposal that has been frozen can be re-applyed for signature independently without further freezing.
   New preparations can only be re-established with the same proposal, and no txid may be replaced or signed blindly.
4. `preflightSwapFunding` MUST Individual approvals to demonstrate reception chain services, txid/wtxid, fees and current risks.
   UI MUST Express pre-screening will disclose signed transactions that can be broadcast immediately and cannot be subsequently rejected or withdrawn by mistake on the Internet.
5. `broadcastSwapFunding` MUST Independent approval of peer, same-to-peer transactions, current tip and valid precheck.
   Fixed public Mempool broadcast can reuse authenticated and healthy double-chain observation records, still MUST checking the same chain tip by chain with current validation results.
   The same active wallet and two identical readers can repeat the pre-validation of this pre-checked input certificate and original script scan of the same chain tip for the head leg.
   Broadcast MUST Review of the pointy, input status and current risks in real time, rereading signed originals and obtaining independent approval.
   When using the above-mentioned certificate for the head leg, MUST check the point of the two chains in real time before independent approval, re-examine the input status before approval, saving or sending this attempt.
   MUST Rejects the broadcast when the original pre-test expires, the chain is changed or our own funding has been observed.
   Received/unknown is not confirmed. Original SDK first-and-forward attempt, single-send and unknown refusal to re-remit MUST maintains.
6. Independent reconciliations are originally used `reconcileSwapFundingBroadcast`. The lack of evidence is not a cause for the absence of the president.
   Mempool hint is not chain confirmation and does not automatically grant permission to re-issue, terminal or inventory release.

## Notification and restoration

MUST Fixed txid, which was originally signed for funding, signed by the parties after this double-chain observation
With original contract. MUST NOT Rewriting of funds or contracts. Private delivery MUST is authorized to provide a precise notification and relay,
Authentication incomings are still validated with the original private mailbox and rival. Relay ACK does not receive on behalf of the other party or complete HTLC.

Read local freezes, signatures, notifications, delivery, pre-screening and broadcast records without granting new funding rights.  Overview and name area MUST Receiving unknown results or nodes from the original broadcast as historical facts, prompts continued observation of the original contribution and refund. When unknown result exists MUST Show unknown priority and ban automatic redeal.
Copy of recovery isolation MUST read-only, prohibiting new preparation, signature, notice, receipt writing, disclosure, broadcasting or reconciliation of the interface.
Form/file/selection/chain source change MUST Cancel pending action and discard pre-check selection. Repeated focal loss of text values
Event does not change form. Wallet Switch/ Lock also MUST Clear display and input. The stept operation binds the original wallet, cancels the signal and selects a subrogation.

This interface does not guarantee the browser backstage to run, and does not achieve new funding for RBF, automatic retry or terminal.
Full source/anti-roll, fully funded recovery, mainnet and Phase8–9 other door barriers maintained.

## Automatic currency selection and balance-setting

The live acceptance demonstration directly uses the confirmed, costable output of the selected Electrum report to exclude the same transaction as that visible in another chain. Freezing, signing, broadcasting and recovery continue as original output references, demonstration does not need to search for or verify the input of ancestors. The balance-recognizing candidate still checks the original transaction. The following ancestral isolation and balance-processing processes apply to the complete workstations and SDK.

When no location file and no frozen original proposal is available, the active wallet is checked for personal output through the selected Electrum service after the operator initiates automatic funding preparation. Candidates must undergo double-chain segregation, ownership, confirmation and availability checks. Priority for proven segregated balances. At least one effective quarantine input is required to sort the balance.

When the balance is insufficient, the wallet requests independent approval for transfers after checking existing amounts, fees, double-chain tippings, READY, funding duration, local UTC refund balances, double-chain MTP and counterparty chain readability. Review current input before signing and disclosing. The second leg has to review the original exit of the other side's funds. The output can only be paid to the address of his current chain. Save the original signature candidate and enter an appointment with strict services before first disclosure. Once confirmed, the original anchor and witness checkout are automatically entered into the original funding preparation and approval process. The old freeze proposal continues to use the original input position.

Advanced currency panel allows active wallets to check saved self-transfers after refreshing, unlocking or original cutout. Reconciliation of distinction confirmation, pending confirmation, clarification of conflict and insufficient evidence. When the current candidate is unable to locate but all inputs are still valid, the user can independently approve the re-send the same signature as originally delivered. Retry not to create new signature. Only after confirmation of the entry of a candidate for another transaction, which has been confirmed at least six times, will the wallet be released and the conflict recorded while the candidacy signature is retained. Single index failure, memory pool conflict and failure to read can not be cancelled.

Chain service and relay input MUST using URL keyboard mode. Integer keyboard mode for amount and height.
Long txid MUST can be replaced by narrow screen lines, and no horizontal spill may hide the original transaction identity.
Share approval box MUST with visible risk statements for this operation as an accessible description for the same dialogue box. Description of references bound to each dialogue box.
If the original wallet/select is maintained and the trigger button is still available after the approval box has been removed, MUST Restore the focus of the button.
Do not assume that mouse clicking has made the button an activeElement. No focus must be recovered when context changes.
