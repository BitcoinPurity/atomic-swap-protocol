use bitcoin::{
    absolute,
    consensus::deserialize,
    hashes::Hash,
    sighash::{EcdsaSighashType, SighashCache},
    transaction, Amount, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Witness,
};
use purity_swap::{sign_cpfp, sign_cpfp_with, CpfpIntent, CpfpSignRequest};

#[test]
fn public_cpfp_sighash_matches_bip143_and_refuses_htlc_input() {
    let v: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(v["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let tx = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: OutPoint::new(funding.compute_txid(), 1),
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![TxOut {
            value: Amount::from_sat(99_000),
            script_pubkey: funding.output[1].script_pubkey.clone(),
        }],
    };
    let intent = CpfpIntent {
        funding: &funding,
        change_vout: 1,
        fee_cap: 2000,
        min_net_amount: 98_000,
    };
    let key = bitcoin::PublicKey::from_slice(
        &hex::decode(v["transactions"][3]["signing_pubkey"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    let expected = SighashCache::new(&tx)
        .p2wpkh_signature_hash(
            0,
            &funding.output[1].script_pubkey,
            funding.output[1].value,
            EcdsaSighashType::All,
        )
        .unwrap()
        .to_byte_array();
    let request = CpfpSignRequest { unsigned_tx: tx };
    assert_eq!(
        purity_swap::cpfp_sighash(&intent, &request, &key).unwrap(),
        expected
    );
    assert!(purity_swap::cpfp_sighash(
        &CpfpIntent {
            change_vout: 0,
            ..intent
        },
        &request,
        &key
    )
    .is_err());
    let mut bad = request;
    bad.unsigned_tx.input[0].witness = Witness::from_slice(&[vec![1]]);
    assert!(purity_swap::cpfp_sighash(&intent, &bad, &key).is_err());
}

#[test]
fn cpfp_signer_binds_frozen_change_and_owner_output() {
    let v: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(v["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let child = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: OutPoint::new(funding.compute_txid(), 1),
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![TxOut {
            value: Amount::from_sat(99_000),
            script_pubkey: funding.output[1].script_pubkey.clone(),
        }],
    };
    let intent = CpfpIntent {
        funding: &funding,
        change_vout: 1,
        fee_cap: 2_000,
        min_net_amount: 98_000,
    };
    let mut key = [0u8; 32];
    key[31] = 10;
    let signature = sign_cpfp(
        &intent,
        &CpfpSignRequest {
            unsigned_tx: child.clone(),
        },
        &key,
    )
    .unwrap();
    let hash = SighashCache::new(&child)
        .p2wpkh_signature_hash(
            0,
            &funding.output[1].script_pubkey,
            funding.output[1].value,
            EcdsaSighashType::All,
        )
        .unwrap();
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let pubkey = bitcoin::secp256k1::SecretKey::from_slice(&key)
        .unwrap()
        .public_key(&secp);
    secp.verify_ecdsa(
        &bitcoin::secp256k1::Message::from_digest(hash.to_byte_array()),
        &signature.signature,
        &pubkey,
    )
    .unwrap();

    let owner = bitcoin::PublicKey::new(pubkey);
    let request = CpfpSignRequest {
        unsigned_tx: child.clone(),
    };
    let verified = sign_cpfp_with(&intent, &request, &owner, |_, _| Ok(signature)).unwrap();
    assert_eq!(verified, signature);
    let mut invalid_sighash = signature;
    invalid_sighash.sighash_type = EcdsaSighashType::None;
    assert!(sign_cpfp_with(&intent, &request, &owner, |_, _| Ok(invalid_sighash)).is_err());
    let mut wrong = [0; 32];
    wrong[31] = 11;
    let other_signature = bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
        &bitcoin::secp256k1::Message::from_digest(hash.to_byte_array()),
        &bitcoin::secp256k1::SecretKey::from_slice(&wrong).unwrap(),
    ));
    assert!(sign_cpfp_with(&intent, &request, &owner, |_, _| Ok(other_signature)).is_err());
    let mut unsafe_request = CpfpSignRequest {
        unsigned_tx: child.clone(),
    };
    unsafe_request.unsigned_tx.output[0].script_pubkey = ScriptBuf::new();
    assert!(
        sign_cpfp_with(&intent, &unsafe_request, &owner, |_, _| panic!(
            "malformed template must not reach signer"
        ))
        .is_err()
    );
    let other_owner = bitcoin::PublicKey::new(
        bitcoin::secp256k1::SecretKey::from_slice(&wrong)
            .unwrap()
            .public_key(&secp),
    );
    assert!(
        sign_cpfp_with(&intent, &request, &other_owner, |_, _| panic!(
            "unowned change must not reach signer"
        ))
        .is_err()
    );

    let mut attack = child.clone();
    attack.output[0].script_pubkey = ScriptBuf::new();
    assert!(sign_cpfp(
        &intent,
        &CpfpSignRequest {
            unsigned_tx: attack
        },
        &key
    )
    .is_err());
    let mut attacker_key = [0u8; 32];
    attacker_key[31] = 11;
    let attacker_pubkey = bitcoin::PublicKey::new(
        bitcoin::secp256k1::SecretKey::from_slice(&attacker_key)
            .unwrap()
            .public_key(&secp),
    );
    let mut attacker_output = child.clone();
    attacker_output.output[0].script_pubkey =
        ScriptBuf::new_p2wpkh(&attacker_pubkey.wpubkey_hash().unwrap());
    assert!(sign_cpfp(
        &intent,
        &CpfpSignRequest {
            unsigned_tx: attacker_output,
        },
        &key,
    )
    .is_err());
    let mut extra = child.clone();
    extra.input.push(child.input[0].clone());
    assert!(sign_cpfp(&intent, &CpfpSignRequest { unsigned_tx: extra }, &key).is_err());
    let mut expensive = child.clone();
    expensive.output[0].value = Amount::from_sat(90_000);
    assert!(sign_cpfp(
        &intent,
        &CpfpSignRequest {
            unsigned_tx: expensive
        },
        &key
    )
    .is_err());
    let mut prefilled = child.clone();
    prefilled.input[0].witness = Witness::from_slice(&[vec![7u8; 32]]);
    assert!(sign_cpfp(
        &intent,
        &CpfpSignRequest {
            unsigned_tx: prefilled
        },
        &key
    )
    .is_err());
    let mut wrong_key = key;
    wrong_key[31] = 11;
    assert!(sign_cpfp(
        &intent,
        &CpfpSignRequest {
            unsigned_tx: child.clone(),
        },
        &wrong_key,
    )
    .is_err());
    assert!(sign_cpfp(
        &CpfpIntent {
            change_vout: 0,
            ..intent
        },
        &CpfpSignRequest { unsigned_tx: child },
        &key,
    )
    .is_err());
}
