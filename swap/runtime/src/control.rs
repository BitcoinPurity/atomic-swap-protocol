use crate::{Error, Journal};
use bitcoin::secp256k1::{Keypair, Secp256k1};
use purity_swap::{ApprovedAssetLimits, SignedAgreement};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use zeroize::Zeroizing;

#[derive(Clone, Copy)]
pub struct LocalAbortRequest<'a> {
    pub trade_id: &'a str,
    pub phase: &'a str,
    pub reason_code: &'a str,
    pub lifetime_seconds: u64,
}

fn source(
    journal: &Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
) -> Result<(SignedAgreement, Value, String), Error> {
    journal.current_writer()?;
    let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
    let (_, state) = journal.load(trade)?.ok_or(Error::Conflict)?;
    if state["recovery_only"] == true {
        return Err(Error::Conflict);
    }
    let author = Keypair::from_seckey_slice(&Secp256k1::new(), key)
        .map_err(|_| Error::Conflict)?
        .x_only_public_key()
        .0
        .to_string();
    let terms = agreement.validated().terms();
    if author != terms["maker_pubkey"] && author != terms["taker_pubkey"] {
        return Err(Error::Conflict);
    }
    if state["ready_sent"] == true {
        let ready = crate::verify_ready_event(&state["ready_event"], trade)?;
        if ready.author() != author || state["watch_installed"] != true {
            return Err(Error::Conflict);
        }
    } else if author != terms["maker_pubkey"] {
        return Err(Error::Conflict);
    }
    Ok((agreement, state, author))
}

pub fn abort_preparation_identity(
    journal: &Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
) -> Result<String, Error> {
    source(journal, assets, trade, key).map(|(_, _, author)| author)
}

fn saved_event(
    state: &Value,
    field: &str,
    author: &str,
    agreement: &SignedAgreement,
) -> Result<VerifiedEvent, Error> {
    let value = &state[field];
    let created = purity_wire::uint(&value["created_at"]).map_err(|_| Error::Conflict)?;
    let event = purity_wire::verify(
        &purity_wire::canonical(value).map_err(|_| Error::Conflict)?,
        VerifyTime {
            now: created,
            future_tolerance: 0,
        },
    )
    .map_err(|_| Error::Conflict)?;
    let (kind, id_field) = if field == "local_abort_event" {
        ("ABORT", "local_abort_event_id")
    } else {
        ("ABORT_ACK", "local_abort_ack_event_id")
    };
    if event.kind() != kind
        || event.author() != author
        || state[id_field] != event.id()
        || value["payload"]["trade_id"] != agreement.validated().trade_id()
        || value["payload"]["agreement_id"] != agreement.validated().agreement_id()
        || value["network_context"]
            != state["signed_agreement_transcript"]["accept"]["network_context"]
        || (kind == "ABORT_ACK" && value["payload"]["abort_id"] != state["peer_abort_event_id"])
    {
        return Err(Error::Conflict);
    }
    Ok(event)
}

pub(crate) fn sign_control(
    state: &Value,
    author: &str,
    kind: &str,
    payload: Value,
    key: &[u8; 32],
    lifetime_seconds: u64,
    now: u64,
) -> Result<VerifiedEvent, Error> {
    if !(1..=3600).contains(&lifetime_seconds) {
        return Err(Error::Conflict);
    }
    let expires = now.checked_add(lifetime_seconds).ok_or(Error::Conflict)?;
    let mut nonce = Zeroizing::new([0; 32]);
    let mut aux = Zeroizing::new([0; 32]);
    getrandom::getrandom(&mut *nonce).map_err(|_| Error::Storage)?;
    getrandom::getrandom(&mut *aux).map_err(|_| Error::Storage)?;
    purity_wire::sign(
        json!({"protocol":if kind == "TRADE_RECEIPT" {"purity-order"} else {"purity-swap"},"protocol_version":"1","message_type":kind,
        "network_context":state["signed_agreement_transcript"]["accept"]["network_context"],
        "author_pubkey":author,"created_at":now.to_string(),"expires_at":expires.to_string(),
        "nonce":hex::encode(*nonce),"extensions":[],"payload":payload}),
        key,
        &aux,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| Error::Conflict)
}

