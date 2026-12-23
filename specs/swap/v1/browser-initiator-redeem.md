# Browser Initiator public-secret second-leg plan

Status: local Native contract; browser reader/writer integration and actual recovery acceptance remain open. This does not change wire messages or approve mainnet.

## Fixed role and public source

`BrowserInitiatorRedeemPlan(context, own_first_request, owner_json, public_knowledge, second_notice, parameters_json, owned_second_scan, now_utc)` MUST validate the signed agreement and original frozen first funding. Owner MUST contain exactly `local_author_pubkey` and `frozen_at_utc`. The author MUST be the agreement's Initiator, regardless of BUY/SELL or maker/taker.

Public knowledge MUST be an exact independently rebuilt `purity-browser-mempool-preimage-v1` or `purity-browser-funding-spend-v1` record for the Initiator's original first funding. Its preimage MUST be exactly 32 bytes and match the agreement's SHA256 hash. A local private secret, exposure marker, peer assertion or Participant second-leg record MUST NOT substitute for this evidence. Source-chain disappearance or reorg MUST NOT require a fresh source read or erase previously verified public knowledge. This API MUST NOT be used to authorize first revelation.

The separately supplied signed second FUNDING_NOTICE MUST bind the second outpoint, author, trade/agreement, network context, amount and full agreed script hash. Its READY events MUST exactly equal the original first funding request's `initiator_ready` and `participant_ready`, in that order. Historical validation MUST use the saved notice, not mutable peer summaries. Notice creation MUST precede the signed second funding cutoff and MUST NOT exceed the plan preparation UTC; it MAY occur after the first funding freeze.

## Target, policy and signer

Parameter, target schema, numeric bounds, positive unspent scan, fee/cap/minimum-payout checks, signed risk minima, checked MTP budgets, explicit refund-race selection, expiry and signature rules MUST follow [Participant public-secret protection](browser-participant-redeem.md), applied to the **second** leg, its profile, amount and T2. Native proof MUST come from an owned complete second-outpoint scan. MTP + budget overflow MUST fail even with explicit refund competition. History validation MUST NOT become a current UTXO proof or new permission.

Plan fields MUST be exactly the Participant plan fields, replacing `format` with `purity-browser-initiator-redeem-plan-v1` and `first_notice_event_id` with `second_notice_event_id`. `frozen_funding_txid`/`wtxid` MUST bind the own first transaction. `spend_request_json` MUST select second/redeem. `knowledge_id` MUST use the unchanged canonical tagged digest `Purity/BrowserPublicKnowledge/v1` over the verified own-first public record. The local saved notice MUST be retained separately for history validation.

Plan and signature verification result MUST NOT contain the preimage, public carrier raw or actual redeem witness. SignRequest MUST NOT contain a secret. Native runtime alone MAY assemble the witness after independently verifying the exact template, signature and public secret. Completed record fields MUST match the Participant record schema with `format=purity-browser-initiator-redeem-v1`. All three funds/broadcast/secret-exposure authorization flags MUST remain false.

`validate_browser_initiator_redeem(context, own_first_request, author, frozen_at_utc, public_knowledge, second_notice, record)` MUST rebuild the public evidence, signed notice/READY binding, fixed role, plan, template, signature and complete transaction bytes. Exact record equality MUST be required; altered/unknown fields, foreign role/source/target, impossible widths, out-of-window assembly or authority flags MUST fail. It MUST preserve existing Participant API signatures, plan/record formats and canonical results.

## Runtime work still required

Browser integration MUST atomically retain public knowledge and the observation/control checkpoint, independently validate the saved notice, require live writer ownership, current target-only chain/UTXO/mempool/fee checks and separate staging/signing/broadcast approvals. Any future checkpoint exception MUST preserve inventory, quarantine, prior history and ordinary outbox. A durable exact attempt MUST precede every raw upload. Cold reopen MUST NOT sign or resend automatically. A spent/missing target MUST fail; an existing pending spender still requires separately designed replacement/reconciliation handling. This Native API grants none of these runtime permissions by itself.

Actual second-leg redeem reorg/cold recovery, current fees, source disappearance, journal lineage, checkpoint preservation and both role assignments MUST receive their own browser/Core acceptance before the Phase 7 gate can close.
