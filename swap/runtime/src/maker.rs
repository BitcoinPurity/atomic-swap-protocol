use crate::{Action, Error as JournalError, Journal};
use purity_order_protocol::{prepare_accept, validate_take, Inventory, MarketLimits, Price};
use purity_wire::{verify, VerifiedEvent, VerifyTime};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use thiserror::Error;

pub struct MakerAbortInventoryRequest<'a> {
    pub agreement: &'a purity_swap::SignedAgreement,
    pub order: &'a VerifiedEvent,
    pub limits: &'a MarketLimits,
}

pub fn poll_durable_unreleased_maker_inventories<F>(
    journal: &mut Journal,
    assets: &purity_swap::ApprovedAssetLimits<'_>,
    trades: &std::collections::BTreeSet<String>,
    mut authorize: F,
) -> Result<Vec<crate::RecoveryMakerInventoryOutcome>, JournalError>
where
    F: FnMut(&str, &Value) -> bool,
{
    if trades.iter().any(|trade| {
        trade.len() != 64
            || !trade
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }) {
        return Err(JournalError::Conflict);
    }
    journal.current_writer()?;
    let mut outcomes = Vec::new();
    for trade in trades {
        let result = (|| {
            let (_, source) = journal
                .load(trade)?
                .ok_or(crate::StageFundingError::State)?;
            let events = crate::validate_transcript_against_state(trade, &source)?
                .ok_or(crate::StageFundingError::State)?;
            if source["recovery_only"] == true {
                return Err(crate::StageFundingError::State);
            }
            let (_, order) = journal
                .load(events[0].id())?
                .ok_or(crate::StageFundingError::State)?;
            if order["recovery_only"] == true
                || (order["maker_inventory_resolutions"].get(trade).is_none()
                    && validate_unreleased_maker_source(trade, &source).is_err())
            {
                return Err(crate::StageFundingError::State);
            }
            let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
            let market = MarketLimits::new(
                assets.base_asset_profile,
                8,
                assets.base_max_money,
                assets.quote_asset_profile,
                8,
                assets.quote_max_money,
            )
            .map_err(|_| crate::StageFundingError::State)?;
            match resolve_unreleased_maker_inventory(
                &MakerAbortInventoryRequest {
                    agreement: &agreement,
                    order: &events[0],
                    limits: &market,
                },
                journal,
                |record| authorize(trade, record),
            ) {
                Ok(value) => Ok(value),
                Err(JournalError::Storage) => {
                    Err(crate::StageFundingError::Journal(JournalError::Storage))
                }
                Err(JournalError::Conflict) => {
                    journal.current_writer()?;
                    Err(crate::StageFundingError::State)
                }
            }
        })();
        if let Err(crate::StageFundingError::Journal(error)) = result {
            return Err(error);
        }
        outcomes.push(crate::RecoveryMakerInventoryOutcome {
            trade_id: trade.clone(),
            result,
        });
    }
    Ok(outcomes)
}

