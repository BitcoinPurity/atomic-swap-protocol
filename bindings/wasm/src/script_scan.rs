use crate::{
    chain::{bounded_output_total, bytes, ElectrumMerkle},
    swap::integer,
};
use bitcoin::{BlockHash, OutPoint, ScriptBuf, Transaction, TxOut, Txid, Wtxid};
use purity_chain_backends::{ChainKind, SignetHeaderPath};
use serde_json::json;
use wasm_bindgen::prelude::*;

#[derive(Clone)]
pub(super) struct Spend {
    pub(super) txid: Txid,
    pub(super) wtxid: Wtxid,
    pub(super) block: BlockHash,
    pub(super) height: u64,
}

#[derive(Clone)]
pub(super) struct Match {
    pub(super) outpoint: OutPoint,
    pub(super) wtxid: Wtxid,
    pub(super) output: TxOut,
    pub(super) block: BlockHash,
    pub(super) height: u64,
    pub(super) coinbase: bool,
    pub(super) spend: Option<Spend>,
}

pub(super) fn render_script_matches(
    matches: &[Match],
    tip_height: u64,
    include_wtxid: bool,
) -> Vec<serde_json::Value> {
    matches.iter().map(|output| {
        let spend = output.spend.as_ref().map(|spend| json!({"txid":spend.txid.to_string(),"block_hash":spend.block.to_string(),"height":spend.height.to_string(),"confirmations":(tip_height-spend.height+1).to_string()}));
        let mut rendered = json!({"txid":output.outpoint.txid.to_string(),"vout":output.outpoint.vout.to_string(),"amount_sat":output.output.value.to_sat().to_string(),"script_pubkey":hex::encode(output.output.script_pubkey.as_bytes()),"creation_height":output.height.to_string(),"creation_block_hash":output.block.to_string(),"is_coinbase":output.coinbase,"confirmations":(tip_height-output.height+1).to_string(),"chain_status":if spend.is_some(){"spent"}else{"no_confirmed_spend"},"spend":spend});
        if include_wtxid {
            rendered["wtxid"] = json!(output.wtxid.to_string());
            if let Some(spend) = &output.spend {
                rendered["spend"]["wtxid"] = json!(spend.wtxid.to_string());
            }
        }
        rendered
    }).collect()
}

#[wasm_bindgen]
pub struct BrowserSignetScriptScan {
    pub(super) chain: ChainKind,
    path: SignetHeaderPath,
    script: ScriptBuf,
    start: u64,
    loaded: bool,
    max_age: u64,
    observed_at: Option<u64>,
    matches: Vec<Match>,
}

#[wasm_bindgen]
pub struct BrowserSignetConfirmedSpend {
    chain: ChainKind,
    path: SignetHeaderPath,
    start: u64,
    point: OutPoint,
    output: TxOut,
    funding_wtxid: Wtxid,
    creation_height: u64,
    creation_block: BlockHash,
    spend: Spend,
    transaction: Transaction,
    observed: u64,
    checked: u64,
    expires: u64,
}

#[cfg(test)]
fn fixture_signet_path(chain: &str, height: u64) -> crate::chain::BrowserSignetHeaderPath {
    let activation: serde_json::Value = serde_json::from_str(include_str!(
        "../../../specs/chain-profiles/signet-activation-coinbases.json"
    ))
    .unwrap();
    let successors: serde_json::Value = serde_json::from_str(include_str!(
        "../../../specs/chain-profiles/signet-header-successors.json"
    ))
    .unwrap();
    let raw: String = std::iter::once(&activation[chain])
        .chain(successors[chain]["successors"].as_array().unwrap())
        .take((height - 327021) as usize)
        .map(|row| row["header_hex"].as_str().unwrap())
        .collect();
    crate::chain::BrowserSignetHeaderPath::from_electrum_headers(chain, &raw).unwrap()
}

