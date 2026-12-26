use crate::network;
use crate::swap::{integer, signed_agreement};
use bitcoin::{
    absolute, consensus, hashes::Hash, secp256k1, transaction, Amount, OutPoint, PublicKey,
    ScriptBuf, Sequence, Transaction, TxIn, TxOut, Txid, Witness,
};
use purity_chain_backends::{ChainKind, PublicNetwork};
use purity_swap::{
    FundingIntent, FundingSignRequest, ObservedChainCapabilities, SignedAgreement, SpendIntent,
    ValidatedLeg,
};
use purity_wire::{verify, VerifyTime};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::str::FromStr;
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

#[path = "signet_cancel.rs"]
mod signet_cancel;
#[path = "signet_wallet_isolation.rs"]
mod signet_wallet_isolation;
pub use signet_wallet_isolation::{
    sign_signet_isolation_transfer, verify_signet_isolation_transfer,
};
#[path = "signet_terminal.rs"]
pub(crate) mod signet_terminal;
pub use signet_cancel::{
    finalize_signet_funding_cancel, prepare_signet_funding_cancel, sign_signet_funding_cancel,
    verify_signet_funding_cancel,
};
pub use signet_terminal::{
    inspect_signet_peer_swap_control, prepare_signet_swap_control, seal_signet_swap_control,
    sign_signet_swap_control, verify_signet_swap_control, verify_signet_swap_control_ack,
};

fn invalid() -> JsValue {
    JsValue::from_str("invalid local transaction request")
}
pub(super) fn decode<T: DeserializeOwned>(raw: &str) -> Result<T, JsValue> {
    let value = purity_wire::parse_strict(raw.as_bytes()).map_err(|_| invalid())?;
    serde_json::from_value(value).map_err(|_| invalid())
}
fn bytes(raw: &str) -> Result<Vec<u8>, JsValue> {
    if raw.is_empty()
        || raw.len() > 2 * 1_048_576
        || !raw.len().is_multiple_of(2)
        || !raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    hex::decode(raw).map_err(|_| invalid())
}
fn key(raw: &str) -> Result<Zeroizing<[u8; 32]>, JsValue> {
    let decoded = Zeroizing::new(bytes(raw)?);
    Ok(Zeroizing::new(
        decoded.as_slice().try_into().map_err(|_| invalid())?,
    ))
}
fn public(key: &[u8; 32]) -> Result<PublicKey, JsValue> {
    let mut key = secp256k1::SecretKey::from_slice(key).map_err(|_| invalid())?;
    let public = PublicKey::new(secp256k1::PublicKey::from_secret_key(
        &secp256k1::Secp256k1::new(),
        &key,
    ));
    key.non_secure_erase();
    Ok(public)
}
pub(super) fn transaction(raw: &str) -> Result<Transaction, JsValue> {
    consensus::deserialize(&bytes(raw)?).map_err(|_| invalid())
}
fn outpoint(txid: &str, vout: &str) -> Result<OutPoint, JsValue> {
    if txid.len() != 64 {
        return Err(invalid());
    }
    bytes(txid)?;
    Ok(OutPoint {
        txid: Txid::from_str(txid).map_err(|_| invalid())?,
        vout: integer(vout)?.try_into().map_err(|_| invalid())?,
    })
}

#[wasm_bindgen]
pub fn verify_browser_spender(
    raw: &str,
    txid: &str,
    wtxid: &str,
    funding_txid: &str,
    funding_vout: &str,
) -> Result<bool, JsValue> {
    if raw.len() > 800_000 {
        return Err(invalid());
    }
    let expected = outpoint(funding_txid, funding_vout)?;
    let tx = transaction(raw)?;
    let inputs: std::collections::BTreeSet<_> =
        tx.input.iter().map(|input| input.previous_output).collect();
    if tx.input.is_empty()
        || tx.output.is_empty()
        || inputs.len() != tx.input.len()
        || inputs.contains(&OutPoint::null())
        || !inputs.contains(&expected)
        || hex::encode(consensus::serialize(&tx)) != raw
        || tx.compute_txid().to_string() != txid
        || tx.compute_wtxid().to_string() != wtxid
    {
        return Err(invalid());
    }
    Ok(true)
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Context {
    pub(super) order: Value,
    take: Value,
    accept: Value,
    pub(super) asset_limits: Value,
    pub(super) now_utc: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    maker_identity_nonce: Option<String>,
}
pub(super) struct AgreementScope {
    validated: std::cell::RefCell<Option<(Context, SignedAgreement)>>,
}
impl AgreementScope {
    pub(super) fn new() -> Self {
        Self {
            validated: std::cell::RefCell::new(None),
        }
    }
}

#[cfg(test)]
std::thread_local! {
    static AGREEMENT_CHECKS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static AGREEMENT_TIME_CHECKS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static AGREEMENT_CONTEXTS: std::cell::RefCell<Option<Vec<(String, String, String)>>> = const { std::cell::RefCell::new(None) };
}
impl Context {
    fn same_signed_inputs(&self, other: &Self) -> bool {
        self.order == other.order
            && self.take == other.take
            && self.accept == other.accept
            && self.asset_limits == other.asset_limits
            && self.maker_identity_nonce == other.maker_identity_nonce
    }

    pub(super) fn signet_identity_nonce(
        &self,
        nonce: &[u8; 32],
    ) -> Result<Zeroizing<[u8; 32]>, JsValue> {
        match &self.maker_identity_nonce {
            Some(parent) => {
                let value = crate::wallet_signer::encoded(parent)?;
                if *value == [0; 32] || *value == *nonce {
                    return Err(invalid());
                }
                Ok(value)
            }
            None => Ok(Zeroizing::new(*nonce)),
        }
    }
    fn checked_original_time(&self) -> Result<Option<u64>, purity_wire::Error> {
        #[cfg(test)]
        AGREEMENT_TIME_CHECKS.set(AGREEMENT_TIME_CHECKS.get() + 1);
        let now = purity_wire::uint(&json!(self.now_utc))?;
        let original = [&self.order, &self.take, &self.accept]
            .into_iter()
            .map(|event| purity_wire::uint(&event["created_at"]).ok())
            .collect::<Option<Vec<_>>>()
            .and_then(|times| times.into_iter().max());
        Ok(original.filter(|original| *original <= now))
    }
    #[cfg_attr(test, track_caller)]
    pub(super) fn agreement(&self) -> Result<SignedAgreement, JsValue> {
        self.agreement_with(None)
    }
    #[cfg_attr(test, track_caller)]
    pub(super) fn agreement_with(
        &self,
        scope: Option<&AgreementScope>,
    ) -> Result<SignedAgreement, JsValue> {
        if let Some(parent) = &self.maker_identity_nonce {
            if *crate::wallet_signer::encoded(parent)? == [0; 32]
                || self.asset_limits
                    != signet_market_for_context(&self.order["network_context"])?["asset_limits"]
            {
                return Err(invalid());
            }
        }
        let original_time = self
            .checked_original_time()
            .map_err(|error| JsValue::from_str(&error.to_string()))?
            .ok_or_else(invalid)?;
        if let Some(scope) = scope {
            if let Some((_, agreement)) = scope
                .validated
                .borrow()
                .as_ref()
                .filter(|(context, _)| self.same_signed_inputs(context))
            {
                return Ok(agreement.clone());
            }
        }
        #[cfg(test)]
        AGREEMENT_CHECKS.set(AGREEMENT_CHECKS.get() + 1);
        #[cfg(test)]
        let caller = std::panic::Location::caller().to_string();
        #[cfg(test)]
        AGREEMENT_CONTEXTS.with(|rows| {
            if let Some(rows) = rows.borrow_mut().as_mut() {
                let tuple = json!([self.order, self.take, self.accept, self.asset_limits]);
                rows.push((
                    purity_wire::digest("Purity/TestAgreementTuple/v1", &tuple).unwrap(),
                    self.now_utc.clone(),
                    caller,
                ));
            }
        });
        // Expiry cannot erase an existing accepted trade's recovery obligations.
        let agreement = signed_agreement(
            &self.order.to_string(),
            &self.take.to_string(),
            &self.accept.to_string(),
            &self.asset_limits.to_string(),
            original_time,
        )?;
        if let Some(scope) = scope {
            let mut validated = scope.validated.borrow_mut();
            if validated.is_none() {
                *validated = Some((self.clone(), agreement.clone()));
            }
        }
        Ok(agreement)
    }
    pub(super) fn asset_limit(&self, leg: &ValidatedLeg, name: &str) -> Result<u64, JsValue> {
        let prefix = if self.asset_limits["base_asset_profile"] == leg.asset_profile {
            "base"
        } else {
            "quote"
        };
        purity_wire::uint(&self.asset_limits[format!("{prefix}_{name}")]).map_err(|_| invalid())
    }
}
fn selected<'a>(agreement: &'a SignedAgreement, leg: &str) -> Result<&'a ValidatedLeg, JsValue> {
    match leg {
        "first" => Ok(agreement.validated().first()),
        "second" => Ok(agreement.validated().second()),
        _ => Err(invalid()),
    }
}
fn result(agreement: &SignedAgreement, leg: &str, tx: &Transaction) -> Result<Value, JsValue> {
    let chosen = selected(agreement, leg)?;
    Ok(json!({
        "trade_id": agreement.validated().trade_id(),
        "agreement_id": agreement.validated().agreement_id(),
        "leg": leg,
        "chain_profile": chosen.chain_profile,
        "asset_profile": chosen.asset_profile,
        "unsigned_tx_hex": hex::encode(consensus::serialize(tx)),
        "txid": tx.compute_txid().to_string(),
    }))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Input {
    txid: String,
    vout: String,
    amount: String,
    script_pubkey: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Funding {
    pub(super) leg: String,
    inputs: Vec<Input>,
    change_script: String,
    fee_sat: String,
    pub(super) local_fee_cap: String,
    local_cpfp_reserve: String,
    pub(super) initiator_ready: Value,
    pub(super) participant_ready: Value,
}
pub(super) struct FundingPlan {
    pub(super) tx: Transaction,
    pub(super) prevouts: Vec<TxOut>,
    change: ScriptBuf,
    reserve: u64,
    cap: u64,
}
struct FundingBudget<'a> {
    leg: &'a ValidatedLeg,
    max_money: u64,
    dust: u64,
    cap: u64,
    reserve: u64,
    fee: u64,
}
impl Funding {
    fn budget<'a>(
        &self,
        context: &Context,
        agreement: &'a SignedAgreement,
    ) -> Result<FundingBudget<'a>, JsValue> {
        let leg = selected(agreement, &self.leg)?;
        let now = integer(&context.now_utc)?;
        let cutoff = if self.leg == "first" {
            agreement.validated().first_funding_utc()
        } else {
            agreement.validated().second_funding_utc()
        };
        if now >= cutoff {
            return Err(invalid());
        }
        let time = VerifyTime {
            now,
            future_tolerance: 0,
        };
        let initiator =
            verify(self.initiator_ready.to_string().as_bytes(), time).map_err(|_| invalid())?;
        let participant =
            verify(self.participant_ready.to_string().as_bytes(), time).map_err(|_| invalid())?;
        agreement
            .validate_ready_pair(&initiator, &participant, now)
            .map_err(|_| invalid())?;
        let max_money = context.asset_limit(leg, "max_money")?;
        let dust = context.asset_limit(leg, "dust")?.max(546);
        let cap = integer(&self.local_fee_cap)?.min(leg.fee_cap);
        let reserve = integer(&self.local_cpfp_reserve)?.max(leg.cpfp_reserve);
        let fee = integer(&self.fee_sat)?;
        if cap == 0 || fee == 0 || fee > cap {
            return Err(invalid());
        }
        Ok(FundingBudget {
            leg,
            max_money,
            dust,
            cap,
            reserve,
            fee,
        })
    }

    pub(super) fn plan(
        &self,
        context: &Context,
        agreement: &SignedAgreement,
    ) -> Result<FundingPlan, JsValue> {
        if self.inputs.is_empty() || self.inputs.len() > 32 {
            return Err(invalid());
        }
        let FundingBudget {
            leg,
            max_money,
            dust,
            cap,
            reserve,
            fee,
        } = self.budget(context, agreement)?;
        let mut inputs = Vec::new();
        let mut prevouts = Vec::new();
        let mut total = 0u64;
        for input in &self.inputs {
            let amount = integer(&input.amount)?;
            if amount == 0 || amount > max_money {
                return Err(invalid());
            }
            total = total.checked_add(amount).ok_or_else(invalid)?;
            if total > max_money {
                return Err(invalid());
            }
            inputs.push(TxIn {
                previous_output: outpoint(&input.txid, &input.vout)?,
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::new(),
            });
            prevouts.push(TxOut {
                value: Amount::from_sat(amount),
                script_pubkey: ScriptBuf::from_bytes(bytes(&input.script_pubkey)?),
            });
        }
        let change_amount = total
            .checked_sub(leg.amount)
            .and_then(|n| n.checked_sub(fee))
            .ok_or_else(invalid)?;
        if change_amount < reserve.checked_add(dust).ok_or_else(invalid)? {
            return Err(invalid());
        }
        let change = ScriptBuf::from_bytes(bytes(&self.change_script)?);
        let tx = Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: inputs,
            output: vec![
                TxOut {
                    value: Amount::from_sat(leg.amount),
                    script_pubkey: leg.htlc.script_pubkey(),
                },
                TxOut {
                    value: Amount::from_sat(change_amount),
                    script_pubkey: change.clone(),
                },
            ],
        };
        purity_swap::validate_funding(&tx, &prevouts, &leg.htlc, leg.amount, &change, reserve, cap)
            .map_err(|_| invalid())?;
        Ok(FundingPlan {
            tx,
            prevouts,
            change,
            reserve,
            cap,
        })
    }
}

