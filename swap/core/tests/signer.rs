use bitcoin::{consensus::deserialize, PublicKey, Transaction};
use purity_swap::{
    sign_htlc_spend, sign_htlc_spend_with, validate_funding, Htlc, SignRequest, SpendIntent,
};
use std::cell::Cell;
use std::str::FromStr;
#[test]
fn signer_reconstructs_outputs_fees_and_never_accepts_witness() {
    let v: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(v["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let redeem: Transaction =
        deserialize(&hex::decode(v["transactions"][1]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let h = Htlc::new(
        hex::decode(v["secret_hash"].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap(),
        PublicKey::from_str(v["transactions"][1]["signing_pubkey"].as_str().unwrap()).unwrap(),
        PublicKey::from_str(v["transactions"][2]["signing_pubkey"].as_str().unwrap()).unwrap(),
        1800003600,
    )
    .unwrap();
    let mut key = [0u8; 32];
    key[31] = 11;
    let intent = SpendIntent {
        contract: &h,
        prevout: redeem.input[0].previous_output,
        amount: 100000,
        destination: redeem.output[0].script_pubkey.clone(),
        fee_cap: 2000,
        min_net_amount: 98000,
        refund: false,
    };
    let unsigned = h
        .spend(
            intent.prevout,
            100000,
            intent.destination.clone(),
            1000,
            false,
        )
        .unwrap();
    assert!(sign_htlc_spend(
        &intent,
        &SignRequest {
            unsigned_tx: unsigned.clone()
        },
        &key
    )
    .is_ok());
    let mut wrong = unsigned.clone();
    wrong.output[0].value = bitcoin::Amount::from_sat(90000);
    assert!(sign_htlc_spend(&intent, &SignRequest { unsigned_tx: wrong }, &key).is_err());
    assert!(sign_htlc_spend(
        &intent,
        &SignRequest {
            unsigned_tx: redeem
        },
        &key
    )
    .is_err());
    key[31] = 12;
    assert!(sign_htlc_spend(
        &intent,
        &SignRequest {
            unsigned_tx: unsigned
        },
        &key
    )
    .is_err());
    let prev = bitcoin::TxOut {
        value: bitcoin::Amount::from_sat(201000),
        script_pubkey: funding.output[1].script_pubkey.clone(),
    };
    assert!(validate_funding(
        &funding,
        std::slice::from_ref(&prev),
        &h,
        100000,
        &funding.output[1].script_pubkey,
        10000,
        2000
    )
    .is_ok());
    let mut future_funding = funding.clone();
    future_funding.lock_time = bitcoin::absolute::LockTime::from_consensus(1_800_000_000);
    assert!(validate_funding(
        &future_funding,
        std::slice::from_ref(&prev),
        &h,
        100000,
        &funding.output[1].script_pubkey,
        10000,
        2000,
    )
    .is_err());
    let mut legacy = prev;
    legacy.script_pubkey = bitcoin::ScriptBuf::new();
    assert!(validate_funding(
        &funding,
        &[legacy],
        &h,
        100000,
        &funding.output[1].script_pubkey,
        10000,
        2000
    )
    .is_err());
}

#[test]
fn external_signer_receives_checked_template_and_result_is_verified() {
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let key = bitcoin::secp256k1::SecretKey::from_slice(&[11u8; 32]).unwrap();
    let wrong_key = bitcoin::secp256k1::SecretKey::from_slice(&[12u8; 32]).unwrap();
    let redeem = PublicKey::new(bitcoin::secp256k1::PublicKey::from_secret_key(&secp, &key));
    let refund = PublicKey::new(bitcoin::secp256k1::PublicKey::from_secret_key(
        &secp, &wrong_key,
    ));
    let h = Htlc::new([1u8; 32], redeem, refund, 1_800_003_600).unwrap();
    let destination = bitcoin::ScriptBuf::new_p2wpkh(&redeem.wpubkey_hash().unwrap());
    let prevout = bitcoin::OutPoint::null();
    let intent = SpendIntent {
        contract: &h,
        prevout,
        amount: 100_000,
        destination: destination.clone(),
        fee_cap: 2_000,
        min_net_amount: 98_000,
        refund: false,
    };
    let request = SignRequest {
        unsigned_tx: h
            .spend(prevout, 100_000, destination, 1_000, false)
            .unwrap(),
    };
    let called = Cell::new(false);
    let signed = sign_htlc_spend_with(&intent, &request, |checked_intent, checked_request| {
        called.set(true);
        assert_eq!(checked_intent.prevout, prevout);
        assert_eq!(checked_request.unsigned_tx, request.unsigned_tx);
        sign_htlc_spend(checked_intent, checked_request, &key.secret_bytes())
    });
    assert!(signed.is_ok() && called.get());

    let mut changed = SignRequest {
        unsigned_tx: request.unsigned_tx.clone(),
    };
    changed.unsigned_tx.output[0].value = bitcoin::Amount::from_sat(90_000);
    called.set(false);
    assert!(sign_htlc_spend_with(&intent, &changed, |_, _| {
        called.set(true);
        Ok(signed.unwrap())
    })
    .is_err());
    assert!(!called.get());

    let digest = h.sighash(&request.unsigned_tx, 100_000).unwrap();
    let wrong = bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
        &bitcoin::secp256k1::Message::from_digest(digest),
        &wrong_key,
    ));
    assert!(sign_htlc_spend_with(&intent, &request, |_, _| Ok(wrong)).is_err());
    let mut wrong_sighash = sign_htlc_spend(&intent, &request, &key.secret_bytes()).unwrap();
    wrong_sighash.sighash_type = bitcoin::sighash::EcdsaSighashType::Single;
    assert!(sign_htlc_spend_with(&intent, &request, |_, _| Ok(wrong_sighash)).is_err());
}
