use crate::history_input::{HistoryInput, HistorySummary};
use crate::{
    private_intake,
    recovery_authorization::{counter, fields, hash, number},
    state::BrowserSwapState,
    transactions::{decode, Context},
};
use purity_swap::{Role, SignedAgreement};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid Native PRIVATE history")
}
fn text(v: &Value) -> Result<&str, JsValue> {
    v.as_str().ok_or_else(invalid)
}
fn parse(raw: &str) -> Result<Value, JsValue> {
    #[cfg(test)]
    crate::history_input::note_parse(raw);
    purity_wire::parse_archive_strict(raw.as_bytes()).map_err(|_| invalid())
}
fn event(raw: &str, at: u64) -> Result<VerifiedEvent, JsValue> {
    if raw.len() > 32768 {
        return Err(invalid());
    }
    purity_wire::verify(
        raw.as_bytes(),
        VerifyTime {
            now: at,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())
}
fn bounded(v: &Value, max: usize) -> Result<(), JsValue> {
    let s = text(v)?;
    if s.is_empty() || s.len() > max || !s.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        return Err(invalid());
    }
    Ok(())
}
pub(super) fn source(v: &Value) -> Result<(), JsValue> {
    fields(v, &["relay_url", "subscription_id", "cursor"])?;
    crate::order_messages::validate_private_relay_endpoint(text(&v["relay_url"])?)?;
    bounded(&v["subscription_id"], 64)?;
    bounded(&v["cursor"], 128)
}
struct History<'a, 's> {
    agreements: Option<&'s crate::transactions::AgreementScope>,
    snapshot: &'a Value,
    context_raw: &'a str,
    actor: &'a str,
    context: Value,
    agreement: SignedAgreement,
    role: Role,
    revision: u64,
    epoch: u64,
}
impl History<'_, '_> {
    fn before_stop(&self, at: u64) -> Result<(), JsValue> {
        let private = &self.snapshot["private_material"];
        if let Some(controls) = private.get("terminal_controls") {
            for record in controls.as_object().ok_or_else(invalid)?.values() {
                if at > number(&record["prepared_at_utc"])? {
                    return Err(invalid());
                }
            }
        }
        if let Some(abort) = private.get("private_peer_abort") {
            if at > number(&abort["received_at_utc"])? {
                return Err(invalid());
            }
        }
        Ok(())
    }
    fn action(&self, kind: &str, raw: &str) -> Result<&Value, JsValue> {
        let inner = parse(raw)?;
        let actions: Vec<_> = self.snapshot["outbox"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .filter(|v| v["kind"] == kind)
            .collect();
        if actions.len() != 1 {
            return Err(invalid());
        }
        let a = actions[0];
        fields(a, &["action_id", "kind", "payload", "acknowledged"])?;
        fields(&a["payload"], &["inner_event_json"])?;
        if text(&a["action_id"])? != format!("{}:{kind}", text(&inner["event_id"])?)
            || a["payload"]["inner_event_json"] != raw
            || !a["acknowledged"].is_boolean()
        {
            return Err(invalid());
        }
        Ok(a)
    }
    fn ready(&self, raw: &str, role: Role) -> Result<Value, JsValue> {
        let value = parse(raw)?;
        let checked = event(raw, number(&value["created_at"])?)?;
        self.agreement
            .validate_ready(&checked, role, number(&value["created_at"])?)
            .map_err(|_| invalid())?;
        Ok(checked.value().clone())
    }
    fn pre_state(&self) -> Result<(), JsValue> {
        let s = self.snapshot;
        if s["state"]["recovery_only"] != true
            || [
                "ready_sent",
                "peer_ready",
                "watch_installed",
                "funding_released",
                "secret_exposure_possible",
                "settled",
            ]
            .iter()
            .any(|k| s["state"][k] != false)
            || s["runtime"]
                .as_object()
                .ok_or_else(invalid)?
                .keys()
                .any(|k| {
                    ![
                        "control",
                        "pre_ready_abort_sources",
                        "private_abort_ack_sources",
                    ]
                    .contains(&k.as_str())
                })
            || s["outbox"]
                .as_array()
                .ok_or_else(invalid)?
                .iter()
                .any(|a| a["kind"] != "ABORT" && a["kind"] != "ABORT_ACK")
        {
            return Err(invalid());
        }
        Ok(())
    }
    fn terminal(&self, kind: &str, record: &Value, at: u64) -> Result<Value, JsValue> {
        fields(
            record,
            &[
                "format",
                "kind",
                "inner_event_json",
                "prepared_at_utc",
                "source_revision",
                "source_epoch",
            ],
        )?;
        let pre = record["format"]
            == if kind == "ABORT" {
                "purity-browser-pre-ready-abort-v1"
            } else {
                "purity-browser-pre-ready-abort-ack-v1"
            };
        if record["kind"] != kind
            || !pre && record["format"] != "purity-browser-terminal-control-v1"
            || at < number(&record["prepared_at_utc"])?
            || number(&record["source_revision"])? >= self.revision
            || counter(&record["source_epoch"])? > self.epoch
        {
            return Err(invalid());
        }
        let raw = text(&record["inner_event_json"])?;
        if raw.len() > 32768 {
            return Err(invalid());
        }
        let ready = if pre {
            self.pre_state()?;
            ""
        } else {
            if self.snapshot["state"]["ready_sent"] != true
                || self.snapshot["state"]["watch_installed"] != true
                || self.snapshot["runtime"]["watch"]["paused"] != true
                || !self.snapshot["runtime"]["watch_pause_causes"]
                    .as_array()
                    .ok_or_else(invalid)?
                    .iter()
                    .any(|v| {
                        v["reason"]
                            == if kind == "ABORT" {
                                "LOCAL_ABORT"
                            } else {
                                "PEER_ABORT"
                            }
                    })
            {
                return Err(invalid());
            }
            text(&self.snapshot["runtime"]["local_ready_json"])?
        };
        let now = at.to_string();
        let checked = match (pre, kind) {
            (true, "ABORT") => private_intake::validate_browser_pre_ready_abort(
                self.context_raw,
                self.actor,
                raw,
                &now,
            )?,
            (false, "ABORT") => private_intake::validate_browser_local_abort(
                self.context_raw,
                self.actor,
                ready,
                raw,
                &now,
            )?,
            (true, "ABORT_ACK") => private_intake::validate_browser_pre_ready_local_abort_ack(
                self.context_raw,
                self.actor,
                text(
                    &self.snapshot["private_material"]["pre_ready_peer_abort"]["inner_event_json"],
                )?,
                raw,
                &now,
            )?,
            (false, "ABORT_ACK") => private_intake::validate_browser_local_abort_ack(
                self.context_raw,
                self.actor,
                ready,
                text(&self.snapshot["private_material"]["private_peer_abort"]["inner_event_json"])?,
                raw,
                &now,
            )?,
            _ => return Err(invalid()),
        };
        let value = parse(&checked)?;
        let inner = event(raw, at)?;
        if number(&inner.value()["created_at"])? > number(&record["prepared_at_utc"])? {
            return Err(invalid());
        }
        self.action(kind, raw)?;
        Ok(value)
    }
    fn envelope(&self, raw: &str, inner: &Value, request: &str, at: u64) -> Result<(), JsValue> {
        let checked = event(raw, at)?;
        let value = checked.value();
        let contact = &self.context[if self.context["order"]["author_pubkey"] == self.actor {
            "take"
        } else {
            "order"
        }]["payload"]["contact"];
        if checked.kind() != "PRIVATE"
            || checked.author() != self.actor
            || value["network_context"] != self.context["order"]["network_context"]
            || value["nonce"] != request
            || value["created_at"] != inner["created_at"]
            || value["expires_at"] != inner["expires_at"]
            || value["payload"]["recipient_mailbox"] != contact["recipient_mailbox"]
            || value["payload"]["recipient_key_id"] != contact["recipient_key_id"]
        {
            return Err(invalid());
        }
        Ok(())
    }
    fn peer(&self, kind: &str, saved: &Value, sources: &Value) -> Result<(), JsValue> {
        let s = self.snapshot;
        let private = &s["private_material"];
        let received = number(&saved["received_at_utc"])?;
        let now = received.to_string();
        let outer = text(&saved["outer_event_json"])?;
        let raw = text(&saved["inner_event_json"])?;
        if raw.len() > 32768 || outer.len() > 32768 {
            return Err(invalid());
        }
        let key = text(&private["negotiation_keys"]["encryption_key_hex"])?;
        let pre = kind == "pre_abort"
            || kind == "abort_ack"
                && saved["format"] == "purity-browser-pre-ready-peer-abort-ack-v1";
        if pre {
            self.pre_state()?;
        }
        let checked = match kind {
            "ready" => private_intake::open_browser_peer_ready_with_agreements(
                self.context_raw,
                self.actor,
                outer,
                key,
                &now,
                self.agreements,
            )?,
            "funding_notice" => private_intake::open_browser_peer_funding_notice_with_agreements(
                self.context_raw,
                self.actor,
                outer,
                key,
                &now,
                self.agreements,
            )?,
            "abort" => private_intake::open_browser_peer_abort(
                self.context_raw,
                self.actor,
                outer,
                key,
                &now,
            )?,
            "pre_abort" => private_intake::open_browser_pre_ready_peer_abort(
                self.context_raw,
                self.actor,
                outer,
                key,
                &now,
            )?,
            "abort_ack" if pre => private_intake::open_browser_pre_ready_peer_abort_ack(
                self.context_raw,
                self.actor,
                text(&private["terminal_controls"]["ABORT"]["inner_event_json"])?,
                outer,
                key,
                &now,
            )?,
            "abort_ack" => private_intake::open_browser_peer_abort_ack(
                self.context_raw,
                self.actor,
                text(&s["runtime"]["local_ready_json"])?,
                text(&private["terminal_controls"]["ABORT"]["inner_event_json"])?,
                outer,
                key,
                &now,
            )?,
            _ => return Err(invalid()),
        };
        let expected = parse(&checked)?;
        let mut names: Vec<_> = expected
            .as_object()
            .ok_or_else(invalid)?
            .keys()
            .map(String::as_str)
            .collect();
        names.extend(["outer_event_json", "first_source", "received_at_utc"]);
        let counted = pre || kind == "abort_ack";
        if counted {
            names.extend(["source_revision", "source_epoch"]);
        }
        fields(saved, &names)?;
        let inner = parse(raw)?;
        if inner != parse(text(&expected["inner_event_json"])?)?
            || expected
                .as_object()
                .ok_or_else(invalid)?
                .iter()
                .any(|(k, v)| k != "inner_event_json" && saved[k] != *v)
        {
            return Err(invalid());
        }
        if counted {
            if number(&saved["source_revision"])? >= self.revision
                || counter(&saved["source_epoch"])? > self.epoch
            {
                return Err(invalid());
            }
            if kind == "abort_ack"
                && (number(&saved["source_revision"])?
                    <= number(&private["terminal_controls"]["ABORT"]["source_revision"])?
                    || number(&saved["source_epoch"])?
                        < number(&private["terminal_controls"]["ABORT"]["source_epoch"])?)
            {
                return Err(invalid());
            }
        }
        match kind {
            "ready" => {
                self.before_stop(received)?;
                if s["state"]["peer_ready"] != true
                    || parse(text(&s["runtime"]["peer_ready_json"])?)? != inner
                {
                    return Err(invalid());
                }
            }
            "funding_notice" => {
                if expected["leg"]
                    != if self.role == Role::Initiator {
                        "second"
                    } else {
                        "first"
                    }
                {
                    return Err(invalid());
                }
                for ready in inner["payload"]["ready_events"]
                    .as_array()
                    .ok_or_else(invalid)?
                {
                    let own = ready["author_pubkey"] == self.actor;
                    let pinned = &s["runtime"][if own {
                        "local_ready_json"
                    } else {
                        "peer_ready_json"
                    }];
                    if (own || !pinned.is_null()) && *ready != parse(text(pinned)?)? {
                        return Err(invalid());
                    }
                }
            }
            "abort"
                if s["state"]["ready_sent"] != true
                    || number(&inner["created_at"])?
                        < number(&self.context["accept"]["created_at"])?
                    || !s["runtime"]["watch_pause_causes"]
                        .as_array()
                        .ok_or_else(invalid)?
                        .iter()
                        .any(|v| v["reason"] == "PEER_ABORT") =>
            {
                return Err(invalid())
            }
            _ => {}
        }
        source(&saved["first_source"])?;
        let all = sources.as_object().ok_or_else(invalid)?;
        if all.is_empty()
            || all.len() > 8
            || !all.contains_key(text(&saved["first_source"]["relay_url"])?)
        {
            return Err(invalid());
        }
        for (url, progress) in all {
            fields(
                progress,
                &[
                    "subscription_id",
                    "cursor",
                    "inner_event_id",
                    "outer_event_id",
                    "observed_at_utc",
                ],
            )?;
            source(
                &json!({"relay_url":url,"subscription_id":progress["subscription_id"],"cursor":progress["cursor"]}),
            )?;
            hash(&progress["outer_event_id"])?;
            if progress["inner_event_id"] != expected["inner_event_id"]
                || number(&progress["observed_at_utc"])? < received
            {
                return Err(invalid());
            }
            if *url == text(&saved["first_source"]["relay_url"])?
                && progress["subscription_id"] == saved["first_source"]["subscription_id"]
                && progress["cursor"] == saved["first_source"]["cursor"]
                && progress["outer_event_id"] != expected["outer_event_id"]
            {
                return Err(invalid());
            }
        }
        Ok(())
    }
}

#[wasm_bindgen]
pub fn validate_browser_private_history(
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
    crate::history_input::note_base_validation(false);
    let revision_n = number(&json!(revision))?;
    let epoch_n = counter(&json!(epoch))?;
    if revision_n > 1_048_575 {
        return Err(invalid());
    }
    let parsed = input.read(parse)?;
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
    let outbox = snapshot["outbox"].as_array().ok_or_else(invalid)?;
    if outbox.len() > 1024 {
        return Err(invalid());
    }
    let mut action_ids = BTreeSet::new();
    for action in outbox {
        if !action_ids.insert(text(&action["action_id"])?.to_owned()) {
            return Err(invalid());
        }
    }
    let context_raw = text(&snapshot["private_material"]["signed_context_json"])?;
    let actor = text(&snapshot["private_material"]["local_author_pubkey"])?;
    let context: Context = decode(context_raw)?;
    let initial = BrowserSwapState::new_with_agreements(context_raw, actor, agreements)?;
    let meta = parse(&initial.snapshot())?;
    let state = &snapshot["state"];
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
        || state
            .as_object()
            .ok_or_else(invalid)?
            .iter()
            .any(|(k, v)| k != "role" && !v.is_boolean())
    {
        return Err(invalid());
    }
    if let Some(control) = runtime.get("control") {
        BrowserSwapState::recover_with_agreements(
            context_raw,
            actor,
            &control.to_string(),
            agreements,
        )?;
        if control["state"]["role"] != state["role"]
            || state
                .as_object()
                .ok_or_else(invalid)?
                .iter()
                .any(|(k, v)| k != "recovery_only" && control["state"][k] != *v)
            || control["state"]["recovery_only"] == true && state["recovery_only"] != true
        {
            return Err(invalid());
        }
    } else if state
        .as_object()
        .ok_or_else(invalid)?
        .iter()
        .any(|(k, v)| k != "role" && k != "recovery_only" && *v != false)
    {
        return Err(invalid());
    }
    let h = History {
        agreements,
        snapshot,
        context_raw,
        actor,
        context: parse(context_raw)?,
        agreement: context.agreement_with(agreements)?,
        role: if state["role"] == "Initiator" {
            Role::Initiator
        } else {
            Role::Participant
        },
        revision: revision_n,
        epoch: epoch_n,
    };
    let peer_role = if h.role == Role::Initiator {
        Role::Participant
    } else {
        Role::Initiator
    };
    let mut send_actions = BTreeSet::new();
    for (key, role, flag) in [
        ("local_ready_json", h.role, "ready_sent"),
        ("peer_ready_json", peer_role, "peer_ready"),
    ] {
        if let Some(ready) = runtime.get(key) {
            h.ready(text(ready)?, role)?;
            if state[flag] != true {
                return Err(invalid());
            }
            if key == "local_ready_json" {
                let a = h.action("READY", text(ready)?)?;
                send_actions.insert(text(&a["action_id"])?.to_owned());
            }
        } else if state[flag] == true {
            return Err(invalid());
        }
    }
    if let Some(notice) = private.get("local_funding_notice") {
        fields(notice, &["format", "inner_event_json", "prepared_at_utc"])?;
        let at = number(&notice["prepared_at_utc"])?;
        let raw = text(&notice["inner_event_json"])?;
        let checked = parse(
            &private_intake::validate_browser_funding_notice_with_agreements(
                context_raw,
                actor,
                raw,
                &at.to_string(),
                agreements,
            )?,
        )?;
        let frozen = &snapshot["private_material"]["frozen_funding"];
        let verified = parse(
            &crate::funding::validate_frozen_browser_funding_with_agreements(
                context_raw,
                text(&frozen["request_json"])?,
                actor,
                text(&frozen["frozen_at_utc"])?,
                agreements,
            )?,
        )?;
        let inner = event(raw, at)?;
        let pair = if h.role == Role::Initiator {
            json!([
                parse(text(&snapshot["runtime"]["local_ready_json"])?)?,
                parse(text(&snapshot["runtime"]["peer_ready_json"])?)?
            ])
        } else {
            json!([
                parse(text(&snapshot["runtime"]["peer_ready_json"])?)?,
                parse(text(&snapshot["runtime"]["local_ready_json"])?)?
            ])
        };
        if notice["format"] != "purity-browser-local-funding-notice-v1"
            || [
                "ready_sent",
                "peer_ready",
                "watch_installed",
                "funding_released",
            ]
            .iter()
            .any(|k| state[k] != true)
            || checked["sender_pubkey"] != actor
            || checked["leg"]
                != if h.role == Role::Initiator {
                    "first"
                } else {
                    "second"
                }
            || checked["vout"] != "0"
            || checked["txid"] != frozen["txid"]
            || checked["txid"] != verified["txid"]
            || frozen["signed_tx_hex"] != verified["signed_tx_hex"]
            || number(&inner.value()["created_at"])? < number(&frozen["frozen_at_utc"])?
            || inner.value()["payload"]["ready_events"] != pair
        {
            return Err(invalid());
        }
        let a = h.action("FUNDING_NOTICE", raw)?;
        send_actions.insert(text(&a["action_id"])?.to_owned());
    }
    for a in outbox
        .iter()
        .filter(|v| v["kind"] == "READY" || v["kind"] == "FUNDING_NOTICE")
    {
        if !send_actions.contains(text(&a["action_id"])?) {
            return Err(invalid());
        }
    }
    let controls = private
        .get("terminal_controls")
        .map(|v| v.as_object().ok_or_else(invalid))
        .transpose()?;
    if controls.is_some_and(|v| {
        v.is_empty()
            || v.len() > 2
            || v.keys()
                .any(|k| !["ABORT", "ABORT_ACK"].contains(&k.as_str()))
    }) {
        return Err(invalid());
    }
    let mut terminal_actions = BTreeSet::new();
    for (kind, record) in controls.into_iter().flatten() {
        h.terminal(kind, record, number(&record["prepared_at_utc"])?)?;
        terminal_actions.insert(
            text(&h.action(kind, text(&record["inner_event_json"])?)?["action_id"])?.to_owned(),
        );
    }
    for a in outbox
        .iter()
        .filter(|v| v["kind"] == "ABORT" || v["kind"] == "ABORT_ACK")
    {
        if !terminal_actions.contains(text(&a["action_id"])?) {
            return Err(invalid());
        }
    }
    let attempts: Vec<_> = private
        .iter()
        .filter(|(k, _)| k.starts_with("private_relay_attempt_"))
        .collect();
    if attempts.len() > 128 {
        return Err(invalid());
    }
    let mut accepted = BTreeSet::new();
    let mut send_deliveries = 0;
    for (name, saved) in &attempts {
        fields(
            saved,
            &[
                "format",
                "action_id",
                "request_id",
                "relay_url",
                "outer_json",
                "started_at_utc",
            ],
        )?;
        let request = name
            .strip_prefix("private_relay_attempt_")
            .ok_or_else(invalid)?;
        hash(&json!(request))?;
        if saved["format"] != "purity-browser-private-send-v1"
            || saved["request_id"] != request
            || !send_actions.contains(text(&saved["action_id"])?)
        {
            return Err(invalid());
        }
        crate::order_messages::validate_private_relay_endpoint(text(&saved["relay_url"])?)?;
        let a = outbox
            .iter()
            .find(|a| a["action_id"] == saved["action_id"])
            .ok_or_else(invalid)?;
        let inner = parse(text(&a["payload"]["inner_event_json"])?)?;
        let at = number(&saved["started_at_utc"])?;
        h.envelope(text(&saved["outer_json"])?, &inner, request, at)?;
        h.before_stop(at)?;
        if a["kind"] == "FUNDING_NOTICE"
            && at < number(&private["local_funding_notice"]["prepared_at_utc"])?
        {
            return Err(invalid());
        }
        if let Some(d) = runtime.get(&format!("private_relay_delivery_{request}")) {
            fields(d, &["status", "code", "observed_at_utc"])?;
            bounded(&d["code"], 64)?;
            let observed = number(&d["observed_at_utc"])?;
            if !matches!(
                d["status"].as_str(),
                Some("accepted" | "rejected" | "unknown")
            ) || observed < at
            {
                return Err(invalid());
            }
            if d["status"] == "accepted" {
                h.before_stop(observed)?;
                if observed >= number(&inner["expires_at"])? {
                    return Err(invalid());
                }
                accepted.insert(text(&a["action_id"])?.to_owned());
            }
            send_deliveries += 1;
        }
    }
    for key in runtime.keys() {
        if let Some(request) = key.strip_prefix("private_relay_delivery_") {
            hash(&json!(request))?;
            if !private.contains_key(&format!("private_relay_attempt_{request}")) {
                return Err(invalid());
            }
        }
    }
    for a in outbox
        .iter()
        .filter(|v| v["kind"] == "READY" || v["kind"] == "FUNDING_NOTICE")
    {
        if a["acknowledged"] != accepted.contains(text(&a["action_id"])?) {
            return Err(invalid());
        }
    }
    let terminal_attempts = private
        .get("terminal_attempts")
        .map(|v| v.as_array().ok_or_else(invalid))
        .transpose()?;
    let terminal_deliveries = private
        .get("terminal_deliveries")
        .map(|v| v.as_array().ok_or_else(invalid))
        .transpose()?;
    if controls.is_none() && (terminal_attempts.is_some() || terminal_deliveries.is_some())
        || terminal_attempts.is_some_and(|a| a.len() > 128)
        || terminal_deliveries.is_some_and(|a| a.len() > terminal_attempts.map_or(0, Vec::len))
    {
        return Err(invalid());
    }
    let mut requests: BTreeSet<String> = attempts
        .iter()
        .map(|(_, a)| text(&a["request_id"]).map(str::to_owned))
        .collect::<Result<_, _>>()?;
    let mut previous_revision = None;
    let mut previous_epoch = 0;
    for a in terminal_attempts.into_iter().flatten() {
        fields(
            a,
            &[
                "format",
                "action_id",
                "request_id",
                "relay_url",
                "outer_json",
                "started_at_utc",
                "prepared_at_utc",
                "source_revision",
                "source_epoch",
            ],
        )?;
        hash(&a["request_id"])?;
        let request = text(&a["request_id"])?;
        crate::order_messages::validate_private_relay_endpoint(text(&a["relay_url"])?)?;
        let rev = number(&a["source_revision"])?;
        let ep = counter(&a["source_epoch"])?;
        let action = outbox
            .iter()
            .find(|v| {
                v["action_id"] == a["action_id"]
                    && terminal_actions.contains(text(&v["action_id"]).unwrap_or(""))
            })
            .ok_or_else(invalid)?;
        let record = controls
            .ok_or_else(invalid)?
            .get(text(&action["kind"])?)
            .ok_or_else(invalid)?;
        let at = number(&a["prepared_at_utc"])?;
        if a["format"] != "purity-browser-terminal-attempt-v1"
            || rev >= revision_n
            || ep > epoch_n
            || previous_revision.is_some_and(|prior| rev <= prior)
            || ep < previous_epoch
            || rev <= number(&record["source_revision"])?
            || ep < number(&record["source_epoch"])?
            || number(&a["started_at_utc"])? > at
            || number(&a["started_at_utc"])? < number(&record["prepared_at_utc"])?
            || !requests.insert(request.to_owned())
        {
            return Err(invalid());
        }
        h.terminal(text(&action["kind"])?, record, at)?;
        h.envelope(
            text(&a["outer_json"])?,
            &parse(text(&action["payload"]["inner_event_json"])?)?,
            request,
            at,
        )?;
        previous_revision = Some(rev);
        previous_epoch = ep;
    }
    let mut seen = BTreeSet::new();
    let mut terminal_accepted = BTreeSet::new();
    let mut delivery_revision = None;
    for d in terminal_deliveries.into_iter().flatten() {
        fields(
            d,
            &[
                "format",
                "action_id",
                "request_id",
                "status",
                "code",
                "observed_at_utc",
                "source_revision",
                "source_epoch",
            ],
        )?;
        hash(&d["request_id"])?;
        bounded(&d["code"], 64)?;
        let a = terminal_attempts
            .ok_or_else(invalid)?
            .iter()
            .find(|a| a["request_id"] == d["request_id"])
            .ok_or_else(invalid)?;
        let rev = number(&d["source_revision"])?;
        let ep = counter(&d["source_epoch"])?;
        let observed = number(&d["observed_at_utc"])?;
        if d["format"] != "purity-browser-terminal-delivery-v1"
            || d["action_id"] != a["action_id"]
            || !matches!(
                d["status"].as_str(),
                Some("accepted" | "rejected" | "unknown")
            )
            || !seen.insert(text(&d["request_id"])?.to_owned())
            || rev >= revision_n
            || rev <= number(&a["source_revision"])?
            || delivery_revision.is_some_and(|prior| rev <= prior)
            || ep > epoch_n
            || d["source_epoch"] != a["source_epoch"]
            || observed < number(&a["prepared_at_utc"])?
        {
            return Err(invalid());
        }
        if d["status"] == "accepted" {
            let action = outbox
                .iter()
                .find(|v| v["action_id"] == d["action_id"])
                .ok_or_else(invalid)?;
            h.terminal(
                text(&action["kind"])?,
                controls
                    .ok_or_else(invalid)?
                    .get(text(&action["kind"])?)
                    .ok_or_else(invalid)?,
                observed,
            )?;
            terminal_accepted.insert(text(&d["action_id"])?.to_owned());
        }
        delivery_revision = Some(rev);
    }
    for a in outbox
        .iter()
        .filter(|v| v["kind"] == "ABORT" || v["kind"] == "ABORT_ACK")
    {
        if a["acknowledged"] != terminal_accepted.contains(text(&a["action_id"])?) {
            return Err(invalid());
        }
    }
    let mut peer_count = 0;
    let pairs = [
        ("ready", "private_peer_ready", "private_ready_sources"),
        (
            "funding_notice",
            "private_peer_funding_notice",
            "private_funding_notice_sources",
        ),
        ("abort", "private_peer_abort", "private_abort_sources"),
        (
            "pre_abort",
            "pre_ready_peer_abort",
            "pre_ready_abort_sources",
        ),
        (
            "abort_ack",
            "private_peer_abort_ack",
            "private_abort_ack_sources",
        ),
    ];
    for (kind, key, progress) in pairs {
        if let Some(saved) = private.get(key) {
            h.peer(kind, saved, runtime.get(progress).ok_or_else(invalid)?)?;
            peer_count += 1;
        } else if runtime.contains_key(progress) {
            return Err(invalid());
        }
    }
    for key in private.keys() {
        if key.starts_with("pre_ready_peer_") && key != "pre_ready_peer_abort"
            || key.starts_with("terminal_")
                && ![
                    "terminal_controls",
                    "terminal_attempts",
                    "terminal_deliveries",
                ]
                .contains(&key.as_str())
            || key.starts_with("private_peer_") && !pairs.iter().any(|(_, k, _)| key == k)
            || key.starts_with("private_relay_delivery_")
            || pairs.iter().any(|(_, _, p)| key == p)
        {
            return Err(invalid());
        }
    }
    for key in runtime.keys() {
        if key.starts_with("pre_ready_") && key != "pre_ready_abort_sources"
            || key.starts_with("terminal_")
            || key.starts_with("private_relay_attempt_")
            || key.starts_with("private_peer_")
            || [
                "terminal_controls",
                "terminal_attempts",
                "terminal_deliveries",
                "local_funding_notice",
                "pre_ready_peer_abort",
            ]
            .contains(&key.as_str())
            || key.starts_with("private_")
                && key.ends_with("_sources")
                && !pairs.iter().any(|(_, _, p)| key == p)
        {
            return Err(invalid());
        }
    }
    let summary = json!({"format":"purity-browser-native-private-history-v1","trade_id":snapshot["trade_id"],"agreement_id":snapshot["agreement_id"],"local_author_pubkey":actor,"role":state["role"],"journal_revision":revision,"writer_epoch":epoch,"send_attempt_count":attempts.len().to_string(),"send_delivery_count":send_deliveries.to_string(),"terminal_count":controls.map_or(0,serde_json::Map::len).to_string(),"terminal_attempt_count":terminal_attempts.map_or(0,Vec::len).to_string(),"terminal_delivery_count":terminal_deliveries.map_or(0,Vec::len).to_string(),"peer_record_count":peer_count.to_string(),"funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,"recovery_reactivated":false,"inventory_release_authorized":false,"receipt_authorized":false});
    Ok(HistorySummary::new(
        parsed,
        summary,
        "Purity/BrowserPrivateHistory/v1",
        "history_digest",
        json!({"journal_revision":revision,"writer_epoch":epoch}),
    ))
}
