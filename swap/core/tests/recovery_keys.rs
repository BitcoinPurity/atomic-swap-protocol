use bitcoin::{
    secp256k1::{Keypair, Message, Secp256k1, SecretKey},
    PublicKey,
};
use purity_swap::{
    recovery_key_commitment, validate_signed_agreement, ApprovedAssetLimits, RecoveryKeyProof, Role,
};
use serde_json::{json, Value};
fn key(n: u8) -> SecretKey {
    let mut b = [0; 32];
    b[31] = n;
    SecretKey::from_slice(&b).unwrap()
}
fn sample() -> (Value, RecoveryKeyProof) {
    let s = Secp256k1::new();
    let m = Message::from_digest([7; 32]);
    let p = Keypair::from_secret_key(&s, &key(1));
    (
        json!({"identity_pubkey":p.x_only_public_key().0.to_string(),"first_pubkey":PublicKey::new(key(12).public_key(&s)).to_string(),"second_pubkey":PublicKey::new(key(11).public_key(&s)).to_string()}),
        RecoveryKeyProof {
            identity_signature: s.sign_schnorr_no_aux_rand(&m, &p).to_string(),
            first_signature: s.sign_ecdsa(&m, &key(12)).to_string(),
            second_signature: s.sign_ecdsa(&m, &key(11)).to_string(),
        },
    )
}
#[test]
fn proof_requires_the_same_digest_and_all_three_keys() {
    let (k, p) = sample();
    assert!(p.verify(&hex::encode([7; 32]), &k).is_ok());
    assert!(p.verify(&hex::encode([8; 32]), &k).is_err());
    let mut q = p.clone();
    q.first_signature = p.second_signature.clone();
    assert!(q.verify(&hex::encode([7; 32]), &k).is_err());
    let mut q = p;
    q.identity_signature = q.identity_signature.to_uppercase();
    assert!(q.verify(&hex::encode([7; 32]), &k).is_err());
}
#[test]
fn proof_rejects_high_s_trailing_sighash_and_noncanonical_or_missing_keys() {
    let (k, p) = sample();
    let n =
        hex::decode("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141").unwrap();
    let mut compact = bitcoin::secp256k1::ecdsa::Signature::from_str(&p.first_signature)
        .unwrap()
        .serialize_compact();
    let mut borrow = 0i16;
    for i in (0..32).rev() {
        let x = n[i] as i16 - compact[i + 32] as i16 - borrow;
        compact[i + 32] = x.rem_euclid(256) as u8;
        borrow = i16::from(x < 0);
    }
    let mut q = p.clone();
    q.first_signature = bitcoin::secp256k1::ecdsa::Signature::from_compact(&compact)
        .unwrap()
        .to_string();
    assert!(q.verify(&hex::encode([7; 32]), &k).is_err());
    for sig in [
        p.first_signature.clone() + "01",
        "00".into(),
        p.first_signature.to_uppercase(),
    ] {
        let mut q = p.clone();
        q.first_signature = sig;
        assert!(q.verify(&hex::encode([7; 32]), &k).is_err());
    }
    let mut missing = k.clone();
    missing.as_object_mut().unwrap().remove("first_pubkey");
    assert!(p.verify(&hex::encode([7; 32]), &missing).is_err());
    let mut uncompressed = k;
    uncompressed["first_pubkey"] =
        PublicKey::new_uncompressed(key(12).public_key(&Secp256k1::new()))
            .to_string()
            .into();
    assert!(p.verify(&hex::encode([7; 32]), &uncompressed).is_err());
}
#[test]
fn proof_shape_rejects_unknown_and_duplicate_signature_fields() {
    let (_, p) = sample();
    let mut extra = serde_json::to_value(&p).unwrap();
    extra["secret_hex"] = "fixture".into();
    assert!(serde_json::from_value::<RecoveryKeyProof>(extra).is_err());
    let raw =
        serde_json::to_string(&p)
            .unwrap()
            .replacen("{", "{\"identity_signature\":\"00\",", 1);
    assert!(serde_json::from_str::<RecoveryKeyProof>(&raw).is_err());
}
#[test]
fn keys_derive_from_signed_roles_and_both_htlc_branches() {
    let e: Value = serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let v = |i: usize| {
        purity_wire::verify(
            serde_json::to_string(&e[i]["event"]).unwrap().as_bytes(),
            purity_wire::VerifyTime {
                now: 1800000001,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let (o, t, a) = (v(0), v(1), v(2));
    let c = &o.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: c["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: c["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: c["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: c["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2100000000000000,
        quote_max_money: 2100000000000000,
        base_dust: 546,
        quote_dust: 546,
    };
    let g = validate_signed_agreement(&o, &t, &a, &limits).unwrap();
    let terms = g.validated().terms();
    for role in [Role::Initiator, Role::Participant] {
        let i = role == Role::Initiator;
        let maker = (terms["initiator_party"] == "maker") == i;
        assert_eq!(
            recovery_key_commitment(&g, role),
            json!({"identity_pubkey":terms[if maker{"maker_pubkey"}else{"taker_pubkey"}],"first_pubkey":terms["first"][if i{"refund_pubkey"}else{"redeem_pubkey"}],"second_pubkey":terms["second"][if i{"redeem_pubkey"}else{"refund_pubkey"}]})
        );
    }
}
use std::str::FromStr;
