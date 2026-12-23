use crate::network;
use crate::signet_finality::BrowserSignetIsolatedSettlementReview;
use crate::transactions::{decode, Context};
use bitcoin::secp256k1::{Keypair, Message, PublicKey, Secp256k1, SecretKey};
use purity_chain_backends::ChainKind;
use purity_order_protocol::Resolution;
use purity_swap::RecoveryKeyProof;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

const FORMAT: &str = "purity-signet-inventory-resolution-v1";
const TAG: &str = "Purity/SignetInventoryResolution/v1";
const UNFUNDED: &str = "purity-signet-unfunded-abort-review-v1";
fn invalid() -> JsValue {
    JsValue::from_str("invalid Native Signet inventory resolution")
}
fn parse(raw: &str) -> Option<Value> {
    purity_wire::parse_local_strict(raw.as_bytes()).ok()
}
fn number(value: &Value) -> Option<u64> {
    purity_wire::uint(value).ok()
}
fn digest(tag: &str, value: &Value) -> Option<String> {
    purity_wire::digest(tag, value).ok()
}
fn exact(value: &Value, fields: &[&str]) -> Option<()> {
    let map = value.as_object()?;
    (map.len() == fields.len() && fields.iter().all(|k| map.contains_key(*k))).then_some(())
}
fn nonzero_hash(raw: &str) -> Option<()> {
    (raw.len() == 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && raw != "00".repeat(32))
    .then_some(())
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    wallet_id: String,
    order_nonce: String,
    fill_nonce: String,
    ledger_revision: String,
    source_digest: String,
    operation_nonce: String,
}
fn binding(value: &Value, ledger: &Value) -> Option<Binding> {
    let bound: Binding = serde_json::from_value(value.clone()).ok()?;
    for raw in [
        &bound.wallet_id,
        &bound.order_nonce,
        &bound.fill_nonce,
        &bound.source_digest,
        &bound.operation_nonce,
    ] {
        nonzero_hash(raw)?;
    }
    (number(&json!(bound.ledger_revision))? == ledger["entries"].as_array()?.len() as u64)
        .then_some(bound)
}
fn no_secrets_or_authority(value: &Value) -> Option<()> {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                if [
                    "secret_hex",
                    "raw_hex",
                    "signed_tx_hex",
                    "private_key",
                    "preimage",
                ]
                .contains(&key.as_str())
                    || (key.ends_with("_authorized")
                        || [
                            "recovery_reactivated",
                            "source_authenticated",
                            "history_completeness_proved",
                        ]
                        .contains(&key.as_str()))
                        && child != false
                {
                    return None;
                }
                no_secrets_or_authority(child)?;
            }
        }
        Value::Array(items) => {
            for child in items {
                no_secrets_or_authority(child)?;
            }
        }
        _ => (),
    }
    Some(())
}
fn resolution(review: &Value, known: &Value, at: u64) -> Option<Resolution> {
    no_secrets_or_authority(review)?;
    let expected = digest(
        "Purity/SignetIsolatedSettlement/v1",
        &json!({
        "settlement_request_id":review["settlement"]["request_id"],
        "funding_isolation_request_id":review["funding_isolation"]["request_id"],
        "created_at_utc":review["created_at_utc"]}),
    )?;
    let local_leg = if known["role"] == "Initiator" {
        "first"
    } else {
        "second"
    };
    if review["format"] != "purity-signet-isolated-settlement-review-v1"
        || review["network"] != network::name()
        || review["decision"] != "passes_declared_signet_isolated_settlement_assumptions"
        || review["request_id"] != expected
        || review["trade_id"] != known["trade_id"]
        || review["agreement_id"] != known["agreement_id"]
        || review["local_author_pubkey"] != known["keys"]["identity_pubkey"]
        || review["local_leg"] != local_leg
        || review["input_isolation_scope"] != "local_funding_only"
        || review["local_funding_inclusion_bound"] != true
        || number(&review["created_at_utc"])? > at
        || number(&review["checked_at_utc"])? != at
        || at >= number(&review["expires_at_utc"])?
    {
        return None;
    }
    match review["outcome"].as_str()? {
        "redeemed" => Some(Resolution::Settled),
        "refunded" => Some(Resolution::RefundConfirmed),
        _ => None,
    }
}
// The vault attests local_funding; Native binds the signed local ABORT and the passed cutoff of the maker's own leg.
fn unfunded_review(context: &str, known: &Value, abort_json: &str, at: u64) -> Option<Value> {
    let mut signed: Context = decode(context).ok()?;
    let agreement = signed.agreement().ok()?;
    let local_leg = if known["role"] == "Initiator" {
        "first"
    } else {
        "second"
    };
    let cutoff = if local_leg == "first" {
        agreement.validated().first_funding_utc()
    } else {
        agreement.validated().second_funding_utc()
    };
    if at < cutoff {
        return None;
    }
    signed.now_utc = at.to_string();
    let actor = &known["keys"]["identity_pubkey"];
    let ownership = json!({"party":"maker","local_author_pubkey":actor,
        "trade_id":known["trade_id"],"agreement_id":known["agreement_id"]});
    let event = crate::transactions::signet_terminal::checked_control(
        &signed, &ownership, abort_json, true,
    )
    .ok()?;
    if event.kind() != "ABORT"
        || event.value()["payload"]["known_transactions"]
            .as_array()?
            .iter()
            .any(|claim| claim["leg"] == local_leg)
    {
        return None;
    }
    Some(
        json!({"format":UNFUNDED,"network":network::name(),"trade_id":known["trade_id"],"agreement_id":known["agreement_id"],
        "accept_event_id":parse(context)?["accept"]["event_id"],"local_author_pubkey":actor,"local_leg":local_leg,
        "abort_event_id":event.id(),"abort_event_json":abort_json,"funding_cutoff_utc":cutoff.to_string(),
        "local_funding":"never_signed","checked_at_utc":at.to_string(),"expires_at_utc":at.checked_add(30)?.to_string()}),
    )
}
fn body(context: &str, review: Value, ledger: &Value, bound: Value, issued: u64) -> Option<Value> {
    let known = crate::inventory_resolution::accepted(context, ledger).ok()?;
    let parsed = parse(context)?;
    let market =
        crate::transactions::signet_market_for_context(&parsed["order"]["network_context"]).ok()?;
    if parsed["asset_limits"] != market["asset_limits"]
        || parsed["order"]["network_context"] != market["network_context"]
        || review["accept_event_id"] != parsed["accept"]["event_id"]
    {
        return None;
    }
    let b = binding(&bound, ledger)?;
    if parsed
        .get("maker_identity_nonce")
        .map_or(b.order_nonce != b.fill_nonce, |value| {
            value != &b.order_nonce || b.order_nonce == b.fill_nonce
        })
    {
        return None;
    }
    let resolution = if review["format"] == UNFUNDED {
        (unfunded_review(
            context,
            &known,
            review["abort_event_json"].as_str()?,
            issued,
        )? == review)
            .then_some(Resolution::UnreleasedAborted)?
    } else {
        resolution(&review, &known, issued)?
    };
    let expires = issued
        .checked_add(30)?
        .min(number(&review["expires_at_utc"])?);
    Some(
        json!({"kind":"signet-maker-inventory-resolution-v1","context_json":context,
        "order_id":ledger["order_id"],"trade_id":known["trade_id"],"take_id":parsed["take"]["event_id"],
        "accept_event_id":parsed["accept"]["event_id"],"agreement_id":known["agreement_id"],
        "ledger_digest":digest("Purity/BrowserMakerLedgerState/v1",ledger)?,"binding":bound,
        "resolution":resolution,"keys":known["keys"],"review":review,
        "issued_at_utc":issued.to_string(),"expires_at_utc":expires.to_string()}),
    )
}
fn response(body: Value, proof: Value) -> Option<Value> {
    let challenge = digest(TAG, &body)?;
    Some(
        json!({"body":body,"context":challenge,"record":{"format":FORMAT,"context":challenge,"body":body,"key_proof":proof},
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
        "recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}),
    )
}
fn ledger(raw: &str, now: u64) -> Option<Value> {
    parse(&crate::order_ledger::validate_browser_order_ledger(raw, &now.to_string()).ok()?)
}

fn request(
    review: &mut BrowserSignetIsolatedSettlementReview,
    context: &str,
    ledger_raw: &str,
    binding_raw: &str,
    now: u64,
) -> Option<Value> {
    let current = review.value(now)?;
    response(
        body(
            context,
            current,
            &ledger(ledger_raw, now)?,
            parse(binding_raw)?,
            now,
        )?,
        Value::Null,
    )
}

// Only inspection-time fields advance. Historical chain observations and parent identities stay fixed.
fn at_issue(mut current: Value, issued: u64) -> Option<Value> {
    let now = number(&current["checked_at_utc"])?;
    if issued < number(&current["created_at_utc"])? || issued > now {
        return None;
    }
    let width = number(&current["settlement"]["utc_upper"])?
        .checked_sub(number(&current["settlement"]["utc_lower"])?)?;
    current["checked_at_utc"] = json!(issued.to_string());
    current["settlement"]["checked_at_utc"] = json!(issued.to_string());
    current["settlement"]["utc_upper"] = json!(issued.to_string());
    current["settlement"]["utc_lower"] = json!(issued.checked_sub(width)?.to_string());
    current["funding_isolation"]["checked_at_utc"] = json!(issued.to_string());
    for input in current["funding_isolation"]["inputs"].as_array_mut()? {
        input["isolation"]["checked_at_utc"] = json!(issued.to_string());
    }
    Some(current)
}
fn current_body(
    review: &mut BrowserSignetIsolatedSettlementReview,
    context: &str,
    ledger_raw: &str,
    binding_raw: &str,
    proposed: &Value,
    now: u64,
) -> Option<()> {
    let issued = number(&proposed["issued_at_utc"])?;
    if now >= number(&proposed["expires_at_utc"])? {
        return None;
    }
    let current = at_issue(review.value(now)?, issued)?;
    let expected = body(
        context,
        current,
        &ledger(ledger_raw, now)?,
        parse(binding_raw)?,
        issued,
    )?;
    (expected == *proposed).then_some(())
}
fn signed_request(
    review: &mut BrowserSignetIsolatedSettlementReview,
    ledger: &str,
    binding: &str,
    proposed: Value,
    now: u64,
    aux: &str,
    signer: BrowserSignetInventorySigner,
) -> Option<Value> {
    current_body(review, &signer.context, ledger, binding, &proposed, now)?;
    let proof = signer.sign(&proposed, aux)?;
    response(proposed, proof)
}
fn unfunded_request(
    context: &str,
    ledger_raw: &str,
    binding_raw: &str,
    abort_json: &str,
    now: u64,
) -> Option<Value> {
    let ledger = ledger(ledger_raw, now)?;
    let known = crate::inventory_resolution::accepted(context, &ledger).ok()?;
    let review = unfunded_review(context, &known, abort_json, now)?;
    response(
        body(context, review, &ledger, parse(binding_raw)?, now)?,
        Value::Null,
    )
}
fn unfunded_current(
    context: &str,
    ledger_raw: &str,
    binding_raw: &str,
    proposed: &Value,
    now: u64,
) -> Option<()> {
    let issued = number(&proposed["issued_at_utc"])?;
    if proposed["review"]["format"] != UNFUNDED
        || now < issued
        || now >= number(&proposed["expires_at_utc"])?
    {
        return None;
    }
    let expected = body(
        context,
        proposed["review"].clone(),
        &ledger(ledger_raw, now)?,
        parse(binding_raw)?,
        issued,
    )?;
    (expected == *proposed).then_some(())
}
fn signed_unfunded_request(
    ledger: &str,
    binding: &str,
    proposed: Value,
    now: u64,
    aux: &str,
    signer: BrowserSignetInventorySigner,
) -> Option<Value> {
    unfunded_current(&signer.context, ledger, binding, &proposed, now)?;
    let proof = signer.sign(&proposed, aux)?;
    response(proposed, proof)
}
pub(super) fn validate_record(ledger: &Value, raw: &str, at: u64) -> Option<(String, Resolution)> {
    let record = parse(raw)?;
    exact(&record, &["format", "context", "body", "key_proof"])?;
    let proposed = &record["body"];
    let issued = number(&proposed["issued_at_utc"])?;
    if record["format"] != FORMAT || at < issued || at >= number(&proposed["expires_at_utc"])? {
        return None;
    }
    let context = proposed["context_json"].as_str()?;
    let expected = body(
        context,
        proposed["review"].clone(),
        ledger,
        proposed["binding"].clone(),
        issued,
    )?;
    if expected != *proposed || record["context"] != digest(TAG, proposed)? {
        return None;
    }
    let proof: RecoveryKeyProof = serde_json::from_value(record["key_proof"].clone()).ok()?;
    proof
        .verify(record["context"].as_str()?, &proposed["keys"])
        .ok()?;
    Some((
        proposed["trade_id"].as_str()?.into(),
        serde_json::from_value(proposed["resolution"].clone()).ok()?,
    ))
}

#[wasm_bindgen]
pub struct BrowserSignetInventorySigner {
    context: String,
    wallet_id: String,
    order_nonce: String,
    fill_nonce: String,
    keys: [Zeroizing<[u8; 32]>; 3],
}
#[wasm_bindgen]
impl BrowserSignetInventorySigner {
    #[wasm_bindgen(constructor)]
    pub fn new(
        context_json: &str,
        wallet_id: &str,
        order_nonce: &str,
        fill_nonce: &str,
        seed: Vec<u8>,
    ) -> Result<Self, JsValue> {
        let seed = Zeroizing::new(seed);
        nonzero_hash(wallet_id).ok_or_else(invalid)?;
        let parent = crate::wallet_signer::encoded(order_nonce)?;
        let nonce = crate::wallet_signer::encoded(fill_nonce)?;
        let context: Context = decode(context_json)?;
        let raw = parse(context_json).ok_or_else(invalid)?;
        if raw
            .get("maker_identity_nonce")
            .map_or(order_nonce != fill_nonce, |value| value != order_nonce)
        {
            return Err(invalid());
        }
        let (agreement, owned) =
            crate::transactions::signet_swap_ownership(&seed, &nonce, &context)?;
        if owned["party"] != "maker" {
            return Err(invalid());
        }
        let mut keys = vec![crate::wallet::signet_swap_identity_key(&seed, &parent)?];
        for (i, name) in ["first", "second"].into_iter().enumerate() {
            let chain = match owned[name]["chain"].as_str() {
                Some("bitcoin") => ChainKind::Bitcoin,
                Some("purity") => ChainKind::Purity,
                _ => return Err(invalid()),
            };
            let refund = (i == 0) == (owned["role"] == "Initiator");
            keys.push(crate::wallet::derive_signet_spend_key(
                &seed, &nonce, chain, refund,
            )?);
        }
        let signer = Self {
            context: context_json.into(),
            wallet_id: wallet_id.into(),
            order_nonce: order_nonce.into(),
            fill_nonce: fill_nonce.into(),
            keys: keys.try_into().map_err(|_| invalid())?,
        };
        let role = if owned["role"] == "Initiator" {
            purity_swap::Role::Initiator
        } else {
            purity_swap::Role::Participant
        };
        if signer.public_keys().ok_or_else(invalid)?
            != purity_swap::recovery_key_commitment(&agreement, role)
        {
            return Err(invalid());
        }
        Ok(signer)
    }
}
impl BrowserSignetInventorySigner {
    fn public_keys(&self) -> Option<Value> {
        let secp = Secp256k1::new();
        let mut public = Vec::new();
        for key in &self.keys {
            let mut sk = SecretKey::from_slice(key.as_slice()).ok()?;
            public.push(PublicKey::from_secret_key(&secp, &sk));
            sk.non_secure_erase();
        }
        Some(
            json!({"identity_pubkey":public[0].x_only_public_key().0.to_string(),"first_pubkey":public[1].to_string(),"second_pubkey":public[2].to_string()}),
        )
    }
    fn sign(&self, body: &Value, aux: &str) -> Option<Value> {
        let bound = &body["binding"];
        if body["context_json"] != self.context
            || bound["wallet_id"] != self.wallet_id
            || bound["order_nonce"] != self.order_nonce
            || bound["fill_nonce"] != self.fill_nonce
            || body["keys"] != self.public_keys()?
        {
            return None;
        }
        let hash = digest(TAG, body)?;
        let message = Message::from_digest(hex::decode(&hash).ok()?.try_into().ok()?);
        let auxiliary = crate::wallet_signer::encoded(aux).ok()?;
        let secp = Secp256k1::new();
        let mut sk = SecretKey::from_slice(self.keys[0].as_slice()).ok()?;
        let mut pair = Keypair::from_secret_key(&secp, &sk);
        sk.non_secure_erase();
        let identity_signature = secp
            .sign_schnorr_with_aux_rand(&message, &pair, &auxiliary)
            .to_string();
        pair.non_secure_erase();
        let mut signatures = Vec::new();
        for key in &self.keys[1..] {
            let mut sk = SecretKey::from_slice(key.as_slice()).ok()?;
            signatures.push(secp.sign_ecdsa(&message, &sk).to_string());
            sk.non_secure_erase();
        }
        let proof = RecoveryKeyProof {
            identity_signature,
            first_signature: signatures[0].clone(),
            second_signature: signatures[1].clone(),
        };
        proof.verify(&hash, &body["keys"]).ok()?;
        serde_json::to_value(proof).ok()
    }
}
#[wasm_bindgen]
impl BrowserSignetIsolatedSettlementReview {
    pub fn inventory_resolution_request(
        &mut self,
        context: &str,
        ledger: &str,
        binding: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        Ok(request(
            self,
            context,
            ledger,
            binding,
            number(&json!(now_utc)).ok_or_else(invalid)?,
        )
        .ok_or_else(invalid)?
        .to_string())
    }
    #[allow(clippy::too_many_arguments)]
    pub fn sign_inventory_resolution(
        &mut self,
        ledger: &str,
        binding: &str,
        body_json: &str,
        now_utc: &str,
        aux: &str,
        signer: Option<BrowserSignetInventorySigner>,
    ) -> Result<String, JsValue> {
        let signer = signer.ok_or_else(invalid)?;
        let proposed = parse(body_json).ok_or_else(invalid)?;
        Ok(signed_request(
            self,
            ledger,
            binding,
            proposed,
            number(&json!(now_utc)).ok_or_else(invalid)?,
            aux,
            signer,
        )
        .ok_or_else(invalid)?
        .to_string())
    }
    pub fn prepare_inventory_resolution(
        &mut self,
        ledger: &str,
        record_json: &str,
        binding: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        let now = number(&json!(now_utc)).ok_or_else(invalid)?;
        let record = parse(record_json).ok_or_else(invalid)?;
        let body = &record["body"];
        current_body(
            self,
            body["context_json"].as_str().ok_or_else(invalid)?,
            ledger,
            binding,
            body,
            now,
        )
        .ok_or_else(invalid)?;
        crate::order_ledger::prepare_resolution(ledger, record_json, now)
    }
}

#[wasm_bindgen]
pub fn signet_unfunded_inventory_resolution_request(
    context_json: &str,
    ledger: &str,
    binding: &str,
    abort_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    Ok(unfunded_request(
        context_json,
        ledger,
        binding,
        abort_json,
        number(&json!(now_utc)).ok_or_else(invalid)?,
    )
    .ok_or_else(invalid)?
    .to_string())
}
#[wasm_bindgen]
pub fn sign_signet_unfunded_inventory_resolution(
    ledger: &str,
    binding: &str,
    body_json: &str,
    now_utc: &str,
    aux: &str,
    signer: Option<BrowserSignetInventorySigner>,
) -> Result<String, JsValue> {
    Ok(signed_unfunded_request(
        ledger,
        binding,
        parse(body_json).ok_or_else(invalid)?,
        number(&json!(now_utc)).ok_or_else(invalid)?,
        aux,
        signer.ok_or_else(invalid)?,
    )
    .ok_or_else(invalid)?
    .to_string())
}
#[wasm_bindgen]
pub fn prepare_signet_unfunded_inventory_resolution(
    ledger: &str,
    record_json: &str,
    binding: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = number(&json!(now_utc)).ok_or_else(invalid)?;
    let record = parse(record_json).ok_or_else(invalid)?;
    let body = &record["body"];
    unfunded_current(
        body["context_json"].as_str().ok_or_else(invalid)?,
        ledger,
        binding,
        body,
        now,
    )
    .ok_or_else(invalid)?;
    crate::order_ledger::prepare_resolution(ledger, record_json, now)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const NOW: u64 = 1_792_404_000;
    fn fixture(
        branch: &str,
    ) -> (
        BrowserSignetIsolatedSettlementReview,
        String,
        String,
        String,
    ) {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-contract-semantics-v1.json"
        ))
        .unwrap();
        let c = &vectors["context"];
        let created = c["now_utc"].as_str().unwrap();
        let root = crate::order_ledger::create_browser_order_ledger(
            &c["order"].to_string(),
            &c["asset_limits"].to_string(),
            c["order"]["author_pubkey"].as_str().unwrap(),
            created,
        )
        .unwrap();
        let accepted: Value = serde_json::from_str(
            &crate::order_ledger::prepare_browser_order_accept(
                &root,
                &c["take"].to_string(),
                &c["accept"].to_string(),
                created,
            )
            .unwrap(),
        )
        .unwrap();
        let review = BrowserSignetIsolatedSettlementReview::new(
            Some(crate::signet_settlement::isolated_settlement_test_model(
                branch, 0,
            )),
            Some(crate::signet_isolation::isolated_settlement_test_model(
                0, "300",
            )),
            &NOW.to_string(),
        )
        .unwrap();
        let bound = json!({"wallet_id":"71".repeat(32),"order_nonce":"a2".repeat(32),"fill_nonce":"a2".repeat(32),
            "ledger_revision":"1","source_digest":"81".repeat(32),"operation_nonce":"91".repeat(32)});
        (
            review,
            c.to_string(),
            accepted["ledger_json"].as_str().unwrap().into(),
            bound.to_string(),
        )
    }
    #[test]
    fn current_native_signet_review_prepares_versioned_maker_decisions() {
        for (branch, resolution) in [("redeem", "Settled"), ("refund", "RefundConfirmed")] {
            let (mut review, context, ledger, binding) = fixture(branch);
            let result = request(&mut review, &context, &ledger, &binding, NOW)
                .expect("Native maker request");
            assert_eq!(result["body"]["resolution"], resolution);
            assert_eq!(
                result["record"]["format"],
                "purity-signet-inventory-resolution-v1"
            );
            assert_eq!(result["body"]["binding"]["ledger_revision"], "1");
            for key in [
                "funds_authorized",
                "broadcast_authorized",
                "secret_exposure_authorized",
                "recovery_reactivated",
                "inventory_release_authorized",
                "receipt_authorized",
            ] {
                assert_eq!(result[key], false);
            }
        }
    }
    fn signer(context: &str, body: &Value) -> BrowserSignetInventorySigner {
        let secp = Secp256k1::new();
        let mut keys = Vec::new();
        for name in ["identity_pubkey", "first_pubkey", "second_pubkey"] {
            let secret = (1..32u8)
                .find_map(|n| {
                    let mut bytes = [0; 32];
                    bytes[31] = n;
                    let mut key = SecretKey::from_slice(&bytes).unwrap();
                    let public = PublicKey::from_secret_key(&secp, &key);
                    key.non_secure_erase();
                    let matches = if name == "identity_pubkey" {
                        public.x_only_public_key().0.to_string()
                    } else {
                        public.to_string()
                    };
                    (body["keys"][name] == matches).then(|| Zeroizing::new(bytes))
                })
                .expect("public test vector scalar");
            keys.push(secret);
        }
        let b = &body["binding"];
        BrowserSignetInventorySigner {
            context: context.into(),
            wallet_id: b["wallet_id"].as_str().unwrap().into(),
            order_nonce: b["order_nonce"].as_str().unwrap().into(),
            fill_nonce: b["fill_nonce"].as_str().unwrap().into(),
            keys: keys.try_into().unwrap(),
        }
    }
    #[test]
    fn three_key_signed_native_decisions_replay_inventory_and_cold_history() {
        for branch in ["redeem", "refund"] {
            let (mut review, context, ledger, binding) = fixture(branch);
            let request = request(&mut review, &context, &ledger, &binding, NOW).unwrap();
            let owned = signer(&context, &request["body"]);
            let signed = signed_request(
                &mut review,
                &ledger,
                &binding,
                request["body"].clone(),
                NOW + 1,
                &"42".repeat(32),
                owned,
            )
            .unwrap();
            let record = signed["record"].to_string();
            let vectors: Value = serde_json::from_str(include_str!(
                "../../../test-vectors/local-wallet/signet-inventory-model-v1.json"
            ))
            .unwrap();
            let vector = vectors["cases"]
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["branch"] == branch)
                .unwrap();
            assert_eq!(vector["record_json"], record);
            assert_eq!(vector["ledger_json"], ledger);
            if let Ok(directory) = std::env::var("PURITY_SIGNET_INVENTORY_TEST_OUTPUT") {
                let file = std::path::Path::new(&directory).join(format!("{branch}.json"));
                std::fs::write(file,json!({"warning":"cfg(test) synthetic preverified chain facts; public vector keys, not public Signet settlement",
                    "ledger_json":ledger,"record_json":record,"recorded_at_utc":(NOW+2).to_string()}).to_string()).unwrap();
            }
            let parsed = parse(&ledger).unwrap();
            let (trade, resolution) = validate_record(&parsed, &record, NOW + 2).unwrap();
            assert_eq!(trade, request["body"]["trade_id"]);
            assert_eq!(
                resolution,
                if branch == "redeem" {
                    Resolution::Settled
                } else {
                    Resolution::RefundConfirmed
                }
            );
            let prepared = review
                .prepare_inventory_resolution(&ledger, &record, &binding, &(NOW + 2).to_string())
                .unwrap();
            let updated = parse(&prepared).unwrap();
            let raw = updated["ledger_json"].as_str().unwrap();
            let cold =
                crate::order_ledger::validate_browser_order_ledger(raw, &(NOW + 1000).to_string())
                    .unwrap();
            let cold = parse(&cold).unwrap();
            assert_eq!(cold["reserved_amount"], "0");
            assert_eq!(
                cold["remaining_amount"],
                if branch == "redeem" { "0" } else { "100000000" }
            );
            assert_eq!(updated["inventory_release_authorized"], false);
            assert_eq!(cold["entries"][1]["kind"], "Resolution");
            let duplicate = crate::order_ledger::prepare_resolution(raw, &record, NOW + 3).unwrap();
            assert_eq!(parse(&duplicate).unwrap()["duplicate"], true);
        }
    }
    #[test]
    fn signing_rechecks_only_allowed_time_progression_and_all_approved_commitments() {
        let (mut review, context, ledger, binding) = fixture("redeem");
        let request = request(&mut review, &context, &ledger, &binding, NOW).unwrap();
        for path in [
            "/ledger_digest",
            "/keys/first_pubkey",
            "/resolution",
            "/agreement_id",
            "/review/settlement/request_id",
            "/review/funding_isolation/request_id",
            "/review/settlement/first/funding_txid",
            "/binding/source_digest",
            "/binding/operation_nonce",
            "/binding/wallet_id",
            "/expires_at_utc",
            "/issued_at_utc",
        ] {
            let mut changed = request["body"].clone();
            *changed.pointer_mut(path).unwrap() = json!("changed");
            assert!(
                current_body(&mut review, &context, &ledger, &binding, &changed, NOW + 1).is_none(),
                "{path}"
            );
        }
        assert!(current_body(
            &mut review,
            &context,
            &ledger,
            &binding,
            &request["body"],
            NOW + 2
        )
        .is_some());
        assert!(current_body(
            &mut review,
            &context,
            &ledger,
            &binding,
            &request["body"],
            NOW + 1
        )
        .is_none());
        assert!(current_body(
            &mut review,
            &context,
            &ledger,
            &binding,
            &request["body"],
            NOW + 30
        )
        .is_none());
    }
    #[test]
    fn historical_records_require_exact_body_time_prefix_and_all_three_signatures() {
        let (mut review, context, ledger, binding) = fixture("refund");
        let request = request(&mut review, &context, &ledger, &binding, NOW).unwrap();
        let signed = signed_request(
            &mut review,
            &ledger,
            &binding,
            request["body"].clone(),
            NOW,
            &"42".repeat(32),
            signer(&context, &request["body"]),
        )
        .unwrap();
        let record = &signed["record"];
        let l = parse(&ledger).unwrap();
        for path in [
            "/format",
            "/context",
            "/body/ledger_digest",
            "/body/binding/source_digest",
            "/body/review/settlement/first/spend_txid",
            "/key_proof/identity_signature",
            "/key_proof/first_signature",
            "/key_proof/second_signature",
        ] {
            let mut changed = record.clone();
            *changed.pointer_mut(path).unwrap() = json!("changed");
            assert!(
                validate_record(&l, &changed.to_string(), NOW).is_none(),
                "{path}"
            );
        }
        let mut extra = record.clone();
        extra["unexpected"] = json!(false);
        assert!(validate_record(&l, &extra.to_string(), NOW).is_none());
        assert!(validate_record(&l, &record.to_string(), NOW - 1).is_none());
        assert!(validate_record(&l, &record.to_string(), NOW + 30).is_none());
        let mut changed = l.clone();
        changed["closed"] = json!(true);
        assert!(validate_record(&changed, &record.to_string(), NOW).is_none());
    }
    #[test]
    fn bindings_reject_sdk_counters_unknown_fields_zero_nonce_and_wrong_real_revision() {
        let (_, _, ledger, raw) = fixture("refund");
        let ledger = parse(&ledger).unwrap();
        let original = parse(&raw).unwrap();
        for (key, value) in [
            ("ledger_revision", json!("0")),
            ("ledger_revision", json!("01")),
            ("operation_nonce", json!("00".repeat(32))),
            ("wallet_id", json!("AB".repeat(32))),
            ("writer_epoch", json!("1")),
        ] {
            let mut changed = original.clone();
            changed[key] = value;
            assert!(binding(&changed, &ledger).is_none(), "{key}");
        }
        assert!(binding(&original, &ledger).is_some());
    }
    #[test]
    fn expired_native_parent_and_taker_review_cannot_prepare_maker_resolution() {
        let (mut review, context, ledger, binding) = fixture("refund");
        assert!(request(&mut review, &context, &ledger, &binding, NOW + 30).is_none());
        let mut taker = BrowserSignetIsolatedSettlementReview::new(
            Some(crate::signet_settlement::isolated_settlement_test_model(
                "refund", 1,
            )),
            Some(crate::signet_isolation::isolated_settlement_test_model(
                1, "300",
            )),
            &NOW.to_string(),
        )
        .unwrap();
        assert!(request(&mut taker, &context, &ledger, &binding, NOW).is_none());
    }
    fn abort(context: &str, created: u64) -> String {
        let raw = parse(context).unwrap();
        let known = crate::recovery_keys::commitment(
            context,
            raw["order"]["author_pubkey"].as_str().unwrap(),
        )
        .unwrap();
        let mut key = [0; 32];
        key[31] = 1;
        let secp = Secp256k1::new();
        let author = SecretKey::from_slice(&key)
            .unwrap()
            .x_only_public_key(&secp)
            .0
            .to_string();
        let body = json!({"protocol":"purity-swap","protocol_version":"1","message_type":"ABORT",
            "network_context":raw["order"]["network_context"],"author_pubkey":author,
            "created_at":created.to_string(),"expires_at":(created+600).to_string(),"nonce":"5a".repeat(32),"extensions":[],
            "payload":{"phase":"pre_funding","reason_code":"timeout","known_transactions":[],
                "trade_id":known["trade_id"],"agreement_id":known["agreement_id"]}});
        let signed = purity_wire::sign(
            body,
            &key,
            &[7; 32],
            purity_wire::VerifyTime {
                now: created,
                future_tolerance: 0,
            },
        )
        .unwrap();
        String::from_utf8(purity_wire::canonical(signed.value()).unwrap()).unwrap()
    }
    #[test]
    fn a_signed_maker_abort_releases_an_unfunded_reservation_after_the_local_funding_cutoff() {
        let (_, context, ledger, binding) = fixture("refund");
        let signed: Context = decode(&context).unwrap();
        let agreement = signed.agreement().unwrap();
        let raw = parse(&context).unwrap();
        let known = crate::recovery_keys::commitment(
            &context,
            raw["order"]["author_pubkey"].as_str().unwrap(),
        )
        .unwrap();
        let local_leg = if known["role"] == "Initiator" {
            "first"
        } else {
            "second"
        };
        let cutoff = if local_leg == "first" {
            agreement.validated().first_funding_utc()
        } else {
            agreement.validated().second_funding_utc()
        };
        let created = purity_wire::uint(&raw["accept"]["created_at"]).unwrap() + 1;
        let local = abort(&context, created);
        assert!(unfunded_request(&context, &ledger, &binding, &local, cutoff - 1).is_none());
        let request = unfunded_request(&context, &ledger, &binding, &local, cutoff).unwrap();
        assert_eq!(request["body"]["resolution"], "UnreleasedAborted");
        assert_eq!(
            request["body"]["review"]["format"],
            "purity-signet-unfunded-abort-review-v1"
        );
        assert_eq!(request["inventory_release_authorized"], false);
        let signed = signed_unfunded_request(
            &ledger,
            &binding,
            request["body"].clone(),
            cutoff + 1,
            &"42".repeat(32),
            signer(&context, &request["body"]),
        )
        .unwrap();
        let record = signed["record"].to_string();
        let parsed = parse(&ledger).unwrap();
        assert_eq!(
            validate_record(&parsed, &record, cutoff + 2).unwrap().1,
            Resolution::UnreleasedAborted
        );
        let mut changed = signed["record"].clone();
        changed["body"]["review"]["funding_cutoff_utc"] = json!((cutoff - 1).to_string());
        assert!(validate_record(&parsed, &changed.to_string(), cutoff + 2).is_none());
        let prepared = prepare_signet_unfunded_inventory_resolution(
            &ledger,
            &record,
            &binding,
            &(cutoff + 2).to_string(),
        )
        .unwrap();
        let updated = parse(&prepared).unwrap();
        let cold = crate::order_ledger::validate_browser_order_ledger(
            updated["ledger_json"].as_str().unwrap(),
            &(cutoff + 1000).to_string(),
        )
        .unwrap();
        let cold = parse(&cold).unwrap();
        assert_eq!(cold["reserved_amount"], "0");
        assert_eq!(cold["remaining_amount"], "100000000");
    }
}
