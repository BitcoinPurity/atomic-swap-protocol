use crate::signet_finality::BrowserSignetIsolatedSettlementReview;
use crate::transactions::{signet_session_mailbox, signet_swap_ownership, Context};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn invalid() -> JsValue {
    JsValue::from_str("invalid owned Signet receipt proposal")
}
fn parse(raw: &str) -> Option<Value> {
    purity_wire::parse_local_strict(raw.as_bytes()).ok()
}
fn number(value: &Value) -> Option<u64> {
    purity_wire::uint(value).ok()
}
fn hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && s != "00".repeat(32)
}
fn canonical(value: &Value) -> Option<String> {
    String::from_utf8(purity_wire::canonical(value).ok()?).ok()
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    wallet_id: String,
    source_digest: String,
    operation_nonce: String,
}
pub(super) fn binding(raw: &str) -> Option<Value> {
    let v: Binding = serde_json::from_value(parse(raw)?).ok()?;
    (hash(&v.wallet_id) && hash(&v.source_digest) && hash(&v.operation_nonce))
        .then(|| serde_json::to_value(v).ok())
        .flatten()
}

fn make(
    context: &str,
    bound: Value,
    nonce: &str,
    life: u64,
    issued: u64,
    proof: Value,
) -> Option<Value> {
    if !hash(nonce) || !(1..=3600).contains(&life) || number(&proof["checked_at_utc"])? != issued {
        return None;
    }
    let expires = issued.checked_add(life)?;
    let deadline = issued
        .checked_add(30)?
        .min(number(&proof["expires_at_utc"])?)
        .min(expires);
    if deadline <= issued {
        return None;
    }
    let unsigned = json!({"protocol":"purity-swap","protocol_version":"1","message_type":"RECEIPT_PROPOSE","network_context":proof["network_context"],
  "author_pubkey":proof["local_author_pubkey"],"created_at":issued.to_string(),"expires_at":expires.to_string(),"nonce":nonce,"extensions":[],
  "payload":{"trade_id":proof["receipt_body"]["trade_id"],"agreement_id":proof["receipt_body"]["agreement_id"],"receipt_id":proof["receipt_id"],"receipt_body":proof["receipt_body"]}});
    let mut result = json!({"format":"purity-signet-private-receipt-request-v1","context_json":context,"binding":bound,"proof":proof,"unsigned_event":unsigned,"approval_deadline_utc":deadline.to_string()});
    crate::signet_receipt::flags(&mut result);
    Some(result)
}

fn request(
    review: &mut BrowserSignetIsolatedSettlementReview,
    context: &str,
    bound: &str,
    nonce: &str,
    life: u64,
    now: u64,
) -> Option<Value> {
    let proof = crate::signet_receipt::proof(review, context, now)?;
    make(context, binding(bound)?, nonce, life, now, proof)
}

pub(super) fn checked(context: &str, author: &str, raw: &str, now: u64) -> Option<VerifiedEvent> {
    let value = parse(raw)?;
    let at = number(&value["created_at"])?;
    let expiry = number(&value["expires_at"])?;
    let source = parse(context)?;
    let c: Context = serde_json::from_value(source.clone()).ok()?;
    let a = c.agreement().ok()?;
    let t = a.validated().terms();
    let accepted = ["order", "take", "accept"]
        .into_iter()
        .map(|key| number(&source[key]["created_at"]))
        .collect::<Option<Vec<_>>>()?
        .into_iter()
        .max()?;
    let market =
        crate::transactions::signet_market_for_context(&source["order"]["network_context"]).ok()?;
    if now < at
        || at < accepted
        || source["asset_limits"] != market["asset_limits"]
        || source["order"]["network_context"] != market["network_context"]
        || ![&t["maker_pubkey"], &t["taker_pubkey"]].contains(&&json!(author))
        || !expiry
            .checked_sub(at)
            .is_some_and(|n| (1..=3600).contains(&n))
    {
        return None;
    }
    let event = purity_wire::verify(
        raw.as_bytes(),
        VerifyTime {
            now: at,
            future_tolerance: 0,
        },
    )
    .ok()?;
    let payload = &value["payload"];
    let body = &payload["receipt_body"];
    if event.kind() != "RECEIPT_PROPOSE"
        || value["protocol"] != "purity-swap"
        || event.author() != author
        || value["network_context"] != source["order"]["network_context"]
        || payload["trade_id"] != a.validated().trade_id()
        || payload["agreement_id"] != a.validated().agreement_id()
        || canonical(event.value())? != raw
    {
        return None;
    }
    let identity = crate::signet_receipt::receipt_identity(&source, &a);
    if identity
        .as_object()?
        .iter()
        .any(|(key, value)| body[key] != *value)
    {
        return None;
    }
    if number(&body["settled_time_mtp"])?
        != number(&body["first"]["block_mtp"])?.max(number(&body["second"]["block_mtp"])?)
    {
        return None;
    }
    Some(event)
}
fn claim(context: &str, author: &str, raw: &str, now: u64) -> Option<Value> {
    let event = checked(context, author, raw, now)?;
    let payload = &event.value()["payload"];
    let mut value = json!({"format":"purity-signet-receipt-proposal-claim-v1","trade_id":payload["trade_id"],"agreement_id":payload["agreement_id"],
  "author_pubkey":author,"inner_event_id":event.id(),"inner_event_json":raw,"receipt_id":payload["receipt_id"],"receipt_body":payload["receipt_body"],"settlement_verified":false});
    crate::signet_receipt::flags(&mut value);
    Some(value)
}

