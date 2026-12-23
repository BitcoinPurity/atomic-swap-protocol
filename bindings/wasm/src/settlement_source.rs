use crate::{
    cancellation_source::BoundSource,
    recovery_authorization::{counter, fields, hash, number},
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use wasm_bindgen::JsValue;
fn invalid() -> JsValue {
    JsValue::from_str("invalid browser settlement journal source")
}
fn text(v: &Value) -> Result<&str, JsValue> {
    v.as_str().ok_or_else(invalid)
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
fn digest(tag: &str, v: &Value) -> Result<String, JsValue> {
    purity_wire::digest(tag, v).map_err(|_| invalid())
}
fn array(v: &Value, max: usize) -> Result<&Vec<Value>, JsValue> {
    let a = v.as_array().ok_or_else(invalid)?;
    if a.len() > max {
        return Err(invalid());
    }
    Ok(a)
}
fn retained(v: &Value, key: &str, fallback: Value) -> Value {
    v.get(key).cloned().unwrap_or(fallback)
}
pub(super) fn bind(
    raw: &str,
    source_raw: &str,
    original_context: &str,
    review: &Value,
    now: u64,
) -> Result<BoundSource, JsValue> {
    let snapshot = parse(raw)?;
    let source = parse(source_raw)?;
    fields(
        &snapshot,
        &[
            "trade_id",
            "agreement_id",
            "state",
            "private_material",
            "runtime",
            "outbox",
        ],
    )?;
    fields(
        &source,
        &[
            "format",
            "trade_id",
            "agreement_id",
            "local_author_pubkey",
            "role",
            "journal_revision",
            "writer_epoch",
            "state_digest",
            "checked_at_utc",
            "expires_at_utc",
            "bindings",
            "contracts",
            "current_watch",
            "recovery_authorizations",
            "funding_confirmations",
            "funding_spends",
            "funding_status",
            "preserved_state",
            "pause_causes",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
            "source_digest",
        ],
    )?;
    let revision = counter(&source["journal_revision"])?;
    let epoch = counter(&source["writer_epoch"])?;
    let at = number(&source["checked_at_utc"])?;
    let expires = number(&source["expires_at_utc"])?;
    let mut body = source.clone();
    body.as_object_mut()
        .ok_or_else(invalid)?
        .remove("source_digest");
    if at.checked_add(30) != Some(expires)
        || now < at
        || now > expires
        || source["format"] != "purity-browser-settlement-source-v1"
        || source["source_digest"] != digest("Purity/BrowserSettlementSourceCatalogue/v1", &body)?
        || source["state_digest"] != digest("Purity/LocalRecoveryState/v1", &snapshot)?
        || review["reorg_history"] != "verified_supplied_recorded_paths"
    {
        return Err(invalid());
    }
    crate::cancellation_source::validate_histories(
        &snapshot,
        &revision.to_string(),
        &epoch.to_string(),
        true,
    )?;
    let private = &snapshot["private_material"];
    let runtime = &snapshot["runtime"];
    let state = &snapshot["state"];
    let context = text(&private["signed_context_json"])?;
    let actor = text(&private["local_author_pubkey"])?;
    if parse(context)? != parse(original_context)?
        || source["role"] != state["role"]
        || source["preserved_state"] != *state
        || source["local_author_pubkey"] != actor
        || source["local_author_pubkey"] != review["local_author_pubkey"]
        || [
            "ready_sent",
            "peer_ready",
            "watch_installed",
            "funding_released",
        ]
        .iter()
        .any(|k| state[k] != true)
    {
        return Err(invalid());
    }
    for k in ["trade_id", "agreement_id"] {
        if source[k] != snapshot[k] || source[k] != review[k] {
            return Err(invalid());
        }
    }
    for k in [
        "funds_authorized",
        "broadcast_authorized",
        "secret_exposure_authorized",
        "recovery_reactivated",
        "inventory_release_authorized",
        "receipt_authorized",
    ] {
        if source[k] != false {
            return Err(invalid());
        }
    }
    if source["current_watch"] != runtime["watch"]
        || source["pause_causes"] != retained(runtime, "watch_pause_causes", json!([]))
        || source["recovery_authorizations"]
            != retained(private, "recovery_authorizations", json!([]))
        || source["funding_status"]
            != json!({"observation":retained(runtime,"funding_observation",Value::Null),"error":retained(runtime,"funding_observation_error",Value::Null),"lost":runtime["funding_confirmation_lost"]==true,"risk_round":retained(runtime,"funding_confirmation_risk_round",Value::Null)})
    {
        return Err(invalid());
    }
    let watch = &source["current_watch"];
    let round = number(&watch["round"])?;
    if number(&watch["checked_at_utc"])? > at {
        return Err(invalid());
    }
    for c in array(&source["pause_causes"], 24)? {
        if number(&c["round"])? > round || number(&c["observed_at_utc"])? > at {
            return Err(invalid());
        }
    }
    let frozen = &private["frozen_funding"];
    let request = parse(text(&frozen["request_json"])?)?;
    let own = if state["role"] == "Initiator" {
        "first"
    } else {
        "second"
    };
    let peer = if own == "first" { "second" } else { "first" };
    let mut notices = Vec::new();
    if let Some(v) = private.get("private_peer_funding_notice") {
        notices.push(parse(text(&v["inner_event_json"])?)?);
    }
    if own == "second" {
        notices.push(request["first_notice"].clone());
    }
    if let Some(v) = private.get("first_reveal_exposure") {
        notices.push(
            parse(text(&v["record"]["signature_record"]["risk_request_json"])?)?["second_notice"]
                .clone(),
        );
    }
    let notice = notices.first().ok_or_else(invalid)?;
    if notices.iter().any(|v| v != notice)
        || notice["payload"]["ready_events"]
            != json!([
                request["funding"]["initiator_ready"],
                request["funding"]["participant_ready"]
            ])
    {
        return Err(invalid());
    }
    fields(&source["bindings"], &["first", "second"])?;
    fields(&source["contracts"], &["first", "second"])?;
    let expected_own = json!({"type":"frozen","request_json":frozen["request_json"],"frozen_at_utc":frozen["frozen_at_utc"]});
    let expected_peer = json!({"type":"notice","leg":peer,"event":notice});
    for name in ["first", "second"] {
        let binding = text(&source["bindings"][name])?;
        if parse(binding)?
            != if name == own {
                expected_own.clone()
            } else {
                expected_peer.clone()
            }
        {
            return Err(invalid());
        }
        let contract = parse(
            &crate::recovery_contract::validate_browser_recovery_binding(
                context,
                actor,
                binding,
                &at.to_string(),
            )?,
        )?;
        if contract != source["contracts"][name]
            || contract["leg"] != name
            || contract["outpoint_txid"] != review[name]["outpoint_txid"]
            || contract["outpoint_vout"] != review[name]["outpoint_vout"]
            || contract["chain_profile"] != review[name]["profile"]
        {
            return Err(invalid());
        }
    }
    for (prefix, key) in [
        ("funding_confirmation_", "funding_confirmations"),
        ("funding_spend_", "funding_spends"),
    ] {
        let count = private
            .as_object()
            .ok_or_else(invalid)?
            .keys()
            .filter(|k| k.starts_with(prefix))
            .count();
        if count > 256 {
            return Err(invalid());
        }
        let mut values = Vec::new();
        for i in 1..=count {
            let name = format!("{prefix}{i}");
            let v = private.get(&name).ok_or_else(invalid)?;
            values.push(if key == "funding_confirmations" {
                fields(v, &["format", "observation"])?;
                if v["format"] != "purity-browser-funding-confirmation-v1" {
                    return Err(invalid());
                }
                json!({"source":name,"observation":v["observation"]})
            } else {
                if parse(&crate::funding::validate_frozen_browser_spend(
                    context,
                    text(&frozen["request_json"])?,
                    actor,
                    text(&frozen["frozen_at_utc"])?,
                    &v.to_string(),
                )?)? != *v
                {
                    return Err(invalid());
                }
                json!({"source":name,"record":v})
            });
        }
        if source[key] != json!(values) {
            return Err(invalid());
        }
    }
    let history = json!({"first":Projection::new(&source,"first")?.finish(&source)?,"second":Projection::new(&source,"second")?.finish(&source)?});
    if review["recorded_history_digest"]
        != digest(
            "Purity/BrowserSettlementRecordedHistory/v1",
            &json!({"context_id":review["context_id"],"local_author_pubkey":actor,"history":history}),
        )?
    {
        return Err(invalid());
    }
    Ok(BoundSource {
        expires,
        summary: json!({"format":"purity-browser-native-settlement-source-v1","trade_id":source["trade_id"],"agreement_id":source["agreement_id"],"local_author_pubkey":actor,"role":state["role"],"journal_revision":source["journal_revision"],"writer_epoch":source["writer_epoch"],"state_digest":source["state_digest"],"source_digest":source["source_digest"],"history":history,"checked_at_utc":source["checked_at_utc"],"expires_at_utc":source["expires_at_utc"],"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}),
    })
}
struct Projection {
    name: String,
    contract: Value,
    at: u64,
    tips: Vec<Value>,
    tip_indices: BTreeMap<String, usize>,
    works: BTreeMap<String, (Value, Value)>,
    anchors: Vec<Value>,
    anchor_indices: BTreeMap<String, usize>,
    unanchored: BTreeSet<String>,
    fault: bool,
}
impl Projection {
    fn new(s: &Value, name: &str) -> Result<Self, JsValue> {
        Ok(Self {
            name: name.into(),
            contract: s["contracts"][name].clone(),
            at: number(&s["checked_at_utc"])?,
            tips: Vec::new(),
            tip_indices: BTreeMap::new(),
            works: BTreeMap::new(),
            anchors: Vec::new(),
            anchor_indices: BTreeMap::new(),
            unanchored: BTreeSet::new(),
            fault: false,
        })
    }
    fn tip(&mut self, v: &Value, short: bool) -> Result<Value, JsValue> {
        let t = json!({"tip_hash":v["tip_hash"],"tip_height":v[if short{"height"}else{"tip_height"}],"tip_chainwork":v[if short{"chainwork"}else{"tip_chainwork"}],"observed_at_utc":v["observed_at_utc"]});
        hash(&t["tip_hash"])?;
        hash(&t["tip_chainwork"])?;
        number(&t["tip_height"])?;
        if number(&t["observed_at_utc"])? > self.at {
            return Err(invalid());
        }
        let id = text(&t["tip_hash"])?;
        let work = (t["tip_height"].clone(), t["tip_chainwork"].clone());
        if self.works.get(id).is_some_and(|old| *old != work) {
            return Err(invalid());
        }
        self.works.insert(id.into(), work);
        let key = format!("{id}:{}", text(&t["observed_at_utc"])?);
        if let Some(i) = self.tip_indices.get(&key) {
            self.tips[*i] = t.clone();
        } else {
            if self.tips.len() == 256 {
                return Err(invalid());
            }
            self.tip_indices.insert(key, self.tips.len());
            self.tips.push(t.clone());
        }
        Ok(t)
    }
    fn anchor(&mut self, v: &Value, t: &Value) -> Result<(), JsValue> {
        hash(&v["txid"])?;
        hash(&v["block_hash"])?;
        if number(&v["height"])? == 0 || number(&v["height"])? > number(&t["tip_height"])? {
            return Err(invalid());
        }
        let key = format!(
            "{}:{}:{}:{}",
            text(&v["txid"])?,
            text(&v["block_hash"])?,
            text(&t["tip_hash"])?,
            text(&t["observed_at_utc"])?
        );
        let a = json!({"spending_txid":v["txid"],"spending_block":v["block_hash"],"spending_height":v["height"],"tip":t});
        if let Some(i) = self.anchor_indices.get(&key) {
            if self.anchors[*i]["spending_height"] != v["height"] {
                return Err(invalid());
            }
            self.anchors[*i] = a;
        } else {
            if self.anchors.len() == 256 {
                return Err(invalid());
            }
            self.anchor_indices.insert(key, self.anchors.len());
            self.anchors.push(a);
        }
        Ok(())
    }
    fn matches(&self, v: &Value) -> bool {
        v["txid"] == self.contract["outpoint_txid"] && v["vout"] == self.contract["outpoint_vout"]
    }
    fn output(&mut self, v: &Value, t: &Value) -> Result<(), JsValue> {
        if self.matches(v) {
            if let Some(s) = v.get("spend").filter(|v| !v.is_null()) {
                self.anchor(s, t)?;
            }
        }
        Ok(())
    }
    fn observation(&mut self, v: &Value) -> Result<(), JsValue> {
        if v["profile"] != self.contract["chain_profile"] {
            return Err(invalid());
        }
        let t = self.tip(v, false)?;
        if let Some(matches) = v.get("matches") {
            for out in array(matches, 256)? {
                self.output(out, &t)?;
            }
        }
        if let Some(out) = v.get("funding").filter(|v| !v.is_null()) {
            self.output(out, &t)?;
            if let Some(s) = v.get("spend").filter(|v| !v.is_null()) {
                if v["outpoint_txid"] != self.contract["outpoint_txid"]
                    || v["outpoint_vout"] != self.contract["outpoint_vout"]
                {
                    return Err(invalid());
                }
                self.anchor(s, &t)?;
            }
        }
        Ok(())
    }
    fn causes(&mut self, values: &Value) -> Result<(), JsValue> {
        for c in array(values, 24)? {
            if (c["leg"].is_null() || c["leg"] == self.name)
                && matches!(
                    c["reason"].as_str(),
                    Some(
                        "CHAIN_REORG"
                            | "CHAIN_READ_FAILED"
                            | "FUNDING_CONFIRMATION_LOST"
                            | "LEGACY_UNKNOWN"
                    )
                )
            {
                self.fault = true;
            }
        }
        Ok(())
    }
    fn watch(&mut self, v: &Value, causes: &Value) -> Result<(), JsValue> {
        let c = &v["legs"][&self.name];
        if c["chain_profile"] != self.contract["chain_profile"]
            || c["script_pubkey"] != self.contract["script_pubkey"]
        {
            return Err(invalid());
        }
        if v["paused"] == true && array(causes, 24)?.is_empty()
            || !c["error"].is_null()
            || c["reorg_seen"] == true
        {
            self.fault = true;
        }
        if !c["last"].is_null() {
            self.observation(&c["last"])?;
        }
        for spend in array(&c["known_spends"], 256)? {
            if spend["outpoint_txid"] != self.contract["outpoint_txid"]
                || spend["outpoint_vout"] != self.contract["outpoint_vout"]
            {
                continue;
            }
            if let Some(t) = spend.get("first_tip") {
                let t = self.tip(t, false)?;
                self.anchor(spend, &t)?;
            } else {
                hash(&spend["txid"])?;
                hash(&spend["block_hash"])?;
                self.unanchored.insert(format!(
                    "{}:{}",
                    text(&spend["txid"])?,
                    text(&spend["block_hash"])?
                ));
            }
        }
        self.causes(causes)
    }
    fn finish(mut self, s: &Value) -> Result<Value, JsValue> {
        self.watch(&s["current_watch"], &s["pause_causes"])?;
        for record in array(&s["recovery_authorizations"], 128)? {
            let b = &record["body"];
            let review = if b["kind"] == "browser-watch-resume-authorization-v1" {
                self.watch(
                    &b["watch_review"]["preserved_watch"],
                    &b["watch_review"]["pause_causes"],
                )?;
                let chain = &b["risk"]["chains"][&self.name];
                self.tip(&chain["tip"], true)?;
                self.observation(&chain["discovery"])?;
                &b["watch_review"]["review"]
            } else {
                &b["review"]
            };
            let c = &review["chains"][&self.name];
            self.tip(&c["tip"], true)?;
            self.observation(&c["candidate_scan"])?;
            if review["format"] == "purity-browser-recovery-review-v1" {
                self.observation(&c["contract"])?;
                self.tip(&c["pool_contract"], false)?;
            } else {
                self.observation(&c["script"])?;
            }
        }
        let own = if s["role"] == "Initiator" {
            "first"
        } else {
            "second"
        };
        if self.name == own {
            for c in array(&s["funding_confirmations"], 256)? {
                self.observation(&c["observation"])?;
            }
            for c in array(&s["funding_spends"], 256)? {
                self.observation(&c["record"]["funding_observation"])?;
            }
            if !s["funding_status"]["observation"].is_null() {
                self.observation(&s["funding_status"]["observation"])?;
            }
            if !s["funding_status"]["error"].is_null() || s["funding_status"]["lost"] == true {
                self.fault = true;
            }
        }
        Ok(
            json!({"anchors":self.anchors,"prior_tip":null,"prior_tips":self.tips,"prior_reorg_depth":"0","observation_fault":self.fault,"unanchored_spend_count":self.unanchored.len().to_string()}),
        )
    }
}
