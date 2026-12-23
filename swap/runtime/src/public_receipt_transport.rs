use crate::{
    receipt::bound_receipt_state, Action, CommitAuthority, Error, Journal, ReadyDispatchStatus,
    RegtestRecoverySource, RegtestSettlementReviewRequest, StageFundingError,
    VerifiedRegtestReceipt,
};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};

const FIELD: &str = "public_receipt_publications";
const LIMIT: usize = 32;

fn latest_event(trade: &str, state: &Value, now: u64) -> Result<VerifiedEvent, Error> {
    crate::public_receipt::validate_state(trade, state)?;
    let saved = state["local_public_receipts"]
        .as_array()
        .and_then(|r| r.last())
        .ok_or(Error::Conflict)?;
    let event = purity_wire::verify(
        &purity_wire::canonical(&saved["event"]).map_err(|_| Error::Conflict)?,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| Error::Conflict)?;
    crate::receipt_proposal::validate_event(trade, state, &event, true, "TRADE_RECEIPT")?;
    Ok(event)
}

pub(crate) fn validate_state(trade: &str, state: &Value) -> Result<(), Error> {
    let Some(records) = state.get(FIELD) else {
        return Ok(());
    };
    let records = records.as_array().ok_or(Error::Conflict)?;
    if records.is_empty() || records.len() > LIMIT {
        return Err(Error::Conflict);
    }
    let mut ids = std::collections::BTreeSet::new();
    for record in records {
        if record.as_object().is_none_or(|r| r.len() != 4) {
            return Err(Error::Conflict);
        }
        let id = record["event_id"].as_str().ok_or(Error::Conflict)?;
        let authorized =
            purity_wire::uint(&record["authorized_at_utc"]).map_err(|_| Error::Conflict)?;
        let saved = state["local_public_receipts"]
            .as_array()
            .and_then(|r| r.iter().find(|r| r["event"]["event_id"] == id))
            .ok_or(Error::Conflict)?;
        let event = purity_wire::verify(
            &purity_wire::canonical(&saved["event"]).map_err(|_| Error::Conflict)?,
            VerifyTime {
                now: authorized,
                future_tolerance: 0,
            },
        )
        .map_err(|_| Error::Conflict)?;
        crate::receipt_proposal::validate_event(trade, state, &event, true, "TRADE_RECEIPT")?;
        if !ids.insert(id) {
            return Err(Error::Conflict);
        }
        for field in ["first_tip", "second_tip"] {
            let text = record[field].as_str().ok_or(Error::Conflict)?;
            if text.len() != 64
                || !text
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err(Error::Conflict);
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_transition(
    previous: Option<&Value>,
    state: &Value,
    actions: &[Action],
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    let old = previous.and_then(|s| s.get(FIELD));
    let has_action = actions.iter().any(|a| a.payload["type"] == "TRADE_RECEIPT");
    if old == state.get(FIELD) {
        return if authorized || has_action {
            Err(Error::Conflict)
        } else {
            Ok(())
        };
    }
    if previous.is_none() && restoring && actions.is_empty() {
        return Ok(());
    }
    let before = previous.ok_or(Error::Conflict)?;
    let old = old
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let new = state[FIELD].as_array().ok_or(Error::Conflict)?;
    if !authorized
        || before["recovery_only"] == true
        || new.len() != old.len() + 1
        || !new.starts_with(old)
        || actions.len() != 1
        || !has_action
        || before
            .as_object()
            .ok_or(Error::Conflict)?
            .iter()
            .any(|(k, v)| k != FIELD && state.get(k) != Some(v))
        || state
            .as_object()
            .ok_or(Error::Conflict)?
            .keys()
            .any(|k| k != FIELD && !before.as_object().unwrap().contains_key(k))
    {
        return Err(Error::Conflict);
    }
    let record = new.last().unwrap();
    let event = latest_event(
        actions[0].payload["event"]["payload"]["receipt_body"]["trade_id"]
            .as_str()
            .ok_or(Error::Conflict)?,
        state,
        purity_wire::uint(&record["authorized_at_utc"]).map_err(|_| Error::Conflict)?,
    )?;
    if record["event_id"] != event.id()
        || actions[0].id != event.id()
        || actions[0].payload != json!({"type":"TRADE_RECEIPT","event":event.value()})
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

pub(crate) fn action_is_sendable(state: &Value, action: &Action) -> bool {
    state[FIELD]
        .as_array()
        .and_then(|r| r.last())
        .is_some_and(|record| record["event_id"] == action.id)
        && state["local_public_receipts"]
            .as_array()
            .and_then(|r| r.last())
            .is_some_and(|saved| {
                saved["event"]["event_id"] == action.id
                    && action.payload == json!({"type":"TRADE_RECEIPT","event":saved["event"]})
                    && crate::control_utc(0).is_ok_and(|now| {
                        purity_wire::uint(&saved["event"]["created_at"])
                            .is_ok_and(|created| created <= now)
                            && purity_wire::uint(&saved["event"]["expires_at"])
                                .is_ok_and(|expiry| now < expiry)
                    })
            })
        && ["first", "second"].iter().all(|leg| {
            state["watch_reorg_pending"][leg] != true
                && state["settlement_observation_fault"][leg] != true
        })
}

/// Separately authorizes publication of the exact existing signature. This
/// neither signs nor sends; recovery and acknowledged actions stay inactive.
pub fn queue_public_trade_receipt<F>(
    request: &RegtestSettlementReviewRequest<'_>,
    order: &VerifiedEvent,
    journal: &mut Journal,
    approve_publication: F,
) -> Result<VerifiedEvent, StageFundingError>
where
    F: FnOnce(&VerifiedEvent, &VerifiedRegtestReceipt) -> bool,
{
    let trade = request.agreement.validated().trade_id();
    let (_, state) = bound_receipt_state(journal, request, order)?;
    validate_state(trade, &state)?;
    let event = latest_event(trade, &state, crate::control_utc(0)?)
        .map_err(|_| StageFundingError::State)?;
    let proof = crate::observe_regtest_receipt(request, order, journal)?;
    let (revision, state) = bound_receipt_state(journal, request, order)?;
    if event.value()["payload"]["receipt_id"] != proof.receipt_id()
        || event.value()["payload"]["receipt_body"] != *proof.body()
    {
        return Err(StageFundingError::State);
    }
    let records = state[FIELD].as_array();
    if records.is_some_and(|r| r.iter().any(|r| r["event_id"] == event.id())) {
        return Ok(event);
    }
    if records.is_some_and(|r| r.len() >= LIMIT) || !approve_publication(&event, &proof) {
        return Err(StageFundingError::LocalPolicy);
    }
    if bound_receipt_state(journal, request, order)?.0 != revision {
        return Err(StageFundingError::State);
    }
    let current = crate::observe_regtest_receipt(request, order, journal)?;
    if current.body() != proof.body()
        || current.receipt_id() != proof.receipt_id()
        || current.review().first.tip != proof.review().first.tip
        || current.review().second.tip != proof.review().second.tip
        || bound_receipt_state(journal, request, order)?.0 != revision
    {
        return Err(StageFundingError::State);
    }
    let now = crate::control_utc(0)?;
    if latest_event(trade, &state, now)
        .map_err(|_| StageFundingError::State)?
        .value()
        != event.value()
    {
        return Err(StageFundingError::State);
    }
    let mut next = state;
    if next.get(FIELD).is_none() {
        next[FIELD] = json!([]);
    }
    next[FIELD].as_array_mut().ok_or(StageFundingError::State)?.push(json!({
        "event_id":event.id(),"authorized_at_utc":now.to_string(),
        "first_tip":hex::encode(current.review().first.tip),"second_tip":hex::encode(current.review().second.tip)}));
    journal.commit_inner(
        trade,
        revision,
        &next,
        &[Action {
            id: event.id().into(),
            payload: json!({"type":"TRADE_RECEIPT","event":event.value()}),
        }],
        CommitAuthority::PublicReceiptPublication,
    )?;
    Ok(event)
}

/// Revalidates current settlement and fences the exact publication callback.
/// Transport implementations must recheck across any later handshake delay.
pub fn dispatch_pending_public_trade_receipt<F>(
    request: &RegtestSettlementReviewRequest<'_>,
    order: &VerifiedEvent,
    journal: &mut Journal,
    send: F,
) -> Result<ReadyDispatchStatus, StageFundingError>
where
    F: FnOnce(&Value) -> bool,
{
    dispatch_public_receipt_inner(request, order, journal, |event, _| Ok(send(event.value())))
}

#[derive(Debug, serde::Serialize)]
pub struct PublicReceiptRelayDispatch {
    pub status: &'static str,
    pub attempts: usize,
    pub accepted_relays: usize,
}

/// Sends the original approved public event after a fresh check at every relay.
/// Unknown delivery and partial fanout failures retain the original action.
pub fn dispatch_public_trade_receipt_via_relays(
    request: &RegtestSettlementReviewRequest<'_>,
    order: &VerifiedEvent,
    journal: &mut Journal,
    urls: &[String],
) -> Result<PublicReceiptRelayDispatch, StageFundingError> {
    if urls.is_empty()
        || urls.len() > 4
        || urls.iter().collect::<std::collections::BTreeSet<_>>().len() != urls.len()
        || urls.iter().any(|url| !crate::valid_private_relay_url(url))
    {
        return Err(StageFundingError::LocalPolicy);
    }
    let mut report = PublicReceiptRelayDispatch {
        status: "no_pending",
        attempts: 0,
        accepted_relays: 0,
    };
    let status = dispatch_public_receipt_inner(request, order, journal, |event, proof| {
        for url in urls {
            report.attempts += 1;
            let mut gate_error = None;
            let accepted =
                crate::relay_inbox::publish_public_relay_event_checked(url, event, || {
                    match validate_publication_boundary(request, event, proof) {
                        Ok(()) => true,
                        Err(error) => {
                            gate_error = Some(error);
                            false
                        }
                    }
                });
            if let Some(error) = gate_error {
                return Err(error);
            }
            if accepted.unwrap_or(false) {
                report.accepted_relays += 1;
            }
        }
        Ok(report.accepted_relays > 0)
    })?;
    report.status = match status {
        ReadyDispatchStatus::NoPending => "no_pending",
        ReadyDispatchStatus::RiskPaused => "risk_paused",
        ReadyDispatchStatus::Retryable => "retryable",
        ReadyDispatchStatus::TransportAccepted => "transport_accepted",
    };
    Ok(report)
}

fn validate_publication_boundary(
    request: &RegtestSettlementReviewRequest<'_>,
    event: &VerifiedEvent,
    proof: &VerifiedRegtestReceipt,
) -> Result<(), StageFundingError> {
    for (backend, evidence) in [
        (request.first_backend, &proof.review().first),
        (request.second_backend, &proof.review().second),
    ] {
        let tip =
            RegtestRecoverySource::from(backend).observe_tip(&hex::encode(evidence.profile))?;
        if tip.tip_hash != hex::encode(evidence.tip) {
            return Err(StageFundingError::Backend);
        }
    }
    let now = crate::control_utc(0)?;
    purity_swap::evaluate_settlement(
        request.policy,
        &proof.review().first,
        &proof.review().second,
        now.checked_sub(request.clock_uncertainty_seconds)
            .ok_or(StageFundingError::LocalPolicy)?,
        now.checked_add(request.clock_uncertainty_seconds)
            .ok_or(StageFundingError::LocalPolicy)?,
    )?;
    purity_wire::verify(
        &purity_wire::canonical(event.value()).map_err(|_| StageFundingError::State)?,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| StageFundingError::State)?;
    Ok(())
}

fn dispatch_public_receipt_inner<F>(
    request: &RegtestSettlementReviewRequest<'_>,
    order: &VerifiedEvent,
    journal: &mut Journal,
    send: F,
) -> Result<ReadyDispatchStatus, StageFundingError>
where
    F: FnOnce(&VerifiedEvent, &VerifiedRegtestReceipt) -> Result<bool, StageFundingError>,
{
    journal.current_writer()?;
    let trade = request.agreement.validated().trade_id();
    let (_, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    validate_state(trade, &state)?;
    if state["recovery_only"] == true {
        return Ok(ReadyDispatchStatus::NoPending);
    }
    let Some(id) = state[FIELD]
        .as_array()
        .and_then(|r| r.last())
        .and_then(|r| r["event_id"].as_str())
    else {
        return Ok(ReadyDispatchStatus::NoPending);
    };
    if !journal.has_unacked_action(trade, id)? {
        return Ok(ReadyDispatchStatus::NoPending);
    }
    if ["first", "second"].iter().any(|leg| {
        state["watch_reorg_pending"][leg] == true
            || state["settlement_observation_fault"][leg] == true
    }) {
        return Ok(ReadyDispatchStatus::RiskPaused);
    }
    let event = match latest_event(trade, &state, crate::control_utc(0)?) {
        Ok(event) if event.id() == id => event,
        _ => return Ok(ReadyDispatchStatus::NoPending),
    };
    let proof = crate::observe_regtest_receipt(request, order, journal)?;
    if event.value()["payload"]["receipt_id"] != proof.receipt_id()
        || event.value()["payload"]["receipt_body"] != *proof.body()
    {
        return Err(StageFundingError::State);
    }
    let result = journal.with_pending_public_receipt_action(trade, id, |action| {
        if action.payload != json!({"type":"TRADE_RECEIPT","event":event.value()}) {
            return Err(StageFundingError::State);
        }
        validate_publication_boundary(request, &event, &proof)?;
        Ok(if send(&event, &proof)? {
            ReadyDispatchStatus::TransportAccepted
        } else {
            ReadyDispatchStatus::Retryable
        })
    })?;
    match result {
        Some(Ok(ReadyDispatchStatus::TransportAccepted)) => {
            journal.ack(trade, id)?;
            Ok(ReadyDispatchStatus::TransportAccepted)
        }
        Some(status) => status,
        None => Ok(ReadyDispatchStatus::NoPending),
    }
}
