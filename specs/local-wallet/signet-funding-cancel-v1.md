# Signet withdrawal of candidate for original conflict of funds v1

REQ-006 / REQ-009 / TASK-010. Dependency [funding/cancellation Rules](../swap/v1/funding.md) and
[_Other Organiser](signet-swap-controls-v1.md). Add local pure functions only, without changing wre or chain rules.
Publicize the receipt and inspection of actual funds by Signet, extension as required by users.

## Border

Underground MUST Rebuild fixed BTC1/BTC DoubleSignet signed, signed funding and all original inputs, allowing only one ' s original wallet
P2WPKH returns output. It does not read nodes, it does not prove unconfirmation, UtXO is currently available, input quarantines, RBF capability, no counterparty funds,
Failure to disclose secrets, complete sources, prolonged suspensions or external updates. All six permissions MUST are false: funds_authorized,
broadcast_authorized, secret_exposure_authorized, recovery_reactivated, inventory_release_authorized, receipt_authorized.

Sign/ assemble back to the circible bytes of transactions. Caller MUST separately approve and create the original before using lower-level signers
Termination/funds/secret risk door-bargain, stict intent, complete source and current chain evidence. The first step is to make sure that the government will not allow any of the services to be disclosed.
Separately issued approval and current package/RBF/fee check. The candidacy does not constitute such a door-block.
This increment does not take wallet distribution, fee replacement strategy, confirmation of final, inventory release or cancellation of completion status.

## API

```text
prepare_signet_funding_cancel(seed,session_nonce,request_json) -> Template JSON
sign_signet_funding_cancel(seed,session_nonce,request_json,unsigned_tx_hex) -> Candidate JSON
finalize_signet_funding_cancel(request_json,wallet_pubkey,local_author_pubkey,unsigned_tx_hex,signatures_json) -> Candidate JSON
verify_signet_funding_cancel(request_json,wallet_pubkey,local_author_pubkey,signed_tx_hex) -> Candidate JSON
```

The first of these is the identification of the torrent/sign MUST and the original session, the identity, role, two-chain key, secret_hash and marker.
Select the native leg and fix the chain. Seed and derivative key MUST Using original zeroizing path, not return or teleport.
Signer MUST Rebuilds the template itself, does not sign in blindly any Hashi/transaction.
Public finalize/verify only the connection between a given public identity and the signing, not separately certifying that the caller has a wallet or an updated log.
They MUST requested that the local_author_pubkey be signed by the leg funder, wallet_pubkey to regulate the process, and that they should be able to do so.
Its P2WPKH script is equal to the agreed refund_script, and each input from the original funding belongs to the wallet.

## request

Local outer layer request MUST restricted to 1MiB strict JSON. Context/funding/signature messages remain within the original 32KiB ceiling without widening the wrere limit.
All levels MUST reject repetition keys, unknown fields and error types, amount/time MUST is a norm u64 decimal string.

```text
{
 format:"purity-signet-funding-cancel-request-v1",
 funding_context_json, funding_request_json, signed_funding_hex,
 frozen_at_utc, now_utc,
 parameters:{fee_sat,local_fee_cap,min_fee_increment_sat,local_min_net_amount},
 termination: {kind:"LOCAL_ABORT",abort_event_json} | {kind:"CUTOFF_PASSED"}
}
```

Contact and Funding request to re-use original schema. Now_utc MUST in context is not later than frozen_at_utc,
frozen_at_utc MUST No later than this now_utc. All these times are UTC Wall clocks, not chain MTP.
Original funding MUST Revalidation of original READY and funding deadline in frozen_at_utc and validation of full SIGHASH_ALL signature on a case-by-case basis.
Expiry cannot remove the resumption obligation of accepted transactions, certified by their historical signing time.
LOCAL_ABORT MUST is the original contract/network/author ' s standard signature ABORT, not the other party ABORT or ACK.
Reuse termination of authentication time, TTL strict metagroup and signature. The history of ABOT can be used as a local termination.
No new message may be sent as a result. CUTOFF_PASSED MUST requires now_utc > = the contract for payment of this leg is closed,
No substitute for end of leg, no play statement or nodes.
These entries and signatures do not prove that the records are actually durable, chain is unconfirmed or software has consistently complied with the pause.

## Transactions and signatures

MUST Use all original funding inputs and keep them in order. 1...32 Different, non-nul original SegWit v0 P2WPKH input,
No new input, empty scriptSig, version=2, locktime=0, sequence=fffffffd.
MUST Only one output, fixed to the above-mentioned personal wallet script, in the sum of all prevout and less currentee.
Not to join HTLC, other payees, OP_RETURN or additional change.

♪ Fee and cap MUST plus ♪ < = cap < = profile max_money. _ee_increment_sat and local_min_net_amount MUST positive.
See MUST > = former funding actual fees + min_fee_increment_sat. Output MUST > = max (profile dust, 546, local_min_net_amount).
Fees and requirements/reductions MUST checked, spill-off rejection. Recovering the ordinary funding of Cap independent of each other fee_cap.
This is a lower tectonic boundary relative to the original funding, not the current mempool package/all front-loaded replacement offer.
The new code is to be used in the future to replace MUST fees and implement the original norm with a full candidate catalogue, an updated forward, historical minimum increment and current complete conflict packages.
No pre-prime information available on this interface may be used to declare replacement review completed.

prepare MUST returns each input of index, pubkey, prevout, BIP143 sigash and all.
max_vsize MUST By each input 73 Byte Signing Inn and 33 Byte PKC calculation to maintain top level, not using the virtual Witness as a valid signature.
Finalize MUST Recreate the entire template and verify the order of all signatures entered, same wallet public key, strict DER, low S and SIGHASH_ALL.
Excess/Learless Signature Rejected. Verify MUST - I'm not sure.
And execute the same Finalize. Original hex, transaction sequenced, txid, wtxid must be precise and not accept aliases or redundant bytes.

## Output and Summary

Template is formatted as `purity-signet-funding-cancel-template-v1`, containing network=signet, chain/profiles,
trade/agreement/leg/local_author_pubkey / wallet_pubkey, former funding txid/wtxid,
frozen_at_utc / prepared_at_utc, summary of the terminologies (local abort_event_id or native cutoff_utc), parameters,
return_script, fee_sat, net_amount_sat, unsigned_tx_hex/txid, max_vsize, sign_requests and six false privileges.

request_digest = tagged_hash("Purity/SignetFundingCancelRequest/v1",JCS(parsed Request)).
Inner layer context_json/ funding_request_json /abort_event_json is the original string, summarized by precise content commitment.
Caller MUST saves these originals from the original list_json and cannot be re-numbered/rewritten quietly after approval or historical check.
Outer JSON field order/space is grouped by JCS, unknown version or field failed to close.

Candidate changed format to `purity-signet-funding-cancel-candidate-v1`, keep complete Template fields and add
signed_tx_hex/wtxid/actualvsize and signatures (pubkey, signature_hex, end bytes 01).
Reconcile originals of prepare, sign, Finalize, verivy MUST. The original transaction returned contains a communicable signature,
Without private keys, secret or refunds.

All Output MUST Declare that the government is not a party to this law. htlc_refund_watch_required =true.
Whether or not this candidate signs, pre-screens, ACK enters or confirms the original transaction and all candidates must continue to be observed.
If the original funding is in block, the old HTLC and MTP refund path must be maintained. The removal of confirmations will also require retention of gravestones based on risk depth and reorganization assumptions.
This interface does not provide absolute proof that the original transaction will never return, nor release an appointment/stocking, create receipt or restore normal cooperation privileges.
