use bitcoin::{consensus::deserialize, PublicKey, ScriptBuf, Transaction};
use purity_swap::{Gate, Htlc, Role, TradeState};
use serde_json::Value;
use std::str::FromStr;
#[test]
fn script_and_unsigned_spend_match_independent_vectors() {
    let v: Value = serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let a = &v["transactions"][1];
    let b = &v["transactions"][2];
    let h = Htlc::new(
        hex::decode(v["secret_hash"].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap(),
        PublicKey::from_str(a["signing_pubkey"].as_str().unwrap()).unwrap(),
        PublicKey::from_str(b["signing_pubkey"].as_str().unwrap()).unwrap(),
        1800003600,
    )
    .unwrap();
    assert_eq!(hex::encode(h.script().as_bytes()), v["witness_script"]);
    assert_eq!(
        hex::encode(h.script_pubkey().as_bytes()),
        v["script_pubkey"]
    );
    let tx: Transaction =
        deserialize(&hex::decode(b["raw_hex"].as_str().unwrap()).unwrap()).unwrap();
    h.validate_spend(&tx, true).unwrap();
    let mut wrong = tx.clone();
    wrong.input[0].sequence = bitcoin::Sequence::MAX;
    assert!(h.validate_spend(&wrong, true).is_err());
    assert!(!h.refund_available(1800003600));
    assert!(h.refund_available(1800003601));
}
#[test]
fn ready_reorg_and_exposure_are_monotonic() {
    let mut s = TradeState::new(Role::Initiator);
    assert!(s.ready(false).is_err());
    s.ready(true).unwrap();
    assert!(s.can_fund(10, 20).is_err());
    s.peer_ready = true;
    s.can_fund(10, 20).unwrap();
    s.funding_released = true;
    let g = Gate {
        first_confirmed: true,
        second_confirmed: true,
        first_unspent: true,
        second_unspent: true,
        now: 10,
        latest_reveal: 20,
        observed_at: 10,
        max_age: 2,
        remaining_budget_ok: true,
    };
    s.mark_exposure(&g).unwrap();
    s.reorg();
    assert!(s.secret_exposure_possible);
    assert!(!s.settled);
    assert!(s.release_on_abort().is_err());
}

#[test]
fn signed_htlc_spends_require_correct_prevout_amount_and_branch_signature() {
    let v: Value = serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(v["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let redeem: Transaction =
        deserialize(&hex::decode(v["transactions"][1]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let refund: Transaction =
        deserialize(&hex::decode(v["transactions"][2]["raw_hex"].as_str().unwrap()).unwrap())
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
    let outpoint = redeem.input[0].previous_output;
    let prevout = funding.output[outpoint.vout as usize].clone();
    h.verify_signed_spend(&redeem, outpoint, &prevout, false)
        .unwrap();
    h.verify_signed_spend(&refund, outpoint, &prevout, true)
        .unwrap();
    let mut wrong_amount = prevout.clone();
    wrong_amount.value = bitcoin::Amount::from_sat(100_001);
    assert!(h
        .verify_signed_spend(&redeem, outpoint, &wrong_amount, false)
        .is_err());
    let mut wrong_script = prevout.clone();
    wrong_script.script_pubkey = ScriptBuf::new();
    assert!(h
        .verify_signed_spend(&redeem, outpoint, &wrong_script, false)
        .is_err());
    let mut wrong_outpoint = outpoint;
    wrong_outpoint.vout += 1;
    assert!(h
        .verify_signed_spend(&redeem, wrong_outpoint, &prevout, false)
        .is_err());
    assert!(h
        .verify_signed_spend(&redeem, outpoint, &prevout, true)
        .is_err());
    let mut tampered = redeem.clone();
    let mut witness = tampered.input[0]
        .witness
        .iter()
        .map(|item| item.to_vec())
        .collect::<Vec<_>>();
    witness[0][5] ^= 1;
    tampered.input[0].witness = bitcoin::Witness::from_slice(&witness);
    assert!(h
        .verify_signed_spend(&tampered, outpoint, &prevout, false)
        .is_err());

    let high_s = bitcoin::secp256k1::ecdsa::Signature::from_compact(
        &hex::decode("375c71faa86ea9929cf6429487b5d8ea8eb6aac070ce7fde3d2ff047d96d0157cc96adc612620301f2144b139f33a57925062f88881980e35de7c569065f3047").unwrap(),
    )
    .unwrap();
    let mut normalized = high_s;
    normalized.normalize_s();
    assert_eq!(
        hex::encode(normalized.serialize_compact()),
        v["transactions"][1]["signature_compact"]
    );
    let mut high_s_witness = redeem.input[0]
        .witness
        .iter()
        .map(|item| item.to_vec())
        .collect::<Vec<_>>();
    let mut high_s_der = high_s.serialize_der().to_vec();
    high_s_der.push(1);
    high_s_witness[0] = high_s_der;
    let mut high_s_spend = redeem;
    high_s_spend.input[0].witness = bitcoin::Witness::from_slice(&high_s_witness);
    assert!(h
        .verify_signed_spend(&high_s_spend, outpoint, &prevout, false)
        .is_err());
}

#[test]
fn spend_branch_follows_the_witness_path_not_the_reference_template() {
    use bitcoin::hashes::{sha256, Hash};
    use bitcoin::secp256k1::{Message, Secp256k1, SecretKey};
    use bitcoin::{
        absolute, transaction, Amount, EcdsaSighashType, OutPoint, Sequence, TxIn, TxOut, Txid,
        Witness,
    };
    let secp = Secp256k1::new();
    let redeem_key = SecretKey::from_slice(&[0x11; 32]).unwrap();
    let refund_key = SecretKey::from_slice(&[0x22; 32]).unwrap();
    let preimage = [0x33; 32];
    let htlc = Htlc::new(
        sha256::Hash::hash(&preimage).to_byte_array(),
        PublicKey::new(redeem_key.public_key(&secp)),
        PublicKey::new(refund_key.public_key(&secp)),
        1_800_003_600,
    )
    .unwrap();
    let outpoint = OutPoint::new(Txid::from_byte_array([0x44; 32]), 1);
    let prevout = TxOut {
        value: Amount::from_sat(100_000),
        script_pubkey: htlc.script_pubkey(),
    };
    let payout = |n: u8| TxOut {
        value: Amount::from_sat(40_000),
        script_pubkey: ScriptBuf::new_p2wpkh(&bitcoin::WPubkeyHash::from_byte_array([n; 20])),
    };
    let extra_input = TxIn {
        previous_output: OutPoint::new(Txid::from_byte_array([0x55; 32]), 0),
        script_sig: ScriptBuf::new(),
        sequence: Sequence::MAX,
        witness: Witness::new(),
    };
    let unsigned = |lock_time: u32| Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::from_consensus(lock_time),
        input: vec![
            extra_input.clone(),
            TxIn {
                previous_output: outpoint,
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ZERO,
                witness: Witness::new(),
            },
        ],
        output: vec![payout(1), payout(2)],
    };
    let sign = |tx: &Transaction, key: &SecretKey| {
        let digest = bitcoin::sighash::SighashCache::new(tx)
            .p2wsh_signature_hash(1, &htlc.script(), prevout.value, EcdsaSighashType::All)
            .unwrap();
        let mut der = secp
            .sign_ecdsa(&Message::from_digest(digest.to_byte_array()), key)
            .serialize_der()
            .to_vec();
        der.push(EcdsaSighashType::All.to_u32() as u8);
        der
    };

    let mut redeem = unsigned(0);
    let signature = sign(&redeem, &redeem_key);
    redeem.input[1].witness = Witness::from_slice(&[
        signature,
        preimage.to_vec(),
        vec![1],
        htlc.script().to_bytes(),
    ]);
    assert!(htlc
        .verify_signed_spend(&redeem, outpoint, &prevout, false)
        .is_err());
    assert!(!htlc.spend_branch(&redeem, outpoint, &prevout).unwrap());

    let mut refund = unsigned(1_800_003_600);
    let signature = sign(&refund, &refund_key);
    refund.input[1].witness =
        Witness::from_slice(&[signature, Vec::new(), htlc.script().to_bytes()]);
    assert!(htlc
        .verify_signed_spend(&refund, outpoint, &prevout, true)
        .is_err());
    assert!(htlc.spend_branch(&refund, outpoint, &prevout).unwrap());

    let mut forged_refund = unsigned(1_800_003_600);
    let signature = sign(&forged_refund, &redeem_key);
    forged_refund.input[1].witness =
        Witness::from_slice(&[signature, Vec::new(), htlc.script().to_bytes()]);
    assert!(htlc
        .spend_branch(&forged_refund, outpoint, &prevout)
        .is_err());

    let mut other_script = prevout.clone();
    other_script.script_pubkey = ScriptBuf::new();
    assert!(htlc.spend_branch(&redeem, outpoint, &other_script).is_err());
    let elsewhere = OutPoint::new(outpoint.txid, 0);
    assert!(htlc.spend_branch(&redeem, elsewhere, &prevout).is_err());
}