#[wasm_bindgen]
pub fn build_swap_funding(context_json: &str, request_json: &str) -> Result<String, JsValue> {
    let context: Context = decode(context_json)?;
    let request: Funding = decode(request_json)?;
    let agreement = context.agreement()?;
    let plan = request.plan(&context, &agreement)?;
    Ok(funding_result(&agreement, &request, &plan)?.to_string())
}

fn funding_result(
    agreement: &SignedAgreement,
    request: &Funding,
    plan: &FundingPlan,
) -> Result<Value, JsValue> {
    let mut output = result(agreement, &request.leg, &plan.tx)?;
    output["htlc_vout"] = json!("0");
    output["change_amount"] = json!(plan.tx.output[1].value.to_sat().to_string());
    output["fee_sat"] = json!(request.fee_sat);
    Ok(output)
}

pub(super) fn signet_market() -> Result<Value, JsValue> {
    signet_market_with_ticker("BTC1", "BTC1/BTC")
}

fn signet_market_with_ticker(ticker: &str, market: &str) -> Result<Value, JsValue> {
    let network = network::selected();
    let mut profiles = json!({});
    let mut assets = json!({});
    for (chain, ticker, [signet, mainnet]) in [
        (
            ChainKind::Bitcoin,
            "BTC",
            [
                include_str!("../../../specs/chain-profiles/bitcoin-signet-v1.json"),
                include_str!("../../../specs/chain-profiles/bitcoin-mainnet-v1.json"),
            ],
        ),
        (
            ChainKind::Purity,
            ticker,
            [
                include_str!("../../../specs/chain-profiles/purity-signet-v1.json"),
                include_str!("../../../specs/chain-profiles/purity-mainnet-v1.json"),
            ],
        ),
    ] {
        let profile: Value = decode(match network {
            PublicNetwork::Signet => signet,
            PublicNetwork::Mainnet => mainnet,
        })?;
        if profile["chain"] != chain.as_str()
            || profile["network"] != network.as_str()
            || profile["identity"]["anchor_hash"] != network.activation_block_hash(chain)
            || integer(
                profile["identity"]["anchor_height"]
                    .as_str()
                    .ok_or_else(invalid)?,
            )? != network.activation_height()
        {
            return Err(invalid());
        }
        let id = purity_wire::digest("Purity/ChainProfile/v1", &profile).map_err(|_| invalid())?;
        let asset = json!({"asset_version":"1","ticker":ticker,"chain_profile":id,"decimals":"8"});
        let asset_id =
            purity_wire::digest("Purity/AssetProfile/v1", &asset).map_err(|_| invalid())?;
        profiles[chain.as_str()] = json!({"id":id,"profile":profile});
        assets[chain.as_str()] = json!({"id":asset_id,"asset":asset});
    }
    let context = json!({
        "context_version":"1", "market":market,
        "base_chain_profile":profiles["purity"]["id"], "quote_chain_profile":profiles["bitcoin"]["id"],
        "base_asset_profile":assets["purity"]["id"], "quote_asset_profile":assets["bitcoin"]["id"],
    });
    let network_context =
        purity_wire::digest("Purity/NetworkContext/v1", &context).map_err(|_| invalid())?;
    Ok(json!({
        "profiles":profiles, "assets":assets, "context":context, "network_context":network_context,
        "asset_limits":{
            "base_chain_profile":context["base_chain_profile"],"quote_chain_profile":context["quote_chain_profile"],
            "base_asset_profile":context["base_asset_profile"],"quote_asset_profile":context["quote_asset_profile"],
            "base_decimals":"8","quote_decimals":"8","base_max_money":"2100000000000000",
            "quote_max_money":"2100000000000000","base_dust":"546","quote_dust":"546",
        },
    }))
}

pub(super) fn signet_market_for_context(network_context: &Value) -> Result<Value, JsValue> {
    let current = signet_market()?;
    if current["network_context"] == *network_context {
        return Ok(current);
    }
    // Historical events commit to the original ticker and market.
    let legacy = signet_market_with_ticker("PUR", "PUR/BTC")?;
    if legacy["network_context"] == *network_context {
        return Ok(legacy);
    }
    Err(invalid())
}

#[wasm_bindgen]
pub fn public_signet_market_profile_for_context(network_context: &str) -> Result<String, JsValue> {
    Ok(signet_market_for_context(&json!(network_context))?.to_string())
}

#[wasm_bindgen]
pub fn public_signet_market_profile() -> Result<String, JsValue> {
    Ok(signet_market()?.to_string())
}

#[wasm_bindgen]
pub fn verify_signet_swap_ownership(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let context: Context = decode(context_json)?;
    Ok(signet_swap_ownership(&seed, &nonce, &context)?
        .1
        .to_string())
}

