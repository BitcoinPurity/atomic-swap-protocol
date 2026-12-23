use crate::{
    recovery_authorization::{fields, hash, number},
    transactions::decode,
};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid unreleased private transport history")
}
fn source(value: &Value) -> Result<(), JsValue> {
    fields(value, &["relay_url", "subscription_id", "cursor"])?;
    crate::order_messages::validate_private_relay_endpoint(
        value["relay_url"].as_str().ok_or_else(invalid)?,
    )?;
    for (field, max) in [("subscription_id", 64), ("cursor", 128)] {
        let text = value[field].as_str().ok_or_else(invalid)?;
        if text.is_empty() || text.len() > max || !text.bytes().all(|b| (0x21..=0x7e).contains(&b))
        {
            return Err(invalid());
        }
    }
    Ok(())
}

pub(super) fn validate(
    snapshot: &Value,
    context: &str,
    actor: &str,
    now: u64,
) -> Result<(), JsValue> {
    let private = &snapshot["private_material"];
    let runtime = &snapshot["runtime"];
    let ctx: Value = decode(context)?;
    let peer_leg = if snapshot["state"]["role"] == "Initiator" {
        "second"
    } else {
        "first"
    };
    let peer = &ctx[if ctx["order"]["author_pubkey"] == actor {
        "take"
    } else {
        "order"
    }]["author_pubkey"];
    let own_ready: Value = decode(runtime["local_ready_json"].as_str().ok_or_else(invalid)?)?;
    let ready_id = format!(
        "{}:READY",
        own_ready["event_id"].as_str().ok_or_else(invalid)?
    );
    let contact = &ctx[if ctx["order"]["author_pubkey"] == actor {
        "take"
    } else {
        "order"
    }]["payload"]["contact"];
    let attempts: Vec<_> = private
        .as_object()
        .ok_or_else(invalid)?
        .iter()
        .filter(|(k, _)| k.starts_with("private_relay_attempt_"))
        .collect();
    if attempts.len() > 128 {
        return Err(invalid());
    }
    for (name, saved) in attempts {
        let request = name
            .strip_prefix("private_relay_attempt_")
            .ok_or_else(invalid)?;
        hash(&Value::String(request.into()))?;
        fields(
            saved,
            &[
                "format",
                "action_id",
                "request_id",
                "relay_url",
                "outer_json",
                "started_at_utc",
            ],
        )?;
        let started = number(&saved["started_at_utc"])?;
        let outer = saved["outer_json"].as_str().ok_or_else(invalid)?;
        if saved["format"] != "purity-browser-private-send-v1"
            || saved["action_id"] != ready_id
            || saved["request_id"] != request
            || started > now
            || started > number(&private["terminal_controls"]["ABORT"]["prepared_at_utc"])?
            || outer.len() > 32768
        {
            return Err(invalid());
        }
        crate::order_messages::validate_private_relay_endpoint(
            saved["relay_url"].as_str().ok_or_else(invalid)?,
        )?;
        let verified = purity_wire::verify(
            outer.as_bytes(),
            purity_wire::VerifyTime {
                now: started,
                future_tolerance: 0,
            },
        )
        .map_err(|_| invalid())?;
        let event = verified.value();
        if event["message_type"] != "PRIVATE"
            || event["author_pubkey"] != actor
            || event["network_context"] != ctx["order"]["network_context"]
            || event["nonce"] != request
            || event["created_at"] != own_ready["created_at"]
            || event["expires_at"] != own_ready["expires_at"]
            || event["payload"]["recipient_mailbox"] != contact["recipient_mailbox"]
            || event["payload"]["recipient_key_id"] != contact["recipient_key_id"]
        {
            return Err(invalid());
        }
        if let Some(delivery) = runtime.get(format!("private_relay_delivery_{request}")) {
            fields(delivery, &["status", "code", "observed_at_utc"])?;
            let observed = number(&delivery["observed_at_utc"])?;
            let code = delivery["code"].as_str().ok_or_else(invalid)?;
            if !matches!(
                delivery["status"].as_str(),
                Some("accepted" | "rejected" | "unknown")
            ) || code.is_empty()
                || code.len() > 64
                || !code.bytes().all(|b| (0x21..=0x7e).contains(&b))
                || observed < started
                || observed > now
                || (delivery["status"] == "accepted"
                    && (observed >= number(&event["expires_at"])?
                        || !snapshot["outbox"]
                            .as_array()
                            .ok_or_else(invalid)?
                            .iter()
                            .any(|a| a["action_id"] == ready_id && a["acknowledged"] == true)))
            {
                return Err(invalid());
            }
        }
    }
    for name in runtime.as_object().ok_or_else(invalid)?.keys() {
        if let Some(request) = name.strip_prefix("private_relay_delivery_") {
            if private
                .get(format!("private_relay_attempt_{request}"))
                .is_none()
            {
                return Err(invalid());
            }
        }
    }
    for kind in ["ready", "funding_notice", "abort"] {
        let record_name = format!("private_peer_{kind}");
        let sources_name = format!("private_{kind}_sources");
        let Some(saved) = private.get(&record_name) else {
            if runtime.get(&sources_name).is_some() {
                return Err(invalid());
            }
            continue;
        };
        let key = private["negotiation_keys"]["encryption_key_hex"]
            .as_str()
            .ok_or_else(invalid)?;
        let raw = saved["inner_event_json"].as_str().ok_or_else(invalid)?;
        let outer = saved["outer_event_json"].as_str().ok_or_else(invalid)?;
        let received = number(&saved["received_at_utc"])?;
        if received > now || raw.len() > 32768 || outer.len() > 32768 {
            return Err(invalid());
        }
        let at = received.to_string();
        let opened = match kind {
            "ready" => {
                crate::private_intake::open_browser_peer_ready(context, actor, outer, key, &at)?
            }
            "funding_notice" => crate::private_intake::open_browser_peer_funding_notice(
                context, actor, outer, key, &at,
            )?,
            "abort" => {
                crate::private_intake::open_browser_peer_abort(context, actor, outer, key, &at)?
            }
            _ => unreachable!(),
        };
        let expected: Value = decode(&opened)?;
        let mut names: Vec<_> = expected
            .as_object()
            .ok_or_else(invalid)?
            .keys()
            .map(String::as_str)
            .collect();
        names.extend(["outer_event_json", "first_source", "received_at_utc"]);
        fields(saved, &names)?;
        let inner: Value = decode(raw)?;
        let opened_inner: Value =
            decode(expected["inner_event_json"].as_str().ok_or_else(invalid)?)?;
        if inner != opened_inner
            || expected
                .as_object()
                .ok_or_else(invalid)?
                .iter()
                .any(|(k, v)| k != "inner_event_json" && saved[k] != *v)
        {
            return Err(invalid());
        }
        match kind {
            "ready" => {
                if snapshot["state"]["peer_ready"] != true
                    || runtime["peer_ready_json"]
                        .as_str()
                        .map(decode::<Value>)
                        .transpose()?
                        .as_ref()
                        != Some(&inner)
                    || received > number(&private["terminal_controls"]["ABORT"]["prepared_at_utc"])?
                {
                    return Err(invalid());
                }
            }
            "funding_notice" => {
                if expected["sender_pubkey"] != *peer || expected["leg"] != peer_leg {
                    return Err(invalid());
                }
                let ready = inner["payload"]["ready_events"]
                    .as_array()
                    .ok_or_else(invalid)?;
                let own = ready
                    .iter()
                    .find(|v| v["author_pubkey"] == actor)
                    .ok_or_else(invalid)?;
                if *own
                    != decode::<Value>(runtime["local_ready_json"].as_str().ok_or_else(invalid)?)?
                {
                    return Err(invalid());
                }
                if let Some(saved_ready) = runtime.get("peer_ready_json") {
                    let other = ready
                        .iter()
                        .find(|v| v["author_pubkey"] == *peer)
                        .ok_or_else(invalid)?;
                    if *other != decode::<Value>(saved_ready.as_str().ok_or_else(invalid)?)? {
                        return Err(invalid());
                    }
                }
            }
            "abort" => {
                if number(&inner["created_at"])? < number(&ctx["accept"]["created_at"])?
                    || !runtime["watch_pause_causes"]
                        .as_array()
                        .ok_or_else(invalid)?
                        .iter()
                        .any(|v| v["reason"] == "PEER_ABORT")
                {
                    return Err(invalid());
                }
            }
            _ => unreachable!(),
        }
        let first = &saved["first_source"];
        source(first)?;
        let sources = runtime[&sources_name].as_object().ok_or_else(invalid)?;
        if sources.is_empty()
            || sources.len() > 8
            || !sources.contains_key(first["relay_url"].as_str().ok_or_else(invalid)?)
        {
            return Err(invalid());
        }
        for (url, progress) in sources {
            fields(
                progress,
                &[
                    "subscription_id",
                    "cursor",
                    "inner_event_id",
                    "outer_event_id",
                    "observed_at_utc",
                ],
            )?;
            source(
                &json!({"relay_url":url,"subscription_id":progress["subscription_id"],"cursor":progress["cursor"]}),
            )?;
            hash(&progress["outer_event_id"])?;
            let observed = number(&progress["observed_at_utc"])?;
            if progress["inner_event_id"] != expected["inner_event_id"]
                || observed < received
                || observed > now
            {
                return Err(invalid());
            }
        }
    }
    Ok(())
}
