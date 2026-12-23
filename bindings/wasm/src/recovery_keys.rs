use crate::transactions::{decode, Context};
use purity_swap::{recovery_key_commitment, RecoveryKeyProof, Role};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser recovery ownership proof")
}
pub(super) fn commitment(context: &str, actor: &str) -> Result<Value, JsValue> {
    let context: Context = decode(context)?;
    let agreement = context.agreement()?;
    let terms = agreement.validated().terms();
    let maker = terms["maker_pubkey"] == actor;
    let taker = terms["taker_pubkey"] == actor;
    if maker == taker {
        return Err(invalid());
    }
    let role = if (terms["initiator_party"] == "maker") == maker {
        Role::Initiator
    } else {
        Role::Participant
    };
    Ok(json!({"format":"purity-browser-recovery-keys-v1",
        "trade_id":agreement.validated().trade_id(),"agreement_id":agreement.validated().agreement_id(),
        "role":role,"keys":recovery_key_commitment(&agreement,role),
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false}))
}

#[wasm_bindgen]
pub fn browser_recovery_key_commitment(context: &str, actor: &str) -> Result<String, JsValue> {
    Ok(commitment(context, actor)?.to_string())
}

#[wasm_bindgen]
pub fn verify_browser_recovery_key_proof(
    context: &str,
    actor: &str,
    challenge: &str,
    proof: &str,
) -> Result<String, JsValue> {
    if challenge.len() != 64
        || !challenge
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    let mut value = commitment(context, actor)?;
    let proof: RecoveryKeyProof = decode(proof)?;
    proof
        .verify(challenge, &value["keys"])
        .map_err(|_| invalid())?;
    value["context"] = challenge.into();
    value["keys_verified"] = true.into();
    Ok(value.to_string())
}
