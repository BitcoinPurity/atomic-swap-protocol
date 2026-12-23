# I'm in quarantine and emergency refunds v1

Status: Personal API local project sub-items passed. This document is API The contract, actual UI See [Interface compacts](archive-emergency-refund-ui-v1.md). Not normal wallet installation, complete restoration or mainnet approval.

## Interface and security coverage

BrowserWalletRecoveryArchive. stageRefund (session_id, configs, verifier, options) MUST Use original archive to authenticate root/session/original contract, original migration registration and this hid SDK write. Protecting only the branch of refunds that you have frozen: first, Participant is second. MUST Validation by original SDK stageEmergencyRefund/ Merkle/ UTXO/ Strict tip MTP > former locktime. Current fees/value, destination scripts, signatures pubkey, SIGHASH_ALL and low-SMUST rebuilt and self-checked by existing Native templates. MUST NOT Replace amounts, destination output, original lock or accept arbitrary summary.

Refunds require only the availability of data sources in the chain and must not require authorization for counter-competing services, relay, official backstage or ordinary reinstatement. MUST Retention of original fund/discovery/refund/outbox/stocking obligation, non-installation of activity wallets and no granting of new funding, disclosure, receipt, inventory rights. Original SDK Denys the observed public secret Participant refund, MUST Maintain.

Options.parameters are fee_sat/local_fee_cap/local_min_net_amount standard integer strings, where previously contracted restrictions cannot be relaxed by local fee caps. Preparation for independent ratification with SIGN_RECOVERY_REFUND MUST. SDK First read-only risk observation and STAGE_EMERGENCY_REFUND approval, then call a wallet dedicated signer. Ownership and key only is verified at the user 's local Native border, SignRequest not carrying preimage or wallet private keys. Native local calls are only from original feed, identitykey, rolle, secret_hash, MUST untransmitted secret_hex.

## Call the contract.

All three interfaces are local and local API. Configs Continue WalletWatchConfigs, Verifier must export the current Native set of functions. Remote signature agent not available.

| Methodology | options | Back |
| --- | --- | --- |
| stageRefund | parameters:{fee_sat,local_fee_cap,local_min_net_amount}. Approve_stage, approve_sign. Optional clock, signaturel | purity-wallet-archive-refund-staged-v1, consisting of candidate_context, txid, wtxid, vsize, leg, fee_sat, review. Not Contained signature/raw |
| sendRefund | fee_policy:{target_blocks,min_sat_per_kvb,max_sat_per_kvb,require_estimate}. Max_fee_sat. Approve_disclose, approve_broadcast. Optional clock, signaturel | purity-wallet-archive-refund-send-result-v1, consisting of candidate_context, original SDK result |
| readRefundHistory | Optional signal | purity-wallet-archive-refund-history-v1, with signatureatures, sends, sdk read-only certified summary |

All fee/quantity/UTC fields are the norm decimal strings, require_estimate are Boolean. Lock returns the current UTC second string. Run while also executing the real monotony 30 seconds budget, with no extension of approval by freezing clock. Stage/send All callbacks to freeze public requests and AbortSignal, MUST returns boolean or Promise <boolean>. Unequivocal refusal to return nuld, type error, expiry, source change and storage failure error. Drop does not mean never signed or sent, caller MUST authenticate reading history before deciding on next visible action.

Open results bound to archive_id/session_id, permission tags MUST keep false. ReadRefundHistory Extra returns source_latestness_verified: false, recovery_only: true. Return to this operating fact, not a signature/send authorization that can be transferred from session.

## Signature and candidacy

Sign text follows purity-local-wallet-signing-request-v1, bound to original wallet/session/binding, new nonce, complete request/unsigned transfer/template, maximum fee and UTC duration. Strict AES-GCM intent MUST Signed before Native, signed MUST Before SDK gets signature. SDK refund candidate CAS recorded only staged/revision. Source gard MUST Refreshed after SDK encryption and final observation, synchronized at CAS. Old SDK Single Parameter Interface Compatibility.

SDK and wallet are not atoms stored. Any failure to retain the last intent/signed/staged cannot be considered as a queued signature or a candidate for a change of source. Reconstruction must be user-defined new STAGE and SIGN, revalidation of the chain is unsustainable and strictly mature, old records kept. Not automatically re-sign, not releasing other normal resumption indent door. V1 This entry does not replace conflict refunds for already in-pooled. Fee replacement requires a follow-up independent interface.

Local log path refund-sign/archive/session/nonce, AAD Purity/WalletArchiveRefund/sign/v1 + archive/session/binding/nonce. Every signature, SDK candidate associated with the original freezeoutpoint does not export private keys or signed raw to callers.

