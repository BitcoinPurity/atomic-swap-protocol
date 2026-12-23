// Isolated regtest fixture: all identity, wallet and settlement keys are public test vectors.
use bitcoin::{
    absolute,
    consensus::{deserialize, serialize},
    hashes::{sha256, Hash},
    secp256k1::{Secp256k1, SecretKey},
    transaction, Address, Amount, Network, OutPoint, PublicKey, ScriptBuf, Sequence, Transaction,
    TxIn, TxOut, Witness,
};
use purity_swap::{
    sign_funding, validate_signed_agreement, ApprovedAssetLimits, FundingIntent, FundingSignRequest,
};
use serde_json::{json, Value};
use std::io::{self, Read};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let mut input = String::new();
    io::stdin().take(1_000_000).read_to_string(&mut input)?;
    let request: Value = serde_json::from_str(&input)?;
    let events_json = match std::env::var("PURITY_REGTEST_EVENTS_PATH") {
        Ok(path) => std::fs::read_to_string(path)?,
        Err(_) => include_str!("../../../test-vectors/events.json").to_owned(),
    };
    let events: Value = serde_json::from_str(&events_json)?;
    let verification_time = events[0]["event"]["created_at"]
        .as_str()
        .ok_or("event time missing")?
        .parse::<u64>()?
        + 1;
    let verify = |index: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[index]["event"])
                .map_err(|_| "invalid event")?
                .as_bytes(),
            purity_wire::VerifyTime {
                now: verification_time,
                future_tolerance: 0,
            },
        )
        .map_err(|_| "invalid signed event")
    };
    let order = verify(0)?;
    let take = verify(1)?;
    let accept = verify(2)?;
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().ok_or("base asset")?,
        quote_asset_profile: context["quote_asset_profile"]
            .as_str()
            .ok_or("quote asset")?,
        base_chain_profile: context["base_chain_profile"].as_str().ok_or("base chain")?,
        quote_chain_profile: context["quote_chain_profile"]
            .as_str()
            .ok_or("quote chain")?,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&order, &take, &accept, &limits)?;
    agreement.validate_ready_pair(&verify(6)?, &verify(7)?, verification_time)?;
    let leg = match request["leg"].as_str() {
        Some("first") => agreement.validated().first(),
        Some("second") => agreement.validated().second(),
        _ => return Err("leg must be first or second".into()),
    };
    let chain = if context["base_chain_profile"] == leg.chain_profile {
        "purity"
    } else if context["quote_chain_profile"] == leg.chain_profile {
        "bitcoin"
    } else {
        return Err("leg chain not in signed market".into());
    };
    let secp = Secp256k1::new();
    let mut owner_bytes = [0u8; 32];
    owner_bytes[31] = if chain == "purity" { 10 } else { 20 };
    let owner_key = SecretKey::from_slice(&owner_bytes)?;
    let owner_pubkey = PublicKey::new(owner_key.public_key(&secp));
    let owner_script = ScriptBuf::new_p2wpkh(&owner_pubkey.wpubkey_hash()?);
    if request["operation"] == "describe" {
        println!(
            "{}",
            json!({
                "chain":chain,
                "chain_profile":leg.chain_profile,
                "agreement_id":agreement.validated().agreement_id(),
                "amount_sat":leg.amount,
                "script_pubkey":hex::encode(leg.htlc.script_pubkey().as_bytes()),
                "address":Address::from_script(&leg.htlc.script_pubkey(),Network::Regtest)?.to_string(),
                "owner_address":Address::from_script(&owner_script,Network::Regtest)?.to_string(),
                "owner_script_pubkey":hex::encode(owner_script.as_bytes()),
            })
        );
        return Ok(());
    }
    if request["operation"] == "second_notice" || request["operation"] == "first_notice" {
        let notice_leg = if request["operation"] == "first_notice" {
            "first"
        } else {
            "second"
        };
        if request["leg"] != notice_leg {
            return Err("notice leg mismatch".into());
        }
        let txid = request["txid"].as_str().ok_or("txid required")?;
        let vout = request["vout"].as_u64().ok_or("vout required")?;
        let initiator_ready = verify(6)?;
        let participant_ready = verify(7)?;
        let mut event = events[8]["event"].clone();
        event
            .as_object_mut()
            .ok_or("notice object required")?
            .remove("event_id");
        event
            .as_object_mut()
            .ok_or("notice object required")?
            .remove("signature");
        let author = if notice_leg == "first" {
            initiator_ready.author()
        } else {
            participant_ready.author()
        };
        event["author_pubkey"] = author.into();
        event["payload"]["leg"] = notice_leg.into();
        event["payload"]["txid"] = txid.into();
        event["payload"]["vout"] = vout.to_string().into();
        event["payload"]["amount"] = leg.amount.to_string().into();
        event["payload"]["script_hash"] = sha256::Hash::hash(leg.htlc.script().as_bytes())
            .to_string()
            .into();
        event["payload"]["ready_events"] =
            json!([initiator_ready.value(), participant_ready.value()]);
        let mut identity_key = [0u8; 32];
        identity_key[31] = if author == order.author() { 1 } else { 2 };
        let signed = purity_wire::sign(
            event,
            &identity_key,
            &[0; 32],
            purity_wire::VerifyTime {
                now: verification_time,
                future_tolerance: 0,
            },
        )?;
        println!("{}", json!({"event":signed.value()}));
        return Ok(());
    }
    if request["operation"] != "funding" && request["operation"] != "candidate" {
        return Err("unsupported fixture operation".into());
    }
    let source: Transaction = deserialize(&hex::decode(
        request["source"].as_str().ok_or("source required")?,
    )?)?;
    let source_vout = usize::try_from(
        request["source_vout"]
            .as_u64()
            .ok_or("source vout required")?,
    )?;
    let prevout = source
        .output
        .get(source_vout)
        .ok_or("source output missing")?;
    if prevout.script_pubkey != owner_script {
        return Err("source not controlled by public fixture key".into());
    }
    let change = prevout
        .value
        .to_sat()
        .checked_sub(leg.amount.checked_add(1_000).ok_or("amount overflow")?)
        .ok_or("insufficient source")?;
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
                value: Amount::from_sat(leg.amount),
                script_pubkey: leg.htlc.script_pubkey(),
            },
            TxOut {
                value: Amount::from_sat(change),
                script_pubkey: owner_script.clone(),
            },
        ],
    };
    if request["operation"] == "candidate" {
        println!(
            "{}",
            json!({
                "agreement_id":agreement.validated().agreement_id(),
                "candidate_raw":hex::encode(serialize(&funding)),
                "funding_txid":funding.compute_txid().to_string(),
            })
        );
        return Ok(());
    }
    let signatures = sign_funding(
        &FundingIntent {
            contract: &leg.htlc,
            amount: leg.amount,
            prevouts: std::slice::from_ref(prevout),
            owned_change: owner_script,
            cpfp_reserve: leg.cpfp_reserve,
            fee_cap: leg.fee_cap,
        },
        &FundingSignRequest {
            unsigned_tx: funding.clone(),
        },
        &[owner_bytes],
        &owner_bytes,
    )?;
    funding.input[0].witness =
        Witness::from_slice(&[signatures[0].to_vec(), owner_pubkey.to_bytes()]);
    println!(
        "{}",
        json!({
            "agreement_id":agreement.validated().agreement_id(),
            "funding_raw":hex::encode(serialize(&funding)),
            "funding_txid":funding.compute_txid().to_string(),
        })
    );
    Ok(())
}