pub(super) fn validate_unreleased_maker_source(
    trade: &str,
    state: &Value,
) -> Result<(), JournalError> {
    let events =
        crate::validate_transcript_against_state(trade, state)?.ok_or(JournalError::Conflict)?;
    let abort = state
        .get("local_abort_event")
        .ok_or(JournalError::Conflict)?;
    let created = purity_wire::uint(&abort["created_at"]).map_err(|_| JournalError::Conflict)?;
    let verified = verify(
        &serde_json::to_vec(abort).map_err(|_| JournalError::Conflict)?,
        VerifyTime {
            now: created,
            future_tolerance: 0,
        },
    )
    .map_err(|_| JournalError::Conflict)?;
    if verified.kind() != "ABORT"
        || verified.author() != events[0].author()
        || state["local_abort_event_id"] != verified.id()
        || abort["payload"]["trade_id"] != trade
        || abort["payload"]["agreement_id"] != events[2].value()["payload"]["agreement_id"]
        || abort["network_context"] != events[0].value()["network_context"]
        || state["recovery_only"] == true
        || state["funding_released"] == true
        || state["funding_cancel_requested"] == true
        || state["secret_exposure_possible"] == true
        || ["first", "second"].iter().any(|leg| {
            state["watch_reorg_pending"][leg] == true
                || state["settlement_observation_fault"][leg] == true
        })
        || [
            "frozen_funding",
            "funding_confirmation",
            "funding_cancel",
            "funding_cancel_record",
            "funding_cancel_replacements",
            "funding_cpfp_attempts",
            "refund_attempts",
            "queued_first_redeem",
            "queued_second_redeem",
            "observed_secret",
            "exposure_record",
            "htlc_spend_history",
        ]
        .iter()
        .any(|field| state.get(*field).is_some())
    {
        return Err(JournalError::Conflict);
    }
    let role = if events[2].value()["payload"]["settlement"]["initiator_party"] == "maker" {
        "Initiator"
    } else {
        "Participant"
    };
    if (state["ready_sent"] == true
        && (state["ready_event"]["author_pubkey"] != events[0].author()
            || state["ready_event"]["payload"]["sender_role"] != role))
        || state["watch_hits"].as_array().is_some_and(|hits| {
            hits.iter().any(|hit| {
                hit["leg"]
                    == if role == "Initiator" {
                        "first"
                    } else {
                        "second"
                    }
            })
        })
    {
        return Err(JournalError::Conflict);
    }
    Ok(())
}

pub fn stage_pre_ready_maker_abort(
    journal: &mut Journal,
    agreement: &purity_swap::SignedAgreement,
    abort: &VerifiedEvent,
    now_utc: u64,
) -> Result<bool, JournalError> {
    journal.current_writer()?;
    if journal.checkpoint.is_none() {
        return Err(JournalError::Conflict);
    }
    let trade = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade)?.ok_or(JournalError::Conflict)?;
    let events =
        crate::validate_transcript_against_state(trade, &state)?.ok_or(JournalError::Conflict)?;
    let now = crate::control_utc(now_utc)?;
    if state["ready_sent"] == true
        || abort.author() != events[0].author()
        || events[2].id() != agreement.accept_event_id()
        || events[2].value()["payload"]["settlement"] != *agreement.validated().terms()
        || purity_wire::uint(&abort.value()["created_at"]).map_err(|_| JournalError::Conflict)?
            > now
        || purity_wire::uint(&abort.value()["expires_at"]).map_err(|_| JournalError::Conflict)?
            <= now
    {
        return Err(JournalError::Conflict);
    }
    if let Some(previous) = state.get("local_abort_event") {
        return if previous == abort.value() {
            Ok(false)
        } else {
            Err(JournalError::Conflict)
        };
    }
    state["local_abort_event"] = abort.value().clone();
    state["local_abort_event_id"] = abort.id().into();
    validate_unreleased_maker_source(trade, &state)?;
    journal.commit_inner(
        trade,
        revision,
        &state,
        &[Action {
            id: abort.id().into(),
            payload: json!({"type":"ABORT","event":abort.value()}),
        }],
        crate::CommitAuthority::PreReadyMakerAbort,
    )?;
    Ok(true)
}

