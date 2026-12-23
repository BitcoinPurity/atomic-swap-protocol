use crate::history_input::{HistoryInput, VerifiedBaseHistory};
use crate::{
    funding::validate_frozen_browser_funding,
    funding_fees::{build_browser_funding_fee, finalize_browser_funding_fee},
    recovery_authorization::{counter, fields, hash, number},
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use wasm_bindgen::JsValue;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser cancellation journal source")
}
fn text(value: &Value) -> Result<&str, JsValue> {
    value.as_str().ok_or_else(invalid)
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    if raw.len() > 8_388_608 {
        return Err(invalid());
    }
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
fn digest(tag: &str, value: &Value) -> Result<String, JsValue> {
    purity_wire::digest(tag, value).map_err(|_| invalid())
}
fn array(value: &Value, max: usize) -> Result<&Vec<Value>, JsValue> {
    let a = value.as_array().ok_or_else(invalid)?;
    if a.len() > max {
        return Err(invalid());
    }
    Ok(a)
}
fn retained(value: &Value, key: &str, fallback: Value) -> Value {
    value.get(key).cloned().unwrap_or(fallback)
}

fn money_key(key: &str) -> bool {
    [
        "frozen_",
        "queued_",
        "funding_",
        "refund_",
        "first_redeem_",
        "second_redeem_",
        "cancel_",
        "cpfp_",
        "emergency_refund",
        "participant_redeem",
        "initiator_redeem",
    ]
    .iter()
    .any(|prefix| key.starts_with(prefix))
}

fn money_history(snapshot: &Value, initiator: bool) -> Result<(), JsValue> {
    let private = &snapshot["private_material"];
    for key in private
        .as_object()
        .ok_or_else(invalid)?
        .keys()
        .filter(|key| money_key(key))
    {
        let sequential = [
            "funding_attempt_",
            "funding_confirmation_",
            "funding_spend_",
            "refund_attempt_",
            "first_redeem_attempt_",
        ]
        .iter()
        .any(|prefix| {
            key.strip_prefix(prefix).is_some_and(|suffix| {
                suffix
                    .parse::<u64>()
                    .is_ok_and(|n| n > 0 && n.to_string() == suffix)
            })
        });
        if !(sequential
            || (initiator
                && [
                    "initiator_redeems",
                    "initiator_redeem_attempts",
                    "initiator_redeem_deliveries",
                ]
                .contains(&key.as_str()))
            || [
                "frozen_funding",
                "queued_funding",
                "queued_refund",
                "queued_first_redeem",
                "first_reveal_exposure",
                "funding_fee_candidates",
                "funding_fee_termination",
                "funding_fee_attempts",
                "funding_fee_deliveries",
                "emergency_refunds",
                "emergency_refund_attempts",
                "emergency_refund_deliveries",
                "participant_redeems",
                "participant_redeem_attempts",
                "participant_redeem_deliveries",
            ]
            .contains(&key.as_str()))
        {
            return Err(invalid());
        }
    }
    for key in snapshot["runtime"]
        .as_object()
        .ok_or_else(invalid)?
        .keys()
        .filter(|key| money_key(key))
    {
        if ![
            "funding_deliveries",
            "funding_observation",
            "funding_observation_error",
            "funding_confirmation_lost",
            "funding_confirmation_risk_round",
            "refund_deliveries",
            "first_redeem_deliveries",
        ]
        .contains(&key.as_str())
        {
            return Err(invalid());
        }
    }
    let mut known = BTreeMap::new();
    let mut add = |record: &Value, kind: &str, prefix: &str| -> Result<(), JsValue> {
        hash(&record["txid"])?;
        let raw = text(&record["signed_tx_hex"])?;
        let tx = crate::transactions::transaction(raw)?;
        if tx.compute_txid().to_string() != text(&record["txid"])?
            || tx.compute_wtxid().to_string() != text(&record["wtxid"])?
        {
            return Err(invalid());
        }
        let id = format!("{prefix}:{}", text(&record["txid"])?);
        let tuple = (id, kind.to_owned(), raw.to_owned());
        if let Some(previous) = known.insert(text(&record["txid"])?.to_owned(), tuple.clone()) {
            if previous != tuple {
                return Err(invalid());
            }
        }
        if known.len() > 1024 {
            return Err(invalid());
        }
        Ok(())
    };
    add(&private["frozen_funding"], "BROADCAST_FUNDING", "funding")?;
    for (key, kind, prefix) in [
        ("queued_refund", "BROADCAST_REFUND", "refund"),
        ("queued_first_redeem", "BROADCAST_REDEEM", "redeem"),
    ] {
        if let Some(v) = private.get(key) {
            add(&v["record"], kind, prefix)?;
        }
    }
    for (key, kind, prefix) in [
        ("emergency_refunds", "BROADCAST_REFUND", "refund"),
        (
            "participant_redeems",
            "BROADCAST_SECOND_REDEEM",
            "second-redeem",
        ),
    ] {
        for v in array(&retained(private, key, json!([])), 128)? {
            add(
                if key == "emergency_refunds" {
                    &v["body"]["record"]
                } else {
                    &v["record"]
                },
                kind,
                prefix,
            )?;
        }
    }
    if initiator {
        for v in array(&retained(private, "initiator_redeems", json!([])), 128)? {
            add(&v["record"], "BROADCAST_REDEEM", "redeem")?;
        }
    }
    for v in array(&retained(private, "funding_fee_candidates", json!([])), 128)? {
        let cpfp = v["review"]["kind"] == "CPFP";
        add(
            &v["record"],
            if cpfp {
                "BROADCAST_CPFP"
            } else {
                "BROADCAST_CANCEL"
            },
            if cpfp { "cpfp" } else { "cancel" },
        )?;
    }
    for action in array(&snapshot["outbox"], 2048)? {
        if text(&action["kind"])?.starts_with("BROADCAST_") {
            fields(action, &["action_id", "kind", "payload", "acknowledged"])?;
            let (id, kind, raw) = known
                .get(text(&action["payload"]["txid"])?)
                .ok_or_else(invalid)?;
            if action["action_id"] != *id
                || action["kind"] != *kind
                || !action["acknowledged"].is_boolean()
                || action["payload"]
                    != json!({"type":kind,"txid":action["payload"]["txid"],"raw_hex":raw})
            {
                return Err(invalid());
            }
        }
    }
    Ok(())
}

pub(super) fn validate_histories(
    snapshot: &Value,
    revision: &str,
    epoch: &str,
    initiator: bool,
) -> Result<(), JsValue> {
    let private = &snapshot["private_material"];
    let runtime = &snapshot["runtime"];
    let agreements = crate::transactions::AgreementScope::new();
    let base =
        VerifiedBaseHistory::new_with_agreements(snapshot, revision, epoch, Some(&agreements))?;
    crate::funding_history::validate_with_agreements(
        HistoryInput::Parsed(snapshot),
        revision,
        epoch,
        Some(&agreements),
    )?;
    if private
        .as_object()
        .ok_or_else(invalid)?
        .keys()
        .any(|key| key.starts_with("funding_fee_"))
    {
        crate::funding_fee_history::validate_history(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
        )?;
    }
    let private_fields = private.as_object().ok_or_else(invalid)?;
    let runtime_fields = runtime.as_object().ok_or_else(invalid)?;
    if private_fields
        .keys()
        .any(|key| key == "queued_refund" || key.starts_with("refund_attempt_"))
        || runtime_fields.contains_key("refund_deliveries")
    {
        crate::refund_history::validate_ordinary_history(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
        )?;
    }
    if private_fields
        .keys()
        .any(|key| key.starts_with("emergency_refund"))
    {
        crate::refund_history::validate_emergency_history(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
        )?;
    }
    if private_fields.keys().any(|key| {
        key == "first_reveal_exposure"
            || key == "queued_first_redeem"
            || key.starts_with("first_redeem_attempt_")
    }) || runtime_fields.contains_key("first_redeem_deliveries")
    {
        crate::reveal_history::validate_history(HistoryInput::Parsed(snapshot), revision, epoch)?;
    }
    if private_fields
        .keys()
        .any(|key| key.starts_with("participant_redeem"))
    {
        crate::public_redeem_history::validate_history(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
            false,
        )?;
    }
    if [
        "managed_refunds",
        "inventory_resolution",
        "negotiation_binding",
    ]
    .iter()
    .any(|key| private.get(*key).is_some())
    {
        crate::preserved_metadata::validate_history(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
        )?;
    }
    if initiator
        && private_fields
            .keys()
            .any(|key| key.starts_with("initiator_redeem"))
    {
        crate::public_redeem_history::validate_history(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
            true,
        )?;
    }
    if [private, runtime].iter().any(|section| {
        section.get("peer_receipt_proposals").is_some()
            || section.get("receipt_proposal_sources").is_some()
    }) {
        crate::receipt_intake::validate_with_base(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
            Some(&base),
        )?;
    }
    if [private, runtime].iter().any(|section| {
        [
            "local_receipt_proposals",
            "receipt_send_attempts",
            "receipt_send_deliveries",
        ]
        .iter()
        .any(|k| section.get(*k).is_some())
    }) || snapshot["outbox"]
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v["kind"] == "RECEIPT_PROPOSE"))
    {
        crate::local_receipt::validate_with_base(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
            Some(&base),
        )?;
    }
    if [private, runtime].iter().any(|section| {
        [
            "local_public_receipts",
            "public_receipt_publications",
            "public_receipt_send_attempts",
            "public_receipt_send_outcomes",
            "peer_public_receipts",
            "public_receipt_sources",
        ]
        .iter()
        .any(|k| section.get(*k).is_some())
    }) || snapshot["outbox"]
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v["kind"] == "TRADE_RECEIPT"))
    {
        crate::public_receipt_signature::validate_with_base(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
            Some(&base),
        )?;
    }
    money_history(snapshot, initiator)?;
    Ok(())
}

