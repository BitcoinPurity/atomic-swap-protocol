use super::{
    decode, integer, invalid, public, selected, signet_chain, signet_funding_plan, signet_market,
    signet_swap_ownership, transaction, verify_signet_signed_funding, Context, Funding,
};
use crate::network;
use bitcoin::{consensus::serialize, Amount, PublicKey, Transaction, TxOut, Witness};
use purity_swap::{CancelIntent, CancelSignRequest};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::str::FromStr;
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Parameters {
    fee_sat: String,
    local_fee_cap: String,
    min_fee_increment_sat: String,
    local_min_net_amount: String,
}
#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", deny_unknown_fields)]
enum Termination {
    #[serde(rename = "LOCAL_ABORT")]
    Abort { abort_event_json: String },
    #[serde(rename = "CUTOFF_PASSED")]
    Cutoff {},
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Request {
    format: String,
    funding_context_json: String,
    funding_request_json: String,
    signed_funding_hex: String,
    frozen_at_utc: String,
    now_utc: String,
    parameters: Parameters,
    termination: Termination,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Signature {
    pubkey: String,
    signature_hex: String,
}
fn decode_request(raw: &str) -> Result<Request, JsValue> {
    let value = purity_wire::parse_local_strict(raw.as_bytes()).map_err(|_| invalid())?;
    serde_json::from_value(value).map_err(|_| invalid())
}
struct Prepared {
    parent: Transaction,
    prevouts: Vec<TxOut>,
    owner: PublicKey,
    tx: Transaction,
    increment: u64,
    cap: u64,
    summary: Value,
}
impl Prepared {
    fn new(request: &Request, owner: PublicKey, actor: &str) -> Result<Self, JsValue> {
        let mut context: Context = decode(&request.funding_context_json)?;
        let now = integer(&request.now_utc)?;
        let frozen = integer(&request.frozen_at_utc)?;
        if request.format != "purity-signet-funding-cancel-request-v1"
            || frozen < integer(&context.now_utc)?
            || frozen > now
        {
            return Err(invalid());
        }
        let funding: Funding = decode(&request.funding_request_json)?;
        let agreement = context.agreement()?;
        let terms = agreement.validated().terms();
        let party = if terms["maker_pubkey"] == actor {
            "maker"
        } else if terms["taker_pubkey"] == actor {
            "taker"
        } else {
            return Err(invalid());
        };
        let owns_leg = (terms["initiator_party"] == party) == (funding.leg == "first");
        let leg = selected(&agreement, &funding.leg)?;
        let market = signet_market()?;
        let chain = ["bitcoin", "purity"]
            .into_iter()
            .find(|chain| market["profiles"][chain]["id"] == leg.chain_profile)
            .ok_or_else(invalid)?;
        let wallet_script =
            bitcoin::ScriptBuf::new_p2wpkh(&owner.wpubkey_hash().map_err(|_| invalid())?);
        if !owns_leg
            || !owner.compressed
            || terms[&funding.leg]["refund_script"] != hex::encode(wallet_script.as_bytes())
        {
            return Err(invalid());
        }
        context.now_utc = request.now_utc.clone();
        let cutoff = if funding.leg == "first" {
            agreement.validated().first_funding_utc()
        } else {
            agreement.validated().second_funding_utc()
        };
        let termination = match &request.termination {
            Termination::Abort { abort_event_json } => {
                let ownership = json!({"party":party,"local_author_pubkey":actor,
                    "trade_id":agreement.validated().trade_id(),"agreement_id":agreement.validated().agreement_id()});
                let event = super::signet_terminal::checked_control(
                    &context,
                    &ownership,
                    abort_event_json,
                    true,
                )?;
                if event.kind() != "ABORT" {
                    return Err(invalid());
                }
                json!({"kind":"LOCAL_ABORT","abort_event_id":event.id()})
            }
            Termination::Cutoff {} => {
                if now < cutoff {
                    return Err(invalid());
                }
                json!({"kind":"CUTOFF_PASSED","cutoff_utc":cutoff.to_string()})
            }
        };
        context.now_utc = request.frozen_at_utc.clone();
        verify_signet_signed_funding(
            chain,
            &serde_json::to_string(&context).map_err(|_| invalid())?,
            &request.funding_request_json,
            &owner.to_string(),
            &request.signed_funding_hex,
        )?;
        let (_, plan) = signet_funding_plan(signet_chain(chain)?, &context, &funding, owner)?;
        let parent = transaction(&request.signed_funding_hex)?;
        let params = &request.parameters;
        let fee = integer(&params.fee_sat)?;
        let cap = integer(&params.local_fee_cap)?;
        let increment = integer(&params.min_fee_increment_sat)?;
        let minimum = integer(&params.local_min_net_amount)?;
        let max = context.asset_limit(leg, "max_money")?;
        let dust = context.asset_limit(leg, "dust")?.max(546);
        let total = plan
            .prevouts
            .iter()
            .try_fold(0u64, |n, p| n.checked_add(p.value.to_sat()))
            .ok_or_else(invalid)?;
        let net = total.checked_sub(fee).ok_or_else(invalid)?;
        if fee == 0 || cap == 0 || fee > cap || cap > max || minimum == 0 || net < minimum.max(dust)
        {
            return Err(invalid());
        }
        let mut tx = plan.tx.clone();
        tx.output = vec![TxOut {
            value: Amount::from_sat(net),
            script_pubkey: wallet_script.clone(),
        }];
        let keys = vec![owner; plan.prevouts.len()];
        let hashes = purity_swap::funding_cancel_sighashes(
            &CancelIntent {
                funding: &parent,
                prevouts: &plan.prevouts,
                return_script: wallet_script.clone(),
                min_fee_increment: increment,
                fee_cap: cap,
            },
            &CancelSignRequest {
                unsigned_tx: tx.clone(),
            },
            &keys,
        )
        .map_err(|_| invalid())?;
        let sign_requests: Vec<_> = tx.input.iter().zip(&plan.prevouts).zip(hashes).enumerate().map(|(index, ((input, prevout), hash))| json!({
            "input_index":index.to_string(),"pubkey":owner.to_string(),"sighash_type":"ALL","sighash_hex":hex::encode(hash),
            "prevout":{"txid":input.previous_output.txid.to_string(),"vout":input.previous_output.vout.to_string(),"amount_sat":prevout.value.to_sat().to_string(),"script_pubkey":hex::encode(prevout.script_pubkey.as_bytes())}
        })).collect();
        let mut largest = tx.clone();
        for input in &mut largest.input {
            input.witness = Witness::from_slice(&[vec![0; 73], owner.to_bytes()]);
        }
        let digest = purity_wire::digest(
            "Purity/SignetFundingCancelRequest/v1",
            &serde_json::to_value(request).map_err(|_| invalid())?,
        )
        .map_err(|_| invalid())?;
        let summary = json!({"format":"purity-signet-funding-cancel-template-v1","network":network::name(),"chain":chain,
            "trade_id":agreement.validated().trade_id(),"agreement_id":agreement.validated().agreement_id(),"leg":funding.leg,
            "local_author_pubkey":actor,"wallet_pubkey":owner.to_string(),"chain_profile":leg.chain_profile,"asset_profile":leg.asset_profile,
            "request_digest":digest,"frozen_at_utc":request.frozen_at_utc,"prepared_at_utc":request.now_utc,"termination":termination,"parameters":params,
            "funding_txid":parent.compute_txid().to_string(),"funding_wtxid":parent.compute_wtxid().to_string(),"return_script":hex::encode(wallet_script.as_bytes()),
            "fee_sat":fee.to_string(),"net_amount_sat":net.to_string(),"max_vsize":largest.vsize().to_string(),
            "unsigned_tx_hex":hex::encode(serialize(&tx)),"txid":tx.compute_txid().to_string(),"sign_requests":sign_requests,
            "original_funding_watch_required":true,"htlc_refund_watch_required":true,
            "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
        Ok(Self {
            parent,
            prevouts: plan.prevouts,
            owner,
            tx,
            increment,
            cap,
            summary,
        })
    }
    fn intent(&self) -> CancelIntent<'_> {
        CancelIntent {
            funding: &self.parent,
            prevouts: &self.prevouts,
            return_script: self.tx.output[0].script_pubkey.clone(),
            min_fee_increment: self.increment,
            fee_cap: self.cap,
        }
    }
    fn finish(&self, unsigned: &str, records: Vec<Signature>) -> Result<Value, JsValue> {
        if unsigned != hex::encode(serialize(&self.tx))
            || records.len() != self.prevouts.len()
            || records.iter().any(|r| r.pubkey != self.owner.to_string())
        {
            return Err(invalid());
        }
        let signatures = records
            .iter()
            .map(|r| {
                bitcoin::ecdsa::Signature::from_slice(&super::bytes(&r.signature_hex)?)
                    .map_err(|_| invalid())
            })
            .collect::<Result<Vec<_>, _>>()?;
        let verified = purity_swap::sign_funding_cancel_with(
            &self.intent(),
            &CancelSignRequest {
                unsigned_tx: self.tx.clone(),
            },
            &vec![self.owner; self.prevouts.len()],
            |_, _| Ok(signatures),
        )
        .map_err(|_| invalid())?;
        let mut tx = self.tx.clone();
        for (input, signature) in tx.input.iter_mut().zip(verified) {
            input.witness = Witness::from_slice(&[signature.to_vec(), self.owner.to_bytes()]);
        }
        let mut output = self.summary.clone();
        output["format"] = "purity-signet-funding-cancel-candidate-v1".into();
        output["signed_tx_hex"] = hex::encode(serialize(&tx)).into();
        output["wtxid"] = tx.compute_wtxid().to_string().into();
        output["vsize"] = tx.vsize().to_string().into();
        output["signatures"] = serde_json::to_value(records).map_err(|_| invalid())?;
        Ok(output)
    }
}
fn owned(seed: &[u8], nonce: &str, request: &Request) -> Result<Prepared, JsValue> {
    let nonce = crate::wallet_signer::encoded(nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let mut context: Context = decode(&request.funding_context_json)?;
    context.now_utc = request.now_utc.clone();
    let (_, ownership) = signet_swap_ownership(seed, &nonce, &context)?;
    let funding: Funding = decode(&request.funding_request_json)?;
    if ownership["local_leg"] != funding.leg {
        return Err(invalid());
    }
    let chain = ownership[&funding.leg]["chain"]
        .as_str()
        .ok_or_else(invalid)?;
    let key = crate::wallet::derive_signet_funding_key(seed, signet_chain(chain)?)
        .map_err(|_| invalid())?;
    Prepared::new(
        request,
        public(&key)?,
        ownership["local_author_pubkey"]
            .as_str()
            .ok_or_else(invalid)?,
    )
}

#[wasm_bindgen]
pub fn prepare_signet_funding_cancel(
    seed: Vec<u8>,
    nonce: &str,
    request: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    Ok(owned(&seed, nonce, &decode_request(request)?)?
        .summary
        .to_string())
}

#[wasm_bindgen]
pub fn sign_signet_funding_cancel(
    seed: Vec<u8>,
    nonce: &str,
    request: &str,
    unsigned: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let request = decode_request(request)?;
    let plan = owned(&seed, nonce, &request)?;
    if unsigned != hex::encode(serialize(&plan.tx)) {
        return Err(invalid());
    }
    let key = crate::wallet::derive_signet_funding_key(
        &seed,
        signet_chain(plan.summary["chain"].as_str().ok_or_else(invalid)?)?,
    )
    .map_err(|_| invalid())?;
    let keys = Zeroizing::new(vec![*key; plan.prevouts.len()]);
    let records = purity_swap::sign_funding_cancel(
        &plan.intent(),
        &CancelSignRequest {
            unsigned_tx: plan.tx.clone(),
        },
        &keys,
    )
    .map_err(|_| invalid())?
    .into_iter()
    .map(|signature| Signature {
        pubkey: plan.owner.to_string(),
        signature_hex: hex::encode(signature.to_vec()),
    })
    .collect();
    Ok(plan.finish(unsigned, records)?.to_string())
}

#[wasm_bindgen]
pub fn finalize_signet_funding_cancel(
    request: &str,
    wallet_pubkey: &str,
    actor: &str,
    unsigned: &str,
    signatures: &str,
) -> Result<String, JsValue> {
    let owner = PublicKey::from_str(wallet_pubkey).map_err(|_| invalid())?;
    if owner.to_string() != wallet_pubkey {
        return Err(invalid());
    }
    Ok(Prepared::new(&decode_request(request)?, owner, actor)?
        .finish(unsigned, decode(signatures)?)?
        .to_string())
}

#[wasm_bindgen]
pub fn verify_signet_funding_cancel(
    request: &str,
    wallet_pubkey: &str,
    actor: &str,
    raw: &str,
) -> Result<String, JsValue> {
    let owner = PublicKey::from_str(wallet_pubkey).map_err(|_| invalid())?;
    if owner.to_string() != wallet_pubkey {
        return Err(invalid());
    }
    let plan = Prepared::new(&decode_request(request)?, owner, actor)?;
    let tx = transaction(raw)?;
    if hex::encode(serialize(&tx)) != raw {
        return Err(invalid());
    }
    let records = tx
        .input
        .iter()
        .map(|input| {
            let items: Vec<_> = input.witness.iter().collect();
            if items.len() != 2 || items[1] != owner.to_bytes() {
                return Err(invalid());
            }
            Ok(Signature {
                pubkey: owner.to_string(),
                signature_hex: hex::encode(items[0]),
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut unsigned = tx.clone();
    for input in &mut unsigned.input {
        input.witness = Witness::new();
    }
    let result = plan.finish(&hex::encode(serialize(&unsigned)), records)?;
    if result["signed_tx_hex"] != raw {
        return Err(invalid());
    }
    Ok(result.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signet_cancel_termination_schema_is_strict() {
        assert!(serde_json::from_value::<Termination>(json!({"kind":"CUTOFF_PASSED"})).is_ok());
        for value in [
            json!({"kind":"CUTOFF_PASSED","extra":true}),
            json!({"kind":"CUTOFF_PASSED","abort_event_json":"{}"}),
            json!({"kind":"LOCAL_ABORT"}),
            json!({"kind":"LOCAL_ABORT","abort_event_json":"{}","extra":true}),
            json!({"kind":"PEER_ABORT","abort_event_json":"{}"}),
        ] {
            assert!(serde_json::from_value::<Termination>(value).is_err());
        }
    }
}
