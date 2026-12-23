use super::{decode, integer, invalid, signet_session_mailbox, signet_swap_ownership, Context};
use purity_wire::{verify, VerifiedEvent, VerifyTime};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(tag = "message_type", deny_unknown_fields)]
enum Draft {
    #[serde(rename = "ABORT")]
    Abort {
        phase: String,
        reason_code: String,
        known_transactions: Vec<Value>,
        expires_at: String,
    },
    #[serde(rename = "ABORT_ACK")]
    Ack {
        peer_abort_json: String,
        expires_at: String,
    },
}

fn claims_valid(event: &Value, local: bool) -> bool {
    if event["message_type"] == "ABORT_ACK" {
        return !local || event["payload"]["stopped_actions"] == json!([]);
    }
    let Some(entries) = event["payload"]["known_transactions"].as_array() else {
        return false;
    };
    let keys: Option<Vec<_>> = entries
        .iter()
        .map(|e| Some((e["leg"].as_str()?, e["txid"].as_str()?, e["kind"].as_str()?)))
        .collect();
    entries.len() <= 64 && keys.is_some_and(|keys| keys.windows(2).all(|pair| pair[0] < pair[1]))
}

pub(crate) fn checked_control(
    context: &Context,
    ownership: &Value,
    raw: &str,
    local: bool,
) -> Result<VerifiedEvent, JsValue> {
    let value: Value = decode(raw)?;
    let at = purity_wire::uint(&value["created_at"]).map_err(|_| invalid())?;
    let expiry = purity_wire::uint(&value["expires_at"]).map_err(|_| invalid())?;
    let accepted = context
        .checked_original_time()
        .map_err(|_| invalid())?
        .ok_or_else(invalid)?;
    if at < accepted
        || at > integer(&context.now_utc)?
        || !expiry
            .checked_sub(at)
            .is_some_and(|life| (1..=3600).contains(&life))
    {
        return Err(invalid());
    }
    let event = verify(
        raw.as_bytes(),
        VerifyTime {
            now: at,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    let peer = if ownership["party"] == "maker" {
        &context.take
    } else {
        &context.order
    };
    let author = if local {
        &ownership["local_author_pubkey"]
    } else {
        &peer["author_pubkey"]
    };
    if !matches!(event.kind(), "ABORT" | "ABORT_ACK")
        || value["author_pubkey"] != *author
        || value["network_context"] != context.order["network_context"]
        || value["payload"]["trade_id"] != ownership["trade_id"]
        || value["payload"]["agreement_id"] != ownership["agreement_id"]
        || !claims_valid(&value, local)
        || purity_wire::canonical(event.value()).map_err(|_| invalid())? != raw.as_bytes()
    {
        return Err(invalid());
    }
    Ok(event)
}

fn prepare(
    seed: &[u8],
    nonce: &[u8; 32],
    context: &Context,
    draft_json: &str,
    event_nonce: &str,
) -> Result<Value, JsValue> {
    if *nonce == [0; 32] || *crate::wallet_signer::encoded(event_nonce)? == [0; 32] {
        return Err(invalid());
    }
    let (_, ownership) = signet_swap_ownership(seed, nonce, context)?;
    let draft: Draft = decode(draft_json)?;
    let (kind, expires, mut payload) = match draft {
        Draft::Abort {
            phase,
            reason_code,
            known_transactions,
            expires_at,
        } => (
            "ABORT",
            expires_at,
            json!({"phase":phase,"reason_code":reason_code,"known_transactions":known_transactions}),
        ),
        Draft::Ack {
            peer_abort_json,
            expires_at,
        } => {
            let peer = checked_control(context, &ownership, &peer_abort_json, false)?;
            if peer.kind() != "ABORT" {
                return Err(invalid());
            }
            (
                "ABORT_ACK",
                expires_at,
                json!({"abort_id":peer.id(),"stopped_actions":[]}),
            )
        }
    };
    let now = integer(&context.now_utc)?;
    if !integer(&expires)?
        .checked_sub(now)
        .is_some_and(|life| (1..=3600).contains(&life))
    {
        return Err(invalid());
    }
    payload["trade_id"] = ownership["trade_id"].clone();
    payload["agreement_id"] = ownership["agreement_id"].clone();
    let body = json!({"protocol":"purity-swap","protocol_version":"1","message_type":kind,
        "network_context":context.order["network_context"],"author_pubkey":ownership["local_author_pubkey"],
        "created_at":context.now_utc,"expires_at":expires,"nonce":event_nonce,"extensions":[],"payload":payload});
    purity_wire::validate_unsigned(
        &body,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    if !claims_valid(&body, true) {
        return Err(invalid());
    }
    Ok(body)
}

#[wasm_bindgen]
pub fn prepare_signet_swap_control(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    draft_json: &str,
    event_nonce: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    let body = prepare(
        &seed,
        &nonce,
        &decode(context_json)?,
        draft_json,
        event_nonce,
    )?;
    Ok(json!({"body":body,"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
        "recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}).to_string())
}

#[wasm_bindgen]
pub fn sign_signet_swap_control(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    draft_json: &str,
    event_nonce: &str,
    aux: Vec<u8>,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let aux = Zeroizing::new(aux);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    let context: Context = decode(context_json)?;
    let body = prepare(&seed, &nonce, &context, draft_json, event_nonce)?;
    let key =
        crate::wallet::signet_swap_identity_key(&seed, &*context.signet_identity_nonce(&nonce)?)?;
    let signed = purity_wire::sign(
        body,
        &key,
        aux.as_slice().try_into().map_err(|_| invalid())?,
        VerifyTime {
            now: integer(&context.now_utc)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    String::from_utf8(purity_wire::canonical(signed.value()).map_err(|_| invalid())?)
        .map_err(|_| invalid())
}

fn summary(ownership: &Value, event: &VerifiedEvent) -> Result<Value, JsValue> {
    let canonical =
        String::from_utf8(purity_wire::canonical(event.value()).map_err(|_| invalid())?)
            .map_err(|_| invalid())?;
    Ok(
        json!({"format":"purity-signet-swap-control-v1","trade_id":ownership["trade_id"],"agreement_id":ownership["agreement_id"],
        "local_author_pubkey":ownership["local_author_pubkey"],"local_role":ownership["role"],"message_type":event.kind(),
        "inner_event_id":event.id(),"inner_event_json":canonical,"abort_reference_authenticated":false,"funds_authorized":false,"broadcast_authorized":false,
        "secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}),
    )
}

#[wasm_bindgen]
pub fn verify_signet_swap_control(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    inner_json: &str,
    local: bool,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let context: Context = decode(context_json)?;
    let (_, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let event = checked_control(&context, &ownership, inner_json, local)?;
    Ok(summary(&ownership, &event)?.to_string())
}

#[wasm_bindgen]
pub fn verify_signet_swap_control_ack(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    abort_json: &str,
    ack_json: &str,
    local: bool,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let context: Context = decode(context_json)?;
    let (_, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let abort = checked_control(&context, &ownership, abort_json, !local)?;
    let ack = checked_control(&context, &ownership, ack_json, local)?;
    if abort.kind() != "ABORT"
        || ack.kind() != "ABORT_ACK"
        || ack.value()["payload"]["abort_id"] != abort.id()
        || purity_wire::uint(&ack.value()["created_at"]).map_err(|_| invalid())?
            < purity_wire::uint(&abort.value()["created_at"]).map_err(|_| invalid())?
    {
        return Err(invalid());
    }
    let mut result = summary(&ownership, &ack)?;
    result["abort_reference_authenticated"] = true.into();
    Ok(result.to_string())
}

#[wasm_bindgen]
pub fn seal_signet_swap_control(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    inner_json: &str,
    entropy: Vec<u8>,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let entropy = Zeroizing::new(entropy);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    let context: Context = decode(context_json)?;
    if *nonce == [0; 32] || entropy.len() != 96 || entropy[..32].iter().all(|&b| b == 0) {
        return Err(invalid());
    }
    let (_, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let signed = checked_control(&context, &ownership, inner_json, true)?;
    let now = integer(&context.now_utc)?;
    verify(
        inner_json.as_bytes(),
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    signet_session_mailbox(&seed, &nonce, &context, &ownership)?;
    let peer = if ownership["party"] == "maker" {
        &context.take
    } else {
        &context.order
    };
    let key =
        crate::wallet::signet_swap_identity_key(&seed, &*context.signet_identity_nonce(&nonce)?)?;
    let outer = purity_wire::seal_private(
        &signed,
        &peer["payload"]["contact"],
        purity_wire::SealKeys {
            signing_key: &key,
            nonce: entropy[..32].try_into().map_err(|_| invalid())?,
            entropy: entropy[32..64].try_into().map_err(|_| invalid())?,
            aux: entropy[64..].try_into().map_err(|_| invalid())?,
        },
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    String::from_utf8(purity_wire::canonical(outer.value()).map_err(|_| invalid())?)
        .map_err(|_| invalid())
}

#[wasm_bindgen]
pub fn inspect_signet_peer_swap_control(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    outer_json: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let context: Context = decode(context_json)?;
    let (_, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let mailbox = signet_session_mailbox(&seed, &nonce, &context, &ownership)?;
    let encoded = Zeroizing::new(hex::encode(mailbox.as_slice()));
    let (_, outer, inner) = crate::private_intake::opened_peer(
        context_json,
        ownership["local_author_pubkey"]
            .as_str()
            .ok_or_else(invalid)?,
        outer_json,
        &encoded,
        &context.now_utc,
    )?;
    if !matches!(inner.kind(), "ABORT" | "ABORT_ACK") {
        return Ok("null".into());
    }
    let canonical =
        String::from_utf8(purity_wire::canonical(inner.value()).map_err(|_| invalid())?)
            .map_err(|_| invalid())?;
    let checked = checked_control(&context, &ownership, &canonical, false)?;
    let mut result = summary(&ownership, &checked)?;
    result["outer_event_id"] = outer.id().into();
    Ok(result.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn claims_require_strict_tuple_order_and_receipt_only_local_ack() {
        let a = json!({"leg":"first","txid":"aa","kind":"funding"});
        let b = json!({"leg":"second","txid":"bb","kind":"funding"});
        assert!(claims_valid(
            &json!({"message_type":"ABORT","payload":{"known_transactions":[a,b]}}),
            true
        ));
        assert!(!claims_valid(
            &json!({"message_type":"ABORT","payload":{"known_transactions":[b,a]}}),
            true
        ));
        assert!(!claims_valid(
            &json!({"message_type":"ABORT","payload":{"known_transactions":[a,a]}}),
            false
        ));
        assert!(claims_valid(
            &json!({"message_type":"ABORT_ACK","payload":{"stopped_actions":[]}}),
            true
        ));
        let advisory =
            json!({"message_type":"ABORT_ACK","payload":{"stopped_actions":["BROADCAST_FUNDING"]}});
        assert!(!claims_valid(&advisory, true));
        assert!(claims_valid(&advisory, false));
    }
}