pub fn resolve_unreleased_maker_inventory<F>(
    request: &MakerAbortInventoryRequest<'_>,
    journal: &mut Journal,
    authorize: F,
) -> Result<Option<crate::MakerInventoryResolution>, JournalError>
where
    F: FnOnce(&Value) -> bool,
{
    journal.current_writer()?;
    if journal.checkpoint.is_none() {
        return Err(JournalError::Conflict);
    }
    let trade = request.agreement.validated().trade_id();
    let (swap_revision, source) = journal.load(trade)?.ok_or(JournalError::Conflict)?;
    let transcript =
        crate::validate_transcript_against_state(trade, &source)?.ok_or(JournalError::Conflict)?;
    let (revision, mut state) = journal
        .load(request.order.id())?
        .ok_or(JournalError::Conflict)?;
    let take = transcript[1].id();
    if transcript[0].value() != request.order.value()
        || transcript[2].id() != request.agreement.accept_event_id()
        || transcript[2].value()["payload"]["settlement"] != *request.agreement.validated().terms()
        || state["kind"] != "maker_order_v1"
        || state["order_id"] != request.order.id()
        || state["accepted"][take] != *transcript[2].value()
        || state["takes"][take] != *transcript[1].value()
        || state["recovery_only"] == true
        || source["recovery_only"] == true
    {
        return Err(JournalError::Conflict);
    }
    purity_order_protocol::validate_take(request.order, &transcript[1], request.limits)
        .map_err(|_| JournalError::Conflict)?;
    if let Some(record) = state["maker_inventory_resolutions"].get(trade) {
        return Ok(Some(crate::MakerInventoryResolution {
            order_id: request.order.id().into(),
            trade_id: trade.into(),
            resolution: serde_json::from_value(record["resolution"].clone())
                .map_err(|_| JournalError::Conflict)?,
            already_recorded: true,
            evidence: record.clone(),
        }));
    }
    validate_unreleased_maker_source(trade, &source)?;
    let payload = &request.order.value()["payload"];
    let price = Price::new(
        purity_wire::uint(&payload["price"]["N"]).map_err(|_| JournalError::Conflict)?,
        purity_wire::uint(&payload["price"]["D"]).map_err(|_| JournalError::Conflict)?,
        request.limits.base_decimals(),
    )
    .map_err(|_| JournalError::Conflict)?;
    let mut inventory = Inventory::restore(
        &state["inventory"],
        purity_wire::uint(&payload["amount"]).map_err(|_| JournalError::Conflict)?,
        purity_wire::uint(&payload["min_fill"]).map_err(|_| JournalError::Conflict)?,
        u64::try_from(price.step()).map_err(|_| JournalError::Conflict)?,
    )
    .map_err(|_| JournalError::Conflict)?;
    let record = json!({"kind":"maker-unreleased-inventory-resolution-v1","order_id":request.order.id(),"trade_id":trade,
        "take_id":take,"agreement_id":request.agreement.validated().agreement_id(),"accept_event_id":transcript[2].id(),
        "swap_revision":swap_revision.to_string(),"resolution":"UnreleasedAborted","abort_event_id":source["local_abort_event_id"]});
    if !authorize(&record) {
        return Ok(None);
    }
    inventory
        .resolve(trade, purity_order_protocol::Resolution::UnreleasedAborted)
        .map_err(|_| JournalError::Conflict)?;
    state["inventory"] = serde_json::to_value(inventory).map_err(|_| JournalError::Conflict)?;
    if state.get("maker_inventory_resolutions").is_none() {
        state["maker_inventory_resolutions"] = json!({});
    }
    state["maker_inventory_resolutions"][trade] = record.clone();
    journal.commit_inner(
        request.order.id(),
        revision,
        &state,
        &[],
        crate::CommitAuthority::MakerUnreleasedInventoryResolution,
    )?;
    Ok(Some(crate::MakerInventoryResolution {
        order_id: request.order.id().into(),
        trade_id: trade.into(),
        resolution: purity_order_protocol::Resolution::UnreleasedAborted,
        already_recorded: false,
        evidence: record,
    }))
}