#[cfg(test)]
impl BrowserSignetConfirmedSpend {
    pub(super) fn settlement_test_model(
        case: &serde_json::Value,
        branch: &str,
    ) -> (Self, crate::chain::BrowserSignetHeaderPath) {
        let chain = case["chain"].as_str().unwrap();
        let path = fixture_signet_path(chain, 327023);
        let scan = path
            .start_script_scan(
                "00146f53c77e05e66869f55a5cac70dcb01d52af0bb8",
                "327022",
                "7200",
                Some("1792404000".into()),
            )
            .unwrap();
        let funding =
            crate::transactions::transaction(case["frozen"]["signed_tx_hex"].as_str().unwrap())
                .unwrap();
        let transaction =
            crate::transactions::transaction(case["spends"][branch].as_str().unwrap()).unwrap();
        // The fixture supplies fabricated positions for the signed transaction vectors.
        (
            Self {
                chain: if chain == "bitcoin" {
                    ChainKind::Bitcoin
                } else {
                    ChainKind::Purity
                },
                path: scan.path.clone(),
                start: 327022,
                point: OutPoint::new(funding.compute_txid(), 0),
                output: funding.output[0].clone(),
                funding_wtxid: funding.compute_wtxid(),
                creation_height: 327022,
                creation_block: scan.path.verified_block_hash(327022).unwrap(),
                spend: Spend {
                    txid: transaction.compute_txid(),
                    wtxid: transaction.compute_wtxid(),
                    block: scan.path.verified_block_hash(327023).unwrap(),
                    height: 327023,
                },
                transaction,
                observed: 1792404000,
                checked: 1792404000,
                expires: 1792405000,
            },
            path,
        )
    }
}

impl BrowserSignetConfirmedSpend {
    pub(super) fn receipt_mtp(&self) -> Option<u64> {
        self.path.median_time_past_at(self.spend.height).ok()
    }

    pub(super) fn settlement_input(
        &mut self,
        context: &str,
        actor: &str,
        binding: &str,
        history: &mut crate::signet_history::BrowserSignetHistoryReview,
        now: &str,
    ) -> Result<(serde_json::Value, serde_json::Value), JsValue> {
        let contract = serde_json::from_str(&self.review_contract(context, actor, binding, now)?)
            .map_err(|_| JsValue::from_str("invalid Signet settlement contract"))?;
        let history =
            history.settlement_history(self.chain, self.point, &self.path, self.observed, now)?;
        Ok((contract, history))
    }
}

#[wasm_bindgen]
impl BrowserSignetConfirmedSpend {
    pub fn review_history(
        &mut self,
        request_json: &str,
        now_utc: &str,
    ) -> Result<crate::signet_history::BrowserSignetHistoryReview, JsValue> {
        self.finish(now_utc)?;
        crate::signet_history::BrowserSignetHistoryReview::build(
            self.chain,
            self.path.clone(),
            self.point,
            request_json,
            self.observed,
            integer(now_utc)?,
            self.expires,
        )
    }

    pub fn review_contract(
        &mut self,
        context_json: &str,
        actor: &str,
        binding_json: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        let mut summary: serde_json::Value = serde_json::from_str(&self.finish(now_utc)?)
            .map_err(|_| JsValue::from_str("invalid Signet contract spend"))?;
        let bound = crate::signet_contract::bind(
            self.chain.as_str(),
            context_json,
            actor,
            binding_json,
            now_utc,
        )?;
        let terms = bound.agreement.validated();
        let leg = if bound.name == "first" {
            terms.first()
        } else {
            terms.second()
        };
        let invalid = || JsValue::from_str("Signet contract spend does not match agreement");
        if bound.point != self.point
            || bound
                .funding_wtxid
                .is_some_and(|id| id != self.funding_wtxid)
            || self.output.value.to_sat() != leg.amount
            || self.output.script_pubkey != leg.htlc.script_pubkey()
        {
            return Err(invalid());
        }
        let semantics = crate::signet_contract::checked_semantics(
            &self.transaction,
            self.point,
            leg,
            &terms.terms()["secret_hash"],
            self.path
                .parent_mtp_at(self.spend.height)
                .map_err(|_| invalid())?,
        )
        .ok_or_else(invalid)?;
        summary["format"] = json!("purity-signet-contract-spend-v1");
        summary["spend_semantics"] = json!("agreed_htlc");
        summary["binding"] = bound.summary;
        summary["spend"] = semantics;
        Ok(summary.to_string())
    }

