use crate::swap::integer;
use crate::transactions::decode;
use purity_wire::{verify, VerifyTime};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid original Signet ACCEPT signature recovery")
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn recover_signet_accept_signature(
    seed: Vec<u8>,
    order_nonce: &str,
    trade_nonce: &str,
    ledger_json: &str,
    take_json: &str,
    draft_json: &str,
    original_prepared_json: &str,
    event_json: &str,
    adopted_at_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let supplied = purity_wire::parse_local_strict(event_json.as_bytes()).map_err(|_| invalid())?;
    let evaluated = purity_wire::uint(&supplied["created_at"]).map_err(|_| invalid())?;
    if evaluated > integer(adopted_at_utc)? {
        return Err(invalid());
    }
    let signed = verify(
        event_json.as_bytes(),
        VerifyTime {
            now: evaluated,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    if purity_wire::canonical(signed.value()).map_err(|_| invalid())? != event_json.as_bytes() {
        return Err(invalid());
    }
    let at = evaluated.to_string();
    let prepared = crate::signet_negotiation::prepare_signet_accept(
        seed.to_vec(),
        order_nonce,
        trade_nonce,
        ledger_json,
        take_json,
        draft_json,
        supplied["nonce"].as_str().ok_or_else(invalid)?,
        &at,
    )?;
    let original = purity_wire::parse_local_strict(original_prepared_json.as_bytes())
        .map_err(|_| invalid())?;
    let mut body = supplied;
    let object = body.as_object_mut().ok_or_else(invalid)?;
    object.remove("event_id");
    object.remove("signature");
    if original != decode::<Value>(&prepared)? || original["body"] != body {
        return Err(invalid());
    }
    let ledger: Value = decode(ledger_json)?;
    let order: Value = decode(ledger["order_json"].as_str().ok_or_else(invalid)?)?;
    let context =
        json!({"order":order,
        "take":decode::<Value>(take_json)?,"accept":signed.value(),
        "asset_limits":crate::transactions::signet_market_for_context(&order["network_context"])?["asset_limits"],
        "now_utc":at,"maker_identity_nonce":order_nonce})
        .to_string();
    crate::transactions::verify_signet_swap_ownership(seed.to_vec(), trade_nonce, &context)?;
    let after = crate::order_ledger::recover_accept(
        ledger_json,
        take_json,
        event_json,
        original_prepared_json,
        &at,
        adopted_at_utc,
    )?;
    Ok(json!({"format":"purity-signet-accept-signature-recovery-v1",
        "ledger_before_json":ledger_json,"ledger_after_json":after,"event_json":event_json,"event_id":signed.id(),
        "context_json":context,"evaluated_at_utc":at,"adopted_at_utc":adopted_at_utc,
        "signature_time":"not_proved","prior_propagation_possible":true,
        "source_authenticated":false,"history_completeness_proved":false,
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
        "recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}).to_string())
}
