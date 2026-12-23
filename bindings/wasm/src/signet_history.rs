use crate::{
    chain::{bytes, BrowserSignetHeaderPath},
    network,
    swap::integer,
};
use bitcoin::{BlockHash, OutPoint, Txid};
use purity_chain_backends::{ChainKind, SignetHeaderPath, TipTransition};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    str::FromStr,
};
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid or incomplete Signet history proof")
}
fn hash(raw: &str) -> Result<BlockHash, JsValue> {
    if bytes(raw, 32)?.len() != 32 {
        return Err(invalid());
    }
    BlockHash::from_str(raw).map_err(|_| invalid())
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct HistoryTip {
    tip_hash: String,
    tip_height: String,
    segment_work: String,
    observed_at_utc: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Anchor {
    spending_txid: String,
    spending_block: String,
    spending_height: String,
    tip: HistoryTip,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    prior_tips: Vec<HistoryTip>,
    #[serde(default)]
    timeline: Option<Vec<HistoryTip>>,
    anchors: Vec<Anchor>,
    prior_reorg_depth: String,
    observation_fault: bool,
    unanchored_spend_count: String,
}

#[wasm_bindgen]
pub struct BrowserSignetHistoryReview {
    chain: ChainKind,
    current: SignetHeaderPath,
    point: OutPoint,
    request: Request,
    request_id: String,
    prior_depth: u32,
    unanchored: u32,
    required: BTreeSet<BlockHash>,
    paths: BTreeMap<BlockHash, SignetHeaderPath>,
    blocks: BTreeSet<BlockHash>,
    anchors: BTreeMap<usize, Value>,
    observed: u64,
    checked: u64,
    expires: u64,
}

impl BrowserSignetHistoryReview {
    pub(super) fn settlement_history(
        &mut self,
        chain: ChainKind,
        point: OutPoint,
        current: &SignetHeaderPath,
        observed: u64,
        now: &str,
    ) -> Result<Value, JsValue> {
        if self.chain != chain
            || self.point != point
            || self.current.tip_hash() != current.tip_hash()
            || self.current.tip_height() != current.tip_height()
            || self.current.segment_work() != current.segment_work()
            || self.observed != observed
        {
            return Err(invalid());
        }
        serde_json::from_str(&self.finish(now)?).map_err(|_| invalid())
    }

    pub(super) fn build(
        chain: ChainKind,
        current: SignetHeaderPath,
        point: OutPoint,
        request_json: &str,
        observed: u64,
        now: u64,
        expires: u64,
    ) -> Result<Self, JsValue> {
        let value =
            purity_wire::parse_local_strict(request_json.as_bytes()).map_err(|_| invalid())?;
        let request: Request = serde_json::from_value(value.clone()).map_err(|_| invalid())?;
        if point.is_null()
            || current.tip_height() <= current.network().checkpoint_height()
            || observed < current.tip_mtp()
            || now < observed
            || now > expires
            || request.prior_tips.is_empty()
            || request.prior_tips.len() > 256
            || request.anchors.len() > 256
        {
            return Err(invalid());
        }
        current
            .check_header_clock(observed)
            .map_err(|_| invalid())?;
        let prior_depth = integer(&request.prior_reorg_depth)?
            .try_into()
            .map_err(|_| invalid())?;
        let unanchored = integer(&request.unanchored_spend_count)?
            .try_into()
            .map_err(|_| invalid())?;
        let mut required = BTreeSet::new();
        let mut identities = BTreeSet::new();
        let mut previous = 0;
        for tip in &request.prior_tips {
            let at = integer(&tip.observed_at_utc)?;
            if at < previous
                || at > observed
                || integer(&tip.tip_height)? <= current.network().checkpoint_height()
                || bytes(&tip.segment_work, 32)?.len() != 32
                || !identities.insert((&tip.tip_hash, &tip.observed_at_utc))
            {
                return Err(invalid());
            }
            previous = at;
            required.insert(hash(&tip.tip_hash)?);
        }
        if value.get("timeline").is_some() && request.timeline.is_none() {
            return Err(invalid());
        }
        if let Some(timeline) = &request.timeline {
            if timeline.is_empty()
                || timeline.len() > 256
                || timeline.iter().any(|tip| !request.prior_tips.contains(tip))
                || request.prior_tips.iter().any(|tip| !timeline.contains(tip))
            {
                return Err(invalid());
            }
            let mut last = 0;
            for tip in timeline {
                let at = integer(&tip.observed_at_utc)?;
                if at < last {
                    return Err(invalid());
                }
                last = at;
            }
        }
        let mut anchors = BTreeSet::new();
        for anchor in &request.anchors {
            if bytes(&anchor.spending_txid, 32)?.len() != 32
                || !request.prior_tips.contains(&anchor.tip)
                || !anchors.insert((
                    &anchor.spending_txid,
                    &anchor.spending_block,
                    &anchor.tip.tip_hash,
                    &anchor.tip.observed_at_utc,
                ))
            {
                return Err(invalid());
            }
            hash(&anchor.spending_block)?;
            integer(&anchor.spending_height)?;
        }
        let request_id = purity_wire::digest("Purity/SignetHistoryRequest/v1", &json!({
            "chain":chain.as_str(),"funding_txid":point.txid.to_string(),"funding_vout":point.vout.to_string(),
            "tip_hash":current.tip_hash().to_string(),"tip_height":current.tip_height().to_string(),
            "tip_segment_work":hex::encode(current.segment_work().to_be_bytes()),
            "observed_at_utc":observed.to_string(),"expires_at_utc":expires.to_string(),"history":value,
        })).map_err(|_| invalid())?;
        Ok(Self {
            chain,
            current,
            point,
            request,
            request_id,
            prior_depth,
            unanchored,
            required,
            paths: BTreeMap::new(),
            blocks: BTreeSet::new(),
            anchors: BTreeMap::new(),
            observed,
            checked: now,
            expires,
        })
    }
}

#[wasm_bindgen]
impl BrowserSignetHistoryReview {
    #[wasm_bindgen(constructor)]
    pub fn new(
        current: &BrowserSignetHeaderPath,
        funding_txid: &str,
        funding_vout: &str,
        request_json: &str,
        observed_at_utc: &str,
        now_utc: &str,
        max_age_seconds: &str,
    ) -> Result<Self, JsValue> {
        if bytes(funding_txid, 32)?.len() != 32 {
            return Err(invalid());
        }
        let point = OutPoint::new(
            Txid::from_str(funding_txid).map_err(|_| invalid())?,
            integer(funding_vout)?.try_into().map_err(|_| invalid())?,
        );
        let observed = integer(observed_at_utc)?;
        let age = integer(max_age_seconds)?;
        if age == 0 {
            return Err(invalid());
        }
        let expires = observed.checked_add(age).ok_or_else(invalid)?.min(
            current
                .path
                .tip_mtp()
                .checked_add(age)
                .ok_or_else(invalid)?,
        );
        Self::build(
            current.chain,
            current.path.clone(),
            point,
            request_json,
            observed,
            integer(now_utc)?,
            expires,
        )
    }

    pub fn add_path(&mut self, path: &BrowserSignetHeaderPath) -> Result<(), JsValue> {
        let id = path.path.tip_hash();
        if path.chain != self.chain || !self.required.contains(&id) || self.paths.contains_key(&id)
        {
            return Err(invalid());
        }
        for tip in self
            .request
            .prior_tips
            .iter()
            .filter(|tip| tip.tip_hash == id.to_string())
        {
            let at = integer(&tip.observed_at_utc)?;
            if path.path.tip_height() != integer(&tip.tip_height)?
                || hex::encode(path.path.segment_work().to_be_bytes()) != tip.segment_work
                || at < path.path.tip_mtp()
            {
                return Err(invalid());
            }
            path.path.check_header_clock(at).map_err(|_| invalid())?;
        }
        self.paths.insert(id, path.path.clone());
        Ok(())
    }

    pub fn add_indexed_spender(&mut self, block_hash: &str, raw: &str) -> Result<(), JsValue> {
        let id = hash(block_hash)?;
        if self.paths.len() != self.required.len() || self.blocks.contains(&id) {
            return Err(invalid());
        }
        let tx = crate::transactions::transaction(raw)?;
        if tx
            .input
            .iter()
            .filter(|input| input.previous_output == self.point)
            .count()
            != 1
        {
            return Err(invalid());
        }
        let txid = tx.compute_txid().to_string();
        let wtxid = tx.compute_wtxid().to_string();
        let mut anchors = Vec::new();
        for (index, anchor) in self
            .request
            .anchors
            .iter()
            .enumerate()
            .filter(|(_, anchor)| anchor.spending_block == block_hash)
        {
            let historical = self
                .paths
                .get(&hash(&anchor.tip.tip_hash)?)
                .ok_or_else(invalid)?;
            let height = integer(&anchor.spending_height)?;
            if historical.verified_block_hash(height).ok() != Some(id)
                || txid != anchor.spending_txid
            {
                return Err(invalid());
            }
            anchors.push((
                index,
                json!({"spending_txid":txid,"spending_wtxid":wtxid,"spending_block":block_hash,
                "spending_height":anchor.spending_height,"tip":anchor.tip,
                "orphaned_from_current":self.current.verified_block_hash(height).ok() != Some(id)}),
            ));
        }
        if anchors.is_empty() {
            return Err(invalid());
        }
        self.blocks.insert(id);
        self.anchors.extend(anchors);
        Ok(())
    }

    pub fn finish(&mut self, now_utc: &str) -> Result<String, JsValue> {
        let now = integer(now_utc)?;
        if now < self.observed
            || now < self.checked
            || now > self.expires
            || self.paths.len() != self.required.len()
            || self.anchors.len() != self.request.anchors.len()
        {
            return Err(invalid());
        }
        let paths = self
            .request
            .prior_tips
            .iter()
            .map(|tip| self.paths.get(&hash(&tip.tip_hash)?).ok_or_else(invalid))
            .collect::<Result<Vec<_>, _>>()?;
        let timeline = self
            .request
            .timeline
            .as_ref()
            .unwrap_or(&self.request.prior_tips)
            .iter()
            .map(|tip| self.paths.get(&hash(&tip.tip_hash)?).ok_or_else(invalid))
            .collect::<Result<Vec<_>, _>>()?;
        let mut depth = 0u32;
        for (old, next) in paths
            .iter()
            .map(|path| (*path, &self.current))
            .chain(timeline.windows(2).map(|pair| (pair[0], pair[1])))
        {
            if let TipTransition::Reorganized { removed, .. } =
                old.transition_to(next).map_err(|_| invalid())?
            {
                depth = depth.max(removed.try_into().map_err(|_| invalid())?);
            }
        }
        let mut floor = depth.max(self.prior_depth);
        if self.request.observation_fault || self.unanchored > 0 || self.blocks.len() > 1 {
            floor = floor.max(1);
        }
        self.checked = now;
        let mut summary = json!({"format":"purity-signet-history-review-v1","network":network::name(),"chain":self.chain.as_str(),
            "funding_txid":self.point.txid.to_string(),"funding_vout":self.point.vout.to_string(),"request_id":self.request_id,
            "tip_hash":self.current.tip_hash().to_string(),"tip_height":self.current.tip_height().to_string(),"tip_segment_work":hex::encode(self.current.segment_work().to_be_bytes()),
            "prior_tip_count":self.request.prior_tips.len().to_string(),"anchor_count":self.anchors.len().to_string(),"path_count":self.paths.len().to_string(),"block_count":self.blocks.len().to_string(),
            "path_reorg_depth":depth.to_string(),"prior_reorg_depth":self.prior_depth.to_string(),"conservative_reorg_depth":floor.to_string(),
            "observation_fault":self.request.observation_fault,"unanchored_spend_count":self.unanchored.to_string(),"anchors":self.anchors.values().collect::<Vec<_>>(),
            "observed_at_utc":self.observed.to_string(),"checked_at_utc":now.to_string(),"expires_at_utc":self.expires.to_string(),
            "declared_proofs_complete":true,"history_completeness_proved":false,"source_authenticated":false,
            "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
        if let Some(timeline) = &self.request.timeline {
            summary["timeline_count"] = json!(timeline.len().to_string());
        }
        Ok(summary.to_string())
    }
}