    pub fn finish(&mut self, now_utc: &str) -> Result<String, JsValue> {
        let now = integer(now_utc)?;
        let invalid = || JsValue::from_str("stale or rewound Signet confirmed-spend proof");
        if now < self.observed || now < self.checked || now > self.expires {
            return Err(invalid());
        }
        let parent_mtp = self
            .path
            .parent_mtp_at(self.spend.height)
            .map_err(|_| invalid())?;
        let work = self
            .path
            .work_from(self.spend.height)
            .map_err(|_| invalid())?;
        let tip_height = self.path.tip_height();
        self.checked = now;
        Ok(json!({
            "format":"purity-signet-confirmed-spend-v1", "network":self.path.network().as_str(), "chain":self.chain.as_str(),
            "script_pubkey":hex::encode(self.output.script_pubkey.as_bytes()),"start_height":self.start.to_string(),
            "funding_txid":self.point.txid.to_string(),"funding_wtxid":self.funding_wtxid.to_string(),
            "funding_vout":self.point.vout.to_string(),"amount_sat":self.output.value.to_sat().to_string(),
            "creation_height":self.creation_height.to_string(),"creation_block_hash":self.creation_block.to_string(),
            "funding_confirmations":(tip_height-self.creation_height+1).to_string(),
            "spend_txid":self.transaction.compute_txid().to_string(),"spend_wtxid":self.transaction.compute_wtxid().to_string(),
            "spend_height":self.spend.height.to_string(),"spend_block_hash":self.spend.block.to_string(),
            "spend_confirmations":(tip_height-self.spend.height+1).to_string(),"spend_chainwork_delta":hex::encode(work.to_be_bytes()),
            "parent_mtp":parent_mtp.to_string(),"tip_hash":self.path.tip_hash().to_string(),"tip_height":tip_height.to_string(),
            "tip_chainwork":hex::encode(self.path.segment_work().to_be_bytes()),
            "observed_at_utc":self.observed.to_string(),"checked_at_utc":now.to_string(),"expires_at_utc":self.expires.to_string(),
            "spend_semantics":"unchecked","funds_authorized":false,"broadcast_authorized":false,
            "secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false,
        }).to_string())
    }
}

pub(super) struct SignetRiskSnapshot {
    pub output: TxOut,
    pub creation_height: u64,
    pub creation_block: BlockHash,
    pub tip_height: u64,
    pub tip: BlockHash,
    pub mtp: u64,
    pub segment_work: [u8; 32],
    pub funding_work: [u8; 32],
    pub observed_at: u64,
    pub expires: u64,
}

impl BrowserSignetScriptScan {
    pub(super) fn new(
        chain: ChainKind,
        path: SignetHeaderPath,
        script_pubkey: &str,
        start_height: &str,
        max_age_seconds: &str,
        observed_at_utc: Option<&str>,
    ) -> Result<Self, JsValue> {
        let script = bytes(script_pubkey, 10_000)?;
        if script.is_empty() {
            return Err(JsValue::from_str("missing Signet discovery script"));
        }
        let start = integer(start_height)?;
        let max_age = integer(max_age_seconds)?;
        if start <= path.network().checkpoint_height() || start > path.tip_height() {
            return Err(JsValue::from_str("invalid Signet discovery height"));
        }
        if max_age == 0 {
            return Err(JsValue::from_str("invalid Signet discovery age"));
        }
        Ok(Self {
            chain,
            path,
            script: ScriptBuf::from_bytes(script),
            start,
            loaded: false,
            max_age,
            observed_at: observed_at_utc.map(integer).transpose()?,
            matches: Vec::new(),
        })
    }