pub(super) struct BoundSource {
    pub summary: Value,
    pub expires: u64,
}
impl BoundSource {
    pub fn check_binding(&self, binding: &Value, now: u64) -> Result<(), JsValue> {
        if now < number(&self.summary["checked_at_utc"])? || now > self.expires {
            return Err(invalid());
        }
        for (source, target) in [
            ("journal_revision", "swap_revision"),
            ("writer_epoch", "writer_epoch"),
            ("state_digest", "state_digest"),
            ("source_digest", "source_digest"),
        ] {
            if self.summary[source] != binding[target] {
                return Err(invalid());
            }
        }
        Ok(())
    }
}

pub(super) fn bind(
    snapshot_json: &str,
    source_json: &str,
    original_request: &str,
    review: &Value,
    now: u64,
) -> Result<BoundSource, JsValue> {
    let snapshot = parse(snapshot_json)?;
    let source = parse(source_json)?;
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
            "source_digest",
            "checked_at_utc",
            "expires_at_utc",
            "candidate_context",
            "local_leg",
            "profile",
            "request_json",
            "current_watch",
            "recovery_authorizations",
            "funding_confirmations",
            "funding_spends",
            "funding_status",
            "funding_fee_termination",
            "funding_fee_candidates",
            "funding_fee_attempts",
            "funding_fee_deliveries",
            "preserved_state",
            "pause_causes",
            "funds_authorized",
            "broadcast_authorized",
            "secret_exposure_authorized",
            "recovery_reactivated",
            "inventory_release_authorized",
            "receipt_authorized",
        ],
    )?;
    let revision = counter(&source["journal_revision"])?;
    let epoch = counter(&source["writer_epoch"])?;
    let at = number(&source["checked_at_utc"])?;
    let expires = number(&source["expires_at_utc"])?;
    if at.checked_add(30) != Some(expires) || now < at || now > expires {
        return Err(invalid());
    }
    let mut unhashed = source.clone();
    unhashed
        .as_object_mut()
        .ok_or_else(invalid)?
        .remove("source_digest");
    if source["source_digest"] != digest("Purity/BrowserCancellationSourceCatalogue/v1", &unhashed)?
        || source["state_digest"] != digest("Purity/LocalRecoveryState/v1", &snapshot)?
        || source["format"] != "purity-browser-cancellation-source-v1"
        || review["reorg_history"] != "verified_supplied_recorded_paths"
    {
        return Err(invalid());
    }
    let private = &snapshot["private_material"];
    let runtime = &snapshot["runtime"];
    private.as_object().ok_or_else(invalid)?;
    runtime.as_object().ok_or_else(invalid)?;
    let current_revision = revision.to_string();
    let current_epoch = epoch.to_string();
    validate_histories(&snapshot, &current_revision, &current_epoch, false)?;
    let state = &snapshot["state"];
    let context = text(&private["signed_context_json"])?;
    let actor = text(&private["local_author_pubkey"])?;
    let signed: crate::transactions::Context = crate::transactions::decode(context)?;
    let agreement = signed.agreement()?;
    let watch = &source["current_watch"];
    fields(
        watch,
        &[
            "format",
            "local_author_pubkey",
            "round",
            "paused",
            "checked_at_utc",
            "legs",
        ],
    )?;
    fields(&watch["legs"], &["first", "second"])?;
    let watch_round = number(&watch["round"])?;
    if watch["format"] != "purity-browser-watch-v1"
        || watch["local_author_pubkey"] != actor
        || number(&watch["checked_at_utc"])? > at
        || !watch["paused"].is_boolean()
        || runtime
            .get("funding_confirmation_lost")
            .is_some_and(|v| !v.is_boolean())
        || runtime
            .get("funding_confirmation_risk_round")
            .map(number)
            .transpose()?
            .is_some_and(|round| round > watch_round)
    {
        return Err(invalid());
    }
    for (name, leg) in [
        ("first", agreement.validated().first()),
        ("second", agreement.validated().second()),
    ] {
        let current = &watch["legs"][name];
        fields(
            current,
            &[
                "chain_profile",
                "script_pubkey",
                "birthday_height",
                "birthday_block_hash",
                "last",
                "known_outputs",
                "known_spends",
                "error",
                "reorg_seen",
            ],
        )?;
        if current["chain_profile"] != leg.chain_profile
            || current["script_pubkey"] != hex::encode(leg.htlc.script_pubkey().as_bytes())
            || current["birthday_height"] != "1"
            || !current["reorg_seen"].is_boolean()
            || !current["error"].is_null() && current["error"] != "CHAIN_READ_FAILED"
        {
            return Err(invalid());
        }
        if !current["birthday_block_hash"].is_null() {
            hash(&current["birthday_block_hash"])?;
        }
    }
    let mut causes = BTreeSet::new();
    for cause in array(&source["pause_causes"], 24)? {
        fields(
            cause,
            &["reason", "leg", "round", "observed_at_utc", "tip_hash"],
        )?;
        let reason = text(&cause["reason"])?;
        if !matches!(
            reason,
            "LOCAL_ABORT"
                | "PEER_ABORT"
                | "CHAIN_READ_FAILED"
                | "CHAIN_REORG"
                | "RECOVERY_ISOLATION"
                | "LEGACY_UNKNOWN"
                | "FUNDING_TERMINATED"
                | "FUNDING_CONFIRMATION_LOST"
                | "UNAGREED_SPEND"
        ) || !matches!(cause["leg"].as_str(), Some("first" | "second"))
            && !cause["leg"].is_null()
            || number(&cause["round"])? > watch_round
            || number(&cause["observed_at_utc"])? > at
            || cause["leg"].is_null() && !cause["tip_hash"].is_null()
            || matches!(
                reason,
                "LOCAL_ABORT"
                    | "PEER_ABORT"
                    | "RECOVERY_ISOLATION"
                    | "LEGACY_UNKNOWN"
                    | "FUNDING_TERMINATED"
            ) && !cause["leg"].is_null()
            || matches!(
                reason,
                "CHAIN_READ_FAILED" | "FUNDING_CONFIRMATION_LOST" | "UNAGREED_SPEND"
            ) && cause["leg"].is_null()
            || !causes.insert((reason.to_owned(), cause["leg"].clone().to_string()))
        {
            return Err(invalid());
        }
        if !cause["tip_hash"].is_null() {
            hash(&cause["tip_hash"])?;
        }
    }
    let control =
        crate::state::BrowserSwapState::recover(context, actor, &runtime["control"].to_string())?;
    let recovered = parse(&control.snapshot())?;
    for k in [
        "role",
        "ready_sent",
        "peer_ready",
        "watch_installed",
        "funding_released",
        "secret_exposure_possible",
        "settled",
    ] {
        if recovered["state"][k] != state[k] {
            return Err(invalid());
        }
    }
    fields(
        state,
        &[
            "role",
            "ready_sent",
            "peer_ready",
            "watch_installed",
            "funding_released",
            "secret_exposure_possible",
            "settled",
            "recovery_only",
        ],
    )?;
    if !state["recovery_only"].is_boolean()
        || [
            "ready_sent",
            "peer_ready",
            "watch_installed",
            "funding_released",
        ]
        .iter()
        .any(|k| state[k] != true)
        || source["preserved_state"] != *state
        || source["role"] != state["role"]
        || source["local_author_pubkey"] != actor
        || source["local_author_pubkey"] != review["local_author_pubkey"]
        || source["local_leg"] != review["leg"]
        || source["profile"] != review["profile"]
    {
        return Err(invalid());
    }
    for k in ["trade_id", "agreement_id"] {
        if source[k] != snapshot[k] || source[k] != recovered[k] || source[k] != review[k] {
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
    let frozen = &private["frozen_funding"];
    let request = text(&frozen["request_json"])?;
    let frozen_at = text(&frozen["frozen_at_utc"])?;
    let checked = parse(&validate_frozen_browser_funding(
        context, request, actor, frozen_at,
    )?)?;
    for (k, v) in checked.as_object().ok_or_else(invalid)? {
        if frozen[k] != *v {
            return Err(invalid());
        }
    }
    let pair = &parse(request)?["funding"];
    let (local, peer) = if pair["initiator_ready"]["author_pubkey"] == actor {
        (&pair["initiator_ready"], &pair["participant_ready"])
    } else {
        (&pair["participant_ready"], &pair["initiator_ready"])
    };
    if parse(text(&runtime["local_ready_json"])?)? != *local
        || parse(text(&runtime["peer_ready_json"])?)? != *peer
    {
        return Err(invalid());
    }
    let candidates = array(&private["funding_fee_candidates"], 128)?;
    let mut previous = 0;
    let mut selected = None;
    let mut first_cancel = None;
    let mut seen = BTreeSet::new();
    for c in candidates {
        fields(c, &["review", "context", "record", "signatures"])?;
        let r = &c["review"];
        fields(
            r,
            &[
                "format",
                "trade_id",
                "agreement_id",
                "local_author_pubkey",
                "leg",
                "journal_revision",
                "writer_epoch",
                "state_digest",
                "nonce",
                "kind",
                "termination",
                "quote",
                "input_locators",
                "fee_policy",
                "max_quote_age_seconds",
                "min_fee_increment_sat",
                "reviewed_at_utc",
                "expires_at_utc",
            ],
        )?;
        let cr = counter(&r["journal_revision"])?;
        let ce = counter(&r["writer_epoch"])?;
        hash(&r["state_digest"])?;
        hash(&r["nonce"])?;
        if cr <= previous
            || cr >= revision
            || ce > epoch
            || r["trade_id"] != source["trade_id"]
            || r["agreement_id"] != source["agreement_id"]
            || r["local_author_pubkey"] != actor
            || r["leg"] != source["local_leg"]
            || r["format"] != "purity-browser-funding-fee-review-v1"
            || c["context"] != digest("Purity/BrowserFundingFeeCandidate/v1", r)?
            || !seen.insert(text(&c["context"])?.to_owned())
            || number(&r["reviewed_at_utc"])? > at
            || number(&r["reviewed_at_utc"])? > number(&r["expires_at_utc"])?
            || !(1..=30).contains(&number(&r["max_quote_age_seconds"])?)
            || number(&r["expires_at_utc"])? - number(&r["reviewed_at_utc"])?
                > number(&r["max_quote_age_seconds"])?
            || r["kind"] == "CPFP" && (first_cancel.is_some() || !r["termination"].is_null())
            || r["kind"] == "CANCEL"
                && !matches!(
                    r["termination"].as_str(),
                    Some("LOCAL_ABORT" | "CUTOFF_PASSED")
                )
        {
            return Err(invalid());
        }
        let parameters = &c["record"]["parameters"];
        let built = parse(&build_browser_funding_fee(
            context,
            request,
            actor,
            frozen_at,
            &parameters.to_string(),
        )?)?;
        let finalized = parse(&finalize_browser_funding_fee(
            context,
            request,
            actor,
            frozen_at,
            &parameters.to_string(),
            text(&built["unsigned_tx_hex"])?,
            &c["signatures"].to_string(),
        )?)?;
        if finalized != c["record"] || parameters["kind"] != r["kind"] {
            return Err(invalid());
        }
        if r["kind"] == "CANCEL" && first_cancel.is_none() {
            first_cancel = Some(c);
        }
        if c["context"] == source["candidate_context"] {
            if r["kind"] != "CANCEL" || selected.is_some() {
                return Err(invalid());
            }
            selected = Some(c);
        }
        previous = cr;
    }
    let selected = selected.ok_or_else(invalid)?;
    let first_cancel = first_cancel.ok_or_else(invalid)?;
    let exact_request = json!({"context_json":context,"local_author_pubkey":actor,"frozen_request_json":request,"frozen_at_utc":frozen_at,"candidate":selected["record"],"signatures":selected["signatures"]});
    if parse(text(&source["request_json"])?)? != exact_request
        || parse(original_request)? != exact_request
        || private["funding_fee_termination"]
            != json!({"format":"purity-browser-funding-fee-termination-v1","candidate_context":first_cancel["context"],"reason":first_cancel["review"]["termination"],"terminated_at_utc":first_cancel["review"]["reviewed_at_utc"]})
    {
        return Err(invalid());
    }
    for (s, p, fallback) in [
        ("current_watch", "watch", Value::Null),
        ("pause_causes", "watch_pause_causes", json!([])),
    ] {
        if source[s] != retained(runtime, p, fallback) {
            return Err(invalid());
        }
    }
    for k in [
        "recovery_authorizations",
        "funding_fee_candidates",
        "funding_fee_attempts",
        "funding_fee_deliveries",
    ] {
        if source[k] != retained(private, k, json!([])) {
            return Err(invalid());
        }
    }
    if source["funding_fee_termination"] != private["funding_fee_termination"]
        || source["funding_status"]
            != json!({"observation":retained(runtime,"funding_observation",Value::Null),"error":retained(runtime,"funding_observation_error",Value::Null),"lost":runtime["funding_confirmation_lost"]==true,"risk_round":retained(runtime,"funding_confirmation_risk_round",Value::Null)})
    {
        return Err(invalid());
    }
    for (prefix, name) in [
        ("funding_confirmation_", "funding_confirmations"),
        ("funding_spend_", "funding_spends"),
    ] {
        let keys: Vec<_> = private
            .as_object()
            .ok_or_else(invalid)?
            .keys()
            .filter(|k| k.starts_with(prefix))
            .collect();
        if keys.len() > 256 {
            return Err(invalid());
        }
        let mut projected = Vec::new();
        for i in 1..=keys.len() {
            let key = format!("{prefix}{i}");
            let value = private.get(&key).ok_or_else(invalid)?;
            projected.push(if name == "funding_confirmations" {
                fields(value, &["format", "observation"])?;
                if value["format"] != "purity-browser-funding-confirmation-v1" {
                    return Err(invalid());
                }
                json!({"source":key,"observation":value["observation"]})
            } else {
                if parse(&crate::funding::validate_frozen_browser_spend(
                    context,
                    request,
                    actor,
                    frozen_at,
                    &value.to_string(),
                )?)? != *value
                {
                    return Err(invalid());
                }
                json!({"source":key,"record":value})
            });
        }
        if source[name] != json!(projected) {
            return Err(invalid());
        }
    }
    for record in array(&source["recovery_authorizations"], 128)? {
        let validated = if record["body"]["kind"] == "browser-watch-resume-authorization-v1" {
            crate::watch_authorization::validate(context, actor, &record.to_string())?
        } else {
            crate::recovery_authorization::validate(context, actor, &record.to_string())?
        };
        let historical = if record["body"]["kind"] == "browser-watch-resume-authorization-v1" {
            &record["body"]["watch_review"]["review"]
        } else {
            &record["body"]["review"]
        };
        if validated != *record
            || counter(&historical["journal_revision"])? >= revision
            || counter(&historical["writer_epoch"])? > epoch
        {
            return Err(invalid());
        }
    }
    let history = Projection::new(&source)?.finish(&source)?;
    if review["recorded_history_digest"]
        != digest(
            "Purity/BrowserCancellationRecordedHistory/v1",
            &json!({"context_id":review["context_id"],"source_digest":review["source_digest"],"history":history}),
        )?
    {
        return Err(invalid());
    }
    Ok(BoundSource {
        expires,
        summary: json!({"format":"purity-browser-native-cancellation-source-v1","trade_id":source["trade_id"],"agreement_id":source["agreement_id"],"local_author_pubkey":actor,"journal_revision":source["journal_revision"],"writer_epoch":source["writer_epoch"],"state_digest":source["state_digest"],"source_digest":source["source_digest"],"candidate_context":source["candidate_context"],"history":history,"checked_at_utc":source["checked_at_utc"],"expires_at_utc":source["expires_at_utc"],"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false}),
    })
}

struct Projection {
    own: String,
    profile: Value,
    script: Value,
    at: u64,
    original: Value,
    roots: BTreeSet<String>,
    tips: Vec<Value>,
    tip_indices: BTreeMap<String, usize>,
    works: BTreeMap<String, (Value, Value)>,
    anchors: Vec<Value>,
    anchor_indices: BTreeMap<String, usize>,
    unanchored: BTreeSet<String>,
    fault: bool,
}
impl Projection {
    fn new(source: &Value) -> Result<Self, JsValue> {
        let own = text(&source["local_leg"])?.to_owned();
        let request = parse(text(&source["request_json"])?)?;
        let original = request["candidate"]["frozen_funding_txid"].clone();
        hash(&original)?;
        let mut roots = BTreeSet::from([text(&original)?.to_owned()]);
        for c in array(&source["funding_fee_candidates"], 128)? {
            if c["review"]["kind"] == "CANCEL" {
                hash(&c["record"]["txid"])?;
                roots.insert(text(&c["record"]["txid"])?.to_owned());
            }
        }
        Ok(Self {
            script: source["current_watch"]["legs"][&own]["script_pubkey"].clone(),
            own,
            profile: source["profile"].clone(),
            at: number(&source["checked_at_utc"])?,
            original,
            roots,
            tips: Vec::new(),
            tip_indices: BTreeMap::new(),
            works: BTreeMap::new(),
            anchors: Vec::new(),
            anchor_indices: BTreeMap::new(),
            unanchored: BTreeSet::new(),
            fault: false,
        })
    }
    fn tip(&mut self, value: &Value, short: bool) -> Result<Value, JsValue> {
        let t = json!({"tip_hash":value["tip_hash"],"tip_height":value[if short {"height"} else {"tip_height"}],"tip_chainwork":value[if short {"chainwork"} else {"tip_chainwork"}],"observed_at_utc":value["observed_at_utc"]});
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
    fn anchor(
        &mut self,
        txid: &Value,
        block: &Value,
        height: &Value,
        tip: &Value,
    ) -> Result<(), JsValue> {
        hash(txid)?;
        hash(block)?;
        if !self.roots.contains(text(txid)?)
            || number(height)? == 0
            || number(height)? > number(&tip["tip_height"])?
        {
            return Err(invalid());
        }
        let key = format!(
            "{}:{}:{}:{}",
            text(txid)?,
            text(block)?,
            text(&tip["tip_hash"])?,
            text(&tip["observed_at_utc"])?
        );
        let a =
            json!({"spending_txid":txid,"spending_block":block,"spending_height":height,"tip":tip});
        if let Some(i) = self.anchor_indices.get(&key) {
            if self.anchors[*i]["spending_height"] != *height {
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
    fn funding(&mut self, value: &Value, tip: &Value) -> Result<(), JsValue> {
        if value["txid"] == self.original {
            self.anchor(
                &value["txid"],
                &value["creation_block_hash"],
                &value["creation_height"],
                tip,
            )?;
        }
        Ok(())
    }
    fn observation(&mut self, value: &Value) -> Result<(), JsValue> {
        if value["profile"] != self.profile {
            return Err(invalid());
        }
        let tip = self.tip(value, false)?;
        if let Some(matches) = value.get("matches") {
            for out in array(matches, 256)? {
                self.funding(out, &tip)?;
            }
        }
        if let Some(out) = value.get("funding").filter(|v| !v.is_null()) {
            self.funding(out, &tip)?;
        }
        Ok(())
    }
    fn watch(&mut self, value: &Value, causes: &Value) -> Result<(), JsValue> {
        let leg = &value["legs"][&self.own];
        let causes = array(causes, 256)?;
        if leg["chain_profile"] != self.profile
            || leg["script_pubkey"] != self.script
            || !value["paused"].is_boolean()
            || !leg["reorg_seen"].is_boolean()
        {
            return Err(invalid());
        }
        if value["paused"] == true && causes.is_empty()
            || !leg["error"].is_null()
            || leg["reorg_seen"] == true
        {
            self.fault = true;
        }
        if !leg["last"].is_null() {
            self.observation(&leg["last"])?;
        }
        for out in array(&leg["known_outputs"], 256)? {
            if out["txid"] == self.original {
                if let Some(first) = out.get("first_tip") {
                    let t = self.tip(first, false)?;
                    self.funding(out, &t)?;
                } else {
                    hash(&out["creation_block_hash"])?;
                    self.unanchored.insert(format!(
                        "{}:{}",
                        text(&out["txid"])?,
                        text(&out["creation_block_hash"])?
                    ));
                }
            }
        }
        for spend in array(&leg["known_spends"], 256)? {
            if let Some(first) = spend.get("first_tip") {
                self.tip(first, false)?;
            }
        }
        for cause in causes {
            if (cause["leg"].is_null() || cause["leg"] == self.own)
                && matches!(
                    cause["reason"].as_str(),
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
    fn finish(mut self, source: &Value) -> Result<Value, JsValue> {
        self.watch(&source["current_watch"], &source["pause_causes"])?;
        for record in array(&source["recovery_authorizations"], 128)? {
            let body = &record["body"];
            let review = if body["kind"] == "browser-watch-resume-authorization-v1" {
                self.watch(
                    &body["watch_review"]["preserved_watch"],
                    &body["watch_review"]["pause_causes"],
                )?;
                self.tip(&body["risk"]["chains"][&self.own]["tip"], true)?;
                self.observation(&body["risk"]["chains"][&self.own]["discovery"])?;
                &body["watch_review"]["review"]
            } else {
                &body["review"]
            };
            let chain = &review["chains"][&self.own];
            self.tip(&chain["tip"], true)?;
            let scan = &chain["candidate_scan"];
            let t = self.tip(scan, false)?;
            if scan["profile"] != self.profile {
                return Err(invalid());
            }
            for candidate in array(&scan["candidates"], 1024)? {
                if self.roots.contains(text(&candidate["txid"])?)
                    && candidate["status"]["state"] == "confirmed"
                {
                    self.anchor(
                        &candidate["txid"],
                        &candidate["status"]["block_hash"],
                        &candidate["status"]["height"],
                        &t,
                    )?;
                }
            }
            if review["format"] == "purity-browser-recovery-review-v1" {
                self.observation(&chain["contract"])?;
                self.tip(&chain["pool_contract"], false)?;
            } else {
                self.observation(&chain["script"])?;
            }
        }
        for record in array(&source["funding_confirmations"], 256)? {
            self.observation(&record["observation"])?;
        }
        for record in array(&source["funding_spends"], 256)? {
            self.observation(&record["record"]["funding_observation"])?;
        }
        let status = &source["funding_status"];
        if !status["observation"].is_null() {
            self.observation(&status["observation"])?;
        }
        if !status["error"].is_null() || status["lost"] == true {
            self.fault = true;
        }
        for key in ["funding_fee_candidates", "funding_fee_attempts"] {
            for value in array(&source[key], 128)? {
                let review = &value["review"];
                let mut tip = review["quote"]["tips"][&self.own].clone();
                tip.as_object_mut()
                    .ok_or_else(invalid)?
                    .insert("observed_at_utc".into(), review["reviewed_at_utc"].clone());
                self.tip(&tip, true)?;
            }
        }
        Ok(
            json!({"anchors":self.anchors,"prior_tip":null,"prior_tips":self.tips,"prior_reorg_depth":"0","observation_fault":self.fault,"unanchored_spend_count":self.unanchored.len().to_string()}),
        )
    }
}