pub(super) struct OwnedReceiptIdentity {
    pub(super) context: String,
    pub(super) wallet: String,
    pub(super) actor: String,
    pub(super) key: Zeroizing<[u8; 32]>,
}
impl OwnedReceiptIdentity {
    pub(super) fn new(
        context: &str,
        wallet_id: &str,
        session_nonce: &str,
        seed: Vec<u8>,
    ) -> Result<Self, JsValue> {
        let seed = Zeroizing::new(seed);
        if !hash(wallet_id) {
            return Err(invalid());
        }
        let nonce = crate::wallet_signer::encoded(session_nonce)?;
        if *nonce == [0; 32] {
            return Err(invalid());
        }
        let c: Context =
            serde_json::from_value(parse(context).ok_or_else(invalid)?).map_err(|_| invalid())?;
        let (_, ownership) = signet_swap_ownership(&seed, &nonce, &c)?;
        signet_session_mailbox(&seed, &nonce, &c, &ownership)?;
        let key =
            crate::wallet::signet_swap_identity_key(&seed, &*c.signet_identity_nonce(&nonce)?)?;
        Ok(Self {
            context: context.into(),
            wallet: wallet_id.into(),
            actor: ownership["local_author_pubkey"]
                .as_str()
                .ok_or_else(invalid)?
                .into(),
            key,
        })
    }
}
#[wasm_bindgen]
pub struct BrowserSignetReceiptSigner {
    owned: OwnedReceiptIdentity,
}
#[wasm_bindgen]
impl BrowserSignetReceiptSigner {
    #[wasm_bindgen(constructor)]
    pub fn new(
        context: &str,
        wallet_id: &str,
        session_nonce: &str,
        seed: Vec<u8>,
    ) -> Result<Self, JsValue> {
        Ok(Self {
            owned: OwnedReceiptIdentity::new(context, wallet_id, session_nonce, seed)?,
        })
    }
}