    pub(super) fn risk_snapshot(
        &self,
        outpoint: OutPoint,
        wtxid: Wtxid,
        now: u64,
    ) -> Result<SignetRiskSnapshot, JsValue> {
        let stale = || JsValue::from_str("incomplete or stale Signet reveal scan");
        let observed_at = self.observed_at.ok_or_else(stale)?;
        let tip_height = self.path.tip_height();
        let mtp = self.path.tip_mtp();
        let expires = observed_at
            .checked_add(self.max_age)
            .ok_or_else(stale)?
            .min(mtp.checked_add(self.max_age).ok_or_else(stale)?);
        if !self.loaded || observed_at < mtp || now < observed_at || now > expires {
            return Err(stale());
        }
        let found = self
            .matches
            .iter()
            .find(|row| row.outpoint == outpoint)
            .ok_or_else(|| JsValue::from_str("Signet funding not on the fully scanned path"))?;
        if found.wtxid != wtxid || found.coinbase || found.spend.is_some() {
            return Err(JsValue::from_str(
                "Signet reveal funding witness mismatch or output unavailable",
            ));
        }
        let funding_work = self
            .path
            .work_from(found.height)
            .map_err(|_| JsValue::from_str("invalid Signet funding work"))?;
        Ok(SignetRiskSnapshot {
            output: found.output.clone(),
            creation_height: found.height,
            creation_block: found.block,
            tip_height,
            tip: self.path.tip_hash(),
            mtp,
            segment_work: self.path.segment_work().to_be_bytes(),
            funding_work: funding_work.to_be_bytes(),
            observed_at,
            expires,
        })
    }
}

#[wasm_bindgen]
impl BrowserSignetScriptScan {
    pub fn confirmed_spend(
        &self,
        funding_txid: &str,
        vout: &str,
        funding_wtxid: &str,
        spending_tx_hex: &str,
        now_utc: &str,
    ) -> Result<BrowserSignetConfirmedSpend, JsValue> {
        let invalid = || JsValue::from_str("invalid Signet confirmed-spend evidence");
        if bytes(funding_txid, 32)?.len() != 32 || bytes(funding_wtxid, 32)?.len() != 32 {
            return Err(invalid());
        }
        let point = OutPoint::new(
            funding_txid.parse().map_err(|_| invalid())?,
            integer(vout)?.try_into().map_err(|_| invalid())?,
        );
        let wtxid: Wtxid = funding_wtxid.parse().map_err(|_| invalid())?;
        let now = integer(now_utc)?;
        let observed = self.observed_at.ok_or_else(invalid)?;
        let mtp = self.path.tip_mtp();
        let expires = observed
            .checked_add(self.max_age)
            .ok_or_else(invalid)?
            .min(mtp.checked_add(self.max_age).ok_or_else(invalid)?);
        if !self.loaded || observed < mtp || now < observed || now > expires {
            return Err(invalid());
        }
        let mut matches = self.matches.iter().filter(|found| found.outpoint == point);
        let found = matches.next().ok_or_else(invalid)?;
        if matches.next().is_some() || found.coinbase || found.wtxid != wtxid {
            return Err(invalid());
        }
        let spend = found.spend.as_ref().ok_or_else(invalid)?;
        crate::transactions::verify_browser_spender(
            spending_tx_hex,
            &spend.txid.to_string(),
            &spend.wtxid.to_string(),
            funding_txid,
            vout,
        )?;
        let transaction = crate::transactions::transaction(spending_tx_hex)?;
        bounded_output_total(&transaction)?;
        self.path
            .parent_mtp_at(spend.height)
            .map_err(|_| invalid())?;
        Ok(BrowserSignetConfirmedSpend {
            chain: self.chain,
            path: self.path.clone(),
            start: self.start,
            point,
            output: found.output.clone(),
            funding_wtxid: wtxid,
            creation_height: found.height,
            creation_block: found.block,
            spend: spend.clone(),
            transaction,
            observed,
            checked: now,
            expires,
        })
    }

