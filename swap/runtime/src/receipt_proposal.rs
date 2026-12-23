use crate::{CommitAuthority, Error, Journal};
use purity_swap::SignedAgreement;
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};

const FIELD: &str = "peer_receipt_proposals";
const LIMIT: usize = 32;

pub(super) fn validate_event(
    id: &str,
    state: &Value,
    event: &VerifiedEvent,
    own: bool,
    kind: &str,
) -> Result<(), Error> {
    let transcript = crate::validate_transcript_against_state(id, state)?.ok_or(Error::Conflict)?;
    let terms = &transcript[2].value()["payload"]["settlement"];
    let local = state["ready_event"]["author_pubkey"]
        .as_str()
        .ok_or(Error::Conflict)?;
    let peer = if local == transcript[0].author() {
        transcript[1].author()
    } else if local == transcript[1].author() {
        transcript[0].author()
    } else {
        return Err(Error::Conflict);
    };
    let payload = &event.value()["payload"];
    let body = &payload["receipt_body"];
    let (base, quote) = if terms["first"]["chain_profile"] == terms["context"]["base_chain_profile"]
    {
        (&terms["first"]["amount"], &terms["second"]["amount"])
    } else {
        (&terms["second"]["amount"], &terms["first"]["amount"])
    };
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || event.kind() != kind
        || event.author() != if own { local } else { peer }
        || event.value()["network_context"] != transcript[2].value()["network_context"]
        || (kind == "RECEIPT_PROPOSE"
            && (payload["trade_id"] != id
                || payload["agreement_id"] != transcript[2].value()["payload"]["agreement_id"]))
        || body["trade_id"] != id
        || body["agreement_id"] != transcript[2].value()["payload"]["agreement_id"]
        || body["order_id"] != terms["order_id"]
        || body["maker_pubkey"] != terms["maker_pubkey"]
        || body["taker_pubkey"] != terms["taker_pubkey"]
        || body["context"] != terms["context"]
        || body["price"] != transcript[0].value()["payload"]["price"]
        || &body["base_amount"] != base
        || &body["quote_amount"] != quote
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

pub(crate) fn validate_state(id: &str, state: &Value) -> Result<(), Error> {
    validate_peer_state(id, state, FIELD, "RECEIPT_PROPOSE")
}

pub(super) fn validate_peer_state(
    id: &str,
    state: &Value,
    field: &str,
    kind: &str,
) -> Result<(), Error> {
    let Some(raw) = state.get(field) else {
        return Ok(());
    };
    let records = raw.as_array().ok_or(Error::Conflict)?;
    if records.is_empty() || records.len() > LIMIT {
        return Err(Error::Conflict);
    }
    let mut ids = std::collections::BTreeSet::new();
    for record in records {
        if record.as_object().is_none_or(|object| object.len() != 2) {
            return Err(Error::Conflict);
        }
        let received =
            purity_wire::uint(&record["received_at_utc"]).map_err(|_| Error::Conflict)?;
        let event = purity_wire::verify(
            &purity_wire::canonical(&record["event"]).map_err(|_| Error::Conflict)?,
            VerifyTime {
                now: received,
                future_tolerance: 0,
            },
        )
        .map_err(|_| Error::Conflict)?;
        validate_event(id, state, &event, false, kind)?;
        if !ids.insert(event.id().to_owned()) {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}

pub(crate) fn validate_transition(
    previous: Option<&Value>,
    state: &Value,
    actions: &[crate::Action],
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    validate_peer_transition(previous, state, actions, restoring, authorized, FIELD)
}

pub(super) fn validate_peer_transition(
    previous: Option<&Value>,
    state: &Value,
    actions: &[crate::Action],
    restoring: bool,
    authorized: bool,
    field: &str,
) -> Result<(), Error> {
    let old = previous.and_then(|old| old.get(field));
    if old == state.get(field) {
        return if authorized {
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
    let new = state[field].as_array().ok_or(Error::Conflict)?;
    if !authorized
        || !actions.is_empty()
        || before["recovery_only"] == true
        || new.len() != old.len() + 1
        || !new.starts_with(old)
        || before
            .as_object()
            .ok_or(Error::Conflict)?
            .iter()
            .any(|(key, value)| key != field && state.get(key) != Some(value))
        || state
            .as_object()
            .ok_or(Error::Conflict)?
            .keys()
            .any(|key| key != field && !before.as_object().unwrap().contains_key(key))
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

/// Saves an authenticated counterparty claim, not verified settlement or any
/// consent to sign, publish, release inventory or change funds permissions.
pub fn record_peer_receipt_proposal(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    proposal: &VerifiedEvent,
    now_utc: u64,
) -> Result<bool, Error> {
    record_peer_claim(
        journal,
        agreement,
        proposal,
        now_utc,
        FIELD,
        "RECEIPT_PROPOSE",
        CommitAuthority::PeerReceiptProposal,
    )
}

pub(super) fn record_peer_claim(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    proposal: &VerifiedEvent,
    now_utc: u64,
    field: &str,
    kind: &str,
    authority: CommitAuthority,
) -> Result<bool, Error> {
    journal.current_writer()?;
    let now_utc = crate::control_utc(now_utc)?;
    let id = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(id)?.ok_or(Error::Conflict)?;
    let transcript =
        crate::validate_transcript_against_state(id, &state)?.ok_or(Error::Conflict)?;
    if state["recovery_only"] == true
        || transcript[2].value()["payload"]["settlement"] != *agreement.validated().terms()
        || transcript[2].value()["payload"]["agreement_id"] != agreement.validated().agreement_id()
    {
        return Err(Error::Conflict);
    }
    let current = purity_wire::verify(
        &purity_wire::canonical(proposal.value()).map_err(|_| Error::Conflict)?,
        VerifyTime {
            now: now_utc,
            future_tolerance: 0,
        },
    )
    .map_err(|_| Error::Conflict)?;
    validate_event(id, &state, &current, false, kind)?;
    if let Some(records) = state.get(field).and_then(Value::as_array) {
        if records
            .iter()
            .any(|record| record["event"]["event_id"] == current.id())
        {
            return Ok(false);
        }
        if records.len() >= LIMIT {
            return Err(Error::Conflict);
        }
    } else if state.get(field).is_some() {
        return Err(Error::Conflict);
    } else {
        state[field] = json!([]);
    }
    state[field].as_array_mut().unwrap().push(json!({
        "event":current.value(),"received_at_utc":now_utc.to_string()
    }));
    journal.commit_inner(id, revision, &state, &[], authority)?;
    Ok(true)
}
