use purity_wire::{canonical, nostr, parse_strict, uint, verify, VerifyTime};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Nostr event")
}

fn bytes32(raw: &str) -> Result<[u8; 32], JsValue> {
    hex::decode(raw)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or_else(invalid)
}

/// Wraps a signed event under the given one-time Nostr key and auxiliary randomness.
#[wasm_bindgen]
pub fn nostr_wrap(event_json: &str, key_hex: &str, aux_hex: &str) -> Result<String, JsValue> {
    let value = parse_strict(event_json.as_bytes()).map_err(|_| invalid())?;
    let created = uint(&value["created_at"]).map_err(|_| invalid())?;
    let event = verify(
        &canonical(&value).map_err(|_| invalid())?,
        VerifyTime {
            now: created,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    nostr::wrap(&event, &bytes32(key_hex)?, &bytes32(aux_hex)?)
        .map(|v| v.to_string())
        .map_err(|_| invalid())
}

#[wasm_bindgen]
pub fn nostr_filter(filter_json: &str) -> Result<String, JsValue> {
    let filter = parse_strict(filter_json.as_bytes()).map_err(|_| invalid())?;
    nostr::filter(&filter)
        .map(|v| v.to_string())
        .map_err(|_| invalid())
}

/// Returns the canonical signed event of a received Nostr event that passes
/// every receiver check at `now` and matches the session filter.
#[wasm_bindgen]
pub fn nostr_receive(event_json: &str, filter_json: &str, now: &str) -> Result<String, JsValue> {
    let filter = parse_strict(filter_json.as_bytes()).map_err(|_| invalid())?;
    nostr::filter(&filter).map_err(|_| invalid())?;
    let now = uint(&now.into()).map_err(|_| invalid())?;
    let event = nostr::unwrap(event_json.as_bytes(), now).map_err(|_| invalid())?;
    if !nostr::matches(&filter, &event) {
        return Err(invalid());
    }
    String::from_utf8(canonical(event.value()).map_err(|_| invalid())?).map_err(|_| invalid())
}
