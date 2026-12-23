use crate::signet_finality::BrowserSignetIsolatedSettlementReview;
use crate::signet_receipt_proposal::{binding, checked, OwnedReceiptIdentity};
use crate::transactions::Context;
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;
fn invalid() -> JsValue {
    JsValue::from_str("invalid current Signet public receipt signature")
}
fn parse(raw: &str) -> Option<Value> {
    purity_wire::parse_local_strict(raw.as_bytes()).ok()
}
fn number(value: &Value) -> Option<u64> {
    purity_wire::uint(value).ok()
}
fn canonical(value: &Value) -> Option<String> {
    String::from_utf8(purity_wire::canonical(value).ok()?).ok()
}
fn hash(raw: &str) -> bool {
    raw.len() == 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && raw != "00".repeat(32)
}
fn disclosure() -> Value {
    json!({"optional":true,"identities_and_chains_linked":true,"gross_amounts_price_and_chain_points_disclosed":true,"signature_can_be_redistributed":true,"disclosure_cannot_be_revoked":true,"publication_authorized":false})
}
fn make(
    context: &str,
    peer: &str,
    bound: Value,
    nonce: &str,
    life: u64,
    issued: u64,
    proof: Value,
) -> Option<Value> {
    if !hash(nonce) || !(1..=3600).contains(&life) || number(&proof["checked_at_utc"])? != issued {
        return None;
    }
    let source = parse(context)?;
    let author = if source["order"]["author_pubkey"] == proof["local_author_pubkey"] {
        source["take"]["author_pubkey"].as_str()?
    } else if source["take"]["author_pubkey"] == proof["local_author_pubkey"] {
        source["order"]["author_pubkey"].as_str()?
    } else {
        return None;
    };
    let p = checked(context, author, peer, issued)?;
    if issued >= number(&p.value()["expires_at"])?
        || p.value()["payload"]["receipt_id"] != proof["receipt_id"]
        || p.value()["payload"]["receipt_body"] != proof["receipt_body"]
    {
        return None;
    }
    let expiry = issued.checked_add(life)?;
    let deadline = issued
        .checked_add(30)?
        .min(number(&proof["expires_at_utc"])?)
        .min(expiry)
        .min(number(&p.value()["expires_at"])?);
    if deadline <= issued {
        return None;
    }
    let unsigned = json!({"protocol":"purity-order","protocol_version":"1","message_type":"TRADE_RECEIPT","network_context":proof["network_context"],"author_pubkey":proof["local_author_pubkey"],"created_at":issued.to_string(),"expires_at":expiry.to_string(),"nonce":nonce,"extensions":[],"payload":{"receipt_id":proof["receipt_id"],"receipt_body":proof["receipt_body"]}});
    let mut q = json!({"format":"purity-signet-public-receipt-request-v1","context_json":context,"binding":bound,"proof":proof,"peer_proposal_id":p.id(),"peer_proposal_json":peer,"disclosure":disclosure(),"unsigned_event":unsigned,"approval_deadline_utc":deadline.to_string()});
    crate::signet_receipt::flags(&mut q);
    Some(q)
}
fn request(
    r: &mut BrowserSignetIsolatedSettlementReview,
    c: &str,
    p: &str,
    b: &str,
    n: &str,
    life: u64,
    now: u64,
) -> Option<Value> {
    make(
        c,
        p,
        binding(b)?,
        n,
        life,
        now,
        crate::signet_receipt::proof(r, c, now)?,
    )
}
pub(super) fn public_event(
    context: &str,
    author: &str,
    raw: &str,
    now: u64,
) -> Option<VerifiedEvent> {
    let value = parse(raw)?;
    let at = number(&value["created_at"])?;
    let expiry = number(&value["expires_at"])?;
    let source = parse(context)?;
    let c: Context = serde_json::from_value(source.clone()).ok()?;
    let a = c.agreement().ok()?;
    let accepted = ["order", "take", "accept"]
        .into_iter()
        .map(|k| number(&source[k]["created_at"]))
        .collect::<Option<Vec<_>>>()?
        .into_iter()
        .max()?;
    let market =
        crate::transactions::signet_market_for_context(&source["order"]["network_context"]).ok()?;
    if now < at
        || at < accepted
        || source["asset_limits"] != market["asset_limits"]
        || source["order"]["network_context"] != market["network_context"]
        || ![
            source["order"]["author_pubkey"].as_str()?,
            source["take"]["author_pubkey"].as_str()?,
        ]
        .contains(&author)
        || !expiry
            .checked_sub(at)
            .is_some_and(|n| (1..=3600).contains(&n))
    {
        return None;
    }
    let e = purity_wire::verify(
        raw.as_bytes(),
        VerifyTime {
            now: at,
            future_tolerance: 0,
        },
    )
    .ok()?;
    let body = &value["payload"]["receipt_body"];
    if e.kind() != "TRADE_RECEIPT"
        || e.author() != author
        || value["protocol"] != "purity-order"
        || value["network_context"] != source["order"]["network_context"]
        || canonical(e.value())? != raw
        || crate::signet_receipt::receipt_identity(&source, &a)
            .as_object()?
            .iter()
            .any(|(k, v)| body[k] != *v)
        || number(&body["settled_time_mtp"])?
            != number(&body["first"]["block_mtp"])?.max(number(&body["second"]["block_mtp"])?)
    {
        return None;
    }
    Some(e)
}
pub(super) fn claim(c: &str, author: &str, raw: &str, now: u64) -> Option<Value> {
    let e = public_event(c, author, raw, now)?;
    let p = &e.value()["payload"];
    let mut v = json!({"format":"purity-signet-public-receipt-claim-v1","trade_id":p["receipt_body"]["trade_id"],"agreement_id":p["receipt_body"]["agreement_id"],"author_pubkey":author,"event_id":e.id(),"event_json":raw,"receipt_id":p["receipt_id"],"receipt_body":p["receipt_body"],"settlement_verified":false,"publication_authorized":false});
    crate::signet_receipt::flags(&mut v);
    Some(v)
}
#[wasm_bindgen]
pub struct BrowserSignetPublicReceiptSigner {
    owned: OwnedReceiptIdentity,
}
#[wasm_bindgen]
impl BrowserSignetPublicReceiptSigner {
    #[wasm_bindgen(constructor)]
    pub fn new(context: &str, wallet: &str, nonce: &str, seed: Vec<u8>) -> Result<Self, JsValue> {
        Ok(Self {
            owned: OwnedReceiptIdentity::new(context, wallet, nonce, seed)?,
        })
    }
}
fn sign(
    r: &mut BrowserSignetIsolatedSettlementReview,
    raw: &str,
    now: u64,
    aux: &[u8],
    signer: BrowserSignetPublicReceiptSigner,
) -> Option<Value> {
    let signer = signer.owned;
    let q = parse(raw)?;
    let u = &q["unsigned_event"];
    let issued = number(&u["created_at"])?;
    let state = r.value(now)?;
    if aux.len() != 32
        || q["context_json"] != signer.context
        || q["binding"]["wallet_id"] != signer.wallet
        || u["author_pubkey"] != signer.actor
        || issued < number(&state["created_at_utc"])?
        || now < issued
        || now >= number(&q["approval_deadline_utc"])?
    {
        return None;
    }
    let peer = q["peer_proposal_json"].as_str()?;
    let p = parse(peer)?;
    if now >= number(&p["expires_at"])? {
        return None;
    }
    let mut proof = crate::signet_receipt::proof(r, &signer.context, now)?;
    proof["checked_at_utc"] = json!(issued.to_string());
    let expected = make(
        &signer.context,
        peer,
        binding(&canonical(&q["binding"])?)?,
        u["nonce"].as_str()?,
        number(&u["expires_at"])?.checked_sub(issued)?,
        issued,
        proof,
    )?;
    if q != expected {
        return None;
    }
    let e = purity_wire::sign(
        u.clone(),
        &signer.key,
        aux.try_into().ok()?,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .ok()?;
    let event_json = canonical(e.value())?;
    public_event(&signer.context, &signer.actor, &event_json, now)?;
    let mut v = json!({"format":"purity-signet-local-public-receipt-v1","trade_id":q["proof"]["receipt_body"]["trade_id"],"agreement_id":q["proof"]["receipt_body"]["agreement_id"],"local_author_pubkey":signer.actor,"peer_proposal_id":q["peer_proposal_id"],"receipt_id":q["proof"]["receipt_id"],"event_id":e.id(),"event_json":event_json,"checked_at_utc":now.to_string(),"approval_deadline_utc":q["approval_deadline_utc"],"publication_authorized":false});
    crate::signet_receipt::flags(&mut v);
    Some(v)
}
#[wasm_bindgen]
impl BrowserSignetIsolatedSettlementReview {
    pub fn public_receipt_request(
        &mut self,
        context: &str,
        peer: &str,
        bound: &str,
        nonce: &str,
        life: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        canonical(
            &request(
                self,
                context,
                peer,
                bound,
                nonce,
                number(&json!(life)).ok_or_else(invalid)?,
                number(&json!(now)).ok_or_else(invalid)?,
            )
            .ok_or_else(invalid)?,
        )
        .ok_or_else(invalid)
    }
    pub fn sign_public_receipt(
        &mut self,
        raw: &str,
        now: &str,
        aux: Vec<u8>,
        signer: Option<BrowserSignetPublicReceiptSigner>,
    ) -> Result<String, JsValue> {
        let aux = Zeroizing::new(aux);
        let signer = signer.ok_or_else(invalid)?;
        canonical(
            &sign(
                self,
                raw,
                number(&json!(now)).ok_or_else(invalid)?,
                &aux,
                signer,
            )
            .ok_or_else(invalid)?,
        )
        .ok_or_else(invalid)
    }
}
#[wasm_bindgen]
pub fn validate_signet_public_receipt_claim(
    context: &str,
    author: &str,
    event: &str,
    now: &str,
) -> Result<String, JsValue> {
    canonical(
        &claim(
            context,
            author,
            event,
            number(&json!(now)).ok_or_else(invalid)?,
        )
        .ok_or_else(invalid)?,
    )
    .ok_or_else(invalid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const BASE: u64 = 1_792_404_000;
    fn fixture(
        actor: usize,
        branch: &str,
    ) -> (
        BrowserSignetIsolatedSettlementReview,
        String,
        String,
        String,
    ) {
        let v: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-receipt-proposal-model-v1.json"
        ))
        .unwrap();
        let r = BrowserSignetIsolatedSettlementReview::new(
            Some(crate::signet_settlement::isolated_settlement_test_model(
                branch, actor,
            )),
            Some(crate::signet_isolation::isolated_settlement_test_model(
                actor, "300",
            )),
            &BASE.to_string(),
        )
        .unwrap();
        (r,v["cases"][actor]["context_json"].as_str().unwrap().into(),v["cases"][1-actor]["result"]["inner_event_json"].as_str().unwrap().into(),json!({"wallet_id":"71".repeat(32),"source_digest":"81".repeat(32),"operation_nonce":"91".repeat(32)}).to_string())
    }
    #[test]
    fn current_redeemed_review_and_peer_agreement_prepare_distinct_public_privacy_request() {
        for actor in [0, 1] {
            let (mut r, c, p, b) = fixture(actor, "redeem");
            let q = request(&mut r, &c, &p, &b, &"31".repeat(32), 600, BASE + 2)
                .expect("current peer-bound public request");
            assert_eq!(q["unsigned_event"]["message_type"], "TRADE_RECEIPT");
            assert_eq!(q["unsigned_event"]["protocol"], "purity-order");
            assert_eq!(q["disclosure"]["signature_can_be_redistributed"], true);
            assert_eq!(q["disclosure"]["publication_authorized"], false);
        }
    }
    fn signer(c: &str, actor: usize) -> BrowserSignetPublicReceiptSigner {
        let v = parse(c).unwrap();
        let mut k = [0u8; 32];
        k[31] = actor as u8 + 1;
        BrowserSignetPublicReceiptSigner {
            owned: OwnedReceiptIdentity {
                context: c.into(),
                wallet: "71".repeat(32),
                actor: v[if actor == 0 { "order" } else { "take" }]["author_pubkey"]
                    .as_str()
                    .unwrap()
                    .into(),
                key: Zeroizing::new(k),
            },
        }
    }
    #[test]
    fn both_public_signatures_bind_current_peer_body_and_allow_only_historical_unverified_claims() {
        let mut cases = vec![];
        for actor in [0, 1] {
            let (mut r, c, p, b) = fixture(actor, "redeem");
            let q = request(&mut r, &c, &p, &b, &"31".repeat(32), 600, BASE + 2).unwrap();
            let signed = sign(
                &mut r,
                &canonical(&q).unwrap(),
                BASE + 3,
                &[42; 32],
                signer(&c, actor),
            )
            .unwrap();
            let claimed = claim(
                &c,
                signed["local_author_pubkey"].as_str().unwrap(),
                signed["event_json"].as_str().unwrap(),
                BASE + 1000,
            )
            .unwrap();
            assert_eq!(claimed["settlement_verified"], false);
            assert_eq!(claimed["publication_authorized"], false);
            assert_eq!(claimed["receipt_id"], q["proof"]["receipt_id"]);
            let mut bad = claimed["receipt_body"].clone();
            bad["first"]["block_hash"] = json!("aa".repeat(32));
            assert_ne!(bad, q["proof"]["receipt_body"]);
            cases.push(json!({"context_json":c,"request":q,"result":signed}));
        }
        let v = json!({"warning":"PUBLIC TEST KEYS AND SYNTHETIC HIGH-CHAIN MODELS ONLY; NOT PUBLIC CHAIN SETTLEMENT EVIDENCE","base_utc":BASE.to_string(),"cases":cases});
        let frozen: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-public-receipt-model-v1.json"
        ))
        .unwrap();
        assert_eq!(v, frozen);
        if let Ok(path) = std::env::var("PURITY_PUBLIC_RECEIPT_VECTOR") {
            std::fs::write(path, serde_json::to_vec_pretty(&v).unwrap()).unwrap();
        }
    }
    #[test]
    fn wrong_peer_refunds_stale_requests_changed_disclosure_and_wrong_signer_never_sign() {
        for actor in [0, 1] {
            let (mut r, c, p, b) = fixture(actor, "redeem");
            let self_proposals: Value = serde_json::from_str(include_str!(
                "../../../test-vectors/local-wallet/signet-receipt-proposal-model-v1.json"
            ))
            .unwrap();
            assert!(request(
                &mut r,
                &c,
                self_proposals["cases"][actor]["result"]["inner_event_json"]
                    .as_str()
                    .unwrap(),
                &b,
                &"31".repeat(32),
                600,
                BASE + 2
            )
            .is_none());
            assert!(request(&mut r, &c, &p, &b, &"31".repeat(32), 600, BASE + 600).is_none());
            for change in [
                "disclosure",
                "author",
                "body",
                "deadline",
                "wallet",
                "flag",
                "peer",
                "extra",
            ] {
                let (mut r, c, p, b) = fixture(actor, "redeem");
                let mut q = request(&mut r, &c, &p, &b, &"31".repeat(32), 600, BASE + 2).unwrap();
                match change {
                    "disclosure" => {
                        q["disclosure"]["signature_can_be_redistributed"] = json!(false)
                    }
                    "author" => q["unsigned_event"]["author_pubkey"] = json!("aa".repeat(32)),
                    "body" => {
                        q["unsigned_event"]["payload"]["receipt_body"]["first"]["block_hash"] =
                            json!("aa".repeat(32))
                    }
                    "deadline" => q["approval_deadline_utc"] = json!((BASE + 33).to_string()),
                    "wallet" => q["binding"]["wallet_id"] = json!("aa".repeat(32)),
                    "flag" => q["publication_authorized"] = json!(true),
                    "peer" => q["peer_proposal_id"] = json!("aa".repeat(32)),
                    "extra" => q["extra"] = json!(true),
                    _ => unreachable!(),
                }
                assert!(
                    sign(
                        &mut r,
                        &canonical(&q).unwrap(),
                        BASE + 3,
                        &[42; 32],
                        signer(&c, actor)
                    )
                    .is_none(),
                    "{change}"
                );
            }
            for at in [BASE + 1, BASE + 32, BASE + 600] {
                let (mut r, c, p, b) = fixture(actor, "redeem");
                let q = request(&mut r, &c, &p, &b, &"31".repeat(32), 600, BASE + 2).unwrap();
                assert!(sign(
                    &mut r,
                    &canonical(&q).unwrap(),
                    at,
                    &[42; 32],
                    signer(&c, actor)
                )
                .is_none());
            }
            for aux in [vec![42; 31], vec![42; 33]] {
                let (mut r, c, p, b) = fixture(actor, "redeem");
                let q = request(&mut r, &c, &p, &b, &"31".repeat(32), 600, BASE + 2).unwrap();
                assert!(sign(
                    &mut r,
                    &canonical(&q).unwrap(),
                    BASE + 3,
                    &aux,
                    signer(&c, actor)
                )
                .is_none());
            }
            let (mut r, c, p, b) = fixture(actor, "redeem");
            let q = request(&mut r, &c, &p, &b, &"31".repeat(32), 600, BASE + 2).unwrap();
            assert!(sign(
                &mut r,
                &canonical(&q).unwrap(),
                BASE + 3,
                &[42; 32],
                signer(&c, 1 - actor)
            )
            .is_none());
        }
        let (mut r, c, p, b) = fixture(0, "refund");
        assert!(request(&mut r, &c, &p, &b, &"31".repeat(32), 600, BASE + 2).is_none());
    }
    #[test]
    fn a_validly_signed_wrong_chain_point_is_not_current_peer_agreement_and_peer_expiry_caps_approval(
    ) {
        for actor in [0, 1] {
            let (mut r, c, p, b) = fixture(actor, "redeem");
            let mut raw = parse(&p).unwrap();
            raw.as_object_mut().unwrap().remove("event_id");
            raw.as_object_mut().unwrap().remove("signature");
            raw["payload"]["receipt_body"]["first"]["block_hash"] = json!("aa".repeat(32));
            raw["payload"]["receipt_id"] = json!(purity_wire::digest(
                "Purity/Receipt/v1",
                &raw["payload"]["receipt_body"]
            )
            .unwrap());
            let mut key = [0u8; 32];
            key[31] = 2 - actor as u8;
            let time = VerifyTime {
                now: BASE + 2,
                future_tolerance: 0,
            };
            let peer = purity_wire::sign(raw.clone(), &key, &[42; 32], time).unwrap();
            let peer_json = canonical(peer.value()).unwrap();
            assert!(checked(&c, peer.author(), &peer_json, BASE + 2).is_some());
            assert!(request(&mut r, &c, &peer_json, &b, &"31".repeat(32), 600, BASE + 2).is_none());
            let original = parse(&p).unwrap();
            raw["payload"] = original["payload"].clone();
            raw["expires_at"] = json!((BASE + 5).to_string());
            let short = purity_wire::sign(raw, &key, &[42; 32], time).unwrap();
            let q = request(
                &mut r,
                &c,
                &canonical(short.value()).unwrap(),
                &b,
                &"31".repeat(32),
                600,
                BASE + 2,
            )
            .unwrap();
            assert_eq!(q["approval_deadline_utc"], (BASE + 5).to_string());
            assert!(sign(
                &mut r,
                &canonical(&q).unwrap(),
                BASE + 5,
                &[42; 32],
                signer(&c, actor)
            )
            .is_none());
        }
    }
}
