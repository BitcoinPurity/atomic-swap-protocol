// Isolated test harness only: fixed PUBLIC keys and preimage; never accepts wallet keys.
use bitcoin::hashes::{sha256, Hash};
use bitcoin::{
    absolute,
    consensus::{deserialize, serialize},
    secp256k1::{Message, Secp256k1, SecretKey},
    sighash::SighashCache,
    transaction, Address, Amount, EcdsaSighashType, Network, OutPoint, PublicKey, ScriptBuf,
    Sequence, Transaction, TxIn, TxOut, Witness,
};
use purity_swap::{
    sign_cpfp, sign_funding, sign_funding_cancel, CancelIntent, CancelSignRequest, CpfpIntent,
    CpfpSignRequest, FundingIntent, FundingSignRequest, Htlc,
};
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    str::FromStr,
};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let mut input = String::new();
    io::stdin().take(1_000_000).read_to_string(&mut input)?;
    let v: Value = serde_json::from_str(&input)?;
    let secp = Secp256k1::new();
    let mut rk = [0u8; 32];
    rk[31] = 11;
    let mut fk = [0u8; 32];
    fk[31] = 12;
    let redeem = SecretKey::from_slice(&rk)?;
    let refund = SecretKey::from_slice(&fk)?;
    let mut owner_bytes = [0u8; 32];
    owner_bytes[31] = 10;
    let owner_key = SecretKey::from_slice(&owner_bytes)?;
    let owner_pubkey = PublicKey::new(owner_key.public_key(&secp));
    let owner_script = ScriptBuf::new_p2wpkh(&owner_pubkey.wpubkey_hash()?);
    if v["operation"] == "wallet-transfer" {
        let source: Transaction = deserialize(&hex::decode(
            v["source"].as_str().ok_or("source required")?,
        )?)?;
        let prevout = source.output.first().ok_or("missing coinbase output")?;
        let recipient = Address::from_str(v["address"].as_str().ok_or("address required")?)?
            .require_network(Network::Regtest)?
            .script_pubkey();
        let amount = Amount::from_sat(100_000_000);
        let change = prevout
            .value
            .checked_sub(Amount::from_sat(100_001_000))
            .ok_or("insufficient fixture output")?;
        if !source.is_coinbase()
            || prevout.script_pubkey != owner_script
            || !recipient.is_p2wpkh()
            || change.to_sat() < 546
        {
            return Err("invalid regtest wallet fixture transfer".into());
        }
        let mut tx = Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: vec![TxIn {
                previous_output: OutPoint::new(source.compute_txid(), 0),
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::new(),
            }],
            output: vec![
                TxOut {
                    value: amount,
                    script_pubkey: recipient.clone(),
                },
                TxOut {
                    value: change,
                    script_pubkey: owner_script.clone(),
                },
            ],
        };
        let digest = SighashCache::new(&tx).p2wpkh_signature_hash(
            0,
            &owner_script,
            prevout.value,
            EcdsaSighashType::All,
        )?;
        let signature = bitcoin::ecdsa::Signature::sighash_all(
            secp.sign_ecdsa(&Message::from_digest(digest.to_byte_array()), &owner_key),
        );
        tx.input[0].witness = Witness::p2wpkh(&signature, &owner_pubkey.inner);
        println!(
            "{}",
            json!({"txid":tx.compute_txid(),"raw":hex::encode(serialize(&tx)),
            "script_pubkey":hex::encode(recipient.as_bytes()),"amount":amount.to_sat(),"change":change.to_sat()})
        );
        return Ok(());
    }
    let h = Htlc::new(
        sha256::Hash::hash(&[7u8; 32]).to_byte_array(),
        PublicKey::new(redeem.public_key(&secp)),
        PublicKey::new(refund.public_key(&secp)),
        u32::try_from(v["locktime"].as_u64().ok_or("locktime required")?)?,
    )?;
    if v["operation"] == "script" {
        println!(
            "{}",
            json!({"address":Address::from_script(&h.script_pubkey(),Network::Regtest)?.to_string(),"script_pubkey":hex::encode(h.script_pubkey().as_bytes()),"owner_address":Address::from_script(&owner_script,Network::Regtest)?.to_string(),"owner_script_pubkey":hex::encode(owner_script.as_bytes())})
        );
        return Ok(());
    }
    if v["operation"] == "cancel-fixture" {
        let source: Transaction = deserialize(&hex::decode(
            v["source"].as_str().ok_or("source required")?,
        )?)?;
        let source_vout =
            usize::try_from(v["source_vout"].as_u64().ok_or("source_vout required")?)?;
        let prevout = source
            .output
            .get(source_vout)
            .ok_or("unknown source output")?
            .clone();
        if prevout.script_pubkey != owner_script || prevout.value.to_sat() < 120_000 {
            return Err("wrong owner source".into());
        }
        let source_amount = prevout.value.to_sat();
        let mut funding = Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: vec![TxIn {
                previous_output: OutPoint::new(source.compute_txid(), u32::try_from(source_vout)?),
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::new(),
            }],
            output: vec![
                TxOut {
                    value: Amount::from_sat(100_000),
                    script_pubkey: h.script_pubkey(),
                },
                TxOut {
                    value: Amount::from_sat(source_amount - 101_000),
                    script_pubkey: owner_script.clone(),
                },
            ],
        };
        let funding_signatures = sign_funding(
            &FundingIntent {
                contract: &h,
                amount: 100_000,
                prevouts: std::slice::from_ref(&prevout),
                owned_change: owner_script.clone(),
                cpfp_reserve: 10_000,
                fee_cap: 2_000,
            },
            &FundingSignRequest {
                unsigned_tx: funding.clone(),
            },
            &[owner_bytes],
            &owner_bytes,
        )?;
        funding.input[0].witness =
            Witness::from_slice(&[funding_signatures[0].to_vec(), owner_pubkey.to_bytes()]);
        let mut cancel_input = funding.input[0].clone();
        cancel_input.witness = Witness::new();
        let mut cancel = Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: vec![cancel_input],
            output: vec![TxOut {
                value: Amount::from_sat(source_amount - 3_000),
                script_pubkey: owner_script.clone(),
            }],
        };
        let signatures = sign_funding_cancel(
            &CancelIntent {
                funding: &funding,
                prevouts: std::slice::from_ref(&prevout),
                return_script: owner_script.clone(),
                min_fee_increment: 1_000,
                fee_cap: 5_000,
            },
            &CancelSignRequest {
                unsigned_tx: cancel.clone(),
            },
            &[owner_bytes],
        )?;
        cancel.input[0].witness =
            Witness::from_slice(&[signatures[0].to_vec(), owner_pubkey.to_bytes()]);
        let change = funding.output[1].value.to_sat();
        let mut cpfp = Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: vec![TxIn {
                previous_output: OutPoint::new(funding.compute_txid(), 1),
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::new(),
            }],
            output: vec![TxOut {
                value: Amount::from_sat(change - 3_000),
                script_pubkey: owner_script,
            }],
        };
        let cpfp_sig = sign_cpfp(
            &CpfpIntent {
                funding: &funding,
                change_vout: 1,
                fee_cap: 5_000,
                min_net_amount: change - 5_000,
            },
            &CpfpSignRequest {
                unsigned_tx: cpfp.clone(),
            },
            &owner_bytes,
        )?;
        cpfp.input[0].witness = Witness::from_slice(&[cpfp_sig.to_vec(), owner_pubkey.to_bytes()]);
        println!(
            "{}",
            json!({
                "funding_raw": hex::encode(serialize(&funding)),
                "funding_txid": funding.compute_txid().to_string(),
                "cancel_raw": hex::encode(serialize(&cancel)),
                "cancel_txid": cancel.compute_txid().to_string(),
                "cpfp_raw": hex::encode(serialize(&cpfp)),
                "cpfp_txid": cpfp.compute_txid().to_string(),
            })
        );
        return Ok(());
    }
    let funding: Transaction = deserialize(&hex::decode(
        v["funding"].as_str().ok_or("funding required")?,
    )?)?;
    let n = usize::try_from(v["vout"].as_u64().ok_or("vout required")?)?;
    let prev = funding.output.get(n).ok_or("unknown output")?;
    if prev.script_pubkey != h.script_pubkey() {
        return Err("wrong funding script".into());
    }
    let point = OutPoint::new(funding.compute_txid(), u32::try_from(n)?);
    if v["operation"] == "verify-redeem" {
        let tx: Transaction = deserialize(&hex::decode(
            v["raw"].as_str().ok_or("observed redeem required")?,
        )?)?;
        h.verify_signed_spend(&tx, point, prev, false)?;
        println!(
            "{}",
            json!({"txid":tx.compute_txid(),"wtxid":tx.compute_wtxid(),"preimage":hex::encode(h.public_preimage(&tx,point)?)})
        );
        return Ok(());
    }
    let dest = Address::from_str(v["destination"].as_str().ok_or("destination required")?)?
        .require_network(Network::Regtest)?;
    let is_refund = v["refund"].as_bool().ok_or("refund required")?;
    let mut tx = h.spend(
        point,
        prev.value.to_sat(),
        dest.script_pubkey(),
        v["fee"].as_u64().ok_or("fee required")?,
        is_refund,
    )?;
    let digest = h.sighash(&tx, prev.value.to_sat())?;
    let signature = secp.sign_ecdsa(
        &Message::from_digest(digest),
        if is_refund { &refund } else { &redeem },
    );
    let mut sig = signature.serialize_der().to_vec();
    sig.push(1);
    let items = if is_refund {
        vec![sig, vec![], h.script().into_bytes()]
    } else {
        let preimage = match v.get("preimage") {
            Some(value) => {
                let bytes = hex::decode(value.as_str().ok_or("invalid fixture preimage")?)?;
                if bytes != [7u8; 32] {
                    return Err("public fixture preimage required".into());
                }
                bytes
            }
            None => vec![7u8; 32],
        };
        vec![sig, preimage, vec![1], h.script().into_bytes()]
    };
    tx.input[0].witness = Witness::from_slice(&items);
    h.verify_signed_spend(&tx, point, prev, is_refund)?;
    println!(
        "{}",
        json!({"raw":hex::encode(serialize(&tx)),"txid":tx.compute_txid().to_string()})
    );
    Ok(())
}
