# Signet Publicly Sign Secret Transfer and Double-Sign

REQ-006 / REQ-009 / TASK-010. Dependency [Independent privacy consent to public signature](signet-public-receipt-v1.md), [Private transport](signet-receipt-transport-v1.md) and [Current Native Receipt Certificate](signet-receipt-v1.md). Re-use existingpurity-order/1 TRADE_RECEIPT and public-swap/ 1 PRIVATE, JCS/ BIP340/ HPKE. No additional wree type, signature domain, fund movement or official service. The PUBLISH and interface of ordinary public events remain independent follow-up missions. Publicly postponed receipt and inspection of Signet funds, no independent audit arrangements, closed down on the mainnet.

## Limited Native Envelope and Authentication Decryption

```text
seal_signet_public_receipt(seed_bytes, session_nonce, wallet_id, context_json,
                          signed_event_json, entropy_96_bytes, now_utc)
inspect_signet_peer_public_receipt(seed_bytes, session_nonce, context_json,
                                   outer_event_json, now_utc)
```

Seal MUST reuses OwnedReceiptIdentity, authenticating the original three-contract fixed Signet, its two-chain HTLC/payment address/identity/mailbox and the Initiator's secret_hash. Only I have signed Canonical TRADE_RECEIPT, original network/trade/agrement/identity/ Gross amount/price and body Hash to be in compliance with the original agreement. Now MUST meets created <expires. No originals of RECEIPT_PROPOSE, another author, signature change or expiry. This function does not re-sign inner, does not extrapolate the current chain clearance certificate from history single.

entropycha 96 local byte CSPRNG: Before 32 is non-zero nonce, then 32 is HPKE IKM and finally 32 is uuter BIP340 aux. Follow the original wreinfo/ AAD/term rule. The addressee, MUST, is the opposite party 's current contact and does not accept the caller 's specified address/key. Zeroizing short-term processing by Zeropy and Zeropy. No key or secret to be exported. Resultformat= purity-signet-private-public-receipt-v1 ♪ And the wallet ♪ trade_id,  agreement_id,  local_author_pubkey,  receipt_id,  inner_event_id  /  inner_event_json,  outer_event_id  /  outer_event_json,  checked_at_utc,  publication_authorized =false,  source_authenticated =false /  history_completeness_proved = false and original six-action permissions.

Inspect MUST reuse of original owner ownership and mailbox derivative, current PRIVATE signature/peer author/network and HPKE authentication decryption. Legally non-TRADE_RECEIPT returns nuld for diversion. Normal openinner is certified by the existing history single-sign rules, which are exported from the original claim plus outer_event_id. The original private proposal, inspect, is met with a legal, ordinary public inner who returns to the same. Even if the chain point signature in the body is valid, claim is settlement_verified=false without claiming that the current query is double-chain, global final or public authorization.

## Local Encryption Cache

```text
prepareSwapPublicReceiptPrivate(tradeId, operationNonce, signal?)
getSwapPublicReceiptPrivate(tradeId, operationNonce)
sendSwapPublicReceiptPrivate(tradeId, operationNonce, relayUrls, approveSend, signal?)
getSwapPublicReceiptPrivateDeliveries(tradeId)
recordSwapPeerPublicReceipt(tradeId, outer_event_json)
receiveSwapPeerPublicReceipts(tradeId, relayUrl, {timeout_ms?, signal?}?)
getSwapPeerPublicReceipts(tradeId)
reviewSwapPublicReceiptPair(tradeId, operationNonce, peerEventId, readers,
                           settlementPolicy, isolationPolicy, clockUncertaintySeconds, signal?)
```

Prepare MUST certifies its own watch and existing public-receipt historical choice of the original signature with the same status_nonce signed. No random body/recipient entered. Local seals do not require third privacy/signature approval, as they only convert the originals that have been approved twice and without network side effects. The network still needs to be independently and explicitly approved. Refuse sending to leave local security caches, not WebSocket.

slot=public-private /{wallet} /{trade} / {operation_nonce}, maximum 32 pertrade, format=purity-signet-public-private-v1. # And it's a wallet_id/ # trade_id  /  operation_nonce  /  context_json  /  event_json,  envelope_nonce,  source_digest, status,  created_at_utc  /  approval_deadline_utc  /  sealed_at_utc,  native_result_json,  completion_reserve,  publication_authorized = false and six false tags. Time is the norm u64 UTC seconds, Hash is not zero 32 byte lowercase hex. Text MUST is the same as original watch, event_json MUST is the original signature byte with operation_nonce and cannot be resigned.

