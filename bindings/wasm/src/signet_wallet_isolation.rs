use super::{decode, integer, invalid, outpoint, public, signet_chain, transaction};
use bitcoin::{
    absolute, consensus,
    secp256k1::{Message, Secp256k1, SecretKey},
    sighash::SighashCache,
    transaction::Version,
    Amount, EcdsaSighashType, PublicKey, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Witness,
};
use serde::Deserialize;
use serde_json::json;
use std::{collections::HashSet, str::FromStr};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    txid: String,
    vout: String,
    amount: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Transfer {
    inputs: Vec<Input>,
    fee_sat: String,
    minimum_output_sat: String,
    #[serde(default)]
    max_fee_sat: Option<String>,
}

fn plan(raw: &str, owner: &PublicKey) -> Result<(Transaction, Vec<Amount>, u64), JsValue> {
    let request: Transfer = decode(raw)?;
    let fee = integer(&request.fee_sat)?;
    let minimum = integer(&request.minimum_output_sat)?.max(546);
    if !(2..=32).contains(&request.inputs.len()) || fee == 0 {
        return Err(invalid());
    }
    let sequence = match &request.max_fee_sat {
        Some(max) if fee <= integer(max)? => Sequence::ENABLE_RBF_NO_LOCKTIME,
        Some(_) => return Err(invalid()),
        // Transfers saved before the fee cap still verify with their sequence.
        None => Sequence::MAX,
    };
    let mut seen = HashSet::new();
    let mut inputs = Vec::new();
    let mut amounts = Vec::new();
    let mut total = 0u64;
    for input in request.inputs {
        let point = outpoint(&input.txid, &input.vout)?;
        let amount = integer(&input.amount)?;
        total = total.checked_add(amount).ok_or_else(invalid)?;
        if point.is_null()
            || !seen.insert(point)
            || amount == 0
            || total > Amount::MAX_MONEY.to_sat()
        {
            return Err(invalid());
        }
        amounts.push(Amount::from_sat(amount));
        inputs.push(TxIn {
            previous_output: point,
            script_sig: ScriptBuf::new(),
            sequence,
            witness: Witness::new(),
        });
    }
    let amount = total
        .checked_sub(fee)
        .filter(|n| *n >= minimum)
        .ok_or_else(invalid)?;
    let script_pubkey = ScriptBuf::new_p2wpkh(&owner.wpubkey_hash().map_err(|_| invalid())?);
    Ok((
        Transaction {
            version: Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: inputs,
            output: vec![TxOut {
                value: Amount::from_sat(amount),
                script_pubkey,
            }],
        },
        amounts,
        fee,
    ))
}

fn messages(tx: &Transaction, amounts: &[Amount]) -> Result<Vec<Message>, JsValue> {
    let mut cache = SighashCache::new(tx);
    amounts
        .iter()
        .enumerate()
        .map(|(i, amount)| {
            let digest = cache
                .p2wpkh_signature_hash(
                    i,
                    &tx.output[0].script_pubkey,
                    *amount,
                    EcdsaSighashType::All,
                )
                .map_err(|_| invalid())?;
            Ok(Message::from(digest))
        })
        .collect()
}

fn verify(request: &str, owner: PublicKey, raw: &str) -> Result<String, JsValue> {
    let (unsigned, amounts, fee) = plan(request, &owner)?;
    let tx = transaction(raw)?;
    let mut template = tx.clone();
    for input in &mut template.input {
        input.witness.clear();
    }
    if template != unsigned || hex::encode(consensus::serialize(&tx)) != raw {
        return Err(invalid());
    }
    let secp = Secp256k1::verification_only();
    for (input, message) in tx.input.iter().zip(messages(&unsigned, &amounts)?) {
        let mut items = input.witness.iter();
        let signature = bitcoin::ecdsa::Signature::from_slice(items.next().ok_or_else(invalid)?)
            .map_err(|_| invalid())?;
        let mut normalized = signature.signature;
        normalized.normalize_s();
        if items.next() != Some(owner.to_bytes().as_slice())
            || items.next().is_some()
            || signature.sighash_type != EcdsaSighashType::All
            || normalized != signature.signature
        {
            return Err(invalid());
        }
        secp.verify_ecdsa(&message, &signature.signature, &owner.inner)
            .map_err(|_| invalid())?;
    }
    Ok(json!({
        "raw":raw, "txid":tx.compute_txid().to_string(), "wtxid":tx.compute_wtxid().to_string(),
        "vsize":tx.vsize().to_string(), "fee_sat":fee.to_string(), "amount_sat":tx.output[0].value.to_sat().to_string(),
    }).to_string())
}

#[wasm_bindgen]
pub fn sign_signet_isolation_transfer(
    seed: Vec<u8>,
    chain: &str,
    request: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let key = crate::wallet::derive_signet_funding_key(&seed, signet_chain(chain)?)
        .map_err(|_| invalid())?;
    let owner = public(&key)?;
    if decode::<Transfer>(request)?.max_fee_sat.is_none() {
        return Err(invalid());
    }
    let (mut tx, amounts, _) = plan(request, &owner)?;
    let digests = messages(&tx, &amounts)?;
    let secp = Secp256k1::signing_only();
    let mut secret = SecretKey::from_slice(key.as_ref()).map_err(|_| invalid())?;
    for (input, digest) in tx.input.iter_mut().zip(digests) {
        let signature = bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(&digest, &secret));
        input.witness = Witness::p2wpkh(&signature, &owner.inner);
    }
    secret.non_secure_erase();
    verify(request, owner, &hex::encode(consensus::serialize(&tx)))
}

#[wasm_bindgen]
pub fn verify_signet_isolation_transfer(
    owner: &str,
    request: &str,
    raw: &str,
) -> Result<String, JsValue> {
    verify(
        request,
        PublicKey::from_str(owner).map_err(|_| invalid())?,
        raw,
    )
}
