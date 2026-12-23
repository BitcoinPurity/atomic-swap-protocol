# Browser funding fee templates

These experimental local regtest APIs are prerequisites for the full [funding lifecycle](funding.md). They MUST NOT decide termination, approve replacement, assert a current UTXO or fee rate, release inventory, publish a funding notice or reactivate a recovery journal. The subsequent coordinator MUST establish the current chain, cutoff, termination/secret, package, approval, persistence and writer gates before publishing any candidate. Mainnet MUST remain disabled.

## Historical source

Both `build_browser_funding_fee(context_json,funding_request_json,local_author,frozen_at_utc,parameters_json)` and `finalize_browser_funding_fee(...,unsigned_tx_hex,signatures_json)` MUST first apply the existing strict `validate_frozen_browser_funding` to the original signed agreement, exact local actor, historical READY pair, native P2WPKH prevouts, input signatures, owned change and exact funding bytes. Historical validation MUST NOT renew the READY expiry or funding cutoff. The selected leg and chain profile MUST come from this validated source; the requested operation name MUST NOT select another leg.

Parameters MUST be one of the following strict objects, with canonical decimal strings and no numeric tokens, duplicate or unknown fields:

- `{kind:"CANCEL",fee_sat,fee_cap,min_fee_increment_sat,return_script}`.
- `{kind:"CPFP",fee_sat,fee_cap,min_net_amount}`.

`0 < fee_sat <= fee_cap <= approved asset max_money` MUST hold. Cancellation uses a separately chosen local recovery cap; a peer's funding cap MUST NOT silently substitute for that cap. All amounts and sums MUST use checked integer arithmetic.

A CANCEL template MUST spend every original funding input, in its original order, with version 2, locktime zero, empty scriptSig/witness and sequence `fffffffd`. It MUST have exactly one output, to a P2WPKH script owned by one of those input keys. The return amount MUST be at least the approved dust floor (at least 546 atoms). The positive `min_fee_increment_sat` MUST increase the fee over the original funding fee. The primitive does not account for later conflicting descendants or previous cancel candidates; current package/lineage policy remains mandatory before signing or sending.

A CPFP template MUST spend only vout 1 of the exact validated parent, the mandatory P2WPKH change. It MUST return to that same script, with version 2, locktime zero, empty scriptSig/witness and sequence `fffffffd`. Its positive fee MUST not exceed the local cap, and the output MUST meet `min_net_amount`, which MUST be at least the approved dust floor. It MUST NOT spend the HTLC or modify the parent. A template is not permission to newly broadcast a child after the leg's funding cutoff.

## Public signing material

The shared core APIs `funding_cancel_sighashes` and `cpfp_sighash` MUST apply the same full-template, amount, fee, sequence and ownership checks as the native signers before returning BIP143 SIGHASH_ALL digests. Native callback signers MUST call those checks before invoking a signer, and MUST still independently verify each returned compressed-key, low-S DER ECDSA SIGHASH_ALL signature.

The template result format is `purity-browser-funding-fee-template-v1`. It contains the exact parameters, trade_id, agreement_id, local_author_pubkey, leg, chain_profile, frozen_funding_txid, frozen_funding_wtxid, frozen_funding_fee_sat, frozen_funding_vsize, max_vsize, unsigned_tx_hex, txid, fee_sat, fee_cap and ordered sign_requests. Each sign request is exactly `{input_index,pubkey,sighash_hex,sighash_type:"ALL",prevout:{txid,vout,amount_sat,script_pubkey}}` with decimal string integers. The result MUST contain neither private keys nor a swap secret. A local/external signer MUST rebuild and inspect the parent/template and committed parameters; it MUST NOT treat a digest alone as authorization or use unverified claimed prevout amounts as chain evidence.

Finalization MUST independently rebuild the template. The supplied unsigned hex MUST equal its canonical serialization exactly. `signatures_json` MUST be an ordered array of exact `{pubkey,signature_hex}` objects, one per sign request. Signature hex includes the `01` SIGHASH_ALL byte. Key identity, count, DER, low-S and every signature digest MUST be verified before witness assembly. Empty/missing/extra signatures, changed templates and non-ALL signatures MUST fail.

The final result format is `purity-browser-funding-fee-candidate-v1`, preserving the template fields and adding signed_tx_hex, wtxid and vsize. Both results MUST set funds_authorized, broadcast_authorized, secret_exposure_authorized and recovery_reactivated to false. Neither API accesses a chain service or signer, persists an action, or broadcasts. Full encrypted candidate lineage, fresh policy review, explicit local approvals, subsequent observation and recovery remain required; a CANCEL candidate or mempool result is never proof that funding can no longer confirm.

`frozen_funding_fee_sat` MUST be independently computed from checked original prevout/output sums; `frozen_funding_vsize` MUST use exact original signed bytes. `max_vsize` MUST cover a complete native P2WPKH witness for every template input (73-byte signature including sighash byte and 33-byte compressed key), including witness marker/flag and vector length overhead. A finalized candidate MUST NOT exceed this conservative size. Current preparation and protected encrypted staging are specified separately in [browser-funding-fee-runtime](browser-funding-fee-runtime.md); these primitive APIs remain permission-free.
