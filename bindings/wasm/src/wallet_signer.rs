use crate::transactions::{decode, Context};
use crate::wallet::{derive_key, derive_keys, public_wallet};
use bitcoin::secp256k1::{Keypair, PublicKey, Secp256k1, SecretKey};
use purity_chain_backends::{ChainKind, RegtestRuntimeProfile};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::{Zeroize, Zeroizing};
fn invalid() -> JsValue {
    JsValue::from_str("invalid local wallet signer request")
}
pub(super) fn encoded(raw: &str) -> Result<Zeroizing<[u8; 32]>, JsValue> {
    if raw.len() != 64
        || !raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    let mut bytes = Zeroizing::new([0; 32]);
    hex::decode_to_slice(raw, &mut *bytes).map_err(|_| invalid())?;
    Ok(bytes)
}
#[wasm_bindgen(js_name = derive_wallet_encryption_public)]
pub fn derive_wallet_encryption_public_wasm(key: String) -> Result<String, JsValue> {
    let key = Zeroizing::new(key);
    derive_wallet_encryption_public(&key)
}

pub fn derive_wallet_encryption_public(key: &str) -> Result<String, JsValue> {
    let decoded = encoded(key)?;
    let public = purity_wire::encryption_public_key(&decoded).map_err(|_| invalid())?;
    let id = purity_wire::private_key_id(&decoded).map_err(|_| invalid())?;
    Ok(json!({"public_key":hex::encode(public),"key_id":id}).to_string())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Material {
    format: String,
    identity_key_hex: String,
    role: String,
    secret_hash: Option<String>,
}
impl Drop for Material {
    fn drop(&mut self) {
        self.identity_key_hex.zeroize();
    }
}
fn material(raw: &str) -> Result<Material, JsValue> {
    let value: Value = decode(raw)?;
    if value.get("secret_hash").is_none() {
        return Err(invalid());
    }
    let m: Material = serde_json::from_value(value).map_err(|_| invalid())?;
    if m.format != "purity-wallet-signer-material-v1"
        || !["Initiator", "Participant"].contains(&m.role.as_str())
        || ((m.role == "Initiator") != m.secret_hash.is_some())
    {
        return Err(invalid());
    }
    if let Some(h) = &m.secret_hash {
        encoded(h)?;
    }
    Ok(m)
}
fn branch_public(bytes: &[u8; 32]) -> Result<String, JsValue> {
    let mut k = SecretKey::from_slice(bytes).map_err(|_| invalid())?;
    let p = PublicKey::from_secret_key(&Secp256k1::new(), &k).to_string();
    k.non_secure_erase();
    Ok(p)
}
fn metadata(seed: &[u8], nonce: &[u8; 32], m: &Material) -> Result<Value, JsValue> {
    let identity = encoded(&m.identity_key_hex)?;
    let mut sk = SecretKey::from_slice(&*identity).map_err(|_| invalid())?;
    let pair = Keypair::from_secret_key(&Secp256k1::new(), &sk);
    sk.non_secure_erase();
    let pubkey = pair.x_only_public_key().0.to_string();
    let mut value = public_wallet(seed).map_err(|_| invalid())?;
    value["format"] = "purity-wallet-signer-public-v1".into();
    value["session_id"] = hex::encode(nonce).into();
    value["identity_pubkey"] = pubkey.into();
    value["role"] = m.role.clone().into();
    value["secret_hash"] = json!(m.secret_hash);
    for ((asset, role), key) in [
        ("bitcoin", "redeem_pubkey"),
        ("bitcoin", "refund_pubkey"),
        ("purity", "redeem_pubkey"),
        ("purity", "refund_pubkey"),
    ]
    .into_iter()
    .zip(derive_keys(seed, Some(nonce), &[4, 5, 6, 7]).map_err(|_| invalid())?)
    {
        value[asset][role] = branch_public(&key)?.into();
    }
    Ok(value)
}
#[wasm_bindgen(js_name = derive_wallet_signer_public)]
pub fn derive_wallet_signer_public_wasm(
    seed: String,
    nonce: &str,
    private_material: String,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let private_material = Zeroizing::new(private_material);
    derive_wallet_signer_public(&seed, nonce, &private_material)
}

pub fn derive_wallet_signer_public(
    seed: &str,
    nonce: &str,
    private_material: &str,
) -> Result<String, JsValue> {
    let s = encoded(seed)?;
    let n = encoded(nonce)?;
    Ok(metadata(&*s, &n, &material(private_material)?)?.to_string())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Profiles {
    bitcoin: Value,
    purity: Value,
}
pub(super) fn profile_ids(raw: &str) -> Result<(String, String), JsValue> {
    let p: Profiles = decode(raw)?;
    let b =
        RegtestRuntimeProfile::parse(p.bitcoin.to_string().as_bytes()).map_err(|_| invalid())?;
    let q = RegtestRuntimeProfile::parse(p.purity.to_string().as_bytes()).map_err(|_| invalid())?;
    if b.chain() != ChainKind::Bitcoin || q.chain() != ChainKind::Purity || b.id() == q.id() {
        return Err(invalid());
    }
    Ok((b.id().into(), q.id().into()))
}
fn own_context(
    seed: &[u8],
    nonce: &[u8; 32],
    m: &Material,
    profiles: &str,
    ctx: &str,
) -> Result<(Value, Value), JsValue> {
    let context: Context = decode(ctx)?;
    let agreement = context.agreement()?;
    let terms = agreement.validated().terms().clone();
    let value = metadata(seed, nonce, m)?;
    let ids = profile_ids(profiles)?;
    let initiator = m.role == "Initiator";
    let maker = (terms["initiator_party"] == "maker") == initiator;
    if terms[if maker {
        "maker_pubkey"
    } else {
        "taker_pubkey"
    }] != value["identity_pubkey"]
        || (initiator && terms["secret_hash"] != value["secret_hash"])
    {
        return Err(invalid());
    }
    for leg in ["first", "second"] {
        let l = &terms[leg];
        let asset = if l["chain_profile"] == ids.0 {
            "bitcoin"
        } else if l["chain_profile"] == ids.1 {
            "purity"
        } else {
            return Err(invalid());
        };
        let refund = (leg == "first") == initiator;
        if l[if refund {
            "refund_pubkey"
        } else {
            "redeem_pubkey"
        }] != value[asset][if refund {
            "refund_pubkey"
        } else {
            "redeem_pubkey"
        }] || l[if refund {
            "refund_script"
        } else {
            "payout_script"
        }] != value[asset]["script_pubkey"]
        {
            return Err(invalid());
        }
    }
    Ok((value, terms))
}
#[wasm_bindgen(js_name = validate_wallet_swap_binding)]
pub fn validate_wallet_swap_binding_wasm(
    seed: String,
    nonce: &str,
    private_material: String,
    profiles: &str,
    ctx: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let private_material = Zeroizing::new(private_material);
    validate_wallet_swap_binding(&seed, nonce, &private_material, profiles, ctx)
}

pub fn validate_wallet_swap_binding(
    seed: &str,
    nonce: &str,
    private_material: &str,
    profiles: &str,
    ctx: &str,
) -> Result<String, JsValue> {
    let s = encoded(seed)?;
    let n = encoded(nonce)?;
    let m = material(private_material)?;
    let (public, terms) = own_context(&*s, &n, &m, profiles, ctx)?;
    let ids = profile_ids(profiles)?;
    let mut context: Value = decode(ctx)?;
    context
        .as_object_mut()
        .ok_or_else(invalid)?
        .remove("now_utc");
    let commitment =
        json!({"bitcoin_profile":ids.0,"purity_profile":ids.1,"signed_context":context});
    let digest = purity_wire::tagged(
        "Purity/LocalWalletBinding/v1",
        &purity_wire::canonical(&commitment).map_err(|_| invalid())?,
    );
    Ok(json!({"format":"purity-local-wallet-binding-public-v1","binding_id":hex::encode(digest),
        "trade_id":terms["trade_id"],"agreement_id":hex::encode(purity_wire::tagged("Purity/Settlement/v1", &purity_wire::canonical(&terms).map_err(|_| invalid())?)),
        "identity_pubkey":public["identity_pubkey"],"role":m.role,
        "bitcoin_profile":ids.0,"purity_profile":ids.1,"terms":terms,
        "funds_authorized":false,"signing_authorized":false,"broadcast_authorized":false}).to_string())
}
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_wallet_swap_funding(
    seed: String,
    nonce: &str,
    private_material: String,
    profiles: &str,
    ctx: &str,
    request: &str,
    unsigned: &str,
    max_fee: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let private_material = Zeroizing::new(private_material);
    let s = encoded(&seed)?;
    let n = encoded(nonce)?;
    let m = material(&private_material)?;
    let now = crate::swap::integer(now_utc)?;
    let mut current: Value = decode(ctx)?;
    let original = current["now_utc"].as_str().ok_or_else(invalid)?;
    if now < crate::swap::integer(original)? {
        return Err(invalid());
    }
    current["now_utc"] = now_utc.into();
    let current_json = current.to_string();
    let ctx = current_json.as_str();
    let (pubs, terms) = own_context(&*s, &n, &m, profiles, ctx)?;
    let body: Value = decode(request)?;
    let leg = if m.role == "Initiator" {
        "first"
    } else {
        "second"
    };
    if body["leg"] != leg {
        return Err(invalid());
    }
    let cap = crate::swap::integer(max_fee)?;
    let fee = crate::swap::integer(body["fee_sat"].as_str().ok_or_else(invalid)?)?;
    if cap == 0
        || fee == 0
        || fee > cap
        || crate::swap::integer(body["local_fee_cap"].as_str().ok_or_else(invalid)?)? > cap
    {
        return Err(invalid());
    }
    let ids = profile_ids(profiles)?;
    let asset = if terms[leg]["chain_profile"] == ids.0 {
        "bitcoin"
    } else {
        "purity"
    };
    if body["change_script"] != pubs[asset]["script_pubkey"] {
        return Err(invalid());
    }
    let inputs = body["inputs"].as_array().ok_or_else(invalid)?;
    if inputs
        .iter()
        .any(|i| i["script_pubkey"] != pubs[asset]["script_pubkey"])
    {
        return Err(invalid());
    }
    let key =
        derive_key(&*s, None, if asset == "bitcoin" { 2 } else { 3 }).map_err(|_| invalid())?;
    let key_hex = Zeroizing::new(hex::encode(&key[..]));
    let keys = Zeroizing::new(
        json!(inputs.iter().map(|_| key_hex.as_str()).collect::<Vec<_>>()).to_string(),
    );
    crate::transactions::sign_swap_funding(ctx, request, unsigned, &keys, &key_hex)
}
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_wallet_swap_spend(
    seed: String,
    nonce: &str,
    private_material: String,
    profiles: &str,
    ctx: &str,
    request: &str,
    unsigned: &str,
    max_fee: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let private_material = Zeroizing::new(private_material);
    let s = encoded(&seed)?;
    let n = encoded(nonce)?;
    let m = material(&private_material)?;
    let (_, terms) = own_context(&*s, &n, &m, profiles, ctx)?;
    let body: Value = decode(request)?;
    let leg = body["leg"].as_str().ok_or_else(invalid)?;
    let l = terms.get(leg).ok_or_else(invalid)?;
    if !["first", "second"].contains(&leg) {
        return Err(invalid());
    }
    let refund = (leg == "first") == (m.role == "Initiator");
    if body["branch"] != if refund { "refund" } else { "redeem" } {
        return Err(invalid());
    }
    let cap = crate::swap::integer(max_fee)?;
    if cap == 0
        || crate::swap::integer(body["fee_sat"].as_str().ok_or_else(invalid)?)? > cap
        || crate::swap::integer(body["local_fee_cap"].as_str().ok_or_else(invalid)?)? > cap
    {
        return Err(invalid());
    }
    let ids = profile_ids(profiles)?;
    let bitcoin = l["chain_profile"] == ids.0;
    let slot = if bitcoin {
        if refund {
            5
        } else {
            4
        }
    } else if refund {
        7
    } else {
        6
    };
    let key = derive_key(&*s, Some(&n), slot).map_err(|_| invalid())?;
    let key_hex = Zeroizing::new(hex::encode(&key[..]));
    crate::transactions::sign_swap_spend(ctx, request, unsigned, &key_hex)
}

#[allow(clippy::too_many_arguments)]
fn inventory_request(
    seed: &[u8],
    nonce: &[u8; 32],
    m: &Material,
    profiles: &str,
    ctx: &str,
    ledger: &str,
    review: &Value,
    binding: &Value,
    issued: u64,
) -> Result<Value, JsValue> {
    let (public, terms) = own_context(seed, nonce, m, profiles, ctx)?;
    if public["identity_pubkey"] != terms["maker_pubkey"] {
        return Err(invalid());
    }
    let request =
        crate::inventory_resolution::request(ctx, review, ledger, &binding.to_string(), issued)?;
    let result = purity_wire::parse_local_strict(request.as_bytes()).map_err(|_| invalid())?;
    if result["body"]["keys"]["identity_pubkey"] != public["identity_pubkey"]
        || crate::swap::integer(
            result["body"]["expires_at_utc"]
                .as_str()
                .ok_or_else(invalid)?,
        )? <= issued
    {
        return Err(invalid());
    }
    Ok(result)
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn prepare_wallet_inventory_ownership(
    seed: String,
    nonce: &str,
    private_material: String,
    profiles: &str,
    ctx: &str,
    ledger: &str,
    review: &str,
    binding: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let private_material = Zeroizing::new(private_material);
    let s = encoded(&seed)?;
    let n = encoded(nonce)?;
    let m = material(&private_material)?;
    let result = inventory_request(
        &*s,
        &n,
        &m,
        profiles,
        ctx,
        ledger,
        &decode(review)?,
        &decode(binding)?,
        crate::swap::integer(now_utc)?,
    )?;
    Ok(result.to_string())
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_wallet_inventory_ownership(
    seed: String,
    nonce: &str,
    private_material: String,
    profiles: &str,
    ctx: &str,
    ledger: &str,
    body: &str,
    now_utc: &str,
    aux: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let private_material = Zeroizing::new(private_material);
    let s = encoded(&seed)?;
    let n = encoded(nonce)?;
    let m = material(&private_material)?;
    let body = purity_wire::parse_local_strict(body.as_bytes()).map_err(|_| invalid())?;
    let issued = crate::swap::integer(body["issued_at_utc"].as_str().ok_or_else(invalid)?)?;
    let expires = crate::swap::integer(body["expires_at_utc"].as_str().ok_or_else(invalid)?)?;
    let now = crate::swap::integer(now_utc)?;
    let mut expected = inventory_request(
        &*s,
        &n,
        &m,
        profiles,
        ctx,
        ledger,
        &body["review"],
        &body["binding"],
        issued,
    )?;
    let maximum = crate::swap::integer(
        expected["body"]["expires_at_utc"]
            .as_str()
            .ok_or_else(invalid)?,
    )?;
    if now < issued || now >= expires || expires <= issued || expires > maximum {
        return Err(invalid());
    }
    expected["body"]["expires_at_utc"] = body["expires_at_utc"].clone();
    if expected["body"] != body {
        return Err(invalid());
    }
    let hash = purity_wire::digest("Purity/BrowserInventoryResolution/v1", &body)
        .map_err(|_| invalid())?;
    ownership_proof(&s[..], &n, &m, profiles, ctx, &hash, &body["keys"], aux)
}

#[allow(clippy::too_many_arguments)]
fn ownership_proof(
    seed: &[u8],
    nonce: &[u8; 32],
    m: &Material,
    profiles: &str,
    ctx: &str,
    hash: &str,
    keys: &Value,
    aux: &str,
) -> Result<String, JsValue> {
    let challenge = encoded(hash)?;
    let message = bitcoin::secp256k1::Message::from_digest(*challenge);
    let secp = Secp256k1::new();
    let identity = encoded(&m.identity_key_hex)?;
    let mut sk = SecretKey::from_slice(&*identity).map_err(|_| invalid())?;
    let mut pair = Keypair::from_secret_key(&secp, &sk);
    sk.non_secure_erase();
    let auxiliary = encoded(aux)?;
    let identity_signature = secp
        .sign_schnorr_with_aux_rand(&message, &pair, &auxiliary)
        .to_string();
    pair.non_secure_erase();
    let (_, terms) = own_context(seed, nonce, m, profiles, ctx)?;
    let ids = profile_ids(profiles)?;
    let mut signatures = Vec::new();
    for leg in ["first", "second"] {
        let refund = (leg == "first") == (m.role == "Initiator");
        let slot = match (terms[leg]["chain_profile"] == ids.0, refund) {
            (true, true) => 5,
            (true, false) => 4,
            (false, true) => 7,
            (false, false) => 6,
        };
        let key = derive_key(seed, Some(nonce), slot).map_err(|_| invalid())?;
        let mut secret = SecretKey::from_slice(&key[..]).map_err(|_| invalid())?;
        signatures.push(secp.sign_ecdsa(&message, &secret).to_string());
        secret.non_secure_erase();
    }
    let proof = purity_swap::RecoveryKeyProof {
        identity_signature,
        first_signature: signatures[0].clone(),
        second_signature: signatures[1].clone(),
    };
    proof.verify(hash, keys).map_err(|_| invalid())?;
    serde_json::to_string(&proof).map_err(|_| invalid())
}

#[allow(clippy::too_many_arguments)]
fn recovery_request(
    seed: &[u8],
    nonce: &[u8; 32],
    m: &Material,
    profiles: &str,
    ctx: &str,
    body: &Value,
    now: u64,
) -> Result<Value, JsValue> {
    let (public, _) = own_context(seed, nonce, m, profiles, ctx)?;
    let actor = public["identity_pubkey"].as_str().ok_or_else(invalid)?;
    let (_, hash) = crate::recovery_authorization::body_context(ctx, actor, body)?;
    let at = crate::recovery_authorization::number(&body["reviewed_at_utc"])?;
    let expires = crate::recovery_authorization::number(&body["expires_at_utc"])?;
    let review = &body["review"];
    if now < at
        || now >= expires
        || crate::recovery_authorization::number(&review["reviewed_at_utc"])? > now
        || now >= crate::recovery_authorization::number(&review["expires_at_utc"])?
    {
        return Err(invalid());
    }
    for leg in ["first", "second"] {
        let chain = &review["chains"][leg];
        let observed = crate::recovery_authorization::number(&chain["tip"]["observed_at_utc"])?;
        if observed > now || now - observed >= 30 {
            return Err(invalid());
        }
        let parts: &[&str] = if review["format"] == "purity-browser-unfunded-recovery-review-v1" {
            &["script", "candidate_scan"]
        } else {
            &["contract", "pool_contract", "candidate_scan"]
        };
        for part in parts {
            let checked = crate::recovery_authorization::number(&chain[*part]["checked_at_utc"])?;
            if checked > now
                || now - checked >= 30
                || now >= crate::recovery_authorization::number(&chain[*part]["expires_at_utc"])?
            {
                return Err(invalid());
            }
        }
    }
    Ok(
        json!({"format":"purity-wallet-recovery-ownership-request-v1","body":body,"context":hash,
        "funds_authorized":false,"signing_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
        "inventory_release_authorized":false,"receipt_authorized":false,"recovery_reactivated":false,
        "new_trades_allowed":false}),
    )
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn prepare_wallet_recovery_ownership(
    seed: String,
    session_nonce: &str,
    private_material: String,
    profiles: &str,
    ctx: &str,
    body: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let private_material = Zeroizing::new(private_material);
    let s = encoded(&seed)?;
    let n = encoded(session_nonce)?;
    let m = material(&private_material)?;
    let body = purity_wire::parse_local_strict(body.as_bytes()).map_err(|_| invalid())?;
    Ok(recovery_request(
        &s[..],
        &n,
        &m,
        profiles,
        ctx,
        &body,
        crate::swap::integer(now_utc)?,
    )?
    .to_string())
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_wallet_recovery_ownership(
    seed: String,
    session_nonce: &str,
    private_material: String,
    profiles: &str,
    ctx: &str,
    body: &str,
    now_utc: &str,
    aux: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let private_material = Zeroizing::new(private_material);
    let s = encoded(&seed)?;
    let n = encoded(session_nonce)?;
    let m = material(&private_material)?;
    let body = purity_wire::parse_local_strict(body.as_bytes()).map_err(|_| invalid())?;
    let request = recovery_request(
        &s[..],
        &n,
        &m,
        profiles,
        ctx,
        &body,
        crate::swap::integer(now_utc)?,
    )?;
    ownership_proof(
        &s[..],
        &n,
        &m,
        profiles,
        ctx,
        request["context"].as_str().ok_or_else(invalid)?,
        &body["keys"],
        aux,
    )
}

#[allow(clippy::too_many_arguments)]
fn wallet_fee_plan(
    seed: &[u8],
    nonce: &[u8; 32],
    material: &Material,
    profiles: &str,
    context: &str,
    frozen_request: &str,
    frozen_at: &str,
    parameters: &str,
    max_fee: &str,
    now: &str,
) -> Result<(Value, &'static str), JsValue> {
    let (public, terms) = own_context(seed, nonce, material, profiles, context)?;
    let source =
        purity_wire::parse_local_strict(frozen_request.as_bytes()).map_err(|_| invalid())?;
    let original: Value = decode(context)?;
    let frozen = crate::swap::integer(frozen_at)?;
    if crate::swap::integer(now)? < frozen
        || frozen < crate::swap::integer(original["now_utc"].as_str().ok_or_else(invalid)?)?
    {
        return Err(invalid());
    }
    let leg = if material.role == "Initiator" {
        "first"
    } else {
        "second"
    };
    if source["funding"]["leg"] != leg {
        return Err(invalid());
    }
    let ids = profile_ids(profiles)?;
    let asset = if terms[leg]["chain_profile"] == ids.0 {
        "bitcoin"
    } else {
        "purity"
    };
    let funding = &source["funding"];
    if funding["change_script"] != public[asset]["script_pubkey"]
        || source["candidate"]["change_pubkey"] != public[asset]["pubkey"]
        || funding["inputs"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .any(|input| input["script_pubkey"] != public[asset]["script_pubkey"])
    {
        return Err(invalid());
    }
    let template: Value = decode(&crate::funding_fees::build_browser_funding_fee(
        context,
        frozen_request,
        public["identity_pubkey"].as_str().ok_or_else(invalid)?,
        frozen_at,
        parameters,
    )?)?;
    let cap = crate::swap::integer(max_fee)?;
    if cap == 0
        || crate::swap::integer(template["fee_sat"].as_str().ok_or_else(invalid)?)? > cap
        || crate::swap::integer(template["fee_cap"].as_str().ok_or_else(invalid)?)? > cap
        || template["parameters"]["kind"] == "CANCEL"
            && template["parameters"]["return_script"] != public[asset]["script_pubkey"]
        || template["sign_requests"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .any(|request| {
                request["pubkey"] != public[asset]["pubkey"]
                    || request["prevout"]["script_pubkey"] != public[asset]["script_pubkey"]
                    || request["sighash_type"] != "ALL"
            })
    {
        return Err(invalid());
    }
    Ok((template, asset))
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn prepare_wallet_funding_fee_signature(
    seed: String,
    nonce: &str,
    private_material: String,
    profiles: &str,
    context: &str,
    frozen_request: &str,
    frozen_at: &str,
    parameters: &str,
    max_fee: &str,
    now: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let private_material = Zeroizing::new(private_material);
    let seed = encoded(&seed)?;
    let nonce = encoded(nonce)?;
    let material = material(&private_material)?;
    let (template, _) = wallet_fee_plan(
        &*seed,
        &nonce,
        &material,
        profiles,
        context,
        frozen_request,
        frozen_at,
        parameters,
        max_fee,
        now,
    )?;
    Ok(
        json!({"format":"purity-wallet-funding-fee-preflight-v1","template":template,
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false})
        .to_string(),
    )
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn sign_wallet_funding_fee(
    seed: String,
    nonce: &str,
    private_material: String,
    profiles: &str,
    context: &str,
    frozen_request: &str,
    frozen_at: &str,
    parameters: &str,
    unsigned: &str,
    max_fee: &str,
    now: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let private_material = Zeroizing::new(private_material);
    let seed = encoded(&seed)?;
    let nonce = encoded(nonce)?;
    let material = material(&private_material)?;
    let (template, asset) = wallet_fee_plan(
        &*seed,
        &nonce,
        &material,
        profiles,
        context,
        frozen_request,
        frozen_at,
        parameters,
        max_fee,
        now,
    )?;
    if template["unsigned_tx_hex"] != unsigned {
        return Err(invalid());
    }
    let derived =
        derive_key(&*seed, None, if asset == "bitcoin" { 2 } else { 3 }).map_err(|_| invalid())?;
    let mut key = SecretKey::from_slice(&derived[..]).map_err(|_| invalid())?;
    let secp = Secp256k1::new();
    let mut signatures = Vec::new();
    for request in template["sign_requests"].as_array().ok_or_else(invalid)? {
        let hash = encoded(request["sighash_hex"].as_str().ok_or_else(invalid)?)?;
        let message = bitcoin::secp256k1::Message::from_digest(*hash);
        let signature = bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(&message, &key));
        signatures.push(
            json!({"pubkey":request["pubkey"],"signature_hex":hex::encode(signature.to_vec())}),
        );
    }
    key.non_secure_erase();
    crate::funding_fees::finalize_browser_funding_fee(
        context,
        frozen_request,
        template["local_author_pubkey"]
            .as_str()
            .ok_or_else(invalid)?,
        frozen_at,
        parameters,
        unsigned,
        &serde_json::to_string(&signatures).map_err(|_| invalid())?,
    )?;
    Ok(json!({"format":"purity-wallet-funding-fee-signature-v1","signatures":signatures,"fee_sat":template["fee_sat"],
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false}).to_string())
}

#[allow(clippy::too_many_arguments)]
pub(super) fn receipt_identity(
    seed: &str,
    nonce: &str,
    private_material: &str,
    profiles: &str,
    context: &str,
    actor: &str,
) -> Result<Zeroizing<[u8; 32]>, JsValue> {
    let seed = encoded(seed)?;
    let nonce = encoded(nonce)?;
    let material = material(private_material)?;
    let (public, _) = own_context(&*seed, &nonce, &material, profiles, context)?;
    if public["identity_pubkey"] != actor {
        return Err(invalid());
    }
    encoded(&material.identity_key_hex)
}