pub(super) fn signet_swap_ownership(
    seed: &[u8],
    nonce: &[u8; 32],
    context: &Context,
) -> Result<(SignedAgreement, Value), JsValue> {
    let market = signet_market_for_context(&context.order["network_context"])?;
    if context.asset_limits != market["asset_limits"]
        || context.order["network_context"] != market["network_context"]
    {
        return Err(invalid());
    }
    let agreement = context.agreement()?;
    let validated = agreement.validated();
    let terms = validated.terms();
    let identity_nonce = context.signet_identity_nonce(nonce)?;
    let public = if context.maker_identity_nonce.is_some() {
        crate::wallet::signet_maker_trade_public(seed, &identity_nonce, nonce)?
    } else {
        crate::wallet::signet_swap_public(seed, nonce)?
    };
    let identity = &public["identity_pubkey"];
    let party = match (
        identity == &terms["maker_pubkey"],
        identity == &terms["taker_pubkey"],
    ) {
        (true, false) => "maker",
        (false, true) => "taker",
        _ => return Err(invalid()),
    };
    let initiator = terms["initiator_party"] == party;
    if context.maker_identity_nonce.is_some() {
        let (_, contact) = crate::wallet::signet_swap_mailbox(
            seed,
            &identity_nonce,
            identity.as_str().ok_or_else(invalid)?,
        )?;
        if party != "maker" || context.order["payload"]["contact"] != contact {
            return Err(invalid());
        }
    }
    if initiator && terms["secret_hash"] != public["secret_hash"] {
        return Err(invalid());
    }
    let receive = crate::wallet::signet_public_wallet(seed).map_err(JsValue::from_str)?;
    let local_leg = if initiator { "first" } else { "second" };
    let mut legs = json!({});
    for (name, leg) in [("first", validated.first()), ("second", validated.second())] {
        let chain = ["bitcoin", "purity"]
            .into_iter()
            .find(|chain| market["profiles"][chain]["id"] == leg.chain_profile)
            .ok_or_else(invalid)?;
        let (key, script) = if name == local_leg {
            ("refund_pubkey", "refund_script")
        } else {
            ("redeem_pubkey", "payout_script")
        };
        if terms[name][key] != public[chain][key]
            || terms[name][script] != receive[chain]["script_pubkey"]
        {
            return Err(invalid());
        }
        legs[name] = json!({
            "chain":chain, "chain_profile":leg.chain_profile, "asset_profile":leg.asset_profile,
            "script_pubkey":hex::encode(leg.htlc.script_pubkey().as_bytes()), "amount_sat":leg.amount.to_string(),
        });
    }
    let ownership = json!({
        "format":"purity-signet-swap-ownership-v1", "trade_id":validated.trade_id(),
        "agreement_id":validated.agreement_id(), "local_author_pubkey":identity, "party":party,
        "role":if initiator { "Initiator" } else { "Participant" }, "local_leg":local_leg,
        "local_refund_pubkey":terms[local_leg]["refund_pubkey"], "first":legs["first"], "second":legs["second"],
        "first_funding_utc":validated.first_funding_utc().to_string(),
        "second_funding_utc":validated.second_funding_utc().to_string(),
        "funds_authorized":false, "signing_authorized":false, "broadcast_authorized":false,
    });
    Ok((agreement, ownership))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetReadyAnchor {
    height: String,
    block_hash: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetReadyWatch {
    registered_at_utc: String,
    first: SignetReadyAnchor,
    second: SignetReadyAnchor,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetReadyOptions {
    nonce: String,
    lifetime_seconds: String,
}

fn signet_ready_body(
    context: &Context,
    ownership: &Value,
    watch: &SignetReadyWatch,
    created: u64,
    expires: u64,
    nonce: &str,
) -> Result<(Value, purity_swap::Role), JsValue> {
    let registered = integer(&watch.registered_at_utc)?;
    let accepted = context
        .checked_original_time()
        .map_err(|_| invalid())?
        .ok_or_else(invalid)?;
    let lifetime = expires.checked_sub(created).ok_or_else(invalid)?;
    if registered < accepted
        || registered > created
        || !(1..=9000).contains(&lifetime)
        || *crate::wallet_signer::encoded(nonce)? == [0; 32]
    {
        return Err(invalid());
    }
    if lifetime > 3600 {
        let first = integer(
            ownership["first_funding_utc"]
                .as_str()
                .ok_or_else(invalid)?,
        )?;
        let second = integer(
            ownership["second_funding_utc"]
                .as_str()
                .ok_or_else(invalid)?,
        )?;
        let take_expiry = purity_wire::uint(&context.take["expires_at"]).map_err(|_| invalid())?;
        if second != expires
            || second.checked_sub(first) != Some(30 * 60)
            || first.checked_sub(take_expiry) != Some(105 * 60)
            || context.take["payload"]["constraints"]["latest_first_funding_utc"]
                != ownership["first_funding_utc"]
        {
            return Err(invalid());
        }
    }
    let mut anchors = [("first", &watch.first), ("second", &watch.second)];
    anchors.sort_by(|(left, _), (right, _)| {
        ownership[left]["chain_profile"]
            .as_str()
            .cmp(&ownership[right]["chain_profile"].as_str())
    });
    let mut observation_start = Vec::new();
    let mut capabilities = Vec::new();
    for (leg, anchor) in anchors {
        let hash = bytes(&anchor.block_hash)?;
        if integer(&anchor.height)? <= network::selected().checkpoint_height()
            || hash.len() != 32
            || hash.iter().all(|&byte| byte == 0)
        {
            return Err(invalid());
        }
        let profile = &ownership[leg]["chain_profile"];
        observation_start.push(
            json!({"chain_profile":profile,"height":anchor.height,"block_hash":anchor.block_hash}),
        );
        capabilities.push(
            json!({"chain_profile":profile,"mempool":false,"history":"block-hint","rbf":"Unknown"}),
        );
    }
    let role = if ownership["role"] == "Initiator" {
        purity_swap::Role::Initiator
    } else {
        purity_swap::Role::Participant
    };
    Ok((
        json!({
            "protocol":"purity-swap", "protocol_version":"1", "message_type":"READY",
            "network_context":context.order["network_context"], "author_pubkey":ownership["local_author_pubkey"],
            "created_at":created.to_string(), "expires_at":expires.to_string(), "nonce":nonce, "extensions":[],
            "payload":{"trade_id":ownership["trade_id"],"agreement_id":ownership["agreement_id"],"sender_role":ownership["role"],
                "observation_start":observation_start,"capabilities":capabilities},
        }),
        role,
    ))
}

#[wasm_bindgen]
pub fn sign_signet_local_ready(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    watch_json: &str,
    options_json: &str,
    aux: Vec<u8>,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let aux = Zeroizing::new(aux);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    let context: Context = decode(context_json)?;
    let watch: SignetReadyWatch = decode(watch_json)?;
    let options: SignetReadyOptions = decode(options_json)?;
    let now = integer(&context.now_utc)?;
    let expires = now
        .checked_add(integer(&options.lifetime_seconds)?)
        .ok_or_else(invalid)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let (agreement, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    if now >= agreement.validated().first_funding_utc() {
        return Err(invalid());
    }
    let (body, role) =
        signet_ready_body(&context, &ownership, &watch, now, expires, &options.nonce)?;
    let key =
        crate::wallet::signet_swap_identity_key(&seed, &*context.signet_identity_nonce(&nonce)?)?;
    let signed = purity_wire::sign(
        body,
        &key,
        aux.as_slice().try_into().map_err(|_| invalid())?,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    agreement
        .validate_ready(&signed, role, now)
        .map_err(|_| invalid())?;
    String::from_utf8(purity_wire::canonical(signed.value()).map_err(|_| invalid())?)
        .map_err(|_| invalid())
}

#[wasm_bindgen]
pub fn verify_signet_local_ready(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    watch_json: &str,
    ready_json: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    let context: Context = decode(context_json)?;
    let watch: SignetReadyWatch = decode(watch_json)?;
    Ok(
        signet_local_ready(&seed, &nonce, &context, &watch, ready_json)?
            .2
            .id()
            .into(),
    )
}

fn signet_local_ready(
    seed: &[u8],
    nonce: &[u8; 32],
    context: &Context,
    watch: &SignetReadyWatch,
    ready_json: &str,
) -> Result<(SignedAgreement, Value, purity_wire::VerifiedEvent), JsValue> {
    let mut body: Value = decode(ready_json)?;
    let at = integer(body["created_at"].as_str().ok_or_else(invalid)?)?;
    let expiry = integer(body["expires_at"].as_str().ok_or_else(invalid)?)?;
    if *nonce == [0; 32] || at > integer(&context.now_utc)? {
        return Err(invalid());
    }
    let (agreement, ownership) = signet_swap_ownership(seed, nonce, context)?;
    let (expected, role) = signet_ready_body(
        context,
        &ownership,
        watch,
        at,
        expiry,
        body["nonce"].as_str().ok_or_else(invalid)?,
    )?;
    let signed = verify(
        ready_json.as_bytes(),
        VerifyTime {
            now: at,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    let fields = body.as_object_mut().ok_or_else(invalid)?;
    fields.remove("event_id");
    fields.remove("signature");
    if body != expected
        || purity_wire::canonical(signed.value()).map_err(|_| invalid())? != ready_json.as_bytes()
    {
        return Err(invalid());
    }
    agreement
        .validate_ready(&signed, role, at)
        .map_err(|_| invalid())?;
    Ok((agreement, ownership, signed))
}

pub(super) fn signet_session_mailbox(
    seed: &[u8],
    nonce: &[u8; 32],
    context: &Context,
    ownership: &Value,
) -> Result<Zeroizing<[u8; 32]>, JsValue> {
    let author = ownership["local_author_pubkey"]
        .as_str()
        .ok_or_else(invalid)?;
    let own = if ownership["party"] == "maker" {
        &context.order
    } else {
        &context.take
    };
    let (key, contact) =
        crate::wallet::signet_swap_mailbox(seed, &*context.signet_identity_nonce(nonce)?, author)?;
    for field in [
        "owner_pubkey",
        "encryption_pubkey",
        "mailbox_salt",
        "recipient_key_id",
        "recipient_mailbox",
    ] {
        if own["payload"]["contact"][field] != contact[field] {
            return Err(invalid());
        }
    }
    Ok(key)
}

#[wasm_bindgen]
pub fn seal_signet_local_ready(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    watch_json: &str,
    ready_json: &str,
    entropy: Vec<u8>,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let entropy = Zeroizing::new(entropy);
    if entropy.len() != 96 || entropy[..32].iter().all(|&byte| byte == 0) {
        return Err(invalid());
    }
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    let context: Context = decode(context_json)?;
    let watch: SignetReadyWatch = decode(watch_json)?;
    let (_, ownership, signed) = signet_local_ready(&seed, &nonce, &context, &watch, ready_json)?;
    signet_session_mailbox(&seed, &nonce, &context, &ownership)?;
    let peer = if ownership["party"] == "maker" {
        &context.take
    } else {
        &context.order
    };
    let signing_key =
        crate::wallet::signet_swap_identity_key(&seed, &*context.signet_identity_nonce(&nonce)?)?;
    let frame = purity_wire::seal_private(
        &signed,
        &peer["payload"]["contact"],
        purity_wire::SealKeys {
            signing_key: &signing_key,
            nonce: entropy[..32].try_into().map_err(|_| invalid())?,
            entropy: entropy[32..64].try_into().map_err(|_| invalid())?,
            aux: entropy[64..].try_into().map_err(|_| invalid())?,
        },
        VerifyTime {
            now: integer(&context.now_utc)?,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    String::from_utf8(purity_wire::canonical(frame.value()).map_err(|_| invalid())?)
        .map_err(|_| invalid())
}

#[wasm_bindgen]
pub fn open_signet_peer_ready(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    watch_json: &str,
    ready_json: &str,
    outer_json: &str,
) -> Result<String, JsValue> {
    Ok(signet_peer_ready(
        seed,
        session_nonce,
        context_json,
        watch_json,
        ready_json,
        outer_json,
        false,
    )?
    .ok_or_else(invalid)?
    .to_string())
}

#[wasm_bindgen]
pub fn inspect_signet_peer_ready(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    watch_json: &str,
    ready_json: &str,
    outer_json: &str,
) -> Result<String, JsValue> {
    Ok(signet_peer_ready(
        seed,
        session_nonce,
        context_json,
        watch_json,
        ready_json,
        outer_json,
        true,
    )?
    .unwrap_or(Value::Null)
    .to_string())
}

fn signet_peer_ready(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    watch_json: &str,
    ready_json: &str,
    outer_json: &str,
    skip_other_messages: bool,
) -> Result<Option<Value>, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    let context: Context = decode(context_json)?;
    let watch: SignetReadyWatch = decode(watch_json)?;
    let (agreement, ownership, local) =
        signet_local_ready(&seed, &nonce, &context, &watch, ready_json)?;
    let mailbox = signet_session_mailbox(&seed, &nonce, &context, &ownership)?;
    let key_hex = Zeroizing::new(hex::encode(mailbox.as_slice()));
    let (pinned, outer, peer) = crate::private_intake::opened_peer(
        context_json,
        ownership["local_author_pubkey"]
            .as_str()
            .ok_or_else(invalid)?,
        outer_json,
        &key_hex,
        &context.now_utc,
    )?;
    let payload = &peer.value()["payload"];
    let terms = agreement.validated();
    if skip_other_messages
        && (peer.kind() != "READY"
            || (payload["trade_id"] != terms.trade_id()
                && payload["agreement_id"] != terms.agreement_id()))
    {
        return Ok(None);
    }
    let later = purity_wire::uint(&peer.value()["created_at"])
        .map_err(|_| invalid())?
        .max(purity_wire::uint(&local.value()["created_at"]).map_err(|_| invalid())?);
    let (initiator, participant) = if ownership["role"] == "Initiator" {
        (&local, &peer)
    } else {
        (&peer, &local)
    };
    agreement
        .validate_ready_pair(initiator, participant, later)
        .map_err(|_| invalid())?;
    let mut result = pinned.metadata;
    result["format"] = "purity-browser-peer-ready-v1".into();
    result["outer_event_id"] = outer.id().into();
    result["inner_event_id"] = peer.id().into();
    result["inner_event_json"] =
        String::from_utf8(purity_wire::canonical(peer.value()).map_err(|_| invalid())?)
            .map_err(|_| invalid())?
            .into();
    result["funds_authorized"] = false.into();
    result["secret_exposure_authorized"] = false.into();
    Ok(Some(result))
}

#[wasm_bindgen]
pub fn inspect_signet_peer_funding_notice(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    outer_json: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let context: Context = decode(context_json)?;
    let (_, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let mailbox = signet_session_mailbox(&seed, &nonce, &context, &ownership)?;
    let key_hex = Zeroizing::new(hex::encode(mailbox.as_slice()));
    let local_author = ownership["local_author_pubkey"]
        .as_str()
        .ok_or_else(invalid)?;
    let scope = AgreementScope::new();
    let (_, outer, peer) = crate::private_intake::opened_peer_with_agreements(
        context_json,
        local_author,
        outer_json,
        &key_hex,
        &context.now_utc,
        Some(&scope),
    )?;
    let payload = &peer.value()["payload"];
    if peer.kind() != "FUNDING_NOTICE"
        || (payload["trade_id"] != ownership["trade_id"]
            && payload["agreement_id"] != ownership["agreement_id"])
    {
        return Ok(Value::Null.to_string());
    }
    let mut result = crate::private_intake::funding_notice_with_agreements(
        context_json,
        local_author,
        &peer,
        &context.now_utc,
        Some(&scope),
    )?;
    result["outer_event_id"] = outer.id().into();
    Ok(result.to_string())
}

fn signet_local_funding_notice_body(
    seed: &[u8],
    nonce: &[u8; 32],
    context_json: &str,
    request_json: &str,
    signed_tx_hex: &str,
    lifetime: u64,
    event_nonce: &str,
) -> Result<(Value, Value), JsValue> {
    let event_nonce_bytes = crate::wallet_signer::encoded(event_nonce)?;
    if *nonce == [0; 32] || *event_nonce_bytes == [0; 32] || !(1..=3600).contains(&lifetime) {
        return Err(invalid());
    }
    let context: Context = decode(context_json)?;
    let now = integer(&context.now_utc)?;
    let expires = now.checked_add(lifetime).ok_or_else(invalid)?;
    let (agreement, ownership) = signet_swap_ownership(seed, nonce, &context)?;
    signet_session_mailbox(seed, nonce, &context, &ownership)?;
    let request: Funding = decode(request_json)?;
    if ownership["local_leg"] != request.leg {
        return Err(invalid());
    }
    let leg = selected(&agreement, &request.leg)?;
    let chain = ownership[&request.leg]["chain"]
        .as_str()
        .ok_or_else(invalid)?;
    let key = crate::wallet::derive_signet_funding_key(seed, signet_chain(chain)?)
        .map_err(|_| invalid())?;
    let point: Value = decode(&verify_signet_signed_funding(
        chain,
        context_json,
        request_json,
        &public(&key)?.to_string(),
        signed_tx_hex,
    )?)?;
    Ok((
        json!({
            "protocol":"purity-swap","protocol_version":"1","message_type":"FUNDING_NOTICE",
            "network_context":context.order["network_context"],"author_pubkey":ownership["local_author_pubkey"],
            "created_at":now.to_string(),"expires_at":expires.to_string(),"nonce":event_nonce,"extensions":[],
            "payload":{"trade_id":ownership["trade_id"],"agreement_id":ownership["agreement_id"],"leg":request.leg,
                "txid":point["txid"],"vout":point["vout"],"amount":point["amount_sat"],
                "script_hash":bitcoin::hashes::sha256::Hash::hash(leg.htlc.script().as_bytes()).to_string(),
                "ready_events":[request.initiator_ready,request.participant_ready]}
        }),
        point,
    ))
}

#[wasm_bindgen]
pub fn verify_signet_local_funding_notice(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    request_json: &str,
    signed_tx_hex: &str,
    unsigned_event_json: &str,
    inner_event_json: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    let context: Context = decode(context_json)?;
    let unsigned: Value = decode(unsigned_event_json)?;
    let now = integer(&context.now_utc)?;
    let lifetime = integer(unsigned["expires_at"].as_str().ok_or_else(invalid)?)?
        .checked_sub(now)
        .ok_or_else(invalid)?;
    let (expected, point) = signet_local_funding_notice_body(
        &seed,
        &nonce,
        context_json,
        request_json,
        signed_tx_hex,
        lifetime,
        unsigned["nonce"].as_str().ok_or_else(invalid)?,
    )?;
    let canonical = |value: &Value| {
        String::from_utf8(purity_wire::canonical(value).map_err(|_| invalid())?)
            .map_err(|_| invalid())
    };
    if expected != unsigned || canonical(&expected)? != unsigned_event_json {
        return Err(invalid());
    }
    let event = verify(
        inner_event_json.as_bytes(),
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())?;
    let mut signed_body = event.value().clone();
    let map = signed_body.as_object_mut().ok_or_else(invalid)?;
    map.remove("event_id");
    map.remove("signature");
    if signed_body != expected || canonical(event.value())? != inner_event_json {
        return Err(invalid());
    }
    Ok(json!({"format":"purity-signet-local-funding-notice-verification-v1",
        "trade_id":expected["payload"]["trade_id"],"agreement_id":expected["payload"]["agreement_id"],
        "leg":expected["payload"]["leg"],"funding_txid":point["txid"],"funding_wtxid":point["wtxid"],
        "inner_event_id":event.id(),"inner_event_json":inner_event_json,
        "signature_time":"not_proved","prior_propagation_possible":true,
        "signing_authorized":false,"funds_authorized":false,"broadcast_authorized":false,
        "secret_exposure_authorized":false,"recovery_reactivated":false,
        "inventory_release_authorized":false,"receipt_authorized":false,
        "source_authenticated":false,"history_completeness_proved":false}).to_string())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetFundingNoticeEnvelope {
    funding_request: Value,
    signed_tx_hex: String,
    unsigned_event_json: String,
    inner_event_json: String,
    now_utc: String,
}

#[wasm_bindgen]
pub fn seal_signet_local_funding_notice(
    seed: Vec<u8>,
    session_nonce: &str,
    original_context_json: &str,
    request_json: &str,
    entropy: Vec<u8>,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let entropy = Zeroizing::new(entropy);
    if entropy.len() != 96 || entropy[..32].iter().all(|byte| *byte == 0) {
        return Err(invalid());
    }
    let request: SignetFundingNoticeEnvelope = decode(request_json)?;
    verify_signet_local_funding_notice(
        seed.to_vec(),
        session_nonce,
        original_context_json,
        &request.funding_request.to_string(),
        &request.signed_tx_hex,
        &request.unsigned_event_json,
        &request.inner_event_json,
    )?;
    let context: Context = decode(original_context_json)?;
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    let (_, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let now = integer(&request.now_utc)?;
    let cutoff = if ownership["local_leg"] == "first" {
        "first_funding_utc"
    } else {
        "second_funding_utc"
    };
    if now >= integer(ownership[cutoff].as_str().ok_or_else(invalid)?)? {
        return Err(invalid());
    }
    let time = VerifyTime {
        now,
        future_tolerance: 0,
    };
    let inner = verify(request.inner_event_json.as_bytes(), time).map_err(|_| invalid())?;
    for ready in inner.value()["payload"]["ready_events"]
        .as_array()
        .ok_or_else(invalid)?
    {
        verify(ready.to_string().as_bytes(), time).map_err(|_| invalid())?;
    }
    let peer = if ownership["party"] == "maker" {
        &context.take
    } else {
        &context.order
    };
    let key =
        crate::wallet::signet_swap_identity_key(&seed, &*context.signet_identity_nonce(&nonce)?)?;
    let outer = purity_wire::seal_private(
        &inner,
        &peer["payload"]["contact"],
        purity_wire::SealKeys {
            signing_key: &key,
            nonce: entropy[..32].try_into().map_err(|_| invalid())?,
            entropy: entropy[32..64].try_into().map_err(|_| invalid())?,
            aux: entropy[64..].try_into().map_err(|_| invalid())?,
        },
        time,
    )
    .map_err(|_| invalid())?;
    String::from_utf8(purity_wire::canonical(outer.value()).map_err(|_| invalid())?)
        .map_err(|_| invalid())
}

#[wasm_bindgen]
pub fn prepare_signet_funding_notice(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    request_json: &str,
    signed_tx_hex: &str,
    lifetime_seconds: &str,
    entropy: Vec<u8>,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let entropy = Zeroizing::new(entropy);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    let lifetime = integer(lifetime_seconds)?;
    if *nonce == [0; 32]
        || !(1..=3600).contains(&lifetime)
        || entropy.len() != 160
        || entropy[..32].iter().all(|byte| *byte == 0)
        || entropy[64..96].iter().all(|byte| *byte == 0)
    {
        return Err(invalid());
    }
    let (body, _) = signet_local_funding_notice_body(
        &seed,
        &nonce,
        context_json,
        request_json,
        signed_tx_hex,
        lifetime,
        &hex::encode(&entropy[..32]),
    )?;
    let context: Context = decode(context_json)?;
    let now = integer(&context.now_utc)?;
    let (_, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let time = VerifyTime {
        now,
        future_tolerance: 0,
    };
    let signing_key =
        crate::wallet::signet_swap_identity_key(&seed, &*context.signet_identity_nonce(&nonce)?)?;
    let inner = purity_wire::sign(
        body,
        &signing_key,
        entropy[32..64].try_into().map_err(|_| invalid())?,
        time,
    )
    .map_err(|_| invalid())?;
    let peer = if ownership["party"] == "maker" {
        &context.take
    } else {
        &context.order
    };
    let outer = purity_wire::seal_private(
        &inner,
        &peer["payload"]["contact"],
        purity_wire::SealKeys {
            signing_key: &signing_key,
            nonce: entropy[64..96].try_into().map_err(|_| invalid())?,
            entropy: entropy[96..128].try_into().map_err(|_| invalid())?,
            aux: entropy[128..].try_into().map_err(|_| invalid())?,
        },
        time,
    )
    .map_err(|_| invalid())?;
    let canonical = |event: &purity_wire::VerifiedEvent| {
        String::from_utf8(purity_wire::canonical(event.value()).map_err(|_| invalid())?)
            .map_err(|_| invalid())
    };
    Ok(
        json!({"inner_event_json":canonical(&inner)?,"outer_event_json":canonical(&outer)?})
            .to_string(),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetFirstFundingNotice {
    first_notice: Value,
    initiator_ready: Value,
    participant_ready: Value,
}

#[wasm_bindgen]
pub fn verify_signet_first_funding_notice(
    context_json: &str,
    request_json: &str,
) -> Result<String, JsValue> {
    let context: Context = decode(context_json)?;
    let request: SignetFirstFundingNotice = decode(request_json)?;
    let market = signet_market_for_context(&context.order["network_context"])?;
    if context.asset_limits != market["asset_limits"]
        || context.order["network_context"] != market["network_context"]
    {
        return Err(invalid());
    }
    let agreement = context.agreement()?;
    let terms = agreement.validated();
    let first = terms.first();
    let payload = &request.first_notice["payload"];
    if integer(&context.now_utc)? >= terms.second_funding_utc()
        || payload["ready_events"] != json!([request.initiator_ready, request.participant_ready])
    {
        return Err(invalid());
    }
    let point = outpoint(payload["txid"].as_str().ok_or_else(invalid)?, "0")?;
    if point.txid == Txid::all_zeros() {
        return Err(invalid());
    }
    let event_id =
        crate::risk::notice_binding(&context, &agreement, &request.first_notice, "first", point)?;
    let chain = ["bitcoin", "purity"]
        .into_iter()
        .find(|chain| market["profiles"][chain]["id"] == first.chain_profile)
        .ok_or_else(invalid)?;
    let risk = terms.terms()["risk"]["chains"]
        .as_array()
        .and_then(|chains| {
            chains
                .iter()
                .find(|entry| entry["chain_profile"] == first.chain_profile)
        })
        .ok_or_else(invalid)?;
    Ok(json!({
        "format":"purity-signet-first-funding-notice-v1","chain":chain,"chain_profile":first.chain_profile,
        "trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),"notice_event_id":event_id,
        "txid":point.txid.to_string(),"vout":"0","amount_sat":first.amount.to_string(),
        "script_pubkey":hex::encode(first.htlc.script_pubkey().as_bytes()),
        "min_confirmations":risk["min_confirmations"],"min_chainwork_delta":risk["min_chainwork_delta"],
        "second_funding_utc":terms.second_funding_utc().to_string(),"funds_authorized":false,
    }).to_string())
}

#[wasm_bindgen]
pub fn signet_auto_isolation_budget(
    chain: &str,
    context: &str,
    request: &str,
    risk_json: Option<String>,
) -> Result<String, JsValue> {
    let chain = signet_chain(chain)?;
    let context: Context = decode(context)?;
    let request: Funding = decode(request)?;
    let market = signet_market_for_context(&context.order["network_context"])?;
    if !request.inputs.is_empty()
        || !request.change_script.is_empty()
        || context.asset_limits != market["asset_limits"]
        || context.order["network_context"] != market["network_context"]
    {
        return Err(invalid());
    }
    let agreement = context.agreement()?;
    let FundingBudget {
        leg,
        max_money,
        dust,
        cap,
        reserve,
        fee,
    } = request.budget(&context, &agreement)?;
    if market["profiles"][chain.as_str()]["id"].as_str() != Some(leg.chain_profile.as_str()) {
        return Err(invalid());
    }
    if let Some(risk) = risk_json {
        check_signet_funding_limits(chain, &context, &request, &agreement, &decode(&risk)?)?;
    }
    let minimum = leg
        .amount
        .checked_add(fee)
        .and_then(|n| n.checked_add(reserve))
        .and_then(|n| n.checked_add(dust))
        .filter(|n| *n <= max_money)
        .ok_or_else(invalid)?;
    Ok(json!({"minimum":minimum.to_string(),"fee_cap":cap.to_string()}).to_string())
}

#[wasm_bindgen]
pub fn build_signet_funding_template(
    chain: &str,
    context_json: &str,
    request_json: &str,
    wallet_pubkey: &str,
) -> Result<String, JsValue> {
    let chain = signet_chain(chain)?;
    let context: Context = decode(context_json)?;
    let request: Funding = decode(request_json)?;
    let owner = PublicKey::from_str(wallet_pubkey).map_err(|_| invalid())?;
    if owner.to_string() != wallet_pubkey {
        return Err(invalid());
    }
    let (agreement, plan) = signet_funding_plan(chain, &context, &request, owner)?;
    let mut output = funding_result(&agreement, &request, &plan)?;
    bind_signet_funding_result(&mut output, chain, &plan);
    Ok(output.to_string())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetFundingRisk {
    bitcoin_mtp: String,
    purity_mtp: String,
    max_own_amount: String,
    max_fee_sat: String,
    min_refund_headroom_seconds: String,
}

#[wasm_bindgen]
pub fn check_signet_funding_risk(
    chain: &str,
    context_json: &str,
    request_json: &str,
    wallet_pubkey: &str,
    evidence_json: &str,
) -> Result<String, JsValue> {
    let chain = signet_chain(chain)?;
    let context: Context = decode(context_json)?;
    let request: Funding = decode(request_json)?;
    let risk: SignetFundingRisk = decode(evidence_json)?;
    let owner = PublicKey::from_str(wallet_pubkey).map_err(|_| invalid())?;
    if owner.to_string() != wallet_pubkey {
        return Err(invalid());
    }
    let (agreement, plan) = signet_funding_plan(chain, &context, &request, owner)?;
    let terms = agreement.validated();
    let peer = if request.leg == "first" {
        terms.second()
    } else {
        terms.first()
    };
    check_signet_funding_limits(chain, &context, &request, &agreement, &risk)?;
    Ok(json!({
        "trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),"leg":request.leg,
        "txid":plan.tx.compute_txid().to_string(),"peer_watch_script":hex::encode(peer.htlc.script_pubkey().as_bytes()),
    }).to_string())
}

fn check_signet_funding_limits(
    chain: ChainKind,
    context: &Context,
    request: &Funding,
    agreement: &SignedAgreement,
    risk: &SignetFundingRisk,
) -> Result<(), JsValue> {
    let terms = agreement.validated();
    let own = selected(agreement, &request.leg)?;
    let now = integer(&context.now_utc)?;
    let bitcoin_mtp = integer(&risk.bitcoin_mtp)?;
    let purity_mtp = integer(&risk.purity_mtp)?;
    if own.amount > integer(&risk.max_own_amount)?
        || integer(&request.local_fee_cap)? > integer(&risk.max_fee_sat)?
    {
        return Err(invalid());
    }
    let first_is_bitcoin = (chain == ChainKind::Bitcoin) == (request.leg == "first");
    let (first_mtp, second_mtp) = if first_is_bitcoin {
        (bitcoin_mtp, purity_mtp)
    } else {
        (purity_mtp, bitcoin_mtp)
    };
    terms
        .check_funding_utc_headroom(now, integer(&risk.min_refund_headroom_seconds)?)
        .map_err(|_| JsValue::from_str("insufficient Signet funding UTC headroom"))?;
    terms
        .check_funding_mtp_headroom(first_mtp, second_mtp)
        .map_err(|_| JsValue::from_str("insufficient Signet funding MTP headroom"))?;
    if bitcoin_mtp == 0 || purity_mtp == 0 || bitcoin_mtp > now || purity_mtp > now {
        return Err(invalid());
    }
    // The browser proves scan availability separately. Outpoint hints provide neither
    // a general mempool observation path nor positive replacement-policy evidence.
    let capabilities = ObservedChainCapabilities {
        confirmed_scan: true,
        mempool_query: false,
        full_rbf: false,
    };
    terms
        .check_funding_backend_capabilities(capabilities, capabilities)
        .map_err(|_| invalid())?;
    Ok(())
}

fn signet_chain(chain: &str) -> Result<ChainKind, JsValue> {
    match chain {
        "bitcoin" => Ok(ChainKind::Bitcoin),
        "purity" => Ok(ChainKind::Purity),
        _ => Err(invalid()),
    }
}

fn signet_funding_plan(
    chain: ChainKind,
    context: &Context,
    request: &Funding,
    owner: PublicKey,
) -> Result<(SignedAgreement, FundingPlan), JsValue> {
    let market = signet_market_for_context(&context.order["network_context"])?;
    if context.asset_limits != market["asset_limits"]
        || context.order["network_context"] != market["network_context"]
    {
        return Err(invalid());
    }
    let agreement = context.agreement()?;
    if market["profiles"][chain.as_str()]["id"].as_str()
        != Some(selected(&agreement, &request.leg)?.chain_profile.as_str())
    {
        return Err(invalid());
    }
    let wallet_script = ScriptBuf::new_p2wpkh(&owner.wpubkey_hash().map_err(|_| invalid())?);
    let plan = request.plan(context, &agreement)?;
    if plan.change != wallet_script
        || plan
            .prevouts
            .iter()
            .any(|prevout| prevout.script_pubkey != wallet_script)
        || plan
            .tx
            .input
            .iter()
            .any(|input| input.previous_output.is_null())
    {
        return Err(invalid());
    }
    Ok((agreement, plan))
}

fn bind_signet_funding_result(output: &mut Value, chain: ChainKind, plan: &FundingPlan) {
    output["network"] = json!(network::name());
    output["chain"] = json!(chain.as_str());
    output["htlc_amount"] = json!(plan.tx.output[0].value.to_sat().to_string());
    output["change_vout"] = json!("1");
    output["funds_authorized"] = json!(false);
    output["signing_authorized"] = json!(false);
    output["broadcast_authorized"] = json!(false);
}

#[wasm_bindgen]
pub fn sign_signet_funding_template(
    seed: Vec<u8>,
    chain: &str,
    context_json: &str,
    request_json: &str,
    unsigned_tx_hex: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let chain = signet_chain(chain)?;
    let context: Context = decode(context_json)?;
    let request: Funding = decode(request_json)?;
    let key = crate::wallet::derive_signet_funding_key(&seed, chain).map_err(|_| invalid())?;
    let owner = public(&key)?;
    let (agreement, plan) = signet_funding_plan(chain, &context, &request, owner)?;
    let tx = transaction(unsigned_tx_hex)?;
    if tx != plan.tx || hex::encode(consensus::serialize(&tx)) != unsigned_tx_hex {
        return Err(invalid());
    }
    let keys = Zeroizing::new(vec![*key; plan.prevouts.len()]);
    let signatures = sign_funding_records(&agreement, &request, &plan, &tx, &keys, &key)?;
    let mut output = finalize_funding_plan(
        &agreement,
        &request,
        &plan,
        unsigned_tx_hex,
        &signatures,
        &owner.to_string(),
    )?;
    bind_signet_funding_result(&mut output, chain, &plan);
    Ok(output.to_string())
}

#[wasm_bindgen]
pub fn verify_signet_signed_funding(
    chain: &str,
    context_json: &str,
    request_json: &str,
    wallet_pubkey: &str,
    signed_tx_hex: &str,
) -> Result<String, JsValue> {
    let chain = signet_chain(chain)?;
    let context: Context = decode(context_json)?;
    let request: Funding = decode(request_json)?;
    let owner = PublicKey::from_str(wallet_pubkey).map_err(|_| invalid())?;
    if owner.to_string() != wallet_pubkey {
        return Err(invalid());
    }
    let (agreement, plan) = signet_funding_plan(chain, &context, &request, owner)?;
    let tx = transaction(signed_tx_hex)?;
    if tx.input.len() != plan.tx.input.len() || tx.compute_txid() != plan.tx.compute_txid() {
        return Err(invalid());
    }
    let records = tx
        .input
        .iter()
        .map(|input| {
            let mut witness = input.witness.iter();
            let signature = witness.next().ok_or_else(invalid)?;
            let pubkey = witness.next().ok_or_else(invalid)?;
            if witness.next().is_some() || pubkey != owner.to_bytes() {
                return Err(invalid());
            }
            Ok(FundingSignature {
                signature_hex: hex::encode(signature),
                pubkey: wallet_pubkey.into(),
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let verified = finalize_funding_plan(
        &agreement,
        &request,
        &plan,
        &hex::encode(consensus::serialize(&plan.tx)),
        &records,
        wallet_pubkey,
    )?;
    if verified["signed_tx_hex"] != signed_tx_hex {
        return Err(invalid());
    }
    let output = &plan.tx.output[0];
    Ok(json!({
        "txid":verified["txid"], "wtxid":verified["wtxid"], "vsize":verified["vsize"], "vout":"0",
        "amount_sat":output.value.to_sat().to_string(), "script_pubkey":hex::encode(output.script_pubkey.as_bytes()),
    })
    .to_string())
}

#[wasm_bindgen]
pub fn signet_funding_mempool_wtxid(raw: &str, expected_txid: &str) -> Result<String, JsValue> {
    let tx = transaction(raw)?;
    if tx.compute_txid().to_string() != expected_txid
        || hex::encode(consensus::serialize(&tx)) != raw
    {
        return Err(invalid());
    }
    Ok(tx.compute_wtxid().to_string())
}

#[wasm_bindgen]
pub fn sign_swap_funding(
    context_json: &str,
    request_json: &str,
    unsigned_tx_hex: &str,
    input_keys_json: &str,
    change_key_hex: &str,
) -> Result<String, JsValue> {
    let context: Context = decode(context_json)?;
    let request: Funding = decode(request_json)?;
    let agreement = context.agreement()?;
    let plan = request.plan(&context, &agreement)?;
    let tx = transaction(unsigned_tx_hex)?;
    if tx != plan.tx {
        return Err(invalid());
    }
    let raw_keys: Zeroizing<Vec<String>> = Zeroizing::new(decode(input_keys_json)?);
    if raw_keys.len() != plan.prevouts.len() {
        return Err(invalid());
    }
    let mut keys = Zeroizing::new(Vec::new());
    for raw in raw_keys.iter() {
        keys.push(*key(raw)?);
    }
    let change_key = key(change_key_hex)?;
    let signatures = sign_funding_records(&agreement, &request, &plan, &tx, &keys, &change_key)?;
    let mut output = result(&agreement, &request.leg, &tx)?;
    output["signatures"] = json!(signatures);
    Ok(output.to_string())
}

fn sign_funding_records(
    agreement: &SignedAgreement,
    request: &Funding,
    plan: &FundingPlan,
    tx: &Transaction,
    keys: &[[u8; 32]],
    change_key: &[u8; 32],
) -> Result<Vec<FundingSignature>, JsValue> {
    let leg = selected(agreement, &request.leg)?;
    let signatures = purity_swap::sign_funding(
        &FundingIntent {
            contract: &leg.htlc,
            amount: leg.amount,
            prevouts: &plan.prevouts,
            owned_change: plan.change.clone(),
            cpfp_reserve: plan.reserve,
            fee_cap: plan.cap,
        },
        &FundingSignRequest {
            unsigned_tx: tx.clone(),
        },
        keys,
        change_key,
    )
    .map_err(|_| invalid())?;
    signatures
        .into_iter()
        .zip(keys.iter())
        .map(|(signature, key)| {
            Ok(FundingSignature {
                signature_hex: hex::encode(signature.to_vec()),
                pubkey: public(key)?.to_string(),
            })
        })
        .collect()
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct FundingSignature {
    signature_hex: String,
    pubkey: String,
}

#[wasm_bindgen]
pub fn finalize_swap_funding(
    context_json: &str,
    request_json: &str,
    unsigned_tx_hex: &str,
    signatures_json: &str,
    change_pubkey_hex: &str,
) -> Result<String, JsValue> {
    let context: Context = decode(context_json)?;
    let request: Funding = decode(request_json)?;
    let records: Vec<FundingSignature> = decode(signatures_json)?;
    let agreement = context.agreement()?;
    let plan = request.plan(&context, &agreement)?;
    Ok(finalize_funding_plan(
        &agreement,
        &request,
        &plan,
        unsigned_tx_hex,
        &records,
        change_pubkey_hex,
    )?
    .to_string())
}

pub(super) fn finalize_funding_plan(
    agreement: &SignedAgreement,
    request: &Funding,
    plan: &FundingPlan,
    unsigned_tx_hex: &str,
    records: &[FundingSignature],
    change_pubkey_hex: &str,
) -> Result<Value, JsValue> {
    let mut tx = transaction(unsigned_tx_hex)?;
    if tx != plan.tx || records.len() != plan.prevouts.len() {
        return Err(invalid());
    }
    let public_key = |raw: &str| -> Result<PublicKey, JsValue> {
        let raw = bytes(raw)?;
        if raw.len() != 33 {
            return Err(invalid());
        }
        PublicKey::from_slice(&raw).map_err(|_| invalid())
    };
    let pubkeys = records
        .iter()
        .map(|record| public_key(&record.pubkey))
        .collect::<Result<Vec<_>, _>>()?;
    let supplied = records
        .iter()
        .map(|record| {
            bitcoin::ecdsa::Signature::from_slice(&bytes(&record.signature_hex)?)
                .map_err(|_| invalid())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let leg = selected(agreement, &request.leg)?;
    let verified = purity_swap::sign_funding_with(
        &FundingIntent {
            contract: &leg.htlc,
            amount: leg.amount,
            prevouts: &plan.prevouts,
            owned_change: plan.change.clone(),
            cpfp_reserve: plan.reserve,
            fee_cap: plan.cap,
        },
        &FundingSignRequest {
            unsigned_tx: tx.clone(),
        },
        &pubkeys,
        public_key(change_pubkey_hex)?,
        |_, _, index| Ok(supplied[index]),
    )
    .map_err(|_| invalid())?;
    let mut output = result(agreement, &request.leg, &tx)?;
    for ((input, signature), public_key) in tx.input.iter_mut().zip(verified).zip(pubkeys) {
        input.witness = Witness::from_slice(&[signature.to_vec(), public_key.to_bytes()]);
    }
    output["signed_tx_hex"] = json!(hex::encode(consensus::serialize(&tx)));
    output["wtxid"] = json!(tx.compute_wtxid().to_string());
    output["vsize"] = json!(tx.vsize().to_string());
    output["htlc_vout"] = json!("0");
    output["change_amount"] = json!(tx.output[1].value.to_sat().to_string());
    output["fee_sat"] = json!(request.fee_sat);
    output["funds_authorized"] = json!(false);
    output["broadcast_authorized"] = json!(false);
    Ok(output)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Spend {
    leg: String,
    branch: String,
    funding_txid: String,
    funding_vout: String,
    fee_sat: String,
    local_fee_cap: String,
    local_min_net_amount: String,
}
impl Spend {
    fn intent<'a>(&self, agreement: &'a SignedAgreement) -> Result<SpendIntent<'a>, JsValue> {
        let leg = selected(agreement, &self.leg)?;
        let refund = match self.branch.as_str() {
            "refund" => true,
            "redeem" => false,
            _ => return Err(invalid()),
        };
        let cap = integer(&self.local_fee_cap)?.min(leg.fee_cap);
        if cap == 0 {
            return Err(invalid());
        }
        Ok(SpendIntent {
            contract: &leg.htlc,
            prevout: outpoint(&self.funding_txid, &self.funding_vout)?,
            amount: leg.amount,
            destination: if refund {
                leg.refund_script.clone()
            } else {
                leg.payout_script.clone()
            },
            fee_cap: cap,
            min_net_amount: integer(&self.local_min_net_amount)?.max(leg.min_net_amount),
            refund,
        })
    }
    fn transaction(&self, intent: &SpendIntent<'_>) -> Result<Transaction, JsValue> {
        let fee = integer(&self.fee_sat)?;
        if fee == 0
            || fee > intent.fee_cap
            || intent
                .amount
                .checked_sub(fee)
                .is_none_or(|n| n < intent.min_net_amount)
        {
            return Err(invalid());
        }
        intent
            .contract
            .spend(
                intent.prevout,
                intent.amount,
                intent.destination.clone(),
                fee,
                intent.refund,
            )
            .map_err(|_| invalid())
    }
}

#[wasm_bindgen]
pub fn build_swap_spend(context_json: &str, request_json: &str) -> Result<String, JsValue> {
    let context: Context = decode(context_json)?;
    let request: Spend = decode(request_json)?;
    let agreement = context.agreement()?;
    let intent = request.intent(&agreement)?;
    let tx = request.transaction(&intent)?;
    Ok(spend_result(&agreement, &request, &intent, &tx)?.to_string())
}

fn spend_result(
    agreement: &SignedAgreement,
    request: &Spend,
    intent: &SpendIntent,
    tx: &Transaction,
) -> Result<Value, JsValue> {
    let mut output = result(agreement, &request.leg, tx)?;
    output["branch"] = json!(request.branch);
    output["secret_hash"] = agreement.validated().terms()["secret_hash"].clone();
    output["signing_pubkey"] = agreement.validated().terms()[&request.leg][if intent.refund {
        "refund_pubkey"
    } else {
        "redeem_pubkey"
    }]
    .clone();
    output["sighash"] = json!(hex::encode(
        intent
            .contract
            .sighash(tx, intent.amount)
            .map_err(|_| invalid())?
    ));
    Ok(output)
}

#[wasm_bindgen]
pub fn sign_swap_spend(
    context_json: &str,
    request_json: &str,
    unsigned_tx_hex: &str,
    spend_key_hex: &str,
) -> Result<String, JsValue> {
    let context: Context = decode(context_json)?;
    let request: Spend = decode(request_json)?;
    let agreement = context.agreement()?;
    let intent = request.intent(&agreement)?;
    let expected = request.transaction(&intent)?;
    let tx = transaction(unsigned_tx_hex)?;
    if tx != expected {
        return Err(invalid());
    }
    let signing_key = key(spend_key_hex)?;
    let signature = purity_swap::sign_htlc_spend(
        &intent,
        &purity_swap::SignRequest {
            unsigned_tx: tx.clone(),
        },
        &signing_key,
    )
    .map_err(|_| invalid())?;
    let mut output = result(&agreement, &request.leg, &tx)?;
    output["signature_hex"] = json!(hex::encode(signature.to_vec()));
    output["signing_pubkey"] = json!(public(&signing_key)?.to_string());
    Ok(output.to_string())
}

#[wasm_bindgen]
pub fn verify_swap_spend_signature(
    context_json: &str,
    request_json: &str,
    unsigned_tx_hex: &str,
    signature_hex: &str,
) -> Result<String, JsValue> {
    let context: Context = decode(context_json)?;
    let request: Spend = decode(request_json)?;
    let agreement = context.agreement()?;
    let intent = request.intent(&agreement)?;
    let tx = transaction(unsigned_tx_hex)?;
    let expected = request.transaction(&intent)?;
    if tx != expected {
        return Err(invalid());
    }
    let encoded = bytes(signature_hex)?;
    let supplied = bitcoin::ecdsa::Signature::from_slice(&encoded).map_err(|_| invalid())?;
    if supplied.to_vec() != encoded {
        return Err(invalid());
    }
    let signature = purity_swap::sign_htlc_spend_with(
        &intent,
        &purity_swap::SignRequest { unsigned_tx: tx },
        |_, _| Ok(supplied),
    )
    .map_err(|_| invalid())?;
    let mut output = spend_result(&agreement, &request, &intent, &expected)?;
    output["signature_hex"] = json!(hex::encode(signature.to_vec()));
    output["fee_sat"] = json!(request.fee_sat);
    output["funds_authorized"] = json!(false);
    output["broadcast_authorized"] = json!(false);
    output["secret_exposure_authorized"] = json!(false);
    Ok(output.to_string())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetSpendFees {
    fee_sat: String,
    local_fee_cap: String,
    local_min_net_amount: String,
}

impl SignetSpendFees {
    fn spend(self, leg: String, funding_txid: String, branch: &str) -> Spend {
        Spend {
            leg,
            branch: branch.into(),
            funding_txid,
            funding_vout: "0".into(),
            fee_sat: self.fee_sat,
            local_fee_cap: self.local_fee_cap,
            local_min_net_amount: self.local_min_net_amount,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetRedeemRequest {
    funding_notice: Value,
    funding_tx_hex: String,
    funding_wtxid: String,
    fees: SignetSpendFees,
}

#[wasm_bindgen]
pub fn sign_signet_redeem(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    request_json: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let context: Context = decode(context_json)?;
    let (agreement, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let name = if ownership["local_leg"] == "first" {
        "second"
    } else {
        "first"
    };
    let chain = ownership[name]["chain"].as_str().ok_or_else(invalid)?;
    let leg = selected(&agreement, name)?;
    let request: SignetRedeemRequest = decode(request_json)?;
    let prevout = signet_redeem_prevout(leg, &request.funding_tx_hex, &request.funding_wtxid)?;
    let notice_id =
        crate::risk::notice_binding(&context, &agreement, &request.funding_notice, name, prevout)?;
    let spend = request
        .fees
        .spend(name.into(), prevout.txid.to_string(), "redeem");
    let intent = spend.intent(&agreement)?;
    let tx = spend.transaction(&intent)?;
    let mut result = spend_result(&agreement, &spend, &intent, &tx)?;
    let signing_key =
        crate::wallet::derive_signet_spend_key(&seed, &nonce, signet_chain(chain)?, false)?;
    let signature = purity_swap::sign_htlc_spend(
        &intent,
        &purity_swap::SignRequest {
            unsigned_tx: tx.clone(),
        },
        &signing_key,
    )
    .map_err(|_| invalid())?;
    result["format"] = json!("purity-signet-redeem-signature-v1");
    result["network"] = json!(network::name());
    result["chain"] = json!(chain);
    result["funding_notice_id"] = json!(notice_id);
    result["funding_txid"] = json!(spend.funding_txid);
    result["funding_wtxid"] = json!(request.funding_wtxid);
    result["funding_vout"] = json!(spend.funding_vout);
    result["signature_hex"] = json!(hex::encode(signature.to_vec()));
    result["payout_script"] = json!(hex::encode(tx.output[0].script_pubkey.as_bytes()));
    result["fee_sat"] = json!(spend.fee_sat);
    result["net_amount_sat"] = json!(tx.output[0].value.to_sat().to_string());
    result["funds_authorized"] = json!(false);
    result["broadcast_authorized"] = json!(false);
    result["secret_exposure_authorized"] = json!(false);
    Ok(result.to_string())
}

fn signet_redeem_prevout(leg: &ValidatedLeg, raw: &str, wtxid: &str) -> Result<OutPoint, JsValue> {
    if raw.len() > 800_000 {
        return Err(invalid());
    }
    let funding = transaction(raw)?;
    let output = funding.output.first().ok_or_else(invalid)?;
    if funding.input.is_empty()
        || funding.input.iter().any(|input| {
            input.previous_output.is_null()
                || !input.script_sig.is_empty()
                || input.witness.is_empty()
        })
        || funding.compute_wtxid().to_string() != wtxid
        || hex::encode(consensus::serialize(&funding)) != raw
        || output.value.to_sat() != leg.amount
        || output.script_pubkey != leg.htlc.script_pubkey()
    {
        return Err(invalid());
    }
    Ok(OutPoint::new(funding.compute_txid(), 0))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetParticipantRedeemRequest {
    first_funding_notice: Value,
    first_funding_wtxid: String,
    second_funding_notice: Value,
    second_funding_wtxid: String,
    observed_txid: String,
    observed_wtxid: String,
    fees: SignetSpendFees,
    unsigned_tx_hex: String,
    signature_hex: String,
}

/// The wallet supplies the observed transaction from its verified chain source.
/// This function verifies transaction bindings and assembles a candidate.
#[wasm_bindgen]
pub fn assemble_signet_participant_redeem(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    request_json: &str,
    first_funding_hex: &str,
    second_funding_hex: &str,
    observed_spend_hex: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let context: Context = decode(context_json)?;
    let (agreement, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let request: SignetParticipantRedeemRequest = decode(request_json)?;
    if ownership["role"] != "Participant"
        || ownership["local_leg"] != "second"
        || observed_spend_hex.len() > 8_000_000
        || request.unsigned_tx_hex.len() > 2000
        || request.signature_hex.len() > 146
    {
        return Err(invalid());
    }
    let terms = agreement.validated();
    let first = terms.first();
    let second = terms.second();
    let first_outpoint =
        signet_redeem_prevout(first, first_funding_hex, &request.first_funding_wtxid)?;
    let second_outpoint =
        signet_redeem_prevout(second, second_funding_hex, &request.second_funding_wtxid)?;
    let first_notice = crate::risk::notice_binding(
        &context,
        &agreement,
        &request.first_funding_notice,
        "first",
        first_outpoint,
    )?;
    let second_notice = crate::risk::notice_binding(
        &context,
        &agreement,
        &request.second_funding_notice,
        "second",
        second_outpoint,
    )?;
    let observed: Transaction =
        consensus::deserialize(&hex::decode(observed_spend_hex).map_err(|_| invalid())?)
            .map_err(|_| invalid())?;
    if observed.compute_txid().to_string() != request.observed_txid
        || observed.compute_wtxid().to_string() != request.observed_wtxid
        || hex::encode(consensus::serialize(&observed)) != observed_spend_hex
    {
        return Err(invalid());
    }
    let secret = Zeroizing::new(
        second
            .htlc
            .public_preimage(&observed, second_outpoint)
            .map_err(|_| invalid())?,
    );
    let spend = request
        .fees
        .spend("first".into(), first_outpoint.txid.to_string(), "redeem");
    let intent = spend.intent(&agreement)?;
    let mut tx = transaction(&request.unsigned_tx_hex)?;
    if tx != spend.transaction(&intent)?
        || hex::encode(consensus::serialize(&tx)) != request.unsigned_tx_hex
    {
        return Err(invalid());
    }
    let signature = bytes(&request.signature_hex)?;
    let supplied = bitcoin::ecdsa::Signature::from_slice(&signature).map_err(|_| invalid())?;
    if supplied.to_vec() != signature {
        return Err(invalid());
    }
    purity_swap::sign_htlc_spend_with(
        &intent,
        &purity_swap::SignRequest {
            unsigned_tx: tx.clone(),
        },
        |_, _| Ok(supplied),
    )
    .map_err(|_| invalid())?;
    tx.input[0].witness = Witness::from_slice(&[
        signature.as_slice(),
        secret.as_slice(),
        &[1],
        first.htlc.script().as_bytes(),
    ]);
    first
        .htlc
        .verify_signed_spend(
            &tx,
            first_outpoint,
            &TxOut {
                value: Amount::from_sat(first.amount),
                script_pubkey: first.htlc.script_pubkey(),
            },
            false,
        )
        .map_err(|_| invalid())?;
    Ok(json!({
        "format":"purity-signet-participant-redeem-v1","network":network::name(),"chain":ownership["first"]["chain"],
        "trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),
        "funding_notice_id":first_notice,"funding_txid":first_outpoint.txid.to_string(),"funding_wtxid":request.first_funding_wtxid,
        "observed_funding_notice_id":second_notice,"observed_funding_txid":second_outpoint.txid.to_string(),
        "observed_funding_wtxid":request.second_funding_wtxid,"observed_txid":request.observed_txid,"observed_wtxid":request.observed_wtxid,
        "txid":tx.compute_txid().to_string(),"wtxid":tx.compute_wtxid().to_string(),"vsize":tx.vsize().to_string(),
        "fee_sat":spend.fee_sat,"signed_tx_hex":hex::encode(consensus::serialize(&tx)),
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
    }).to_string())
}

#[wasm_bindgen]
pub fn assemble_signet_first_redeem(
    seed: Vec<u8>,
    session_nonce: &str,
    context_json: &str,
    request_json: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let context: Context = decode(context_json)?;
    let (agreement, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let request: SignetFirstRedeemRequest = decode(request_json)?;
    let marker = &request.boundary;
    let now = integer(&context.now_utc)?;
    let at = |value: &Value| integer(value.as_str().ok_or_else(invalid)?);
    let approved = at(&marker["approved_at_utc"])?;
    let marked = at(&marker["marked_at_utc"])?;
    let terms = agreement.validated();
    if ownership["role"] != "Initiator"
        || marker["format"] != "purity-signet-wallet-reveal-boundary-v1"
        || marker["trade_id"] != terms.trade_id()
        || marker["secret_exposure_possible"] != true
        || marker["funds_authorized"] != false
        || marker["broadcast_authorized"] != false
        || marker["secret_exposure_authorized"] != false
        || approved > marked
        || marked > now
        || request.unsigned_tx_hex.len() > 2000
        || request.signature_hex.len() > 146
    {
        return Err(invalid());
    }
    let mut tx = transaction(&request.unsigned_tx_hex)?;
    let [input] = tx.input.as_slice() else {
        return Err(invalid());
    };
    let prevout = input.previous_output;
    if prevout.vout != 0 || prevout.txid == Txid::all_zeros() {
        return Err(invalid());
    }
    let notice_id = crate::risk::notice_binding(
        &context,
        &agreement,
        &request.funding_notice,
        "second",
        prevout,
    )?;
    let txid = tx.compute_txid().to_string();
    let second = &marker["final_review"]["risk"]["second"];
    let witness_id = second["funding_wtxid"].as_str().ok_or_else(invalid)?;
    // The preimage enters this transaction, so the reveal gate is enforced here
    // rather than trusted from the reviews the caller persisted.
    if now >= terms.latest_reveal_utc()
        || now > at(&marker["final_review"]["risk"]["expires_at_utc"])?
        || bytes(witness_id)?.len() != 32
        || witness_id == "0".repeat(64)
        || at(&marker["approved_review"]["checked_at_utc"])? > approved
        || at(&marker["final_review"]["checked_at_utc"])? < approved
        || at(&marker["final_review"]["checked_at_utc"])? > marked
    {
        return Err(invalid());
    }
    let leg = terms.second();
    for name in ["approved_review", "final_review"] {
        let review = &marker[name];
        let funding = &review["risk"]["second"];
        if review["format"] != "purity-signet-wallet-reveal-review-v1"
            || review["trade_id"] != terms.trade_id()
            || review["agreement_id"] != terms.agreement_id()
            || review["redeem_txid"] != txid
            || review["fee_sat"] != request.fees.fee_sat
            || review["funds_authorized"] != false
            || review["broadcast_authorized"] != false
            || review["secret_exposure_authorized"] != false
            || review["risk"]["accept_event_id"] != agreement.accept_event_id()
            || funding["funding_txid"] != prevout.txid.to_string()
            || funding["funding_vout"] != "0"
            || funding["funding_wtxid"] != witness_id
            || funding["notice_event_id"] != notice_id
            || funding["chain_profile"] != leg.chain_profile
        {
            return Err(invalid());
        }
    }
    let fee = request.fees.fee_sat.clone();
    let spend = request
        .fees
        .spend("second".into(), prevout.txid.to_string(), "redeem");
    verify_swap_spend_signature(context_json, &json!({
        "leg":spend.leg,"branch":spend.branch,"funding_txid":spend.funding_txid,"funding_vout":spend.funding_vout,
        "fee_sat":spend.fee_sat,"local_fee_cap":spend.local_fee_cap,"local_min_net_amount":spend.local_min_net_amount,
    }).to_string(), &request.unsigned_tx_hex, &request.signature_hex)?;
    let secret = crate::wallet::derive_signet_preimage(&seed, &nonce)?;
    let signature = bytes(&request.signature_hex)?;
    let script = leg.htlc.script();
    tx.input[0].witness = Witness::from_slice(&[
        signature.as_slice(),
        secret.as_slice(),
        &[1],
        script.as_bytes(),
    ]);
    leg.htlc
        .verify_signed_spend(
            &tx,
            prevout,
            &TxOut {
                value: Amount::from_sat(leg.amount),
                script_pubkey: leg.htlc.script_pubkey(),
            },
            false,
        )
        .map_err(|_| invalid())?;
    Ok(json!({"format":"purity-signet-first-redeem-v1","network":network::name(),"trade_id":terms.trade_id(),
        "agreement_id":terms.agreement_id(),"chain":ownership["second"]["chain"],"funding_notice_id":notice_id,
        "funding_txid":prevout.txid.to_string(),"funding_wtxid":witness_id,"txid":txid,"wtxid":tx.compute_wtxid().to_string(),
        "vsize":tx.vsize().to_string(),"fee_sat":fee,"signed_tx_hex":hex::encode(consensus::serialize(&tx)),
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false}).to_string())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignetFirstRedeemRequest {
    boundary: Value,
    funding_notice: Value,
    fees: SignetSpendFees,
    unsigned_tx_hex: String,
    signature_hex: String,
}

#[wasm_bindgen]
pub fn verify_signet_refund_candidate(
    chain: &str,
    funding_context_json: &str,
    funding_request_json: &str,
    wallet_pubkey: &str,
    signed_funding_hex: &str,
    signed_refund_hex: &str,
    fee_sat: &str,
) -> Result<String, JsValue> {
    let funding: Value = decode(&verify_signet_signed_funding(
        chain,
        funding_context_json,
        funding_request_json,
        wallet_pubkey,
        signed_funding_hex,
    )?)?;
    let context: Context = decode(funding_context_json)?;
    let agreement = context.agreement()?;
    let funding_request: Funding = decode(funding_request_json)?;
    let request = SignetSpendFees {
        fee_sat: fee_sat.into(),
        local_fee_cap: fee_sat.into(),
        local_min_net_amount: "1".into(),
    }
    .spend(
        funding_request.leg,
        funding["txid"].as_str().ok_or_else(invalid)?.into(),
        "refund",
    );
    let intent = request.intent(&agreement)?;
    let expected = request.transaction(&intent)?;
    let refund = transaction(signed_refund_hex)?;
    let mut unsigned = refund.clone();
    let [input] = unsigned.input.as_mut_slice() else {
        return Err(invalid());
    };
    input.witness = Witness::new();
    if unsigned != expected || hex::encode(consensus::serialize(&refund)) != signed_refund_hex {
        return Err(invalid());
    }
    let original = transaction(signed_funding_hex)?;
    intent
        .contract
        .verify_signed_spend(&refund, intent.prevout, &original.output[0], true)
        .map_err(|_| invalid())?;
    let terms = agreement.validated();
    Ok(json!({
        "format":"purity-signet-verified-refund-v1","network":network::name(),"chain":chain,"leg":request.leg,
        "trade_id":terms.trade_id(),"agreement_id":terms.agreement_id(),
        "funding_txid":funding["txid"],"funding_wtxid":funding["wtxid"],"funding_vout":"0",
        "refund_locktime":refund.lock_time.to_consensus_u32().to_string(),
        "refund_script":hex::encode(refund.output[0].script_pubkey.as_bytes()),
        "fee_sat":fee_sat,"net_amount_sat":refund.output[0].value.to_sat().to_string(),
        "txid":refund.compute_txid().to_string(),"wtxid":refund.compute_wtxid().to_string(),"vsize":refund.vsize().to_string(),
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
    }).to_string())
}

#[wasm_bindgen]
pub fn sign_signet_refund(
    seed: Vec<u8>,
    session_nonce: &str,
    funding_context_json: &str,
    funding_request_json: &str,
    signed_funding_hex: &str,
    fees_json: &str,
) -> Result<String, JsValue> {
    let seed = Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(invalid());
    }
    let context: Context = decode(funding_context_json)?;
    let (agreement, ownership) = signet_swap_ownership(&seed, &nonce, &context)?;
    let funding_request: Funding = decode(funding_request_json)?;
    let name = ownership["local_leg"].as_str().ok_or_else(invalid)?;
    if funding_request.leg != name {
        return Err(invalid());
    }
    let chain = ownership[name]["chain"].as_str().ok_or_else(invalid)?;
    let identity = crate::wallet::signet_public_wallet(&seed).map_err(JsValue::from_str)?;
    let funding: Value = decode(&verify_signet_signed_funding(
        chain,
        funding_context_json,
        funding_request_json,
        identity[chain]["pubkey"].as_str().ok_or_else(invalid)?,
        signed_funding_hex,
    )?)?;
    let leg = selected(&agreement, name)?;
    let fees: SignetSpendFees = decode(fees_json)?;
    let request = fees.spend(
        name.into(),
        funding["txid"].as_str().ok_or_else(invalid)?.into(),
        "refund",
    );
    let intent = request.intent(&agreement)?;
    let mut refund = request.transaction(&intent)?;
    let mut result = spend_result(&agreement, &request, &intent, &refund)?;
    let signing_key =
        crate::wallet::derive_signet_spend_key(&seed, &nonce, signet_chain(chain)?, true)?;
    let signature = purity_swap::sign_htlc_spend(
        &intent,
        &purity_swap::SignRequest {
            unsigned_tx: refund.clone(),
        },
        &signing_key,
    )
    .map_err(|_| invalid())?;
    refund.input[0].witness = Witness::from_slice(&[
        signature.to_vec(),
        Vec::new(),
        leg.htlc.script().into_bytes(),
    ]);
    let original = transaction(signed_funding_hex)?;
    leg.htlc
        .verify_signed_spend(&refund, intent.prevout, &original.output[0], true)
        .map_err(|_| invalid())?;
    result["format"] = "purity-signet-refund-candidate-v1".into();
    result["network"] = network::name().into();
    result["chain"] = chain.into();
    result["funding_txid"] = funding["txid"].clone();
    result["funding_wtxid"] = funding["wtxid"].clone();
    result["funding_vout"] = "0".into();
    result["refund_locktime"] = refund.lock_time.to_consensus_u32().to_string().into();
    result["fee_sat"] = request.fee_sat.into();
    result["signed_tx_hex"] = hex::encode(consensus::serialize(&refund)).into();
    result["wtxid"] = refund.compute_wtxid().to_string().into();
    result["vsize"] = refund.vsize().to_string().into();
    result["funds_authorized"] = false.into();
    result["broadcast_authorized"] = false.into();
    result["secret_exposure_authorized"] = false.into();
    Ok(result.to_string())
}

#[cfg(test)]
mod funding_plan_tests {
    use super::*;

    #[test]
    fn agreement_scope_binds_every_signed_input_but_checks_current_time_separately() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/history-dependencies.json"
        ))
        .unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            let context: Context = decode(
                case["snapshot_without_demo_hpke_key"]["private_material"]["signed_context_json"]
                    .as_str()
                    .unwrap(),
            )
            .unwrap();
            let mut later = context.clone();
            later.now_utc = (integer(&context.now_utc).unwrap() + 1).to_string();
            assert!(context.same_signed_inputs(&later));
            for field in ["order", "take", "accept", "asset_limits"] {
                let mut changed = context.clone();
                match field {
                    "order" => changed.order["nonce"] = "00".repeat(32).into(),
                    "take" => changed.take["nonce"] = "00".repeat(32).into(),
                    "accept" => changed.accept["nonce"] = "00".repeat(32).into(),
                    _ => changed.asset_limits["base_max_money"] = "1".into(),
                }
                assert!(!context.same_signed_inputs(&changed), "{field}");
            }
        }
    }

    #[test]
    fn agreement_scope_reuses_only_signature_work_and_checks_each_time() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/history-dependencies.json"
        ))
        .unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            let mut context: Context = decode(
                case["snapshot_without_demo_hpke_key"]["private_material"]["signed_context_json"]
                    .as_str()
                    .unwrap(),
            )
            .unwrap();
            let original_time = context.checked_original_time().unwrap().unwrap();
            let scope = AgreementScope::new();
            AGREEMENT_CHECKS.set(0);
            AGREEMENT_TIME_CHECKS.set(0);
            for count in 1..=2 {
                context.now_utc = (integer(&context.now_utc).unwrap() + 1).to_string();
                let agreement = context.agreement_with(Some(&scope)).unwrap();
                assert_eq!(
                    agreement.validated().trade_id(),
                    case["snapshot_without_demo_hpke_key"]["trade_id"]
                        .as_str()
                        .unwrap()
                );
                assert_eq!(AGREEMENT_CHECKS.get(), 1);
                assert_eq!(AGREEMENT_TIME_CHECKS.get(), count);
            }
            context.now_utc = (original_time - 1).to_string();
            assert_eq!(context.checked_original_time().unwrap(), None);
            assert_eq!(AGREEMENT_CHECKS.get(), 1);
            assert_eq!(AGREEMENT_TIME_CHECKS.get(), 3);
            context.now_utc = "01".into();
            assert!(context.checked_original_time().is_err());
        }
    }

    #[test]
    fn agreement_scope_is_single_entry_and_independent_calls_revalidate() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/history-dependencies.json"
        ))
        .unwrap();
        let contexts = vectors["cases"]
            .as_array()
            .unwrap()
            .iter()
            .map(|case| {
                decode::<Context>(
                    case["snapshot_without_demo_hpke_key"]["private_material"]
                        ["signed_context_json"]
                        .as_str()
                        .unwrap(),
                )
                .unwrap()
            })
            .collect::<Vec<_>>();
        let first = &contexts[0];
        let other = contexts
            .iter()
            .find(|c| !first.same_signed_inputs(c))
            .unwrap();
        let scope = AgreementScope::new();
        AGREEMENT_CHECKS.set(0);
        AGREEMENT_TIME_CHECKS.set(0);
        let expected = first.agreement_with(Some(&scope)).unwrap();
        let second = other.agreement_with(Some(&scope)).unwrap();
        assert_ne!(
            expected.validated().trade_id(),
            second.validated().trade_id()
        );
        assert_eq!(AGREEMENT_CHECKS.get(), 2);
        other.agreement_with(Some(&scope)).unwrap();
        assert_eq!(AGREEMENT_CHECKS.get(), 3);
        let retained = first.agreement_with(Some(&scope)).unwrap();
        assert_eq!(expected.validated().terms(), retained.validated().terms());
        assert_eq!(AGREEMENT_CHECKS.get(), 3);
        first.agreement().unwrap();
        assert_eq!(AGREEMENT_CHECKS.get(), 4);
        first.agreement_with(Some(&AgreementScope::new())).unwrap();
        assert_eq!(AGREEMENT_CHECKS.get(), 5);
        let mut expired = first.clone();
        expired.now_utc = u64::MAX.to_string();
        expired.agreement_with(Some(&scope)).unwrap();
        assert_eq!(AGREEMENT_CHECKS.get(), 5);
        assert_eq!(AGREEMENT_TIME_CHECKS.get(), 7);
    }

    fn standalone_receipt_summary(
        kind: &str,
        snapshot: &Value,
        revision: &str,
        epoch: &str,
    ) -> String {
        use crate::history_input::HistoryInput;
        match kind {
            "peer_receipt" => crate::receipt_intake::validate_history(
                HistoryInput::Parsed(snapshot),
                revision,
                epoch,
            ),
            "local_receipt" => crate::local_receipt::validate_history(
                HistoryInput::Parsed(snapshot),
                revision,
                epoch,
            ),
            "public_receipt_signature" => crate::public_receipt_signature::validate_history(
                HistoryInput::Parsed(snapshot),
                revision,
                epoch,
            ),
            "peer_public_receipt" => crate::peer_public_receipt::validate_history(
                HistoryInput::Parsed(snapshot),
                revision,
                epoch,
            ),
            _ => crate::public_receipt_publication::validate_history(
                HistoryInput::Parsed(snapshot),
                revision,
                epoch,
            ),
        }
        .unwrap()
        .finish(invalid)
        .unwrap()
    }

    #[test]
    fn standalone_receipt_agreement_work_reports_counts_and_keeps_original_bytes() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/history-dependencies.json"
        ))
        .unwrap();
        let populated: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/standalone-receipt-histories.json"
        ))
        .unwrap();
        for (dataset, vectors) in [("original", vectors), ("populated-local", populated)] {
            for case in vectors["cases"].as_array().unwrap() {
                let mut snapshot = case["snapshot_without_demo_hpke_key"].clone();
                let number = case["local_demo_hpke_key_number"].as_u64().unwrap();
                snapshot["private_material"]["negotiation_keys"] =
                    json!({"encryption_key_hex":format!("{number:064x}")});
                let revision = case["revision"].as_str().unwrap();
                let epoch = case["epoch"].as_str().unwrap();
                for kind in [
                    "peer_receipt",
                    "local_receipt",
                    "public_receipt_signature",
                    "public_receipt_publication",
                    "peer_public_receipt",
                ] {
                    AGREEMENT_CHECKS.set(0);
                    let checked = standalone_receipt_summary(kind, &snapshot, revision, epoch);
                    let name = format!("validate_browser_{kind}_history");
                    assert_eq!(checked, case["summaries"][&name].as_str().unwrap());
                    println!(
                        "{dataset} {} {} complete_agreement_checks={}",
                        case["id"],
                        kind,
                        AGREEMENT_CHECKS.get()
                    );
                }
            }
        }
    }

    fn assert_standalone_agreement_once_per_call(kind: &str) {
        let corpora: [Value; 2] = [
            serde_json::from_str(include_str!(
                "../../../test-vectors/history-dependencies.json"
            ))
            .unwrap(),
            serde_json::from_str(include_str!(
                "../../../test-vectors/standalone-receipt-histories.json"
            ))
            .unwrap(),
        ];
        for vectors in corpora {
            for case in vectors["cases"].as_array().unwrap() {
                let mut snapshot = case["snapshot_without_demo_hpke_key"].clone();
                let number = case["local_demo_hpke_key_number"].as_u64().unwrap();
                snapshot["private_material"]["negotiation_keys"] =
                    json!({"encryption_key_hex":format!("{number:064x}")});
                let revision = case["revision"].as_str().unwrap();
                let epoch = case["epoch"].as_str().unwrap();
                let empty_local = kind == "local_receipt"
                    && snapshot["private_material"]
                        .get("local_receipt_proposals")
                        .is_none();
                let empty_public_peer = kind == "peer_public_receipt"
                    && snapshot["private_material"]
                        .get("peer_public_receipts")
                        .is_none();
                let expected = usize::from(!empty_local && !empty_public_peer);
                AGREEMENT_CHECKS.set(0);
                for invocation in 1..=2 {
                    let checked = standalone_receipt_summary(kind, &snapshot, revision, epoch);
                    let name = format!("validate_browser_{kind}_history");
                    assert_eq!(checked, case["summaries"][&name].as_str().unwrap());
                    assert_eq!(
                        AGREEMENT_CHECKS.get(),
                        expected * invocation,
                        "{kind} {} independent invocation {invocation}",
                        case["id"]
                    );
                }
            }
        }
    }

    #[test]
    fn standalone_peer_receipt_agreement_once_and_independent_calls_recheck() {
        assert_standalone_agreement_once_per_call("peer_receipt");
    }

    #[test]
    fn standalone_local_receipt_agreement_once_and_independent_calls_recheck() {
        assert_standalone_agreement_once_per_call("local_receipt");
    }

    #[test]
    fn standalone_public_signature_agreement_once_and_independent_calls_recheck() {
        assert_standalone_agreement_once_per_call("public_receipt_signature");
    }

    #[test]
    fn standalone_publication_agreement_once_and_independent_calls_recheck() {
        assert_standalone_agreement_once_per_call("public_receipt_publication");
    }

    #[test]
    fn standalone_public_peer_agreement_once_and_independent_calls_recheck() {
        assert_standalone_agreement_once_per_call("peer_public_receipt");
    }

    #[test]
    fn source_agreement_full_validation_runs_once_per_complete_call() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/history-dependencies.json"
        ))
        .unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            let mut snapshot = case["snapshot_without_demo_hpke_key"].clone();
            let number = case["local_demo_hpke_key_number"].as_u64().unwrap();
            snapshot["private_material"]["negotiation_keys"] =
                json!({"encryption_key_hex":format!("{number:064x}")});
            AGREEMENT_CHECKS.set(0);
            for count in 1..=2 {
                crate::cancellation_source::validate_histories(
                    &snapshot,
                    case["revision"].as_str().unwrap(),
                    case["epoch"].as_str().unwrap(),
                    true,
                )
                .unwrap();
                assert_eq!(AGREEMENT_CHECKS.get(), count, "{}", case["id"]);
            }
        }
    }

    #[test]
    fn source_agreement_validation_reports_its_context_dimensions() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/history-dependencies.json"
        ))
        .unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            let mut snapshot = case["snapshot_without_demo_hpke_key"].clone();
            let number = case["local_demo_hpke_key_number"].as_u64().unwrap();
            snapshot["private_material"]["negotiation_keys"] =
                json!({"encryption_key_hex":format!("{number:064x}")});
            AGREEMENT_CHECKS.set(0);
            AGREEMENT_CONTEXTS.with(|rows| *rows.borrow_mut() = Some(Vec::new()));
            crate::cancellation_source::validate_histories(
                &snapshot,
                case["revision"].as_str().unwrap(),
                case["epoch"].as_str().unwrap(),
                true,
            )
            .unwrap();
            let rows = AGREEMENT_CONTEXTS.with(|rows| rows.borrow_mut().take().unwrap());
            assert_eq!(AGREEMENT_CHECKS.get(), rows.len());
            assert!(!rows.is_empty());
            if case == &vectors["cases"][0] {
                let mut callers = std::collections::BTreeMap::new();
                for row in &rows {
                    *callers.entry(&row.2).or_insert(0) += 1;
                }
                println!("agreement callers={callers:?}");
            }
            let tuples: std::collections::BTreeSet<_> = rows.iter().map(|r| &r.0).collect();
            let times: std::collections::BTreeSet<_> = rows.iter().map(|r| &r.1).collect();
            println!(
                "{} agreement_calls={} signature_tuples={} current_time_variants={}",
                case["id"],
                rows.len(),
                tuples.len(),
                times.len()
            );
        }
    }

    #[test]
    fn verified_plans_preserve_all_baseline_finalized_bytes() {
        let vectors: Value =
            serde_json::from_str(include_str!("../../../test-vectors/frozen-funding.json"))
                .unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            let context: Context = decode(case["context_json"].as_str().unwrap()).unwrap();
            let request: Funding = decode(case["funding_json"].as_str().unwrap()).unwrap();
            let records: Vec<FundingSignature> =
                decode(case["signatures_json"].as_str().unwrap()).unwrap();
            let agreement = context.agreement().unwrap();
            let plan = request.plan(&context, &agreement).unwrap();
            let actual = finalize_funding_plan(
                &agreement,
                &request,
                &plan,
                case["unsigned_tx_hex"].as_str().unwrap(),
                &records,
                case["change_pubkey"].as_str().unwrap(),
            )
            .unwrap();
            assert_eq!(actual.to_string(), case["finalized_json"].as_str().unwrap());
        }
    }

    #[test]
    fn spend_signature_verification_checks_one_agreement_per_call() {
        let vectors: Value =
            serde_json::from_str(include_str!("../../../test-vectors/spend-signatures.json"))
                .unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            for _ in 0..2 {
                AGREEMENT_CHECKS.set(0);
                let actual = verify_swap_spend_signature(
                    case["context_json"].as_str().unwrap(),
                    case["request_json"].as_str().unwrap(),
                    case["unsigned_tx_hex"].as_str().unwrap(),
                    case["signature_hex"].as_str().unwrap(),
                )
                .unwrap();
                assert_eq!(actual, case["verified_json"].as_str().unwrap());
                assert_eq!(AGREEMENT_CHECKS.get(), 1, "{}", case["id"]);
            }
        }
    }
}

#[cfg(test)]
mod funding_notice_recovery_tests {
    use super::*;
    #[test]
    fn original_funding_notice_recovery_verifies_all_eight_role_and_market_cases() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-funding-notice-recovery-v1.json"
        ))
        .unwrap();
        let cases = vectors["cases"].as_array().unwrap();
        assert_eq!(cases.len(), 8);
        for case in cases {
            let raw = |name: &str| case[name].as_str().unwrap();
            let result = verify_signet_local_funding_notice(
                hex::decode(raw("seed_hex")).unwrap(),
                raw("session_nonce"),
                raw("context_json"),
                raw("request_json"),
                raw("signed_tx_hex"),
                raw("unsigned_event_json"),
                raw("inner_event_json"),
            )
            .unwrap();
            let result: Value = serde_json::from_str(&result).unwrap();
            assert_eq!(result["funding_txid"], case["funding_txid"]);
            assert_eq!(result["funding_wtxid"], case["funding_wtxid"]);
            assert_eq!(result["inner_event_json"], case["inner_event_json"]);
            assert_eq!(result["signature_time"], "not_proved");
            assert_eq!(result["prior_propagation_possible"], true);
            for name in [
                "signing_authorized",
                "funds_authorized",
                "broadcast_authorized",
                "secret_exposure_authorized",
                "inventory_release_authorized",
                "receipt_authorized",
                "recovery_reactivated",
                "source_authenticated",
                "history_completeness_proved",
            ] {
                assert_eq!(result[name], false);
            }
        }
    }
    #[test]
    fn independent_notice_envelopes_open_as_exact_originals_for_all_eight_cases() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-funding-notice-recovery-v1.json"
        ))
        .unwrap();
        let cases = vectors["cases"].as_array().unwrap();
        for case in cases {
            let peer = cases
                .iter()
                .find(|other| {
                    other["side"] == case["side"]
                        && other["initiator"] == case["initiator"]
                        && other["party"] != case["party"]
                })
                .unwrap();
            let raw = |name: &str| case[name].as_str().unwrap();
            let mut context: Value = serde_json::from_str(raw("context_json")).unwrap();
            let now = integer(context["now_utc"].as_str().unwrap()).unwrap() + 40;
            let request = json!({"funding_request":decode::<Value>(raw("request_json")).unwrap(),"signed_tx_hex":case["signed_tx_hex"],
                "unsigned_event_json":case["unsigned_event_json"],"inner_event_json":case["inner_event_json"],"now_utc":now.to_string()});
            let outer = seal_signet_local_funding_notice(
                hex::decode(raw("seed_hex")).unwrap(),
                raw("session_nonce"),
                raw("context_json"),
                &request.to_string(),
                vec![83; 96],
            )
            .unwrap();
            context = serde_json::from_str(peer["context_json"].as_str().unwrap()).unwrap();
            context["now_utc"] = json!(now.to_string());
            let opened: Value = decode(
                &inspect_signet_peer_funding_notice(
                    hex::decode(peer["seed_hex"].as_str().unwrap()).unwrap(),
                    peer["session_nonce"].as_str().unwrap(),
                    &context.to_string(),
                    &outer,
                )
                .unwrap(),
            )
            .unwrap();
            assert_eq!(opened["inner_event_json"], case["inner_event_json"]);
        }
    }
}
