use crate::{
    chain::bytes,
    funding::validate_frozen_browser_funding,
    swap::integer,
    transactions::{decode, transaction, Context},
};
use bitcoin::{
    absolute, consensus::serialize, transaction as version, Amount, OutPoint, PublicKey, ScriptBuf,
    Sequence, Transaction, TxIn, TxOut, Witness,
};
use purity_swap::{CancelIntent, CancelSignRequest, CpfpIntent, CpfpSignRequest};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser funding fee template or signature")
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "UPPERCASE", deny_unknown_fields)]
enum Parameters {
    Cancel {
        fee_sat: String,
        fee_cap: String,
        min_fee_increment_sat: String,
        return_script: String,
    },
    Cpfp {
        fee_sat: String,
        fee_cap: String,
        min_net_amount: String,
    },
}
struct Prepared {
    binding: Value,
    parent: Transaction,
    prevouts: Vec<TxOut>,
    pubkeys: Vec<PublicKey>,
    change: PublicKey,
    parameters: Parameters,
    tx: Transaction,
    fee: u64,
    cap: u64,
    parent_fee: u64,
    hashes: Vec<[u8; 32]>,
}
impl Prepared {
    fn new(
        context: &str,
        request: &str,
        actor: &str,
        frozen: &str,
        parameters: &str,
    ) -> Result<Self, JsValue> {
        let binding: Value = serde_json::from_str(&validate_frozen_browser_funding(
            context, request, actor, frozen,
        )?)
        .map_err(|_| invalid())?;
        let context: Context = decode(context)?;
        let agreement = context.agreement()?;
        let leg = match binding["leg"].as_str() {
            Some("first") => agreement.validated().first(),
            Some("second") => agreement.validated().second(),
            _ => return Err(invalid()),
        };
        let max = context.asset_limit(leg, "max_money")?;
        let dust = context.asset_limit(leg, "dust")?.max(546);
        let request = purity_wire::parse_strict(request.as_bytes()).map_err(|_| invalid())?;
        let parent = transaction(binding["signed_tx_hex"].as_str().ok_or_else(invalid)?)?;
        let prevouts = request["funding"]["inputs"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .map(|i| {
                Ok(TxOut {
                    value: Amount::from_sat(integer(i["amount"].as_str().ok_or_else(invalid)?)?),
                    script_pubkey: ScriptBuf::from_bytes(bytes(
                        i["script_pubkey"].as_str().ok_or_else(invalid)?,
                        10000,
                    )?),
                })
            })
            .collect::<Result<Vec<_>, JsValue>>()?;
        let pubkeys = parent
            .input
            .iter()
            .map(|i| {
                PublicKey::from_slice(i.witness.iter().nth(1).ok_or_else(invalid)?)
                    .map_err(|_| invalid())
            })
            .collect::<Result<Vec<_>, JsValue>>()?;
        let change = PublicKey::from_slice(&bytes(
            request["candidate"]["change_pubkey"]
                .as_str()
                .ok_or_else(invalid)?,
            33,
        )?)
        .map_err(|_| invalid())?;
        let parameters: Parameters = decode(parameters)?;
        let parent_fee = prevouts
            .iter()
            .try_fold(0u64, |total, p| total.checked_add(p.value.to_sat()))
            .ok_or_else(invalid)?
            .checked_sub(
                parent
                    .output
                    .iter()
                    .try_fold(0u64, |total, p| total.checked_add(p.value.to_sat()))
                    .ok_or_else(invalid)?,
            )
            .ok_or_else(invalid)?;
        let (fee, cap) = match &parameters {
            Parameters::Cancel {
                fee_sat, fee_cap, ..
            }
            | Parameters::Cpfp {
                fee_sat, fee_cap, ..
            } => (integer(fee_sat)?, integer(fee_cap)?),
        };
        if fee == 0 || cap == 0 || fee > cap || cap > max {
            return Err(invalid());
        }
        let mut tx = Transaction {
            version: version::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: Vec::new(),
            output: Vec::new(),
        };
        let hashes = match &parameters {
            Parameters::Cancel {
                min_fee_increment_sat,
                return_script,
                ..
            } => {
                let total = prevouts
                    .iter()
                    .try_fold(0u64, |n, p| n.checked_add(p.value.to_sat()))
                    .ok_or_else(invalid)?;
                let net = total
                    .checked_sub(fee)
                    .filter(|n| *n >= dust)
                    .ok_or_else(invalid)?;
                let script = ScriptBuf::from_bytes(bytes(return_script, 10000)?);
                tx.input = parent
                    .input
                    .iter()
                    .map(|i| TxIn {
                        previous_output: i.previous_output,
                        script_sig: ScriptBuf::new(),
                        sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                        witness: Witness::new(),
                    })
                    .collect();
                tx.output.push(TxOut {
                    value: Amount::from_sat(net),
                    script_pubkey: script.clone(),
                });
                purity_swap::funding_cancel_sighashes(
                    &CancelIntent {
                        funding: &parent,
                        prevouts: &prevouts,
                        return_script: script,
                        min_fee_increment: integer(min_fee_increment_sat)?,
                        fee_cap: cap,
                    },
                    &CancelSignRequest {
                        unsigned_tx: tx.clone(),
                    },
                    &pubkeys,
                )
                .map_err(|_| invalid())?
            }
            Parameters::Cpfp { min_net_amount, .. } => {
                let minimum = integer(min_net_amount)?;
                if minimum < dust || minimum > max {
                    return Err(invalid());
                }
                let output = &parent.output[1];
                let net = output.value.to_sat().checked_sub(fee).ok_or_else(invalid)?;
                tx.input.push(TxIn {
                    previous_output: OutPoint::new(parent.compute_txid(), 1),
                    script_sig: ScriptBuf::new(),
                    sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                    witness: Witness::new(),
                });
                tx.output.push(TxOut {
                    value: Amount::from_sat(net),
                    script_pubkey: output.script_pubkey.clone(),
                });
                vec![purity_swap::cpfp_sighash(
                    &CpfpIntent {
                        funding: &parent,
                        change_vout: 1,
                        fee_cap: cap,
                        min_net_amount: minimum,
                    },
                    &CpfpSignRequest {
                        unsigned_tx: tx.clone(),
                    },
                    &change,
                )
                .map_err(|_| invalid())?]
            }
        };
        Ok(Self {
            binding,
            parent,
            prevouts,
            pubkeys,
            change,
            parameters,
            tx,
            fee,
            cap,
            parent_fee,
            hashes,
        })
    }
    fn signing_keys(&self) -> Vec<PublicKey> {
        match self.parameters {
            Parameters::Cancel { .. } => self.pubkeys.clone(),
            Parameters::Cpfp { .. } => vec![self.change],
        }
    }
    fn result(&self) -> Value {
        let mut largest = self.tx.clone();
        for input in &mut largest.input {
            input.witness = Witness::from_slice(&[vec![0; 73], vec![0; 33]]);
        }
        let keys = self.signing_keys();
        let requests:Vec<_>=self.tx.input.iter().zip(&self.hashes).zip(keys).enumerate().map(|(i,((input,hash),key))|{
            let prevout=match self.parameters { Parameters::Cancel{..}=>&self.prevouts[i],Parameters::Cpfp{..}=>&self.parent.output[1] };
            json!({"input_index":i.to_string(),"pubkey":key.to_string(),"sighash_hex":hex::encode(hash),"sighash_type":"ALL",
                "prevout":{"txid":input.previous_output.txid.to_string(),"vout":input.previous_output.vout.to_string(),"amount_sat":prevout.value.to_sat().to_string(),"script_pubkey":hex::encode(prevout.script_pubkey.as_bytes())}})
        }).collect();
        json!({"format":"purity-browser-funding-fee-template-v1","parameters":self.parameters,"trade_id":self.binding["trade_id"],"agreement_id":self.binding["agreement_id"],"local_author_pubkey":self.binding["local_author_pubkey"],"leg":self.binding["leg"],"chain_profile":self.binding["chain_profile"],
            "frozen_funding_txid":self.parent.compute_txid().to_string(),"frozen_funding_wtxid":self.parent.compute_wtxid().to_string(),"frozen_funding_fee_sat":self.parent_fee.to_string(),"frozen_funding_vsize":self.parent.vsize().to_string(),"max_vsize":largest.vsize().to_string(),"unsigned_tx_hex":hex::encode(serialize(&self.tx)),"txid":self.tx.compute_txid().to_string(),"fee_sat":self.fee.to_string(),"fee_cap":self.cap.to_string(),"sign_requests":requests,
            "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false})
    }
}

#[wasm_bindgen]
pub fn build_browser_funding_fee(
    context: &str,
    request: &str,
    actor: &str,
    frozen_at: &str,
    parameters: &str,
) -> Result<String, JsValue> {
    Ok(
        Prepared::new(context, request, actor, frozen_at, parameters)?
            .result()
            .to_string(),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Signature {
    pubkey: String,
    signature_hex: String,
}

#[wasm_bindgen]
pub fn finalize_browser_funding_fee(
    context: &str,
    request: &str,
    actor: &str,
    frozen_at: &str,
    parameters: &str,
    unsigned: &str,
    signatures: &str,
) -> Result<String, JsValue> {
    let p = Prepared::new(context, request, actor, frozen_at, parameters)?;
    if hex::encode(serialize(&p.tx)) != unsigned {
        return Err(invalid());
    }
    let records: Vec<Signature> = decode(signatures)?;
    let keys = p.signing_keys();
    if records.len() != keys.len()
        || records
            .iter()
            .zip(&keys)
            .any(|(r, k)| r.pubkey != k.to_string())
    {
        return Err(invalid());
    }
    let supplied = records
        .iter()
        .map(|r| {
            bitcoin::ecdsa::Signature::from_slice(&bytes(&r.signature_hex, 73)?)
                .map_err(|_| invalid())
        })
        .collect::<Result<Vec<_>, JsValue>>()?;
    let verified = match &p.parameters {
        Parameters::Cancel {
            min_fee_increment_sat,
            return_script,
            ..
        } => purity_swap::sign_funding_cancel_with(
            &CancelIntent {
                funding: &p.parent,
                prevouts: &p.prevouts,
                return_script: ScriptBuf::from_bytes(bytes(return_script, 10000)?),
                min_fee_increment: integer(min_fee_increment_sat)?,
                fee_cap: p.cap,
            },
            &CancelSignRequest {
                unsigned_tx: p.tx.clone(),
            },
            &keys,
            |_, _| Ok(supplied),
        )
        .map_err(|_| invalid())?,
        Parameters::Cpfp { min_net_amount, .. } => vec![purity_swap::sign_cpfp_with(
            &CpfpIntent {
                funding: &p.parent,
                change_vout: 1,
                fee_cap: p.cap,
                min_net_amount: integer(min_net_amount)?,
            },
            &CpfpSignRequest {
                unsigned_tx: p.tx.clone(),
            },
            &p.change,
            |_, _| Ok(supplied[0]),
        )
        .map_err(|_| invalid())?],
    };
    let mut out = p.result();
    let mut tx = p.tx;
    for ((input, sig), key) in tx.input.iter_mut().zip(verified).zip(keys) {
        input.witness = Witness::from_slice(&[sig.to_vec(), key.to_bytes()]);
    }
    out["format"] = json!("purity-browser-funding-fee-candidate-v1");
    out["signed_tx_hex"] = json!(hex::encode(serialize(&tx)));
    out["wtxid"] = json!(tx.compute_wtxid().to_string());
    out["vsize"] = json!(tx.vsize().to_string());
    Ok(out.to_string())
}