fn known_transactions(state: &Value) -> Result<Value, Error> {
    let own = if state["ready_event"]["payload"]["sender_role"] == "Initiator" {
        "first"
    } else {
        "second"
    };
    let mut entries = BTreeSet::new();
    let mut add = |leg: &str, value: &Value, kind: &str| -> Result<(), Error> {
        if value.is_null() {
            return Ok(());
        }
        let txid = value["txid"].as_str().ok_or(Error::Conflict)?;
        entries.insert((leg.to_owned(), txid.to_owned(), kind.to_owned()));
        Ok(())
    };
    add(own, &state["frozen_funding"], "funding")?;
    add(
        "first",
        &state["first_funding_notice_event"]["payload"],
        "funding",
    )?;
    add(
        "second",
        &state["peer_second_funding_notice"]["payload"],
        "funding",
    )?;
    add(own, &state["funding_cancel"], "cancel")?;
    add("first", &state["queued_first_redeem"], "redeem")?;
    add("second", &state["queued_second_redeem"], "redeem")?;
    for (field, leg, kind) in [
        ("funding_cancel_replacements", own, "cancel"),
        ("funding_cpfp_attempts", own, "cpfp"),
        ("refund_attempts", own, "refund"),
        ("first_redeem_replacements", "first", "redeem"),
        ("second_redeem_replacements", "second", "redeem"),
    ] {
        if let Some(records) = state[field].as_array() {
            for record in records {
                add(leg, record, kind)?;
            }
        }
    }
    Ok(Value::Array(
        entries
            .into_iter()
            .take(64)
            .map(|(leg, txid, kind)| json!({"leg":leg,"txid":txid,"kind":kind}))
            .collect(),
    ))
}

/// Creates immutable termination evidence without changing recovery obligations.
pub fn prepare_local_abort(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    request: LocalAbortRequest<'_>,
    key: &[u8; 32],
    now_utc: u64,
) -> Result<VerifiedEvent, Error> {
    let (agreement, state, author) = source(journal, assets, request.trade_id, key)?;
    if state.get("local_abort_event").is_some() {
        return saved_event(&state, "local_abort_event", &author, &agreement);
    }
    let valid_code = |text: &str| {
        (1..=64).contains(&text.len())
            && text
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    };
    if !valid_code(request.phase) || !valid_code(request.reason_code) {
        return Err(Error::Conflict);
    }
    let now = crate::control_utc(now_utc)?;
    let accepted = purity_wire::uint(&state["signed_agreement_transcript"]["accept"]["created_at"])
        .map_err(|_| Error::Conflict)?;
    if now < accepted
        || (state["ready_sent"] == true
            && now
                < purity_wire::uint(&state["ready_event"]["created_at"])
                    .map_err(|_| Error::Conflict)?)
    {
        return Err(Error::Conflict);
    }
    let event = sign_control(
        &state,
        &author,
        "ABORT",
        json!({"trade_id":request.trade_id,"agreement_id":agreement.validated().agreement_id(),
        "phase":request.phase,"reason_code":request.reason_code,"known_transactions":known_transactions(&state)?}),
        key,
        request.lifetime_seconds,
        now,
    )?;
    if state["ready_sent"] == true {
        crate::stage_local_abort(journal, &agreement, &event, now)?;
    } else {
        crate::stage_pre_ready_maker_abort(journal, &agreement, &event, now)?;
    }
    Ok(event)
}

/// Acknowledges only the exact peer ABORT already durably accepted locally.
pub fn prepare_local_abort_ack(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
    lifetime_seconds: u64,
    now_utc: u64,
) -> Result<VerifiedEvent, Error> {
    let (agreement, state, author) = source(journal, assets, trade, key)?;
    if state.get("local_abort_ack_event").is_some() {
        return saved_event(&state, "local_abort_ack_event", &author, &agreement);
    }
    let peer = state.get("peer_abort_event").ok_or(Error::Conflict)?;
    let created = purity_wire::uint(&peer["created_at"]).map_err(|_| Error::Conflict)?;
    let now = crate::control_utc(now_utc)?;
    let verified = purity_wire::verify(
        &purity_wire::canonical(peer).map_err(|_| Error::Conflict)?,
        VerifyTime {
            now: created,
            future_tolerance: 0,
        },
    )
    .map_err(|_| Error::Conflict)?;
    if state["ready_sent"] != true
        || created > now
        || verified.kind() != "ABORT"
        || state["peer_abort_event_id"] != verified.id()
        || verified.author()
            != if author == agreement.validated().terms()["maker_pubkey"] {
                agreement.validated().terms()["taker_pubkey"]
                    .as_str()
                    .ok_or(Error::Conflict)?
            } else {
                agreement.validated().terms()["maker_pubkey"]
                    .as_str()
                    .ok_or(Error::Conflict)?
            }
        || peer["payload"]["trade_id"] != trade
        || peer["payload"]["agreement_id"] != agreement.validated().agreement_id()
        || peer["network_context"] != state["ready_event"]["network_context"]
    {
        return Err(Error::Conflict);
    }
    let event = sign_control(
        &state,
        &author,
        "ABORT_ACK",
        json!({"trade_id":trade,"agreement_id":agreement.validated().agreement_id(),
        "abort_id":verified.id(),"stopped_actions":[]}),
        key,
        lifetime_seconds,
        now,
    )?;
    crate::stage_local_abort_ack(journal, &agreement, &event, now)?;
    Ok(event)
}