    pub fn load_electrum_history(&mut self, observations: &str) -> Result<(), JsValue> {
        if self.loaded {
            return Err(JsValue::from_str("Electrum history already loaded"));
        }
        self.matches = crate::electrum::indexed_script_matches(
            self.script.as_bytes(),
            self.start,
            self.path.tip_height(),
            observations,
            |height, hash, transaction, merkle| {
                self.path
                    .verified_block_hash(height)
                    .is_ok_and(|known| known == hash)
                    && merkle
                        .map(ElectrumMerkle::proof)
                        .transpose()
                        .is_ok_and(|proof| {
                            self.path
                                .check_inclusion(height, transaction, proof.as_ref())
                                .is_ok()
                        })
            },
        )?;
        self.loaded = true;
        Ok(())
    }

    pub fn finish(&self, now_utc: &str) -> Result<String, JsValue> {
        let now = integer(now_utc)?;
        let height = self.path.tip_height();
        let mtp = self.path.tip_mtp();
        if !self.loaded || now < mtp || now - mtp > self.max_age {
            return Err(JsValue::from_str(
                "incomplete or stale Signet script discovery",
            ));
        }
        Ok(json!({
            "network": self.path.network().as_str(),
            "chain": self.chain.as_str(),
            "script_pubkey": hex::encode(self.script.as_bytes()),
            "start_height": self.start.to_string(),
            "tip_height": height.to_string(),
            "tip_hash": self.path.tip_hash().to_string(),
            "matches": render_script_matches(&self.matches, height, true),
            "mempool_status": "unknown",
            "utxo_status": "unknown",
            "funds_authorized": false,
        })
        .to_string())
    }
}

#[cfg(test)]
mod signet_risk_tests {
    use super::*;
    use bitcoin::{consensus::deserialize, Block};
    use std::str::FromStr;

    const FUNDING_ID: &str = "1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5";
    const SPEND_ID: &str = "61b6fa1a909f1b9aff4673693abebd51ef10faccc8d7014da0a77b4b213fe34e";

    fn indexed_fixture(block: &Block, height: u64, txid: &str) -> serde_json::Value {
        let tx = block
            .txdata
            .iter()
            .find(|tx| tx.compute_txid().to_string() == txid)
            .unwrap();
        json!({"txid":txid,"height":height.to_string(),"block_hash":block.block_hash(),"tx_hex":hex::encode(bitcoin::consensus::serialize(tx))})
    }

