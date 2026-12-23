use crate::swap::{integer, LocalAssetLimits};
use crate::transactions::decode;
use purity_order_protocol::{Inventory, OrderView, Price, ViewChange};
use purity_wire::{verify, VerifiedEvent, VerifyTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser maker ledger")
}
fn event(raw: &str, now: u64) -> Result<VerifiedEvent, JsValue> {
    verify(
        raw.as_bytes(),
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| invalid())
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SignatureRecovery {
    format: String,
    original_prepared_json: String,
    evaluated_at_utc: String,
    signature_time: String,
    prior_propagation_possible: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
enum Entry {
    Accept {
        take_json: String,
        accept_json: String,
        recorded_at_utc: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature_recovery: Option<SignatureRecovery>,
    },
    Resolution {
        record_json: String,
        recorded_at_utc: String,
    },
    Control {
        event_json: String,
        recorded_at_utc: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature_recovery: Option<SignatureRecovery>,
    },
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ledger {
    format: String,
    order_id: String,
    maker_pubkey: String,
    order_json: String,
    asset_limits_json: String,
    entries: Vec<Entry>,
    remaining_amount: String,
    reserved_amount: String,
    available_amount: String,
    closed: bool,
}
struct Replay {
    order: VerifiedEvent,
    limits: LocalAssetLimits,
    inventory: Inventory,
    view: OrderView,
    closed: bool,
    last_utc: u64,
    takes: BTreeSet<String>,
    secrets: BTreeSet<String>,
    controls: BTreeSet<String>,
}
fn start(ledger: &Ledger, now: u64) -> Result<Replay, JsValue> {
    let root: Value = decode(&ledger.order_json)?;
    let created = purity_wire::uint(&root["created_at"]).map_err(|_| invalid())?;
    if created > now || ledger.format != "purity-browser-maker-ledger-v1" {
        return Err(invalid());
    }
    let order = event(&ledger.order_json, created)?;
    let limits: LocalAssetLimits = decode(&ledger.asset_limits_json)?;
    let market = limits.market()?;
    purity_order_protocol::validate_order(&order, &market).map_err(|_| invalid())?;
    let approved = limits.approved()?;
    let p = &order.value()["payload"];
    if ledger.order_id != order.id()
        || ledger.maker_pubkey != order.author()
        || p["context"]["base_chain_profile"] != approved.base_chain_profile
        || p["context"]["quote_chain_profile"] != approved.quote_chain_profile
    {
        return Err(invalid());
    }
    let number = |v: &Value| purity_wire::uint(v).map_err(|_| invalid());
    let price = Price::new(
        number(&p["price"]["N"])?,
        number(&p["price"]["D"])?,
        market.base_decimals(),
    )
    .map_err(|_| invalid())?;
    let inventory = Inventory::new(
        number(&p["amount"])?,
        number(&p["min_fill"])?,
        price.step().try_into().map_err(|_| invalid())?,
    )
    .map_err(|_| invalid())?;
    let view = OrderView::new(order.clone(), &market).map_err(|_| invalid())?;
    Ok(Replay {
        order,
        limits,
        inventory,
        view,
        closed: false,
        last_utc: created,
        takes: BTreeSet::new(),
        secrets: BTreeSet::new(),
        controls: BTreeSet::new(),
    })
}
fn recovered_event_time(
    recovery: Option<&SignatureRecovery>,
    event_json: &str,
    recorded: u64,
    last: u64,
    prefix: &Ledger,
    format: &str,
) -> Result<u64, JsValue> {
    let Some(recovery) = recovery else {
        return Ok(recorded);
    };
    let evaluated = integer(&recovery.evaluated_at_utc)?;
    let prepared = purity_wire::parse_local_strict(recovery.original_prepared_json.as_bytes())
        .map_err(|_| invalid())?;
    let mut body = purity_wire::parse_local_strict(event_json.as_bytes()).map_err(|_| invalid())?;
    let order: Value = decode(&prefix.order_json)?;
    let market = crate::transactions::signet_market_for_context(&order["network_context"])?;
    if recovery.format != format
        || recovery.signature_time != "not_proved"
        || !recovery.prior_propagation_possible
        || evaluated < last
        || evaluated > recorded
        || purity_wire::uint(&body["created_at"]).map_err(|_| invalid())? != evaluated
        || prepared.as_object().ok_or_else(invalid)?.len() != 2
        || prepared["funds_authorized"] != false
        || order["network_context"] != market["network_context"]
        || order["payload"]["context"] != market["context"]
        || decode::<Value>(&prefix.asset_limits_json)? != market["asset_limits"]
    {
        return Err(invalid());
    }
    let object = body.as_object_mut().ok_or_else(invalid)?;
    object.remove("event_id");
    object.remove("signature");
    if prepared["body"] != body {
        return Err(invalid());
    }
    Ok(evaluated)
}
impl Replay {
    fn apply(&mut self, entry: &Entry, prefix: &Ledger) -> Result<(), JsValue> {
        let at = match entry {
            Entry::Accept {
                recorded_at_utc, ..
            }
            | Entry::Control {
                recorded_at_utc, ..
            }
            | Entry::Resolution {
                recorded_at_utc, ..
            } => integer(recorded_at_utc)?,
        };
        if at < self.last_utc {
            return Err(invalid());
        }
        match entry {
            Entry::Accept {
                take_json,
                accept_json,
                signature_recovery,
                ..
            } => {
                let at = recovered_event_time(
                    signature_recovery.as_ref(),
                    accept_json,
                    at,
                    self.last_utc,
                    prefix,
                    "purity-signet-accept-recovery-stamp-v1",
                )?;
                if self.closed || !self.view.can_take(at) {
                    return Err(invalid());
                }
                event(
                    &serde_json::to_string(self.order.value()).map_err(|_| invalid())?,
                    at,
                )?;
                let take = event(take_json, at)?;
                let accept = event(accept_json, at)?;
                if integer(
                    accept.value()["payload"]["reservation_deadline"]
                        .as_str()
                        .ok_or_else(invalid)?,
                )? <= at
                    || self.takes.contains(take.id())
                {
                    return Err(invalid());
                }
                let secret = accept.value()["payload"]["settlement"]["secret_hash"]
                    .as_str()
                    .ok_or_else(invalid)?;
                if self.secrets.contains(secret) {
                    return Err(invalid());
                }
                purity_swap::validate_signed_agreement(
                    &self.order,
                    &take,
                    &accept,
                    &self.limits.approved()?,
                )
                .map_err(|_| invalid())?;
                let mut inventory = self.inventory.clone();
                purity_order_protocol::prepare_accept(
                    &self.order,
                    &take,
                    &accept,
                    &self.limits.market()?,
                    &mut inventory,
                )
                .map_err(|_| invalid())?;
                self.inventory = inventory;
                self.takes.insert(take.id().into());
                self.secrets.insert(secret.into());
            }
            Entry::Resolution { record_json, .. } => {
                let (trade, resolution) = crate::inventory_resolution::validate_record(
                    &serde_json::to_value(prefix).map_err(|_| invalid())?,
                    record_json,
                    at,
                )?;
                self.inventory
                    .resolve(&trade, resolution)
                    .map_err(|_| invalid())?;
            }
            Entry::Control {
                event_json,
                signature_recovery,
                ..
            } => {
                let evaluated = recovered_event_time(
                    signature_recovery.as_ref(),
                    event_json,
                    at,
                    self.last_utc,
                    prefix,
                    "purity-signet-control-recovery-stamp-v1",
                )?;
                let control = event(event_json, evaluated)?;
                if self.controls.contains(control.id()) || self.closed {
                    return Err(invalid());
                }
                let p = &control.value()["payload"];
                if control.kind() == "ORDER_UPDATE"
                    && (purity_wire::uint(&p["remaining_amount"]).map_err(|_| invalid())?
                        != self.inventory.remaining()
                        || purity_wire::uint(&p["reserved_amount"]).map_err(|_| invalid())?
                            != self.inventory.remaining() - self.inventory.available())
                {
                    return Err(invalid());
                }
                if self.view.apply(&control).map_err(|_| invalid())? != ViewChange::Applied {
                    return Err(invalid());
                }
                self.closed = control.kind() == "CANCEL" || p["status"] == "CANCELLED";
                if self.closed {
                    self.inventory.close();
                }
                self.controls.insert(control.id().into());
            }
        }
        self.last_utc = at;
        Ok(())
    }
    fn stamp(&self, ledger: &mut Ledger) {
        ledger.remaining_amount = self.inventory.remaining().to_string();
        ledger.available_amount = self.inventory.available().to_string();
        ledger.reserved_amount =
            (self.inventory.remaining() - self.inventory.available()).to_string();
        ledger.closed = self.closed;
    }
}
// Entries the ledger must still be able to record: one resolution for each
// open ACCEPT and a closing control.
fn reserved_entries(ledger: &Ledger) -> usize {
    ledger
        .entries
        .iter()
        .fold(1, |reserved, entry| match entry {
            Entry::Accept { .. } => reserved + 1,
            Entry::Resolution { .. } => reserved.saturating_sub(1).max(1),
            Entry::Control { .. } => reserved,
        })
}
fn replay(raw: &str, now: u64) -> Result<(Ledger, Replay), JsValue> {
    if raw.len() > 524288 {
        return Err(invalid());
    }
    let ledger: Ledger = serde_json::from_str(raw).map_err(|_| invalid())?;
    if ledger.entries.len() > 128 {
        return Err(invalid());
    }
    let mut state = start(&ledger, now)?;
    let mut prefix = ledger.clone();
    prefix.entries.clear();
    state.stamp(&mut prefix);
    for entry in &ledger.entries {
        state.apply(entry, &prefix)?;
        prefix.entries.push(entry.clone());
        state.stamp(&mut prefix);
    }
    if state.last_utc > now
        || ledger.remaining_amount != state.inventory.remaining().to_string()
        || ledger.available_amount != state.inventory.available().to_string()
        || ledger.reserved_amount
            != (state.inventory.remaining() - state.inventory.available()).to_string()
        || ledger.closed != state.closed
    {
        return Err(invalid());
    }
    Ok((ledger, state))
}
fn encoded(ledger: &Ledger) -> Result<String, JsValue> {
    let raw = serde_json::to_string(ledger).map_err(|_| invalid())?;
    if raw.len() > 524288 {
        return Err(invalid());
    }
    Ok(raw)
}
#[wasm_bindgen]
pub fn create_browser_order_ledger(
    order_json: &str,
    asset_limits_json: &str,
    author: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let order = event(order_json, now)?;
    let mut ledger = Ledger {
        format: "purity-browser-maker-ledger-v1".into(),
        order_id: order.id().into(),
        maker_pubkey: author.into(),
        order_json: order_json.into(),
        asset_limits_json: asset_limits_json.into(),
        entries: Vec::new(),
        remaining_amount: String::new(),
        reserved_amount: String::new(),
        available_amount: String::new(),
        closed: false,
    };
    let state = start(&ledger, now)?;
    state.stamp(&mut ledger);
    encoded(&ledger)
}
#[wasm_bindgen]
pub fn validate_browser_order_ledger(raw: &str, now_utc: &str) -> Result<String, JsValue> {
    let (ledger, _) = replay(raw, integer(now_utc)?)?;
    encoded(&ledger)
}
#[wasm_bindgen]
pub fn check_browser_maker_private_action(
    raw: &str,
    action_id: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let (ledger, _) = replay(raw, now)?;
    for entry in &ledger.entries {
        if let Entry::Accept {
            take_json,
            accept_json,
            recorded_at_utc,
            signature_recovery,
        } = entry
        {
            let evaluated_at = signature_recovery
                .as_ref()
                .map_or(recorded_at_utc, |r| &r.evaluated_at_utc);
            let accept = event(accept_json, integer(evaluated_at)?)?;
            if action_id != format!("{}:ACCEPT", accept.id()) {
                continue;
            }
            let context = json!({"order_json":ledger.order_json,"take_json":take_json,
                "asset_limits_json":ledger.asset_limits_json,"local_author_pubkey":ledger.maker_pubkey}).to_string();
            let (bound, _) = crate::order_messages::checked_outbound(&context, accept_json, now)?;
            if bound != action_id {
                return Err(invalid());
            }
            return Ok(
                json!({"context_json":context,"inner_json":accept_json,"action_id":bound,
                "funds_authorized":false,"secret_exposure_authorized":false})
                .to_string(),
            );
        }
    }
    Err(invalid())
}
#[wasm_bindgen]
pub fn prepare_browser_order_accept(
    raw: &str,
    take_json: &str,
    accept_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let (mut ledger, mut state) = replay(raw, now)?;
    if now < state.last_utc || state.closed {
        return Err(invalid());
    }
    event(&ledger.order_json, now)?;
    let take = event(take_json, now)?;
    purity_order_protocol::validate_take(&state.order, &take, &state.limits.market()?)
        .map_err(|_| invalid())?;
    for entry in &ledger.entries {
        if let Entry::Accept {
            take_json: old_take,
            accept_json: old_accept,
            ..
        } = entry
        {
            let value: Value = decode(old_take)?;
            if value["event_id"] == take.id() {
                let original = event(old_accept, now)?;
                if integer(
                    original.value()["payload"]["reservation_deadline"]
                        .as_str()
                        .ok_or_else(invalid)?,
                )? <= now
                {
                    return Err(invalid());
                }
                return Ok(json!({"ledger_json":raw,"take_json":old_take,"accept_json":old_accept,"duplicate":true,"funds_authorized":false}).to_string());
            }
        }
    }
    if ledger.entries.len() + reserved_entries(&ledger) + 2 > 128 {
        return Err(invalid());
    }
    let entry = Entry::Accept {
        take_json: take_json.into(),
        accept_json: accept_json.into(),
        recorded_at_utc: now_utc.into(),
        signature_recovery: None,
    };
    state.apply(&entry, &ledger)?;
    ledger.entries.push(entry);
    state.stamp(&mut ledger);
    Ok(json!({"ledger_json":encoded(&ledger)?,"take_json":take_json,"accept_json":accept_json,"duplicate":false,"funds_authorized":false}).to_string())
}
pub(super) fn recover_accept(
    raw: &str,
    take_json: &str,
    accept_json: &str,
    original_prepared_json: &str,
    evaluated_at_utc: &str,
    adopted_at_utc: &str,
) -> Result<String, JsValue> {
    let (mut ledger, mut state) = replay(raw, integer(adopted_at_utc)?)?;
    if ledger.entries.len() >= 128 || state.closed {
        return Err(invalid());
    }
    let entry = Entry::Accept {
        take_json: take_json.into(),
        accept_json: accept_json.into(),
        recorded_at_utc: adopted_at_utc.into(),
        signature_recovery: Some(SignatureRecovery {
            format: "purity-signet-accept-recovery-stamp-v1".into(),
            original_prepared_json: original_prepared_json.into(),
            evaluated_at_utc: evaluated_at_utc.into(),
            signature_time: "not_proved".into(),
            prior_propagation_possible: true,
        }),
    };
    state.apply(&entry, &ledger)?;
    ledger.entries.push(entry);
    state.stamp(&mut ledger);
    encoded(&ledger)
}

pub(super) fn recover_control(
    raw: &str,
    event_json: &str,
    original_prepared_json: &str,
    evaluated_at_utc: &str,
    adopted_at_utc: &str,
) -> Result<String, JsValue> {
    let (mut ledger, mut state) = replay(raw, integer(adopted_at_utc)?)?;
    if ledger.entries.len() >= 128 || state.closed {
        return Err(invalid());
    }
    let entry = Entry::Control {
        event_json: event_json.into(),
        recorded_at_utc: adopted_at_utc.into(),
        signature_recovery: Some(SignatureRecovery {
            format: "purity-signet-control-recovery-stamp-v1".into(),
            original_prepared_json: original_prepared_json.into(),
            evaluated_at_utc: evaluated_at_utc.into(),
            signature_time: "not_proved".into(),
            prior_propagation_possible: true,
        }),
    };
    state.apply(&entry, &ledger)?;
    ledger.entries.push(entry);
    state.stamp(&mut ledger);
    encoded(&ledger)
}

#[wasm_bindgen]
pub fn prepare_browser_order_control(
    raw: &str,
    event_json: &str,
    now_utc: &str,
) -> Result<String, JsValue> {
    let now = integer(now_utc)?;
    let (mut ledger, mut state) = replay(raw, now)?;
    let closing = serde_json::from_str::<Value>(event_json)
        .is_ok_and(|e| e["message_type"] == "CANCEL" || e["payload"]["status"] == "CANCELLED");
    if ledger.entries.len() + reserved_entries(&ledger) + usize::from(!closing) > 128 {
        return Err(invalid());
    }
    let entry = Entry::Control {
        event_json: event_json.into(),
        recorded_at_utc: now_utc.into(),
        signature_recovery: None,
    };
    state.apply(&entry, &ledger)?;
    ledger.entries.push(entry);
    state.stamp(&mut ledger);
    Ok(
        json!({"ledger_json":encoded(&ledger)?,"event_json":event_json,"funds_authorized":false})
            .to_string(),
    )
}

pub(super) fn prepare_resolution(raw: &str, record: &str, now: u64) -> Result<String, JsValue> {
    let (mut ledger, mut state) = replay(raw, now)?;
    let parsed = purity_wire::parse_local_strict(record.as_bytes()).map_err(|_| invalid())?;
    for entry in &ledger.entries {
        if let Entry::Resolution { record_json, .. } = entry {
            let old =
                purity_wire::parse_local_strict(record_json.as_bytes()).map_err(|_| invalid())?;
            if old == parsed {
                return Ok(json!({"ledger_json":raw,"duplicate":true,"inventory_release_authorized":false,
                    "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
                    "recovery_reactivated":false,"receipt_authorized":false}).to_string());
            }
        }
    }
    if ledger.entries.len() >= 128 {
        return Err(invalid());
    }
    let entry = Entry::Resolution {
        record_json: parsed.to_string(),
        recorded_at_utc: now.to_string(),
    };
    state.apply(&entry, &ledger)?;
    ledger.entries.push(entry);
    state.stamp(&mut ledger);
    Ok(json!({"ledger_json":encoded(&ledger)?,"duplicate":false,"inventory_release_authorized":false,
        "funds_authorized":false,"broadcast_authorized":false,"secret_exposure_authorized":false,
        "recovery_reactivated":false,"receipt_authorized":false}).to_string())
}

pub(super) fn check_wallet_accept_inventory(
    raw: &str,
    take: &VerifiedEvent,
    trade: &str,
    secret: &str,
    now: u64,
) -> Result<(), JsValue> {
    let (ledger, mut state) = replay(raw, now)?;
    if state.closed
        || !state.view.can_take(now)
        || state.takes.contains(take.id())
        || state.secrets.contains(secret)
        || ledger.entries.len() + reserved_entries(&ledger) + 2 > 128
    {
        return Err(invalid());
    }
    purity_order_protocol::validate_take(&state.order, take, &state.limits.market()?)
        .map_err(|_| invalid())?;
    let mut revision = 0;
    for entry in &ledger.entries {
        if let Entry::Control {
            event_json,
            recorded_at_utc,
            signature_recovery,
        } = entry
        {
            let evaluated = signature_recovery
                .as_ref()
                .map_or(recorded_at_utc, |r| &r.evaluated_at_utc);
            let control = event(event_json, integer(evaluated)?)?;
            revision = purity_wire::uint(&control.value()["payload"]["revision"])
                .map_err(|_| invalid())?;
        }
    }
    if purity_wire::uint(&take.value()["payload"]["observed_revision"]).map_err(|_| invalid())?
        != revision
    {
        return Err(invalid());
    }
    state
        .inventory
        .reserve(
            take.id(),
            trade,
            purity_wire::uint(&take.value()["payload"]["fill_amount"]).map_err(|_| invalid())?,
        )
        .map_err(|_| invalid())?;
    Ok(())
}
