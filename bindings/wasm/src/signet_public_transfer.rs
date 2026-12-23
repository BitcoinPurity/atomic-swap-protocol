use crate::signet_receipt_proposal::{opened_receipt, OwnedReceiptIdentity};
use purity_wire::VerifyTime;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;
fn invalid() -> JsValue {
    JsValue::from_str("invalid owned Signet public receipt private transfer")
}
fn number(raw: &str) -> Option<u64> {
    purity_wire::uint(&json!(raw)).ok()
}
fn canonical(v: &Value) -> Option<String> {
    String::from_utf8(purity_wire::canonical(v).ok()?).ok()
}
fn seal(own: OwnedReceiptIdentity, event: &str, entropy: &[u8], now: u64) -> Option<Value> {
    if entropy.len() != 96 || entropy[..32].iter().all(|&b| b == 0) {
        return None;
    }
    let inner = crate::signet_public_receipt::public_event(&own.context, &own.actor, event, now)?;
    if now >= purity_wire::uint(&inner.value()["expires_at"]).ok()? {
        return None;
    }
    let c = purity_wire::parse_local_strict(own.context.as_bytes()).ok()?;
    let peer = &c[if c["order"]["author_pubkey"] == own.actor {
        "take"
    } else {
        "order"
    }]["payload"]["contact"];
    let outer = purity_wire::seal_private(
        &inner,
        peer,
        purity_wire::SealKeys {
            signing_key: &own.key,
            nonce: entropy[..32].try_into().ok()?,
            entropy: entropy[32..64].try_into().ok()?,
            aux: entropy[64..].try_into().ok()?,
        },
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .ok()?;
    let payload = &inner.value()["payload"];
    let mut result = json!({"format":"purity-signet-private-public-receipt-v1","wallet_id":own.wallet,"trade_id":payload["receipt_body"]["trade_id"],"agreement_id":payload["receipt_body"]["agreement_id"],"local_author_pubkey":own.actor,"receipt_id":payload["receipt_id"],"inner_event_id":inner.id(),"inner_event_json":event,"outer_event_id":outer.id(),"outer_event_json":canonical(outer.value())?,"checked_at_utc":now.to_string(),"publication_authorized":false});
    crate::signet_receipt::flags(&mut result);
    Some(result)
}
#[wasm_bindgen]
pub fn seal_signet_public_receipt(
    seed: Vec<u8>,
    session_nonce: &str,
    wallet_id: &str,
    context: &str,
    event: &str,
    entropy: Vec<u8>,
    now_utc: &str,
) -> Result<String, JsValue> {
    let entropy = Zeroizing::new(entropy);
    let owned = OwnedReceiptIdentity::new(context, wallet_id, session_nonce, seed)?;
    canonical(
        &seal(owned, event, &entropy, number(now_utc).ok_or_else(invalid)?).ok_or_else(invalid)?,
    )
    .ok_or_else(invalid)
}
#[wasm_bindgen]
pub fn inspect_signet_peer_public_receipt(
    seed: Vec<u8>,
    session_nonce: &str,
    context: &str,
    outer: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let (now, outer, inner) = opened_receipt(&seed, session_nonce, context, outer, now_utc)?;
    if inner.kind() != "TRADE_RECEIPT" {
        return Ok("null".into());
    }
    let mut claim = crate::signet_public_receipt::claim(
        context,
        inner.author(),
        &canonical(inner.value()).ok_or_else(invalid)?,
        now,
    )
    .ok_or_else(invalid)?;
    claim["outer_event_id"] = json!(outer.id());
    canonical(&claim).ok_or_else(invalid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use zeroize::Zeroizing;
    fn identity(c: &Value, actor: usize) -> OwnedReceiptIdentity {
        let mut key = [0u8; 32];
        key[31] = actor as u8 + 1;
        OwnedReceiptIdentity {
            context: c["context_json"].as_str().unwrap().into(),
            wallet: "71".repeat(32),
            actor: c["result"]["local_author_pubkey"].as_str().unwrap().into(),
            key: Zeroizing::new(key),
        }
    }
    #[test]
    fn valid_owned_public_signature_is_sealed_only_for_the_original_peer() {
        let v: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-public-receipt-model-v1.json"
        ))
        .unwrap();
        for actor in [0, 1] {
            let c = &v["cases"][actor];
            let mut key = [0u8; 32];
            key[31] = actor as u8 + 1;
            let own = OwnedReceiptIdentity {
                context: c["context_json"].as_str().unwrap().into(),
                wallet: "71".repeat(32),
                actor: c["result"]["local_author_pubkey"].as_str().unwrap().into(),
                key: Zeroizing::new(key),
            };
            let result = seal(
                own,
                c["result"]["event_json"].as_str().unwrap(),
                &[42; 96],
                1792404003,
            )
            .expect("owned public signature private envelope");
            assert_eq!(result["publication_authorized"], json!(false));
        }
    }
    #[test]
    fn both_envelopes_decrypt_to_exact_public_signatures_and_freeze_portable_bytes() {
        let v: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-public-receipt-model-v1.json"
        ))
        .unwrap();
        let mut cases = vec![];
        for actor in [0, 1] {
            let c = &v["cases"][actor];
            let result = seal(
                identity(c, actor),
                c["result"]["event_json"].as_str().unwrap(),
                &[42; 96],
                1792404003,
            )
            .unwrap();
            let outer = purity_wire::verify(
                result["outer_event_json"].as_str().unwrap().as_bytes(),
                VerifyTime {
                    now: 1792404003,
                    future_tolerance: 0,
                },
            )
            .unwrap();
            let mut key = [0u8; 32];
            key[31] = if actor == 0 { 22 } else { 21 };
            let context: Value = serde_json::from_str(c["context_json"].as_str().unwrap()).unwrap();
            let peer = &context[if actor == 0 { "take" } else { "order" }]["payload"]["contact"];
            let inner = purity_wire::open_private(
                &outer,
                &key,
                peer["recipient_mailbox"].as_str().unwrap(),
                VerifyTime {
                    now: 1792404003,
                    future_tolerance: 0,
                },
            )
            .unwrap();
            assert_eq!(canonical(inner.value()).unwrap(), c["result"]["event_json"]);
            assert_eq!(result["inner_event_id"], inner.id());
            cases.push(json!({"context_json":c["context_json"],"result":result}));
        }
        let vector = json!({"warning":"PUBLIC TEST KEYS AND SYNTHETIC SETTLEMENT CLAIMS ONLY; NO PUBLIC FUNDED EVIDENCE","now_utc":"1792404003","cases":cases});
        let frozen: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-public-transfer-model-v1.json"
        ))
        .unwrap();
        assert_eq!(vector, frozen);
        if let Ok(path) = std::env::var("PURITY_PUBLIC_TRANSFER_VECTOR") {
            std::fs::write(path, serde_json::to_vec_pretty(&vector).unwrap()).unwrap();
        }
    }
    #[test]
    fn public_envelopes_reject_wrong_actor_private_proposals_changed_signatures_expiry_and_entropy()
    {
        let v: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-public-receipt-model-v1.json"
        ))
        .unwrap();
        let proposals: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-receipt-proposal-model-v1.json"
        ))
        .unwrap();
        for actor in [0, 1] {
            let c = &v["cases"][actor];
            for raw in [
                v["cases"][1 - actor]["result"]["event_json"]
                    .as_str()
                    .unwrap(),
                proposals["cases"][actor]["result"]["inner_event_json"]
                    .as_str()
                    .unwrap(),
            ] {
                assert!(seal(identity(c, actor), raw, &[42; 96], 1792404003).is_none());
            }
            for entropy in [vec![42; 95], vec![42; 97], vec![0; 96]] {
                assert!(seal(
                    identity(c, actor),
                    c["result"]["event_json"].as_str().unwrap(),
                    &entropy,
                    1792404003
                )
                .is_none());
            }
            let mut bad: Value =
                serde_json::from_str(c["result"]["event_json"].as_str().unwrap()).unwrap();
            bad["signature"] = json!("00".repeat(64));
            assert!(seal(
                identity(c, actor),
                &canonical(&bad).unwrap(),
                &[42; 96],
                1792404003
            )
            .is_none());
            for at in [1792404001, 1792404602] {
                assert!(seal(
                    identity(c, actor),
                    c["result"]["event_json"].as_str().unwrap(),
                    &[42; 96],
                    at
                )
                .is_none());
            }
        }
    }
}