## Disclosure and broadcasting

sendRefund (session_id, configs, verifier, options) MUST Send only the latest candidate of the original SDK and accurately match the signature I have completed. Options include explicit fee_policy/max_fee_sat, DISSLOSE_RECOVERY_REFUND and BRODADCAST_EMERGENCY_REFUND MUST Independent approval. Disclosure requests must state that services are self-rebroadcasted and raz. No uploading of Raw when refusing any approval.

Start encrypted disclosure authorization MUST prior to SDK distribution, and BRODAST approval must be saved first. Every time funding_preflight/broadcast Wallet attempt requested MUST Save before fech, former SDK attomp must also be ahead of Raw. Fetch only allows captured inendpoint, exact original raw, original fee and target. No change of service or candidature. Up to one breakcast per Grant, not automatically retry.

Raw may have been exposed at preflight, and anecdotal is not equivalent to entering or confirming. Unktown allows only preflight, no badcast accepted/rejected. Source change/expired/closed/stored or network abnormally kept final records, disclosed as raw was irrevocable. Unknown/completed records cannot automatically re-transmit or release inventory. Archiving source, precise secret pre-text, UTC non-retrogression and single-tangular 30 second budget review at the off-site border. Different libraries do not claim atoms.

Disclosure of route refund-send/archive/session/nonce, AAD Purity/WalletArchiveRefund/send/v1 + archive/session/binding/nonce, recording Candidate_context, txid/wtxid, Raw string SHA256, endpoint, fee strategy, duration, independent broadcast approval UTC and rraw attempt. Send result to remain accepted/rejected/unknown/observed_spend/unavailable semantic, without construction of final settlement or a written receipt.

## Enduring state interpretation

| Local Record | Proven facts | MUST NOT Infer |
| --- | --- | --- |
| signature.intent | Signing intent saved. Call for Native may not have occurred or have happened but finished writing failed | Signature never calculated, automatically resigned |
| signature.signed | Native Auto-Signation Results Already Available and Script | SDK Candidates have been submitted |
| signature.staged | This observed SDK candidate, wallet saved review | Candidates are still unattractive, broadcast or confirmed |
| send.approved | Disclosure of authorization saved. Current record unregistered Raw attempt | Never received the same raw outside |
| send.attempted | Raw tried with protracted service likely to be received/ forwarded | Without registration, breakcast ensures that the transaction is not disseminated. |
| send.completed | Saved this SDK result, including unknown/unviilable/ observed_spend | accepted i.e. confirm, release or re-establish |
| send.unknown | Locally only clearly marked as unknown result, no definitive completion information | Automatically re-issue without authorization |

Abnormal interruptions can be preserved attemmpted without closed_at_utc. MUST Not display patches for interfaces. Currently API cross-bank history reconciliation is not automatically completed, and subsequent visible deliveries still need to be reobservated, approved and retained for the old authorization and attempt.

## Cold History

readRefundHistory MUST Authenticate original wallet derivatives, template signature with Native, code of secret text, SDK candidate/signature Hash/raw digest/outpoint and try/outpoint field. SDK reviewEmergencyRefundHistory Read only authentication history and public abstract without writer, add-on epoch, return not signed raw. Wallet history cannot export signatureture or raw. Cold read not to sign, send or activate, source_latestness_verified: false.

This item remains regtest engineering capability. Other restoration funds to protect UI, replacement of fees for existing refunds, accurate reconciliation of outstanding cross-bank results, complete new backup, actual Core/TLS closed loop, complete Phase8 and Phase9 still need to be completed.


I filed an actual double-checked HTTP on emergency refunds.[Receiving and inspection contracts](owned-core-archive-refund-acceptance-v1.md). This sub-item does not replace TLS, other recovery fund actions, record new backup or complete Phase8–9 acceptance.

## Eectrum Submission

The normal archive refund can be made using the eectrum gateway of your own chain. Only the location of the selected chain, contract output and rates, and submission of general refunds are allowed. Request for submission shall bind the original signature, transaction ID, witness ID and fee to the stored candidate. Archive is independently approved and saved `broadcast` before sending to the gateway. The files are still available for pre-checking and broadcast records in their original format.

Check the candidate that has been tried to send with the original contract output after cold. Confirm cost priority return. Transactions to confirm transactions ID, witnesses ID and originals only return the result of observation if they are identical to the original candidate. Other costs reported by service or still not matched to original attempt kept record. [Browser Emergency refund](../swap/v1/browser-emergency-refund.md#dedicated-initial-emergency-dispatch)
