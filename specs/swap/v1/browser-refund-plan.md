# Browser unsigned refund plan v1

This local WASM/reader contract implements a preparation dependency of restricted recovery. It is not a wire event, signing approval or emergency recovery grant. SettlementTermsV1 and existing signed refund records remain unchanged. Mainnet MUST remain disabled.

## Native interface

`BrowserRefundPlan.from_electrum(context_json, frozen_request_json, actor, frozen_at_utc, parameters_json, source, now_utc)` validates the signed agreement, owned frozen funding and fresh Electrum outpoint and position reports. It binds the funding txid, original and confirmed witness identities, output 0, amount, script, leg, refund identity and chain profile. Electrum MUST report the output as confirmed and available.

`parameters_json` MUST contain exactly `{fee_sat, local_fee_cap, local_min_net_amount}` as canonical decimal strings. Duplicate and unknown fields MUST be rejected. A caller MUST NOT choose the outpoint, branch, destination, chain or secret. The core MUST derive the refund template from the frozen funding and signed terms, enforce the signed and local fee/net limits, and use the required refund locktime and RBF sequence. Chain tip MTP MUST be strictly greater than the refund locktime. Wall-clock UTC MUST NOT substitute for MTP maturity.

`finish(now_utc)` returns the immutable native plan only within its scope. UTC fields are canonical u64 decimal strings. `expires_at_utc = min(funding_observation.expires_at_utc, prepared_at_utc + 30)`. Earlier than preparation or later than expiry MUST fail. A freed native handle MUST NOT remain usable.

## Plan object

The object has exactly these fields:

- `format`: `purity-browser-refund-plan-v1`.
- `frozen_funding_txid`, `frozen_funding_wtxid`, `frozen_at_utc`: authenticated frozen history bindings.
- `parameters_json`: exact input string, independently schema-validated.
- `funding_observation`: the current Electrum-backed funding observation.
- `tip_mtp`, `refund_locktime`: chain-time maturity evidence.
- `spend_request_json`: the derived `{leg, branch:"refund", funding_txid, funding_vout:"0", fee_sat, local_fee_cap, local_min_net_amount}`.
- `template`: the existing public `build_swap_spend` output, containing trade/agreement/chain/asset/leg bindings, unsigned transaction, txid, branch, public secret hash, signing public key and sighash.
- `prepared_at_utc`, `expires_at_utc`: bounded UTC lifetime.
- `funds_authorized`, `broadcast_authorized`, `secret_exposure_authorized`: always false.

The plan MUST NOT contain secret preimages, private keys, signatures, signed transactions or witness data. A serialized or copied plan MUST NOT authorize signing, journal append, sending, reactivation, finality or inventory release.

## Browser reader scope

`BrowserChainBackend.withReviewedRefundPlan(snapshot, context, frozenRequest, actor, frozenAt, parameters, consume, signal?)` accepts its own fresh Electrum snapshot and collects the scoped outpoint and its confirmation position. Before and after the consumer callback it rechecks the tip, freshness, monotonic UTC, cancellation and expiry. It frees the handle when the callback completes or fails. The returned plan and nested records are immutable.

This interface MUST NOT query wallets, invoke signers, write journals/outboxes or broadcast. It does not query the opposite chain. Subsequent recovery authorization MUST separately verify authenticated provenance, current positive outpoint observations and ownership; obtain fresh bounded approval before a secret-free signer request; independently verify the exact returned signature; and persist through a dedicated protected append. Broadcast requires separate fresh authorization. These later runtime operations are not implemented by this preparation API.