    #[test]
    fn signet_risk_snapshot_uses_verified_funding_output_and_inclusive_work() {
        let path = fixture_signet_path("purity", 327022);
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../specs/chain-profiles/signet-activation-coinbases.json"
        ))
        .unwrap();
        let script = "0014c84acadd8fd3ff61729e832e30e8515589a05eec";
        let mut scan = path
            .start_script_scan(script, "327022", "7200", Some("1792404000".into()))
            .unwrap();
        let block: Block = deserialize(include_bytes!(
            "../../../tests/fixtures/purity-signet-327022.bin"
        ))
        .unwrap();
        scan.load_electrum_history(
            &json!([indexed_fixture(&block, 327022, FUNDING_ID)]).to_string(),
        )
        .unwrap();
        let txid = Txid::from_str(FUNDING_ID).unwrap();
        let wtxid =
            Wtxid::from_str("4ffd4289cf7ef12628cd81d4e979e29de231650ade9cf5a545bedf2518eac0f8")
                .unwrap();
        let evidence = scan
            .risk_snapshot(OutPoint::new(txid, 15), wtxid, 1792404000)
            .unwrap();
        assert_eq!(evidence.output.value.to_sat(), 100006052);
        assert_eq!(
            hex::encode(evidence.output.script_pubkey.as_bytes()),
            script
        );
        assert_eq!(evidence.creation_height, 327022);
        assert_eq!(evidence.tip_height, 327022);
        assert_eq!(evidence.creation_block, evidence.tip);
        assert_eq!(
            evidence.tip.to_string(),
            fixture["purity"]["block_hash"].as_str().unwrap()
        );
        assert_eq!(evidence.funding_work, evidence.segment_work);
        assert_ne!(evidence.funding_work, [0; 32]);
        assert_eq!(evidence.observed_at, 1792404000);
        assert_eq!(evidence.expires, evidence.mtp + 7200);
    }

    #[test]
    fn signet_confirmed_spend_retains_real_witness_identity_and_parent_mtp() {
        let path = fixture_signet_path("purity", 327023);
        let mut scan = path
            .start_script_scan(
                "0014c84acadd8fd3ff61729e832e30e8515589a05eec",
                "327022",
                "7200",
                Some("1792404000".into()),
            )
            .unwrap();
        let first: Block = deserialize(include_bytes!(
            "../../../tests/fixtures/purity-signet-327022.bin"
        ))
        .unwrap();
        let second: Block = deserialize(include_bytes!(
            "../../../tests/fixtures/purity-signet-327023.bin"
        ))
        .unwrap();
        let spending = indexed_fixture(&second, 327023, SPEND_ID);
        let raw = spending["tx_hex"].as_str().unwrap();
        let spend = crate::transactions::transaction(raw).unwrap();
        scan.load_electrum_history(
            &json!([indexed_fixture(&first, 327022, FUNDING_ID), spending]).to_string(),
        )
        .unwrap();
        let mut proof = scan
            .confirmed_spend(
                "1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5",
                "15",
                "4ffd4289cf7ef12628cd81d4e979e29de231650ade9cf5a545bedf2518eac0f8",
                raw,
                "1792404000",
            )
            .unwrap();
        drop(scan);
        let summary: serde_json::Value =
            serde_json::from_str(&proof.finish("1792404000").unwrap()).unwrap();
        assert_eq!(summary["spend_wtxid"], spend.compute_wtxid().to_string());
        assert_eq!(summary["parent_mtp"], path.parent_mtp("327023").unwrap());
        assert_eq!(
            summary["spend_chainwork_delta"],
            path.work_from("327023").unwrap()
        );
        assert_eq!(summary["amount_sat"], "100006052");
        assert_eq!(summary["spend_semantics"], "unchecked");
        for field in [
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
        ] {
            assert_eq!(summary[field], false);
        }
    }

    #[test]
    fn signet_contract_semantics_check_real_signatures_payment_and_strict_parent_mtp() {
        use bitcoin::{consensus::deserialize, PublicKey};
        use purity_swap::{Htlc, ValidatedLeg};
        use std::str::FromStr;
        let v: serde_json::Value =
            serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
        let funding: Transaction =
            deserialize(&hex::decode(v["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
                .unwrap();
        let redeem: Transaction =
            deserialize(&hex::decode(v["transactions"][1]["raw_hex"].as_str().unwrap()).unwrap())
                .unwrap();
        let refund: Transaction =
            deserialize(&hex::decode(v["transactions"][2]["raw_hex"].as_str().unwrap()).unwrap())
                .unwrap();
        let point = OutPoint::new(funding.compute_txid(), 0);
        let leg = ValidatedLeg {
            chain_profile: "synthetic-unit-only".into(),
            asset_profile: "synthetic-unit-only".into(),
            amount: 100000,
            htlc: Htlc::new(
                hex::decode(v["secret_hash"].as_str().unwrap())
                    .unwrap()
                    .try_into()
                    .unwrap(),
                PublicKey::from_str(v["transactions"][1]["signing_pubkey"].as_str().unwrap())
                    .unwrap(),
                PublicKey::from_str(v["transactions"][2]["signing_pubkey"].as_str().unwrap())
                    .unwrap(),
                1800003600,
            )
            .unwrap(),
            payout_script: redeem.output[0].script_pubkey.clone(),
            refund_script: refund.output[0].script_pubkey.clone(),
            fee_cap: 2000,
            min_net_amount: 98000,
            cpfp_reserve: 1000,
        };
        let check = |tx: &Transaction, leg: &ValidatedLeg, at| {
            crate::signet_contract::checked_semantics(tx, point, leg, &v["secret_hash"], at)
        };
        let paid = check(&redeem, &leg, 1800000000).unwrap();
        assert_eq!(paid["branch"], "redeem");
        assert_eq!(paid["secret_publicly_observed"], true);
        let paid = check(&refund, &leg, 1800003601).unwrap();
        assert_eq!(paid["branch"], "refund");
        assert_eq!(paid["secret_publicly_observed"], false);
        for at in [1800003599, 1800003600] {
            assert!(check(&refund, &leg, at).is_none());
        }
        for (tx, field) in [
            (&redeem, "payout"),
            (&refund, "refund"),
            (&redeem, "fee"),
            (&refund, "net"),
            (&redeem, "amount"),
        ] {
            let mut bad = leg.clone();
            match field {
                "payout" => bad.payout_script = ScriptBuf::new(),
                "refund" => bad.refund_script = ScriptBuf::new(),
                "fee" => bad.fee_cap = 999,
                "net" => bad.min_net_amount = 98001,
                _ => bad.amount += 1,
            }
            assert!(check(tx, &bad, 1800003601).is_none());
        }
        let mut bad = redeem.clone();
        bad.input[0].witness.clear();
        assert!(check(&bad, &leg, 1800003601).is_none());
        let mut bad = redeem.clone();
        bad.output[0].value = bitcoin::Amount::from_sat(98999);
        assert!(check(&bad, &leg, 1800003601).is_none());
        assert!(!paid.to_string().contains(v["secret"].as_str().unwrap()));
    }

    #[test]
    fn synthetic_contract_review_model_composes_bindings_and_signed_spends_without_chain_credit() {
        let vectors: serde_json::Value = serde_json::from_str(include_str!(
            "../../../test-vectors/local-wallet/signet-contract-semantics-v1.json"
        ))
        .unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            for branch in ["redeem", "refund"] {
                for binding in ["notice", "frozen"] {
                    let (mut proof, _) =
                        BrowserSignetConfirmedSpend::settlement_test_model(case, branch);
                    let reviewed: serde_json::Value = serde_json::from_str(
                        &proof
                            .review_contract(
                                &vectors["context"].to_string(),
                                case["actor"].as_str().unwrap(),
                                &case[binding].to_string(),
                                "1792404000",
                            )
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(reviewed["format"], "purity-signet-contract-spend-v1");
                    assert_eq!(reviewed["spend_semantics"], "agreed_htlc");
                    assert_eq!(reviewed["spend"]["branch"], branch);
                    assert_eq!(reviewed["spend"]["agreed_payment"], true);
                    assert_eq!(
                        reviewed["spend"]["secret_publicly_observed"],
                        branch == "redeem"
                    );
                    assert_eq!(reviewed["binding"]["binding_type"], binding);
                    assert_eq!(reviewed["binding"]["leg"], case["leg"]);
                    for field in [
                        "funds_authorized",
                        "broadcast_authorized",
                        "secret_exposure_authorized",
                        "recovery_reactivated",
                        "inventory_release_authorized",
                        "receipt_authorized",
                    ] {
                        assert_eq!(reviewed[field], false);
                    }
                    let unchanged: serde_json::Value =
                        serde_json::from_str(&proof.finish("1792404000").unwrap()).unwrap();
                    assert_eq!(unchanged["spend_semantics"], "unchecked");
                    assert!(!reviewed
                        .to_string()
                        .contains(case["spends"][branch].as_str().unwrap()));
                }
            }
        }
    }
}
