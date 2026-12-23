use crate::history_input::{HistoryInput, HistorySummary};
use crate::{
    recovery_authorization::{counter, fields, hash, number},
    state::BrowserSwapState,
    transactions::{decode, Context},
};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Native browser control history")
}
#[wasm_bindgen]
pub fn validate_browser_control_history(
    raw: &str,
    revision: &str,
    epoch: &str,
) -> Result<String, JsValue> {
    validate_history(HistoryInput::Raw(raw), revision, epoch)?.finish(invalid)
}
pub(super) fn validate_history<'a>(
    input: HistoryInput<'a>,
    revision: &str,
    epoch: &str,
) -> Result<HistorySummary<'a>, JsValue> {
    validate_with_agreements(input, revision, epoch, None)
}
pub(super) fn validate_with_agreements<'a>(
    input: HistoryInput<'a>,
    revision: &str,
    epoch: &str,
    agreements: Option<&crate::transactions::AgreementScope>,
) -> Result<HistorySummary<'a>, JsValue> {
    #[cfg(test)]
    crate::history_input::note_base_validation(true);
    let rev = number(&json!(revision))?;
    let ep = counter(&json!(epoch))?;
    if rev > 1_048_575 {
        return Err(invalid());
    }
    let parsed = input.read(|raw| {
        #[cfg(test)]
        crate::history_input::note_parse(raw);
        purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
    })?;
    let snapshot = parsed.as_ref();
    fields(
        snapshot,
        &[
            "trade_id",
            "agreement_id",
            "state",
            "private_material",
            "runtime",
            "outbox",
        ],
    )?;
    let private = snapshot["private_material"]
        .as_object()
        .ok_or_else(invalid)?;
    let runtime = snapshot["runtime"].as_object().ok_or_else(invalid)?;
    snapshot["outbox"].as_array().ok_or_else(invalid)?;
    let context = private
        .get("signed_context_json")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let actor = private
        .get("local_author_pubkey")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let initial = BrowserSwapState::new_with_agreements(context, actor, agreements)?;
    let meta: Value = decode(&initial.snapshot())?;
    let state = &snapshot["state"];
    let flags = [
        "ready_sent",
        "peer_ready",
        "watch_installed",
        "funding_released",
        "secret_exposure_possible",
        "settled",
        "recovery_only",
    ];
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
    if meta["trade_id"] != snapshot["trade_id"]
        || meta["agreement_id"] != snapshot["agreement_id"]
        || meta["state"]["role"] != state["role"]
        || flags.iter().any(|k| !state[k].is_boolean())
    {
        return Err(invalid());
    }
    if let Some(control) = runtime.get("control") {
        BrowserSwapState::recover_with_agreements(
            context,
            actor,
            &control.to_string(),
            agreements,
        )?;
        if control["state"]["role"] != state["role"]
            || flags
                .iter()
                .filter(|k| **k != "recovery_only")
                .any(|k| control["state"][k] != state[k])
            || control["state"]["recovery_only"] == true && state["recovery_only"] != true
        {
            return Err(invalid());
        }
    } else if flags
        .iter()
        .filter(|k| **k != "recovery_only")
        .any(|k| state[k] != false)
    {
        return Err(invalid());
    }

    if ["recovery_origin", "recovery_authorizations"]
        .iter()
        .any(|key| runtime.contains_key(*key))
        || [
            "control",
            "watch",
            "watch_pause_causes",
            "watch_resume_context",
            "funding_confirmation_lost",
            "funding_confirmation_risk_round",
        ]
        .iter()
        .any(|key| private.contains_key(*key))
    {
        return Err(invalid());
    }
    let origin = private.get("recovery_origin");
    if let Some(o) = origin {
        fields(
            o,
            &["format", "source_revision", "source_epoch", "state_digest"],
        )?;
        hash(&o["state_digest"])?;
        let source_rev = number(&o["source_revision"])?;
        if o["format"] != "purity-browser-recovery-origin-v1"
            || source_rev > rev
            || counter(&o["source_epoch"])? > ep
            || state["funding_released"] == true && source_rev >= rev
        {
            return Err(invalid());
        }
    } else if state["recovery_only"] == true {
        return Err(invalid());
    }
    let history = private
        .get("recovery_authorizations")
        .map(|v| v.as_array().ok_or_else(invalid))
        .transpose()?;
    if history.is_some_and(|a| a.is_empty() || a.len() > 128)
        || origin.is_none() && history.is_some()
        || origin.is_some() && state["recovery_only"] == false && history.is_none()
    {
        return Err(invalid());
    }
    let mut previous_revision = 0;
    let mut previous_epoch = 0;
    let mut contexts = BTreeSet::new();
    let mut nonces = BTreeSet::new();
    let mut zero_origin_unfunded = false;
    let mut watch_count = 0;
    let mut latest_watch = None;
    for record in history.into_iter().flatten() {
        let watch = record["body"]["kind"] == "browser-watch-resume-authorization-v1";
        let checked = if watch {
            crate::watch_authorization::validate(context, actor, &record.to_string())?
        } else {
            crate::recovery_authorization::validate(context, actor, &record.to_string())?
        };
        if checked != *record || origin != Some(&record["body"]["origin"]) {
            return Err(invalid());
        }
        let review = if watch {
            &record["body"]["watch_review"]["review"]
        } else {
            &record["body"]["review"]
        };
        let recorded_rev = counter(&review["journal_revision"])?;
        let recorded_epoch = counter(&review["writer_epoch"])?;
        if recorded_rev >= rev
            || recorded_epoch > ep
            || recorded_rev <= previous_revision
            || recorded_epoch < previous_epoch
            || !contexts.insert(record["context"].as_str().ok_or_else(invalid)?.to_owned())
            || !nonces.insert(
                record["body"]["nonce"]
                    .as_str()
                    .ok_or_else(invalid)?
                    .to_owned(),
            )
            || [
                "ready_sent",
                "peer_ready",
                "watch_installed",
                "funding_released",
                "secret_exposure_possible",
            ]
            .iter()
            .any(|k| review["preserved_state"][k] == true && state[k] != true)
        {
            return Err(invalid());
        }
        previous_revision = recorded_rev;
        previous_epoch = recorded_epoch;
        zero_origin_unfunded |= review["format"] == "purity-browser-unfunded-recovery-review-v1";
        if watch {
            watch_count += 1;
            latest_watch = Some(record);
        }
    }
    if state["funding_released"] == true
        && origin.is_some_and(|o| o["source_revision"] == "0")
        && !zero_origin_unfunded
    {
        return Err(invalid());
    }

    let watch = runtime.get("watch");
    if let Some(value) = watch {
        let signed: Context = decode(context)?;
        let agreement = signed.agreement_with(agreements)?;
        let scripts = [
            json!(hex::encode(
                agreement
                    .validated()
                    .first()
                    .htlc
                    .script_pubkey()
                    .as_bytes()
            )),
            json!(hex::encode(
                agreement
                    .validated()
                    .second()
                    .htlc
                    .script_pubkey()
                    .as_bytes()
            )),
        ];
        crate::watch_authorization::watch_state(
            value,
            actor,
            agreement.validated().terms(),
            &scripts,
        )?;
    }
    let causes = runtime
        .get("watch_pause_causes")
        .map(|v| v.as_array().ok_or_else(invalid))
        .transpose()?;
    if causes.is_some_and(|a| a.len() > 24) {
        return Err(invalid());
    }
    let mut reasons = BTreeSet::new();
    for cause in causes.into_iter().flatten() {
        fields(
            cause,
            &["reason", "leg", "round", "observed_at_utc", "tip_hash"],
        )?;
        let reason = cause["reason"].as_str().ok_or_else(invalid)?;
        let leg = &cause["leg"];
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
        ) || !leg.is_null() && !matches!(leg.as_str(), Some("first" | "second"))
            || matches!(
                reason,
                "LOCAL_ABORT"
                    | "PEER_ABORT"
                    | "RECOVERY_ISOLATION"
                    | "LEGACY_UNKNOWN"
                    | "FUNDING_TERMINATED"
            ) && !leg.is_null()
            || matches!(
                reason,
                "CHAIN_READ_FAILED" | "FUNDING_CONFIRMATION_LOST" | "UNAGREED_SPEND"
            ) && leg.is_null()
            || leg.is_null() && !cause["tip_hash"].is_null()
            || !reasons.insert((reason.to_owned(), leg.to_string()))
        {
            return Err(invalid());
        }
        number(&cause["round"])?;
        number(&cause["observed_at_utc"])?;
        if !cause["tip_hash"].is_null() {
            hash(&cause["tip_hash"])?;
        }
    }
    if let Some(risk_round) = runtime.get("funding_confirmation_risk_round") {
        if number(risk_round)? > number(&watch.ok_or_else(invalid)?["round"])? {
            return Err(invalid());
        }
    }
    if runtime
        .get("funding_confirmation_lost")
        .is_some_and(|v| !v.is_boolean())
    {
        return Err(invalid());
    }
    let resume = runtime.get("watch_resume_context");
    if let Some(reference) = resume {
        hash(reference)?;
        let record = latest_watch.ok_or_else(invalid)?;
        let current_watch = watch.ok_or_else(invalid)?;
        let prior_watch = &record["body"]["watch_review"]["preserved_watch"];
        let prior_causes = record["body"]["watch_review"]["pause_causes"]
            .as_array()
            .ok_or_else(invalid)?;
        let current_causes = causes.ok_or_else(invalid)?;
        if *reference != record["context"]
            || number(&current_watch["round"])? <= number(&prior_watch["round"])?
            || current_causes.len() < prior_causes.len()
            || prior_causes.iter().zip(current_causes).any(|(a, b)| a != b)
        {
            return Err(invalid());
        }
    }
    let summary = json!({"format":"purity-browser-native-control-history-v1","trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"local_author_pubkey":actor,"role":state["role"],"journal_revision":revision,"writer_epoch":epoch,"origin_present":origin.is_some(),"authorization_count":history.map_or(0,Vec::len).to_string(),"watch_authorization_count":watch_count.to_string(),"watch_resume_context":resume.unwrap_or(&Value::Null),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserControlHistory/v1",
        "history_digest",
        json!({"journal_revision":revision,"writer_epoch":epoch}),
    ))
}
