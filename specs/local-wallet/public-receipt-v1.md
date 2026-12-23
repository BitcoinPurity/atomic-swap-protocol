# Protected wallet public receipt publication and dispatch v1

Status: local regtest wallet publication/dispatch API subtask verified; complete Phase8–9 and mainnet unapproved.

The original active wallet watch exposes `stagePublicReceiptPublication({parameters,approve})`, `sendPublicReceipt(relay_urls,{action_id,parameters,approve})` and `getPublicReceiptHistory()`. These interfaces MUST NOT accept private keys, arbitrary signed events or caller-created chain proofs.

## Separate authority and persistence

Public receipt signing consent MUST NOT authorize publication. Publication staging MUST NOT authorize relay dispatch. Before publication approval, the original SDK MUST produce a current Native dual-chain receipt proof and exact signed event. The wallet MUST verify its original completed public signature record, created origin and current negotiation/wallet binding. `AUTHORIZE_PUBLIC_RECEIPT_PUBLICATION` MUST separately bind event/proof/session/binding and the original 30-second UTC/monotonic action deadline.

The wallet MUST strictly persist an encrypted `purity-local-wallet-public-receipt-grant-v1` publish grant before the SDK protected publication CAS. Only the original SDK may enqueue the existing event; it MUST NOT re-sign or renew expiry. Refusal MUST produce no grant/queue. A late SDK failure MUST retain the last durable wallet grant, signature and any committed queue; stores are not atomic. No automatic retry is authorized.

Dispatch MUST require a wallet publish grant for the exact original event and an independently current SDK/Native dispatch proof. `SEND_PUBLIC_RECEIPT` approval MUST bind exact event/proof, 1..4 distinct canonical relay URLs and original deadline. The wallet MUST strictly save a send grant before the original SDK send attempt and before network publication. Remote relays MUST use WSS; loopback WS is allowed for tests.

Captured asynchronous wallet sourceGuard MUST cover current wallet/negotiation/origin/signature/grant evidence through SDK revalidation and CAS, before connections and each PUBLISH. The SDK MUST retain fixed-path dual-chain confirmation/reorg checks, its 30-second overall budget and at most 3 seconds per relay. Budgets MUST NOT be renewed by later reviews. Interrupted outcomes MAY retain original observed result prefixes without new authority; failed source checks MUST reject the caller and preserve the last committed records.

## Accurate acknowledgements and history

An already-acknowledged event MUST NOT open new connections or create another attempt. An active wallet may return its authenticated historical endpoint results without new approval or grant. Only requested relays with actual saved accepted results may be reported already_acknowledged; others MUST remain unknown. This is historical transport evidence, not a fresh chain assessment.

`getPublicReceiptHistory` MUST authenticate the wallet's encrypted grants, original completed public signatures and Native publication/attempt/outcome histories. Cold watches MAY read these records but MUST reject new publication or dispatch before approval/network access. Output MUST omit keys/secret/private snapshot and keep funds, broadcast, secret exposure, inventory release, recovery reactivation and receipt publication permissions false.

A public event signed by one party MUST NOT count as a completed trade record or price-index entry. Peer public intake, independent pair/current-chain verification and user-facing receipt controls remain separate flows.