fn sign(
    review: &mut BrowserSignetIsolatedSettlementReview,
    raw: &str,
    now: u64,
    entropy: &[u8],
    signer: BrowserSignetReceiptSigner,
) -> Option<Value> {
    let signer = signer.owned;
    if entropy.len() != 128 || entropy[32..64].iter().all(|&n| n == 0) {
        return None;
    }
    let req = parse(raw)?;
    let u = &req["unsigned_event"];
    let issued = number(&u["created_at"])?;
    let state = review.value(now)?;
    if req["context_json"] != signer.context
        || req["binding"]["wallet_id"] != signer.wallet
        || u["author_pubkey"] != signer.actor
        || issued < number(&state["created_at_utc"])?
        || now < issued
        || now >= number(&req["approval_deadline_utc"])?
    {
        return None;
    }
    let life = number(&u["expires_at"])?.checked_sub(issued)?;
    let mut proof = crate::signet_receipt::proof(review, &signer.context, now)?;
    proof["checked_at_utc"] = json!(issued.to_string());
    let expected = make(
        &signer.context,
        binding(&canonical(&req["binding"])?)?,
        u["nonce"].as_str()?,
        life,
        issued,
        proof,
    )?;
    if req != expected {
        return None;
    }
    let time = VerifyTime {
        now,
        future_tolerance: 0,
    };
    let event =
        purity_wire::sign(u.clone(), &signer.key, entropy[..32].try_into().ok()?, time).ok()?;
    let c = parse(&signer.context)?;
    let peer = &c[if c["order"]["author_pubkey"] == signer.actor {
        "take"
    } else {
        "order"
    }]["payload"]["contact"];
    let outer = purity_wire::seal_private(
        &event,
        peer,
        purity_wire::SealKeys {
            signing_key: &signer.key,
            nonce: entropy[32..64].try_into().ok()?,
            entropy: entropy[64..96].try_into().ok()?,
            aux: entropy[96..].try_into().ok()?,
        },
        time,
    )
    .ok()?;
    let inner = canonical(event.value())?;
    checked(&signer.context, &signer.actor, &inner, now)?;
    let mut result = json!({"format":"purity-signet-local-receipt-proposal-v1","trade_id":event.value()["payload"]["trade_id"],"agreement_id":event.value()["payload"]["agreement_id"],
  "local_author_pubkey":signer.actor,"receipt_id":event.value()["payload"]["receipt_id"],"inner_event_id":event.id(),"inner_event_json":inner,
  "outer_event_id":outer.id(),"outer_event_json":canonical(outer.value())?,"checked_at_utc":now.to_string(),"approval_deadline_utc":req["approval_deadline_utc"]});
    crate::signet_receipt::flags(&mut result);
    Some(result)
}

#[wasm_bindgen]
impl BrowserSignetIsolatedSettlementReview {
    pub fn receipt_proposal_request(
        &mut self,
        context: &str,
        binding: &str,
        nonce: &str,
        lifetime_seconds: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        let req = request(
            self,
            context,
            binding,
            nonce,
            number(&json!(lifetime_seconds)).ok_or_else(invalid)?,
            number(&json!(now_utc)).ok_or_else(invalid)?,
        )
        .ok_or_else(invalid)?;
        canonical(&req).ok_or_else(invalid)
    }
    pub fn sign_receipt_proposal(
        &mut self,
        request_json: &str,
        now_utc: &str,
        entropy: Vec<u8>,
        signer: Option<BrowserSignetReceiptSigner>,
    ) -> Result<String, JsValue> {
        let entropy = Zeroizing::new(entropy);
        let signer = signer.ok_or_else(invalid)?;
        let result = sign(
            self,
            request_json,
            number(&json!(now_utc)).ok_or_else(invalid)?,
            &entropy,
            signer,
        )
        .ok_or_else(invalid)?;
        canonical(&result).ok_or_else(invalid)
    }
}
#[wasm_bindgen]
pub fn validate_signet_receipt_proposal_claim(
    context: &str,
    author: &str,
    inner: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    canonical(
        &claim(
            context,
            author,
            inner,
            number(&json!(now_utc)).ok_or_else(invalid)?,
        )
        .ok_or_else(invalid)?,
    )
    .ok_or_else(invalid)
}
pub(super) fn opened_receipt(
    seed: &[u8],
    session_nonce: &str,
    context: &str,
    outer: &str,
    now_utc: &str,
) -> Result<(u64, VerifiedEvent, VerifiedEvent), JsValue> {
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let c: Context =
        serde_json::from_value(parse(context).ok_or_else(invalid)?).map_err(|_| invalid())?;
    let (_, ownership) = signet_swap_ownership(seed, &nonce, &c)?;
    let key = signet_session_mailbox(seed, &nonce, &c, &ownership)?;
    let source = parse(context).ok_or_else(invalid)?;
    let own = &source[if ownership["party"] == "maker" {
        "order"
    } else {
        "take"
    }];
    let peer = &source[if ownership["party"] == "maker" {
        "take"
    } else {
        "order"
    }];
    let now = number(&json!(now_utc)).ok_or_else(invalid)?;
    let time = VerifyTime {
        now,
        future_tolerance: 0,
    };
    let outer = purity_wire::verify(outer.as_bytes(), time).map_err(|_| invalid())?;
    if outer.kind() != "PRIVATE"
        || outer.author() != peer["author_pubkey"].as_str().ok_or_else(invalid)?
        || outer.value()["network_context"] != own["network_context"]
    {
        return Err(invalid());
    }
    let inner = purity_wire::open_private(
        &outer,
        &key,
        own["payload"]["contact"]["recipient_mailbox"]
            .as_str()
            .ok_or_else(invalid)?,
        time,
    )
    .map_err(|_| invalid())?;
    Ok((now, outer, inner))
}