pub(super) fn inventory_has_risk(
    connection: &rusqlite::Connection,
    key: &[u8; 32],
    state: &Value,
) -> Result<bool, JournalError> {
    if state["kind"] != "maker_order_v1" {
        return Ok(false);
    }
    if state["recovery_only"] == true {
        return Ok(true);
    }
    let Some(records) = state.get("maker_inventory_resolutions") else {
        return Ok(false);
    };
    for (trade, record) in records.as_object().ok_or(JournalError::Conflict)? {
        let row: Option<(u64, String)> = connection
            .query_row(
                "SELECT revision,state FROM trades WHERE id=?1",
                [crate::journal_trade_row(key, trade)?],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|_| JournalError::Storage)?;
        let Some((revision, raw)) = row else {
            return Ok(true);
        };
        let source = crate::open_value(
            key,
            &serde_json::to_vec(&("state", trade, revision)).map_err(|_| JournalError::Storage)?,
            &raw,
        )?;
        if source["recovery_only"] == true
            || record["trade_id"] != *trade
            || record["order_id"] != state["order_id"]
            || source["signed_agreement_transcript"]["order"]["event_id"] != state["order_id"]
            || source["signed_agreement_transcript"]["accept"]["event_id"]
                != record["accept_event_id"]
            || source["signed_agreement_transcript"]["accept"]["payload"]["agreement_id"]
                != record["agreement_id"]
            || ["first", "second"].iter().any(|leg| {
                source["watch_reorg_pending"][leg] == true
                    || source["settlement_observation_fault"][leg] == true
            })
        {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Closes local orders conservatively; it never changes prior inventory decisions.
pub fn protect_durable_maker_inventories(
    journal: &mut Journal,
) -> Result<Vec<String>, JournalError> {
    let mut protected = Vec::new();
    for id in journal.recovery_trade_ids()? {
        let (revision, mut state) = journal.load(&id)?.ok_or(JournalError::Conflict)?;
        if state["kind"] != "maker_order_v1"
            || state.get("maker_inventory_resolutions").is_none()
            || !inventory_has_risk(&journal.connection, &journal.key, &state)?
        {
            continue;
        }
        if state["inventory"]["closed"] != true {
            state["inventory"]["closed"] = true.into();
            journal.commit(&id, revision, &state, &[])?;
        }
        protected.push(id);
    }
    Ok(protected)
}

pub(super) fn validate_inventory_transition(
    id: &str,
    previous: Option<&Value>,
    state: &Value,
    restoring: bool,
    resolving: bool,
) -> Result<(), JournalError> {
    if state["kind"] != "maker_order_v1"
        && previous.is_none_or(|old| old["kind"] != "maker_order_v1")
    {
        return Ok(());
    }
    if state["kind"] != "maker_order_v1" || state["order_id"] != id {
        return Err(JournalError::Conflict);
    }
    let inventory = &state["inventory"];
    let trades = inventory["trades"]
        .as_object()
        .ok_or(JournalError::Conflict)?;
    let accepted = state["accepted"]
        .as_object()
        .ok_or(JournalError::Conflict)?;
    let takes = state["takes"].as_object().ok_or(JournalError::Conflict)?;
    let remaining = inventory["remaining"]
        .as_u64()
        .ok_or(JournalError::Conflict)?;
    let mut initial = remaining;
    let mut resolved = 0;
    for (trade, reservation) in trades {
        let take = reservation["take"].as_str().ok_or(JournalError::Conflict)?;
        let amount = reservation["amount"]
            .as_u64()
            .ok_or(JournalError::Conflict)?;
        let accept = accepted.get(take).ok_or(JournalError::Conflict)?;
        let taken = takes.get(take).ok_or(JournalError::Conflict)?;
        if accept["payload"]["trade_id"] != *trade
            || accept["payload"]["take_id"] != take
            || accept["payload"]["order_id"] != id
            || purity_wire::uint(&accept["payload"]["fill_amount"]).ok() != Some(amount)
            || taken["event_id"] != take
        {
            return Err(JournalError::Conflict);
        }
        if !reservation["resolution"].is_null() {
            resolved += 1;
            if reservation["resolution"] == "Settled" {
                initial = initial.checked_add(amount).ok_or(JournalError::Conflict)?;
            }
        }
    }
    Inventory::restore(
        inventory,
        initial,
        inventory["min_fill"]
            .as_u64()
            .ok_or(JournalError::Conflict)?,
        inventory["step"].as_u64().ok_or(JournalError::Conflict)?,
    )
    .map_err(|_| JournalError::Conflict)?;
    if trades.len() != accepted.len() || trades.len() != takes.len() {
        return Err(JournalError::Conflict);
    }
    if let Some(old) = previous {
        if old["kind"] != "maker_order_v1" || old["order_id"] != id {
            return Err(JournalError::Conflict);
        }
        for field in ["accepted", "takes", "maker_inventory_resolutions"] {
            if let Some(entries) = old[field].as_object() {
                for (key, value) in entries {
                    if state[field][key] != *value {
                        return Err(JournalError::Conflict);
                    }
                }
            }
        }
        let old_trades = old["inventory"]["trades"]
            .as_object()
            .ok_or(JournalError::Conflict)?;
        if trades.iter().any(|(trade, reservation)| {
            !old_trades.contains_key(trade) && !reservation["resolution"].is_null()
        }) {
            return Err(JournalError::Conflict);
        }
        for (trade, old_reservation) in old_trades {
            let new = &inventory["trades"][trade];
            if new["take"] != old_reservation["take"]
                || new["amount"] != old_reservation["amount"]
                || !resolving && *new != *old_reservation
                || !old_reservation["resolution"].is_null() && new != old_reservation
            {
                return Err(JournalError::Conflict);
            }
        }
        if inventory["min_fill"] != old["inventory"]["min_fill"]
            || inventory["step"] != old["inventory"]["step"]
            || old["inventory"]["closed"] == true && inventory["closed"] != true
            || !resolving && inventory["remaining"] != old["inventory"]["remaining"]
            || !resolving
                && state.get("maker_inventory_resolutions")
                    != old.get("maker_inventory_resolutions")
        {
            return Err(JournalError::Conflict);
        }
    } else if !restoring && (resolved != 0 || state.get("maker_inventory_resolutions").is_some()) {
        return Err(JournalError::Conflict);
    }
    Ok(())
}

#[derive(Debug, Error)]
pub enum MakerError {
    #[error("expired or future-dated order message")]
    Expired,
    #[error("invalid order acceptance or stored inventory")]
    Invalid,
    #[error("accept delivery failed")]
    Transport,
    #[error("journal error: {0}")]
    Journal(#[from] JournalError),
}

/// Revalidate persisted ACCEPTs immediately before delivery. The transport must enforce
/// the supplied deadline for its own network send, since it can block after this check.
pub fn dispatch_pending_accepts<C, F>(
    journal: &mut Journal,
    order: &VerifiedEvent,
    utc_upper: C,
    publish: F,
) -> Result<usize, MakerError>
where
    C: FnMut() -> u64,
    F: FnMut(&Value, u64) -> Result<(), ()>,
{
    dispatch_accepts(journal, order, None, utc_upper, publish)
}

pub fn dispatch_pending_accept<C, F>(
    journal: &mut Journal,
    order: &VerifiedEvent,
    take_id: &str,
    utc_upper: C,
    publish: F,
) -> Result<usize, MakerError>
where
    C: FnMut() -> u64,
    F: FnMut(&Value, u64) -> Result<(), ()>,
{
    dispatch_accepts(journal, order, Some(take_id), utc_upper, publish)
}

pub(super) fn dispatch_accepts<C, F>(
    journal: &mut Journal,
    order: &VerifiedEvent,
    selected_take: Option<&str>,
    mut utc_upper: C,
    mut publish: F,
) -> Result<usize, MakerError>
where
    C: FnMut() -> u64,
    F: FnMut(&Value, u64) -> Result<(), ()>,
{
    let state = journal.load(order.id())?.ok_or(MakerError::Invalid)?.1;
    if state["kind"] != "maker_order_v1"
        || state["order_id"] != order.id()
        || state["inventory"]["closed"] == true
        || state["recovery_only"] == true
        || inventory_has_risk(&journal.connection, &journal.key, &state)?
    {
        return Err(MakerError::Invalid);
    }
    let accepted = state["accepted"].as_object().ok_or(MakerError::Invalid)?;
    let takes = state["takes"].as_object().ok_or(MakerError::Invalid)?;
    let mut delivered = 0;
    for action in journal.pending(order.id())? {
        if selected_take.is_some_and(|id| action.payload["event"]["payload"]["take_id"] != id) {
            continue;
        }
        journal
            .with_pending_action(order.id(), &action.id, |action| -> Result<(), MakerError> {
                if action.payload["type"] != "ACCEPT"
                    || action.payload.as_object().map(|v| v.len()) != Some(2)
                {
                    return Err(MakerError::Invalid);
                }
                let event = &action.payload["event"];
                let take_id = event["payload"]["take_id"]
                    .as_str()
                    .ok_or(MakerError::Invalid)?;
                if accepted.get(take_id) != Some(event) || event["event_id"] != action.id {
                    return Err(MakerError::Invalid);
                }
                let now = utc_upper();
                let deadline = purity_wire::uint(&event["payload"]["reservation_deadline"])
                    .map_err(|_| MakerError::Invalid)?;
                let take_value = takes.get(take_id).ok_or(MakerError::Invalid)?;
                if purity_wire::uint(&take_value["created_at"]).map_err(|_| MakerError::Invalid)?
                    > now
                    || purity_wire::uint(&take_value["expires_at"])
                        .map_err(|_| MakerError::Invalid)?
                        <= now
                {
                    return Err(MakerError::Expired);
                }
                let take_bytes = serde_json::to_vec(take_value).map_err(|_| MakerError::Invalid)?;
                let verified_take = verify(
                    &take_bytes,
                    VerifyTime {
                        now,
                        future_tolerance: 0,
                    },
                )
                .map_err(|_| MakerError::Invalid)?;
                if verified_take.kind() != "TAKE"
                    || verified_take.id() != take_id
                    || verified_take.value()["payload"]["order_id"] != order.id()
                    || verified_take.value()["network_context"] != order.value()["network_context"]
                {
                    return Err(MakerError::Invalid);
                }
                if !active(order, now)
                    || now >= deadline
                    || purity_wire::uint(&event["created_at"]).map_err(|_| MakerError::Invalid)?
                        > now
                    || purity_wire::uint(&event["expires_at"]).map_err(|_| MakerError::Invalid)?
                        <= now
                {
                    return Err(MakerError::Expired);
                }
                let bytes = serde_json::to_vec(event).map_err(|_| MakerError::Invalid)?;
                let verified = verify(
                    &bytes,
                    VerifyTime {
                        now,
                        future_tolerance: 0,
                    },
                )
                .map_err(|_| MakerError::Invalid)?;
                if verified.kind() != "ACCEPT"
                    || verified.value()["payload"]["order_id"] != order.id()
                    || verified.author() != order.author()
                {
                    return Err(MakerError::Invalid);
                }
                publish(event, deadline).map_err(|_| MakerError::Transport)?;
                Ok(())
            })?
            .ok_or(MakerError::Invalid)??;
        journal.ack(order.id(), &action.id)?;
        delivered += 1;
    }
    Ok(delivered)
}

fn active(event: &VerifiedEvent, now: u64) -> bool {
    let value = event.value();
    matches!(
        (
            purity_wire::uint(&value["created_at"]),
            purity_wire::uint(&value["expires_at"])
        ),
        (Ok(created), Ok(expires)) if created <= now && now < expires
    )
}

/// Persist the reservation and exact signed ACCEPT in one journal transaction before transmission.
/// The caller must first approve swap settlement semantics; this only checks order bindings.
pub fn accept_order(
    journal: &mut Journal,
    order: &VerifiedEvent,
    take: &VerifiedEvent,
    accept: &VerifiedEvent,
    limits: &MarketLimits,
    now: u64,
) -> Result<Value, MakerError> {
    if !active(order, now) || !active(take, now) || !active(accept, now) {
        return Err(MakerError::Expired);
    }
    validate_take(order, take, limits).map_err(|_| MakerError::Invalid)?;
    let order_payload = &order.value()["payload"];
    let integer = |v: &Value| purity_wire::uint(v).map_err(|_| MakerError::Invalid);
    let price = Price::new(
        integer(&order_payload["price"]["N"])?,
        integer(&order_payload["price"]["D"])?,
        limits.base_decimals(),
    )
    .map_err(|_| MakerError::Invalid)?;
    let initial = integer(&order_payload["amount"])?;
    let min_fill = integer(&order_payload["min_fill"])?;
    let step = u64::try_from(price.step()).map_err(|_| MakerError::Invalid)?;
    for _ in 0..8 {
        let prior = journal.load(order.id())?;
        let (revision, mut state, mut inventory) = if let Some((revision, state)) = prior {
            if state["kind"] != "maker_order_v1"
                || state["order_id"] != order.id()
                || state["inventory"]["closed"] == true
                || state["recovery_only"] == true
                || inventory_has_risk(&journal.connection, &journal.key, &state)?
            {
                return Err(MakerError::Invalid);
            }
            let inventory = Inventory::restore(&state["inventory"], initial, min_fill, step)
                .map_err(|_| MakerError::Invalid)?;
            (revision, state, inventory)
        } else {
            let inventory =
                Inventory::new(initial, min_fill, step).map_err(|_| MakerError::Invalid)?;
            (
                0,
                json!({"kind":"maker_order_v1","order_id":order.id(),"inventory":inventory,"accepted":{},"takes":{}}),
                inventory,
            )
        };
        let accepted = state["accepted"].as_object().ok_or(MakerError::Invalid)?;
        if let Some(previous) = accepted.get(take.id()) {
            if matches!(
                state["inventory"]["trades"][previous["payload"]["trade_id"]
                    .as_str()
                    .ok_or(MakerError::Invalid)?]["resolution"]
                    .as_str(),
                Some("Settled" | "RefundConfirmed" | "UnreleasedAborted" | "CancelConfirmed")
            ) {
                return Err(MakerError::Invalid);
            }
            let bytes = serde_json::to_vec(previous).map_err(|_| MakerError::Invalid)?;
            let stored = verify(
                &bytes,
                VerifyTime {
                    now,
                    future_tolerance: 0,
                },
            )
            .map_err(|_| MakerError::Invalid)?;
            if stored.kind() != "ACCEPT"
                || stored.value()["payload"]["order_id"] != order.id()
                || stored.value()["payload"]["take_id"] != take.id()
            {
                return Err(MakerError::Invalid);
            }
            if now >= integer(&stored.value()["payload"]["reservation_deadline"])? {
                return Err(MakerError::Expired);
            }
            return Ok(stored.value().clone());
        }
        journal.ensure_new_trade_namespace()?;
        if now >= integer(&accept.value()["payload"]["reservation_deadline"])? {
            return Err(MakerError::Expired);
        }
        prepare_accept(order, take, accept, limits, &mut inventory)
            .map_err(|_| MakerError::Invalid)?;
        *state.get_mut("inventory").ok_or(MakerError::Invalid)? =
            serde_json::to_value(inventory).map_err(|_| MakerError::Invalid)?;
        state["takes"]
            .as_object_mut()
            .ok_or(MakerError::Invalid)?
            .insert(take.id().into(), take.value().clone());
        state["accepted"]
            .as_object_mut()
            .ok_or(MakerError::Invalid)?
            .insert(take.id().into(), accept.value().clone());
        let action = Action {
            id: accept.id().into(),
            payload: json!({"type":"ACCEPT","event":accept.value()}),
        };
        match journal.commit(order.id(), revision, &state, &[action]) {
            Ok(_) => return Ok(accept.value().clone()),
            Err(JournalError::Conflict) => continue,
            Err(other) => return Err(MakerError::Journal(other)),
        }
    }
    Err(MakerError::Journal(JournalError::Conflict))
}

pub(super) fn accept_source_is_blocked(
    connection: &rusqlite::Connection,
    key: &[u8; 32],
    action: &Action,
) -> Result<bool, JournalError> {
    let trade = action.payload["event"]["payload"]["trade_id"]
        .as_str()
        .ok_or(JournalError::Conflict)?;
    let row: Option<(u64, String)> = connection
        .query_row(
            "SELECT revision,state FROM trades WHERE id=?1",
            [crate::journal_trade_row(key, trade)?],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| JournalError::Storage)?;
    let Some((revision, raw)) = row else {
        return Ok(false);
    };
    let source = crate::open_value(
        key,
        &serde_json::to_vec(&("state", trade, revision)).map_err(|_| JournalError::Storage)?,
        &raw,
    )?;
    let events = crate::validate_transcript_against_state(trade, &source)?;
    Ok(
        events.is_none_or(|events| events[2].value() != &action.payload["event"])
            || source["recovery_only"] == true
            || source["funding_cancel_requested"] == true
            || source.get("local_abort_event").is_some()
            || source.get("peer_abort_event").is_some()
            || ["first", "second"].into_iter().any(|leg| {
                source["watch_reorg_pending"][leg] == true
                    || source["settlement_observation_fault"][leg] == true
            }),
    )
}