source_digest = SHA256 (JCS ([" Purity/SignetPublicPrivateSource/v1 ", wallet_id, JCS (vault), JCS (all journal slot and iv/complete Ciphertext or true)). All journal/ protocol lines/sources are secured within the protocol lock. Add prepared with stict vaulters+funding atoms CAS, reserve UTF8(event_json). leftth* 8 + 8192 zero characters, Sealed UTC and rest. Only after the service is completed can the CAS check correctly prepared and complete journal be called. Complete strict validation of original inner, external signature/author/mailbox/key_id /nonce/duration, Native all fields/false tags and pre-sized size, and re-spect submits Sealed, complete Native original and secure UTC and clears the resterve.

Budget remains 16 MiB/ 4096 Line. No old originals may be trimmed. UTC and single-sharp total budget 30 seconds, cut to original inner economy, predated <Deadline. Failure occurs before initial submission. Native/finished retention of prepared unknown intent, MUST NOT automatically reencapturing. Following reading Sealed MUST to validate the original history, current delivery is also valid. Visible retrying is exactly the same inner and uuter, without generating new secret. Getter can read only after expiry, not renewable.

## Shared transport, independent history

The signature of PUBLIC is still being packaged by the PRIVATE and delivered by mailbox, not a public event. Send independent approval = SEND_SIGNET_PUBLIC_RECEIPT_PRIVATE freeze complete inner/ uter, original pier/mailbox, original approval period, user play list, existing public delivery history and publication_authorized=file. No previous privacy, signature or private proposal may be reused for transmission of approval. Full feed cannot be approved manually or the network can wait.

Handshake/mailbox capability, maximum endpoints for shared original transport path 8 ♪ WSS or return to the WS, 3 Second-to-second budget, preintent PUBLISH, accurate original AK, pending/acceded/projected/unknown, complete journal CAS,  65536 character preset, visible same text retry and skip the ACK rules only. Share function MUST distinguishes between schema bykind, and default proposal behaviour maintains. Open channel slot=public-receipt-attempt /{wallet}/{trade}/{attempt_id, format=purity-signet-public-receipt-delivery-v1. Fields are identical to original receipt-delivery and add publicization_authorized=false, maximum 64 rows pertrade. AcK only proved that Relay accepted the PIVATE, not publicly issued approval or a written deal.

Incoming MUST authentication by original signature/HPKE and personal integrity. Direct entrance = nulll. Slot=peer-public-receipt/{wallet}/{trade}/{event_id}, format=purity-signet-peer-public-receipt-v1. Fields are the same as original peer-receipt and public_authorized=false, claim is a plain public signed declaration. Maximum 32 event_id per trade, maximum 16 per observation, and retention of complete uuter, received UTC and source. Common original snapshot to live boundary, cursor, 1024 frame/32 MiB (excess events dropped), cancellation/expiration and capacity rules. Two corridors must not mischaracterise another legitimate type as a `book'.

Same inner event_id as uuter+ and relay (or direct) are not counted. Dorelay or different uuter keep independent sources. The first inner original is retained for different legitimate aux signatures, each of which still requires re-certification of decryption at the original received UTC and must be consistent with the claim except bytes of aninner signature. Script writes all the stationary logs, without half an observation, without covering the original history. Getter re-certify all originals, sources, original ownership and original time. The history of public signatures is still not a current chain of facts.

## Current Double-Sign Check & Restore

Review MUST selects the original of the person that has designated signatured and authenticate the person-public event_id, calling the original reviewSwapReceiptPair of Native: original contract, personal isolation/twink funds and exchange signatures, current risk/tip, two valid signatures currently, same receipt_id and complete body to be independently validated. Valid signature but must be rejected by error chain/restructured declaration. Read the selected side of the line and each other's endurance, byte unchanged, UTC's no retreat, total single-modular 30 seconds and original proof time limits still in effect before returning to read-only review with local_public_events_id/peer_public_event_id and two original ones_json, publication_authorized = false. The two signatures are not a double-linking certificate.

Create or take the private sealed package with open signatures MUST before certifying that this exchange has been held in secret delivery and binding its original envelope. When missing original or bound mismatch MUST Refusal to re-encaptify and send, and keep the original delivery record.

Full encrypted backup of MUST maintains prepared/sealed caches, all delivery status and pier public statements/sources. CDL read-only. A copy of the recovery quarantine must reject sealing, sending, direct receipt and subscription without automatically re-signing/re-sealing/re-sending or activation. All eightfalse tags are maintained with publicisation_authorized=false without change of funds, READY, inventory, suspension or restoration of permission.

Independent public release of approvals/general publicising interfaces are not yet connected. Future third-party price indexes must verify the original agreement and identity/HTLC key binding, double-marking and double-chain current settlement to reload and process reorganization as previously funded outpoint paper. No single, double, private delivery of AK or stored historical body directly count to the trade.

## Verify Border

Native freezes the mutually encapsulated vector, Node opens independent HPKE, JCS/incident signature check and passes the actual derivative ownership of both parties through four side/Initiator configurations. Browser ' s current chain certificate/signing combination still visible model. Real Native Envelope, Personal Origin, HPKE Authentication, History Validation, AEAD, Web Locks, complete graphjournal CAS, Cold in isolation from complete encryption to resume actual execution. Current UTC Double Local Relay Test explicitly re-sign the test storage statement, without generating new real current chain settlement certificates or privacy clearances and without adjusting production time/risk rules. Test not to provide publicly available Signet funds or fully funded credit restoration, Phase8 – 9 remain open.

I'll see you on the independent double-marked general event.[Public double-marked receipts issuedv1](signet-publication-v1.md). The document is signed/privately transferred without a substitute for public release approval, and the public interface remains open.