#[wasm_bindgen]
pub fn inspect_signet_peer_receipt_proposal(
    seed: Vec<u8>,
    session_nonce: &str,
    context: &str,
    outer: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let (now, outer, inner) = opened_receipt(&seed, session_nonce, context, outer, now_utc)?;
    if inner.kind() != "RECEIPT_PROPOSE" {
        return Ok("null".into());
    }
    let mut result = claim(
        context,
        inner.author(),
        &canonical(inner.value()).ok_or_else(invalid)?,
        now,
    )
    .ok_or_else(invalid)?;
    result["outer_event_id"] = json!(outer.id());
    canonical(&result).ok_or_else(invalid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const NOW: u64 = 1_792_404_000;
    fn fixture(
        actor: usize,
        branch: &str,
    ) -> (BrowserSignetIsolatedSettlementReview, String, String) {
        let ctx: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-contract-semantics-v1.json"
        ))
        .unwrap();
        let review = BrowserSignetIsolatedSettlementReview::new(
            Some(crate::signet_settlement::isolated_settlement_test_model(
                branch, actor,
            )),
            Some(crate::signet_isolation::isolated_settlement_test_model(
                actor, "300",
            )),
            &NOW.to_string(),
        )
        .unwrap();
        (review,ctx["context"].to_string(),json!({"wallet_id":"71".repeat(32),"source_digest":"81".repeat(32),"operation_nonce":"91".repeat(32)}).to_string())
    }
    #[test]
    fn current_redeemed_native_prepares_private_proposal_without_public_receipt_permission() {
        for actor in [0, 1] {
            let (mut r, c, b) = fixture(actor, "redeem");
            let req = request(&mut r, &c, &b, &"31".repeat(32), 600, NOW)
                .expect("current proposal request");
            assert_eq!(req["unsigned_event"]["protocol"], "purity-swap");
            assert_eq!(req["unsigned_event"]["message_type"], "RECEIPT_PROPOSE");
            assert_eq!(req["approval_deadline_utc"], (NOW + 30).to_string());
            assert_eq!(req["receipt_authorized"], false);
        }
    }
    fn signer(c: &str, actor: usize) -> BrowserSignetReceiptSigner {
        let v = parse(c).unwrap();
        let mut key = [0u8; 32];
        key[31] = actor as u8 + 1;
        BrowserSignetReceiptSigner {
            owned: OwnedReceiptIdentity {
                context: c.into(),
                wallet: "71".repeat(32),
                actor: v[if actor == 0 { "order" } else { "take" }]["author_pubkey"]
                    .as_str()
                    .unwrap()
                    .into(),
                key: Zeroizing::new(key),
            },
        }
    }
    fn signed(actor: usize) -> (String, Value, Value) {
        let (mut r, c, b) = fixture(actor, "redeem");
        let req = request(&mut r, &c, &b, &"31".repeat(32), 600, NOW).unwrap();
        let value = sign(
            &mut r,
            &canonical(&req).unwrap(),
            NOW + 1,
            &[42; 128],
            signer(&c, actor),
        )
        .expect("current bound private signature");
        (c, req, value)
    }
    #[test]
    fn both_parties_sign_only_current_proposals_and_peer_opens_original_hpke_envelope() {
        let mut cases = vec![];
        for actor in [0, 1] {
            let (c, req, v) = signed(actor);
            let at = VerifyTime {
                now: NOW + 1,
                future_tolerance: 0,
            };
            let inner = purity_wire::verify(v["inner_event_json"].as_str().unwrap().as_bytes(), at)
                .unwrap();
            let outer = purity_wire::verify(v["outer_event_json"].as_str().unwrap().as_bytes(), at)
                .unwrap();
            let mut peer = [0u8; 32];
            peer[31] = if actor == 0 { 22 } else { 21 };
            let ctx = parse(&c).unwrap();
            let opened = purity_wire::open_private(
                &outer,
                &peer,
                ctx[if actor == 0 { "take" } else { "order" }]["payload"]["contact"]
                    ["recipient_mailbox"]
                    .as_str()
                    .unwrap(),
                at,
            )
            .unwrap();
            assert_eq!(opened.value(), inner.value());
            assert_eq!(
                inner.value()["payload"]["receipt_body"],
                req["proof"]["receipt_body"]
            );
            let archived = claim(
                &c,
                inner.author(),
                v["inner_event_json"].as_str().unwrap(),
                NOW + 1000,
            )
            .unwrap();
            assert_eq!(archived["settlement_verified"], false);
            assert_eq!(v["receipt_authorized"], false);
            cases.push(json!({"context_json":c,"request":req,"result":v}));
        }
        let frozen: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-receipt-proposal-model-v1.json"
        ))
        .unwrap();
        assert_eq!(json!(cases), frozen["cases"]);
        if let Ok(path) = std::env::var("PURITY_RECEIPT_PROPOSAL_VECTOR") {
            std::fs::write(path,serde_json::to_vec_pretty(&json!({"warning":"PUBLIC TEST KEYS AND SYNTHETIC HIGH-CHAIN MODELS ONLY; NOT PUBLIC CHAIN SETTLEMENT EVIDENCE","now_utc":NOW.to_string(),"cases":cases})).unwrap()).unwrap();
        }
    }
    #[test]
    fn proposal_signature_rejects_changed_request_stale_review_wrong_owner_and_bad_entropy() {
        for actor in [0, 1] {
            for field in [
                "amount", "point", "context", "wallet", "binding", "deadline", "flag", "nonce",
            ] {
                let (mut r, c, b) = fixture(actor, "redeem");
                let mut q = request(&mut r, &c, &b, &"31".repeat(32), 600, NOW).unwrap();
                match field {
                    "amount" => {
                        q["unsigned_event"]["payload"]["receipt_body"]["base_amount"] = json!("1")
                    }
                    "point" => {
                        q["proof"]["receipt_body"]["first"]["redeem_txid"] = json!("aa".repeat(32))
                    }
                    "context" => q["context_json"] = json!("{}"),
                    "wallet" => q["binding"]["wallet_id"] = json!("aa".repeat(32)),
                    "binding" => q["binding"]["extra"] = json!(true),
                    "deadline" => q["approval_deadline_utc"] = json!((NOW + 31).to_string()),
                    "flag" => q["receipt_authorized"] = json!(true),
                    "nonce" => q["unsigned_event"]["nonce"] = json!("00".repeat(32)),
                    _ => unreachable!(),
                }
                assert!(
                    sign(
                        &mut r,
                        &canonical(&q).unwrap(),
                        NOW + 1,
                        &[42; 128],
                        signer(&c, actor)
                    )
                    .is_none(),
                    "{field}"
                );
            }
            for delta in [0, 30, 1000] {
                let (mut r, c, b) = fixture(actor, "redeem");
                let q = request(&mut r, &c, &b, &"31".repeat(32), 600, NOW).unwrap();
                let at = if delta == 0 { NOW - 1 } else { NOW + delta };
                assert!(sign(
                    &mut r,
                    &canonical(&q).unwrap(),
                    at,
                    &[42; 128],
                    signer(&c, actor)
                )
                .is_none());
            }
            for entropy in [vec![42; 127], vec![42; 129], vec![0; 128]] {
                let (mut r, c, b) = fixture(actor, "redeem");
                let q = request(&mut r, &c, &b, &"31".repeat(32), 600, NOW).unwrap();
                assert!(sign(
                    &mut r,
                    &canonical(&q).unwrap(),
                    NOW + 1,
                    &entropy,
                    signer(&c, actor)
                )
                .is_none());
            }
            let (mut r, c, b) = fixture(actor, "redeem");
            let q = request(&mut r, &c, &b, &"31".repeat(32), 600, NOW).unwrap();
            assert!(sign(
                &mut r,
                &canonical(&q).unwrap(),
                NOW + 1,
                &[42; 128],
                signer(&c, 1 - actor)
            )
            .is_none());
        }
        let (mut r, c, b) = fixture(0, "refund");
        assert!(request(&mut r, &c, &b, &"31".repeat(32), 600, NOW).is_none());
        for life in [0, 3601, u64::MAX] {
            let (mut r, c, b) = fixture(0, "redeem");
            assert!(request(&mut r, &c, &b, &"31".repeat(32), life, NOW).is_none());
        }
    }
}
