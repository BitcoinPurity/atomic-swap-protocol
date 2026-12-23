use bitcoin::{consensus::deserialize, Amount, PublicKey, ScriptBuf, Transaction, TxOut, Witness};
use purity_swap::{sign_funding, sign_funding_with, FundingIntent, FundingSignRequest, Htlc};
use std::cell::Cell;
use std::str::FromStr;

#[test]
fn funding_signer_checks_template_change_ownership_and_bip143() {
    let v: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(v["transactions"][0]["stripped_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let h = Htlc::new(
        hex::decode(v["secret_hash"].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap(),
        PublicKey::from_str(v["transactions"][1]["signing_pubkey"].as_str().unwrap()).unwrap(),
        PublicKey::from_str(v["transactions"][2]["signing_pubkey"].as_str().unwrap()).unwrap(),
        1_800_003_600,
    )
    .unwrap();
    let prevouts = [TxOut {
        value: Amount::from_sat(201_000),
        script_pubkey: funding.output[1].script_pubkey.clone(),
    }];
    let intent = FundingIntent {
        contract: &h,
        amount: 100_000,
        prevouts: &prevouts,
        owned_change: funding.output[1].script_pubkey.clone(),
        cpfp_reserve: 10_000,
        fee_cap: 2_000,
    };
    let mut key = [0u8; 32];
    key[31] = 10;
    let signatures = sign_funding(
        &intent,
        &FundingSignRequest {
            unsigned_tx: funding.clone(),
        },
        &[key],
        &key,
    )
    .unwrap();
    assert_eq!(signatures.len(), 1);
    assert_eq!(
        hex::encode(signatures[0].signature.serialize_compact()),
        v["transactions"][0]["signature_compact"].as_str().unwrap()
    );
    let mut other_key = key;
    other_key[31] = 11;
    assert!(sign_funding(
        &intent,
        &FundingSignRequest {
            unsigned_tx: funding.clone(),
        },
        &[key],
        &other_key,
    )
    .is_err());
    assert!(sign_funding(
        &intent,
        &FundingSignRequest {
            unsigned_tx: funding.clone(),
        },
        &[other_key],
        &key,
    )
    .is_err());
    let mut prefilled = funding.clone();
    prefilled.input[0].witness = Witness::from_slice(&[vec![7u8; 32]]);
    assert!(sign_funding(
        &intent,
        &FundingSignRequest {
            unsigned_tx: prefilled,
        },
        &[key],
        &key,
    )
    .is_err());
    let mut wrong_change = funding;
    wrong_change.output[1].script_pubkey = ScriptBuf::new();
    assert!(sign_funding(
        &intent,
        &FundingSignRequest {
            unsigned_tx: wrong_change,
        },
        &[key],
        &key,
    )
    .is_err());
}

#[test]
fn external_funding_signer_sees_checked_template_and_cannot_substitute_a_signature() {
    let v: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(v["transactions"][0]["stripped_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let h = Htlc::new(
        hex::decode(v["secret_hash"].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap(),
        PublicKey::from_str(v["transactions"][1]["signing_pubkey"].as_str().unwrap()).unwrap(),
        PublicKey::from_str(v["transactions"][2]["signing_pubkey"].as_str().unwrap()).unwrap(),
        1_800_003_600,
    )
    .unwrap();
    let prevouts = [TxOut {
        value: Amount::from_sat(201_000),
        script_pubkey: funding.output[1].script_pubkey.clone(),
    }];
    let intent = FundingIntent {
        contract: &h,
        amount: 100_000,
        prevouts: &prevouts,
        owned_change: funding.output[1].script_pubkey.clone(),
        cpfp_reserve: 10_000,
        fee_cap: 2_000,
    };
    let request = FundingSignRequest {
        unsigned_tx: funding.clone(),
    };
    let mut key = [0u8; 32];
    key[31] = 10;
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let secret = bitcoin::secp256k1::SecretKey::from_slice(&key).unwrap();
    let pubkey = PublicKey::new(bitcoin::secp256k1::PublicKey::from_secret_key(
        &secp, &secret,
    ));
    let called = Cell::new(false);
    let signatures = sign_funding_with(
        &intent,
        &request,
        &[pubkey],
        pubkey,
        |checked, unsigned, i| {
            called.set(true);
            assert_eq!(checked.amount, 100_000);
            assert_eq!(unsigned.unsigned_tx, funding);
            assert_eq!(i, 0);
            Ok(sign_funding(checked, unsigned, &[key], &key).unwrap()[i])
        },
    )
    .unwrap();
    assert!(called.get());
    assert_eq!(signatures.len(), 1);

    let mut wrong = FundingSignRequest {
        unsigned_tx: funding.clone(),
    };
    wrong.unsigned_tx.output[0].value = Amount::from_sat(99_000);
    called.set(false);
    assert!(
        sign_funding_with(&intent, &wrong, &[pubkey], pubkey, |_, _, _| {
            called.set(true);
            Ok(signatures[0])
        })
        .is_err()
    );
    assert!(!called.get());

    let mut changed_but_valid = FundingSignRequest {
        unsigned_tx: funding.clone(),
    };
    changed_but_valid.unsigned_tx.output[1].value =
        Amount::from_sat(changed_but_valid.unsigned_tx.output[1].value.to_sat() - 1);
    assert!(sign_funding_with(
        &intent,
        &changed_but_valid,
        &[pubkey],
        pubkey,
        |_, _, _| Ok(signatures[0]),
    )
    .is_err());

    let mut other_key = [0u8; 32];
    other_key[31] = 11;
    let bad_signature = sign_funding(&intent, &request, &[key], &key).unwrap()[0];
    let wrong_pubkey = PublicKey::new(bitcoin::secp256k1::PublicKey::from_secret_key(
        &secp,
        &bitcoin::secp256k1::SecretKey::from_slice(&other_key).unwrap(),
    ));
    called.set(false);
    assert!(
        sign_funding_with(&intent, &request, &[wrong_pubkey], pubkey, |_, _, _| {
            called.set(true);
            Ok(bad_signature)
        })
        .is_err()
    );
    assert!(!called.get());
    let mut wrong_sighash = signatures[0];
    wrong_sighash.sighash_type = bitcoin::sighash::EcdsaSighashType::Single;
    assert!(
        sign_funding_with(&intent, &request, &[pubkey], pubkey, |_, _, _| Ok(
            wrong_sighash
        ))
        .is_err()
    );
}
