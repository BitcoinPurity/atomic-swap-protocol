use crate::swap::integer;
use crate::transactions::decode;
use purity_wire::{verify, VerifyTime};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid original Signet REJECT signature recovery")
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn recover_signet_reject_signature(
    seed: Vec<u8>,
    order_nonce: &str,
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
    if signed.kind() != "REJECT"
        || purity_wire::canonical(signed.value()).map_err(|_| invalid())? != event_json.as_bytes()
    {
        return Err(invalid());
    }
    let at = evaluated.to_string();
    let prepared = crate::signet_order_actions::prepare_signet_reject(
        seed.to_vec(),
        order_nonce,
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
    Ok(json!({"format":"purity-signet-reject-signature-recovery-v1",
        "ledger_before_json":ledger_json,"take_id":signed.value()["payload"]["take_id"],
        "event_json":event_json,"event_id":signed.id(),"evaluated_at_utc":at,"adopted_at_utc":adopted_at_utc,
        "inventory_changed":false,"signature_time":"not_proved","prior_propagation_possible":true,
        "source_authenticated":false,"history_completeness_proved":false,
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
        "recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}).to_string())
}
