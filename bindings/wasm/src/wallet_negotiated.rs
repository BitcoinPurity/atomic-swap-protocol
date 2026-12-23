use crate::wallet::derive_key;
use crate::wallet_signer::{encoded, profile_ids, validate_wallet_swap_binding};
use bitcoin::hashes::{sha256, Hash};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::{Zeroize, Zeroizing};

fn invalid() -> JsValue {
    JsValue::from_str("invalid owned wallet negotiated swap")
}
fn value(raw: &str) -> Result<Value, JsValue> {
    purity_wire::parse_local_strict(raw.as_bytes()).map_err(|_| invalid())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Private {
    format: String,
    identity_key_hex: String,
    encryption_key_hex: String,
    role: String,
    secret_hex: Option<String>,
}
impl Drop for Private {
    fn drop(&mut self) {
        self.identity_key_hex.zeroize();
        self.encryption_key_hex.zeroize();
        self.secret_hex.zeroize();
    }
}
#[derive(Serialize)]
struct SwapKey {
    chain_profile: String,
    purpose: &'static str,
    key_hex: String,
}
impl Drop for SwapKey {
    fn drop(&mut self) {
        self.key_hex.zeroize();
    }
}
#[derive(Serialize)]
struct NegotiatedMaterial<'a> {
    identity_key_hex: &'a str,
    encryption_key_hex: &'a str,
    swap_keys: Vec<SwapKey>,
    #[serde(skip_serializing_if = "Option::is_none")]
    secret_hex: Option<&'a str>,
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn prepare_wallet_negotiated_swap(
    seed: &str,
    nonce: &str,
    profiles: &str,
    context: &str,
    kind: &str,
    source: &str,
    private_material: &str,
    now: &str,
) -> Result<String, JsValue> {
    let s = encoded(seed)?;
    let n = encoded(nonce)?;
    let input = value(private_material)?;
    if input.get("secret_hex").is_none() {
        return Err(invalid());
    }
    let private: Private = serde_json::from_value(input).map_err(|_| invalid())?;
    let creator = private.role == "Initiator";
    if private.format != "purity-wallet-journal-material-v1"
        || !["Initiator", "Participant"].contains(&private.role.as_str())
        || creator != private.secret_hex.is_some()
    {
        return Err(invalid());
    }
    let hash = private
        .secret_hex
        .as_deref()
        .map(|secret| encoded(secret).map(|bytes| sha256::Hash::hash(&*bytes).to_string()))
        .transpose()?;
    let signer = Zeroizing::new(
        json!({"format":"purity-wallet-signer-material-v1","identity_key_hex":private.identity_key_hex,"role":private.role,"secret_hash":hash}).to_string(),
    );
    let binding = value(&validate_wallet_swap_binding(
        seed, nonce, &signer, profiles, context,
    )?)?;
    let ids = profile_ids(profiles)?;
    let terms = &binding["terms"];
    let mut keys = Vec::new();
    for (i, name) in ["first", "second"].iter().enumerate() {
        let profile = terms[*name]["chain_profile"].as_str().ok_or_else(invalid)?;
        let refund = creator == (i == 0);
        let slot = if profile == ids.0 {
            if refund {
                5
            } else {
                4
            }
        } else if profile == ids.1 {
            if refund {
                7
            } else {
                6
            }
        } else {
            return Err(invalid());
        };
        let key = derive_key(&*s, Some(&n), slot).map_err(|_| invalid())?;
        keys.push(SwapKey {
            chain_profile: profile.into(),
            purpose: if refund { "refund" } else { "redeem" },
            key_hex: hex::encode(key.as_slice()),
        });
    }
    let material = Zeroizing::new(
        serde_json::to_string(&NegotiatedMaterial {
            identity_key_hex: &private.identity_key_hex,
            encryption_key_hex: &private.encryption_key_hex,
            swap_keys: keys,
            secret_hex: private.secret_hex.as_deref(),
        })
        .map_err(|_| invalid())?,
    );
    let ctx = value(context)?;
    let action = format!(
        "{}:ACCEPT",
        ctx["accept"]["event_id"].as_str().ok_or_else(invalid)?
    );
    let snapshot =
        crate::negotiated::prepare_browser_negotiated_swap(kind, source, &action, &material, now)?;
    let prepared = value(&snapshot)?;
    let prepared_context = prepared["private_material"]["signed_context_json"]
        .as_str()
        .ok_or_else(invalid)?;
    let checked = value(&validate_wallet_swap_binding(
        seed,
        nonce,
        &signer,
        profiles,
        prepared_context,
    )?)?;
    if checked != binding {
        return Err(invalid());
    }
    Ok(json!({"format":"purity-wallet-negotiated-swap-v1","binding":binding,"snapshot_json":snapshot}).to_string())
}
