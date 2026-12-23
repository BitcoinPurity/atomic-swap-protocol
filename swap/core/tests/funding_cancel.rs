use bitcoin::hashes::Hash;
use bitcoin::{consensus::deserialize, Amount, ScriptBuf, Transaction, TxOut};
use purity_swap::{sign_funding_cancel, CancelIntent, CancelSignRequest};
use std::str::FromStr;

#[test]
fn public_cancel_sighashes_match_vector_and_refuse_unowned_return() {
    let v: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(v["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let cancel: Transaction =
        deserialize(&hex::decode(v["transactions"][3]["stripped_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let prevouts = [TxOut {
        value: Amount::from_sat(201_000),
        script_pubkey: funding.output[1].script_pubkey.clone(),
    }];
    let intent = CancelIntent {
        funding: &funding,
        prevouts: &prevouts,
        return_script: prevouts[0].script_pubkey.clone(),
        min_fee_increment: 1000,
        fee_cap: 5000,
    };
    let pubkey =
        bitcoin::PublicKey::from_str(v["transactions"][3]["signing_pubkey"].as_str().unwrap())
            .unwrap();
    let request = CancelSignRequest {
        unsigned_tx: cancel,
    };
    let hashes = purity_swap::funding_cancel_sighashes(&intent, &request, &[pubkey]).unwrap();
    assert_eq!(hashes.len(), 1);
    assert_eq!(
        hex::encode(hashes[0]),
        v["transactions"][3]["sighash"].as_str().unwrap()
    );
    assert!(purity_swap::funding_cancel_sighashes(&intent, &request, &[]).is_err());
    let invalid = CancelIntent {
        return_script: ScriptBuf::new(),
        ..intent
    };
    assert!(purity_swap::funding_cancel_sighashes(&invalid, &request, &[pubkey]).is_err());
}

#[test]
fn cancel_signer_rebuilds_all_inputs_and_owner_return() {
    let v: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(v["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let cancel: Transaction =
        deserialize(&hex::decode(v["transactions"][3]["stripped_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let prevouts = [TxOut {
        value: Amount::from_sat(201_000),
        script_pubkey: funding.output[1].script_pubkey.clone(),
    }];
    let intent = CancelIntent {
        funding: &funding,
        prevouts: &prevouts,
        return_script: funding.output[1].script_pubkey.clone(),
        min_fee_increment: 1_000,
        fee_cap: 5_000,
    };
    let mut key = [0u8; 32];
    key[31] = 10;
    let signed = sign_funding_cancel(
        &intent,
        &CancelSignRequest {
            unsigned_tx: cancel.clone(),
        },
        &[key],
    )
    .unwrap();
    assert_eq!(signed.len(), 1);
    assert_eq!(
        hex::encode(signed[0].signature.serialize_compact()),
        v["transactions"][3]["signature_compact"].as_str().unwrap()
    );

    let mut wrong_destination = cancel.clone();
    wrong_destination.output[0].script_pubkey = ScriptBuf::new();
    assert!(sign_funding_cancel(
        &intent,
        &CancelSignRequest {
            unsigned_tx: wrong_destination,
        },
        &[key],
    )
    .is_err());
    let mut attacker_key = [0u8; 32];
    attacker_key[31] = 11;
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let attacker_pubkey = bitcoin::PublicKey::new(bitcoin::secp256k1::PublicKey::from_secret_key(
        &secp,
        &bitcoin::secp256k1::SecretKey::from_slice(&attacker_key).unwrap(),
    ));
    let attacker_script = ScriptBuf::new_p2wpkh(&attacker_pubkey.wpubkey_hash().unwrap());
    let mut attacker_cancel = cancel.clone();
    attacker_cancel.output[0].script_pubkey = attacker_script.clone();
    assert!(sign_funding_cancel(
        &CancelIntent {
            return_script: attacker_script,
            ..intent
        },
        &CancelSignRequest {
            unsigned_tx: attacker_cancel,
        },
        &[key],
    )
    .is_err());
    let mut weak_fee = cancel.clone();
    weak_fee.output[0].value = Amount::from_sat(200_000);
    assert!(sign_funding_cancel(
        &intent,
        &CancelSignRequest {
            unsigned_tx: weak_fee,
        },
        &[key],
    )
    .is_err());
    let mut extra_input = cancel.clone();
    extra_input.input.push(cancel.input[0].clone());
    assert!(sign_funding_cancel(
        &intent,
        &CancelSignRequest {
            unsigned_tx: extra_input,
        },
        &[key],
    )
    .is_err());
    let mut wrong_key = key;
    wrong_key[31] = 11;
    assert!(sign_funding_cancel(
        &intent,
        &CancelSignRequest {
            unsigned_tx: cancel,
        },
        &[wrong_key],
    )
    .is_err());
    let signed_cancel: Transaction =
        deserialize(&hex::decode(v["transactions"][3]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    assert!(sign_funding_cancel(
        &intent,
        &CancelSignRequest {
            unsigned_tx: signed_cancel,
        },
        &[key],
    )
    .is_err());
}

#[test]
fn cancel_signer_signs_every_original_funding_input() {
    let v: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let mut funding: Transaction =
        deserialize(&hex::decode(v["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let mut cancel: Transaction =
        deserialize(&hex::decode(v["transactions"][3]["stripped_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let mut second_input = cancel.input[0].clone();
    second_input.previous_output.vout += 1;
    funding.input.push(second_input.clone());
    cancel.input.push(second_input);
    let mut first_key = [0u8; 32];
    first_key[31] = 10;
    let mut second_key = [0u8; 32];
    second_key[31] = 11;
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let second_pubkey = bitcoin::PublicKey::new(bitcoin::secp256k1::PublicKey::from_secret_key(
        &secp,
        &bitcoin::secp256k1::SecretKey::from_slice(&second_key).unwrap(),
    ));
    let prevouts = [
        TxOut {
            value: Amount::from_sat(201_000),
            script_pubkey: funding.output[1].script_pubkey.clone(),
        },
        TxOut {
            value: Amount::from_sat(10_000),
            script_pubkey: ScriptBuf::new_p2wpkh(&second_pubkey.wpubkey_hash().unwrap()),
        },
    ];
    let intent = CancelIntent {
        funding: &funding,
        prevouts: &prevouts,
        return_script: funding.output[1].script_pubkey.clone(),
        min_fee_increment: 1_000,
        fee_cap: 20_000,
    };
    let signed = sign_funding_cancel(
        &intent,
        &CancelSignRequest {
            unsigned_tx: cancel.clone(),
        },
        &[first_key, second_key],
    )
    .unwrap();
    assert_eq!(signed.len(), 2);
    for (index, (signature, prevout)) in signed.iter().zip(prevouts.iter()).enumerate() {
        let hash = bitcoin::sighash::SighashCache::new(&cancel)
            .p2wpkh_signature_hash(
                index,
                &prevout.script_pubkey,
                prevout.value,
                bitcoin::sighash::EcdsaSighashType::All,
            )
            .unwrap();
        let pubkey = if index == 0 {
            bitcoin::PublicKey::from_str(v["transactions"][0]["signing_pubkey"].as_str().unwrap())
                .unwrap()
        } else {
            second_pubkey
        };
        secp.verify_ecdsa(
            &bitcoin::secp256k1::Message::from_digest(hash.to_byte_array()),
            &signature.signature,
            &pubkey.inner,
        )
        .unwrap();
    }
    assert!(sign_funding_cancel(
        &intent,
        &CancelSignRequest {
            unsigned_tx: cancel,
        },
        &[first_key, first_key],
    )
    .is_err());
}

#[test]
fn callback_cancel_signer_validates_template_before_call_and_every_returned_signature() {
    use purity_swap::sign_funding_cancel_with;
    let v: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(v["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let cancel: Transaction =
        deserialize(&hex::decode(v["transactions"][3]["stripped_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let prevouts = [TxOut {
        value: Amount::from_sat(201_000),
        script_pubkey: funding.output[1].script_pubkey.clone(),
    }];
    let intent = CancelIntent {
        funding: &funding,
        prevouts: &prevouts,
        return_script: prevouts[0].script_pubkey.clone(),
        min_fee_increment: 1000,
        fee_cap: 5000,
    };
    let mut key = [0u8; 32];
    key[31] = 10;
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let secret = bitcoin::secp256k1::SecretKey::from_slice(&key).unwrap();
    let public = bitcoin::PublicKey::new(secret.public_key(&secp));
    let request = CancelSignRequest {
        unsigned_tx: cancel.clone(),
    };
    let signatures = sign_funding_cancel(&intent, &request, &[key]).unwrap();
    assert_eq!(
        sign_funding_cancel_with(&intent, &request, &[public], |intent, request| {
            sign_funding_cancel(intent, request, &[key])
        })
        .unwrap(),
        signatures
    );
    let mut wrong = cancel.clone();
    wrong.output[0].script_pubkey = ScriptBuf::new();
    assert!(sign_funding_cancel_with(
        &intent,
        &CancelSignRequest { unsigned_tx: wrong },
        &[public],
        |_, _| panic!("wrong destination must not reach signer")
    )
    .is_err());
    let mut leaked = cancel;
    leaked.input[0].witness = bitcoin::Witness::from_slice(&[vec![7u8; 32]]);
    assert!(sign_funding_cancel_with(
        &intent,
        &CancelSignRequest {
            unsigned_tx: leaked
        },
        &[public],
        |_, _| panic!("witness must not reach signer")
    )
    .is_err());
    assert!(
        sign_funding_cancel_with(&intent, &request, &[], |_, _| panic!(
            "missing public key must not reach signer"
        ))
        .is_err()
    );
    assert!(sign_funding_cancel_with(&intent, &request, &[public], |_, _| Ok(vec![])).is_err());
    let mut wrong_type = signatures.clone();
    wrong_type[0].sighash_type = bitcoin::sighash::EcdsaSighashType::None;
    assert!(sign_funding_cancel_with(&intent, &request, &[public], |_, _| Ok(wrong_type)).is_err());
    let wrong_hash = bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
        &bitcoin::secp256k1::Message::from_digest([9u8; 32]),
        &secret,
    ));
    assert!(
        sign_funding_cancel_with(&intent, &request, &[public], |_, _| Ok(vec![wrong_hash]))
            .is_err()
    );
}
