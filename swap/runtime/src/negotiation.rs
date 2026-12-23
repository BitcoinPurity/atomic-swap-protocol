use crate::{Action, Error, Journal};
use bitcoin::secp256k1::{Keypair, Secp256k1};
use purity_order_protocol::{MarketLimits, Price};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use zeroize::Zeroizing;

#[derive(Debug, thiserror::Error)]
pub enum NegotiationError {
    #[error("negotiation binding or approval rejected")]
    Binding,
    #[error("negotiation wire message rejected")]
    Wire(#[from] purity_wire::Error),
    #[error("negotiation journal rejected")]
    Journal(#[from] Error),
    #[error("maker reservation rejected")]
    Maker(#[from] crate::MakerError),
    #[error("negotiation relay rejected")]
    Relay(#[from] crate::RelayInboxError),
    #[error("negotiation inbox is full")]
    Capacity,
}
#[derive(Clone, Copy)]
pub struct LocalTakeRequest<'a> {
    pub order: &'a VerifiedEvent,
    pub intent_id: &'a str,
    pub proposal: &'a Value,
    pub lifetime_seconds: u64,
}
#[derive(Clone, Copy)]
pub struct LocalAcceptRequest<'a> {
    pub order: &'a VerifiedEvent,
    pub take_id: &'a str,
    pub settlement_template: &'a Value,
    pub reservation_deadline: u64,
    pub lifetime_seconds: u64,
}
pub struct LocalTake {
    pub storage_id: String,
    pub event: VerifiedEvent,
}
#[derive(Debug, serde::Serialize)]
pub struct NegotiationReception {
    pub storage_id: String,
    pub inner_event_id: String,
    pub trade_id: Option<String>,
    pub changed: bool,
}
fn market(assets: &ApprovedAssetLimits<'_>) -> Result<MarketLimits, NegotiationError> {
    MarketLimits::new(
        assets.base_asset_profile,
        8,
        assets.base_max_money,
        assets.quote_asset_profile,
        8,
        assets.quote_max_money,
    )
    .map_err(|_| NegotiationError::Binding)
}
pub(super) fn current(event: &VerifiedEvent, now: u64) -> Result<VerifiedEvent, NegotiationError> {
    Ok(purity_wire::verify(
        &purity_wire::canonical(event.value())?,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )?)
}
pub(super) fn historical(value: &Value) -> Result<VerifiedEvent, NegotiationError> {
    Ok(purity_wire::verify(
        &purity_wire::canonical(value)?,
        VerifyTime {
            now: purity_wire::uint(&value["created_at"])?,
            future_tolerance: 0,
        },
    )?)
}
pub(super) fn identity(key: &[u8; 32]) -> Result<String, NegotiationError> {
    Ok(Keypair::from_seckey_slice(&Secp256k1::new(), key)
        .map_err(|_| NegotiationError::Binding)?
        .x_only_public_key()
        .0
        .to_string())
}
pub(super) fn check_order(
    order: &VerifiedEvent,
    assets: &ApprovedAssetLimits<'_>,
) -> Result<(), NegotiationError> {
    purity_order_protocol::validate_order(order, &market(assets)?)
        .map_err(|_| NegotiationError::Binding)?;
    let c = &order.value()["payload"]["context"];
    if c["base_chain_profile"] != assets.base_chain_profile
        || c["quote_chain_profile"] != assets.quote_chain_profile
    {
        return Err(NegotiationError::Binding);
    }
    Ok(())
}
pub fn local_take_storage_id(
    order: &VerifiedEvent,
    intent: &str,
) -> Result<String, NegotiationError> {
    if intent.len() != 64
        || !intent
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(NegotiationError::Binding);
    }
    Ok(purity_wire::digest(
        "Purity/LocalTake/v1",
        &json!({"order_id":order.id(),"intent_id":intent}),
    )?)
}
pub fn order_negotiation_inbox_id(order: &VerifiedEvent) -> Result<String, NegotiationError> {
    Ok(purity_wire::digest(
        "Purity/LocalOrderInbox/v1",
        &json!({"order_id":order.id()}),
    )?)
}
fn sign_order_message(
    order: &VerifiedEvent,
    kind: &str,
    payload: Value,
    key: &[u8; 32],
    nonce: &[u8; 32],
    expires: u64,
    now: u64,
) -> Result<VerifiedEvent, NegotiationError> {
    let mut aux = Zeroizing::new([0; 32]);
    getrandom::getrandom(&mut *aux).map_err(|_| Error::Storage)?;
    Ok(purity_wire::sign(
        json!({"protocol":"purity-order","protocol_version":"1","message_type":kind,"network_context":order.value()["network_context"],"author_pubkey":identity(key)?,"created_at":now.to_string(),"expires_at":expires.to_string(),"nonce":hex::encode(nonce),"extensions":[],"payload":payload}),
        key,
        &aux,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )?)
}
fn expiry(order: &VerifiedEvent, lifetime: u64, now: u64) -> Result<u64, NegotiationError> {
    if !(1..=3600).contains(&lifetime) {
        return Err(NegotiationError::Binding);
    }
    let expires = now
        .checked_add(lifetime)
        .ok_or(NegotiationError::Binding)?
        .min(purity_wire::uint(&order.value()["expires_at"])?);
    if expires <= now {
        return Err(NegotiationError::Binding);
    }
    Ok(expires)
}
/// Creates one immutable local take intent, without maker authority or funds actions.
pub fn prepare_local_take(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    request: LocalTakeRequest<'_>,
    key: &[u8; 32],
    now: u64,
) -> Result<LocalTake, NegotiationError> {
    journal.current_writer()?;
    check_order(request.order, assets)?;
    let storage = local_take_storage_id(request.order, request.intent_id)?;
    let author = identity(key)?;
    if let Some((_, state)) = journal.load(&storage)? {
        if state["kind"] != "local_take_v1"
            || state["recovery_only"] == true
            || state["order"] != *request.order.value()
            || state["proposal"] != *request.proposal
        {
            return Err(NegotiationError::Binding);
        }
        let event = historical(&state["take"])?;
        if event.author() != author {
            return Err(NegotiationError::Binding);
        }
        return Ok(LocalTake {
            storage_id: storage,
            event,
        });
    }
    journal.ensure_new_trade_namespace()?;
    current(request.order, now)?;
    if author == request.order.author()
        || ["order_id", "base_amount", "quote_amount"]
            .into_iter()
            .any(|k| request.proposal.get(k).is_some())
    {
        return Err(NegotiationError::Binding);
    }
    let mut payload = request.proposal.clone();
    if !payload.is_object() {
        return Err(NegotiationError::Binding);
    }
    let price = &request.order.value()["payload"]["price"];
    let price = Price::new(
        purity_wire::uint(&price["N"])?,
        purity_wire::uint(&price["D"])?,
        8,
    )
    .map_err(|_| NegotiationError::Binding)?;
    let fill = purity_wire::uint(&payload["fill_amount"])?;
    payload["order_id"] = request.order.id().into();
    payload["base_amount"] = fill.to_string().into();
    payload["quote_amount"] = price
        .quote(fill)
        .map_err(|_| NegotiationError::Binding)?
        .to_string()
        .into();
    let expires = expiry(request.order, request.lifetime_seconds, now)?;
    let mut nonce = Zeroizing::new([0; 32]);
    getrandom::getrandom(&mut *nonce).map_err(|_| Error::Storage)?;
    let event = sign_order_message(request.order, "TAKE", payload, key, &nonce, expires, now)?;
    purity_order_protocol::validate_take(request.order, &event, &market(assets)?)
        .map_err(|_| NegotiationError::Binding)?;
    journal.commit(&storage,0,&json!({"kind":"local_take_v1","intent_id":request.intent_id,"order":request.order.value(),"proposal":request.proposal,"take":event.value(),"take_id":event.id()}),&[Action{id:event.id().into(),payload:json!({"type":"TAKE","event":event.value()})}])?;
    Ok(LocalTake {
        storage_id: storage,
        event,
    })
}
pub(super) fn mailbox(
    order: &VerifiedEvent,
    contact: &Value,
    key: &[u8; 32],
) -> Result<String, NegotiationError> {
    if contact["recipient_key_id"] != purity_wire::private_key_id(key)?
        || contact["owner_pubkey"] != order.author()
    {
        return Err(NegotiationError::Binding);
    }
    contact["recipient_mailbox"]
        .as_str()
        .map(str::to_owned)
        .ok_or(NegotiationError::Binding)
}
/// Authenticated intake stores candidates only; it never reserves maker inventory.
pub fn receive_private_take(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    order: &VerifiedEvent,
    raw: &[u8],
    key: &[u8; 32],
    time: VerifyTime,
) -> Result<NegotiationReception, NegotiationError> {
    journal.current_writer()?;
    check_order(order, assets)?;
    current(order, time.now)?;
    let recipient = mailbox(order, &order.value()["payload"]["contact"], key)?;
    let outer = purity_wire::verify(raw, time)?;
    let take = purity_wire::open_private(&outer, key, &recipient, time)?;
    purity_order_protocol::validate_take(order, &take, &market(assets)?)
        .map_err(|_| NegotiationError::Binding)?;
    let id = order_negotiation_inbox_id(order)?;
    let (revision, mut state) = journal.load(&id)?.unwrap_or((
        0,
        json!({"kind":"order_inbox_v1","order":order.value(),"takes":{}}),
    ));
    if state["kind"] != "order_inbox_v1"
        || state["order"] != *order.value()
        || state["recovery_only"] == true
    {
        return Err(NegotiationError::Binding);
    }
    if let Some(previous) = state["takes"].get(take.id()) {
        if previous != take.value() {
            return Err(NegotiationError::Binding);
        }
        return Ok(NegotiationReception {
            storage_id: id,
            inner_event_id: take.id().into(),
            trade_id: None,
            changed: false,
        });
    }
    let created = purity_wire::uint(&take.value()["created_at"])?;
    let takes = state["takes"]
        .as_object_mut()
        .ok_or(NegotiationError::Binding)?;
    // Expired candidates can no longer be accepted, so they free their slot.
    takes.retain(|_, stored| {
        purity_wire::uint(&stored["expires_at"]).map_or(true, |end| end > created)
    });
    let author = &take.value()["author_pubkey"];
    if takes
        .values()
        .filter(|stored| stored["author_pubkey"] == *author)
        .count()
        >= 4
    {
        return Err(NegotiationError::Binding);
    }
    if takes.len() >= 64 {
        return Err(NegotiationError::Capacity);
    }
    takes.insert(take.id().into(), take.value().clone());
    journal.commit(&id, revision, &state, &[])?;
    Ok(NegotiationReception {
        storage_id: id,
        inner_event_id: take.id().into(),
        trade_id: None,
        changed: true,
    })
}
pub(super) fn attach_transcript(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    order: &VerifiedEvent,
    take: &VerifiedEvent,
    accept: &VerifiedEvent,
) -> Result<String, NegotiationError> {
    let agreement = validate_signed_agreement(order, take, accept, assets)
        .map_err(|_| NegotiationError::Binding)?;
    let trade = agreement.validated().trade_id().to_owned();
    let record = json!({"version":"1","verified_at_utc":accept.value()["created_at"],"future_tolerance_seconds":"0","order":order.value(),"take":take.value(),"accept":accept.value()});
    if let Some((_, state)) = journal.load(&trade)? {
        if state["signed_agreement_transcript"] != record || state["recovery_only"] == true {
            return Err(NegotiationError::Binding);
        }
    } else {
        journal.commit(
            &trade,
            0,
            &json!({"signed_agreement_transcript":record}),
            &[],
        )?;
    }
    Ok(trade)
}
/// The caller explicitly approves the template; swap validation precedes reservation.
pub fn prepare_local_accept(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    request: LocalAcceptRequest<'_>,
    key: &[u8; 32],
    now: u64,
) -> Result<VerifiedEvent, NegotiationError> {
    journal.current_writer()?;
    check_order(request.order, assets)?;
    if identity(key)? != request.order.author() {
        return Err(NegotiationError::Binding);
    }
    let id = order_negotiation_inbox_id(request.order)?;
    let (_, inbox) = journal.load(&id)?.ok_or(NegotiationError::Binding)?;
    if inbox["kind"] != "order_inbox_v1"
        || inbox["order"] != *request.order.value()
        || inbox["recovery_only"] == true
    {
        return Err(NegotiationError::Binding);
    }
    let take = historical(&inbox["takes"][request.take_id])?;
    if let Some((_, state)) = journal.load(request.order.id())? {
        if state["recovery_only"] == true || state["inventory"]["closed"] == true {
            return Err(NegotiationError::Binding);
        }
        if let Some(accepted) = state["accepted"].get(take.id()) {
            let event = historical(accepted)?;
            if !crate::action_is_sendable(
                &state,
                &Action {
                    id: event.id().into(),
                    payload: json!({"type":"ACCEPT", "event":event.value()}),
                },
            ) {
                return Err(NegotiationError::Binding);
            }
            let mut template = accepted["payload"]["settlement"].clone();
            for k in [
                "trade_id",
                "order_id",
                "take_id",
                "context",
                "maker_pubkey",
                "taker_pubkey",
            ] {
                template
                    .as_object_mut()
                    .ok_or(NegotiationError::Binding)?
                    .remove(k);
            }
            if template != *request.settlement_template
                || purity_wire::uint(&accepted["payload"]["reservation_deadline"])?
                    != request.reservation_deadline
            {
                return Err(NegotiationError::Binding);
            }
            attach_transcript(journal, assets, request.order, &take, &event)?;
            return Ok(event);
        }
    }
    journal.ensure_new_trade_namespace()?;
    current(request.order, now)?;
    current(&take, now)?;
    let mut terms = request.settlement_template.clone();
    if !terms.is_object()
        || [
            "trade_id",
            "order_id",
            "take_id",
            "context",
            "maker_pubkey",
            "taker_pubkey",
        ]
        .into_iter()
        .any(|k| terms.get(k).is_some())
    {
        return Err(NegotiationError::Binding);
    }
    let mut nonce = Zeroizing::new([0; 32]);
    getrandom::getrandom(&mut *nonce).map_err(|_| Error::Storage)?;
    let mut input = hex::decode(request.order.id()).map_err(|_| NegotiationError::Binding)?;
    input.extend(hex::decode(take.id()).map_err(|_| NegotiationError::Binding)?);
    input.extend_from_slice(&*nonce);
    let trade = hex::encode(purity_wire::tagged("Purity/Trade/v1", &input));
    terms["trade_id"] = trade.clone().into();
    terms["order_id"] = request.order.id().into();
    terms["take_id"] = take.id().into();
    terms["context"] = request.order.value()["payload"]["context"].clone();
    terms["maker_pubkey"] = request.order.author().into();
    terms["taker_pubkey"] = take.author().into();
    let agreement = purity_wire::digest("Purity/Settlement/v1", &terms)?;
    let expires = expiry(request.order, request.lifetime_seconds, now)?
        .min(purity_wire::uint(&take.value()["expires_at"])?)
        .min(request.reservation_deadline);
    let accept = sign_order_message(
        request.order,
        "ACCEPT",
        json!({"order_id":request.order.id(),"take_id":take.id(),"trade_id":trade,"fill_amount":take.value()["payload"]["fill_amount"],"price":request.order.value()["payload"]["price"],"settlement":terms,"agreement_id":agreement,"reservation_deadline":request.reservation_deadline.to_string()}),
        key,
        &nonce,
        expires,
        now,
    )?;
    validate_signed_agreement(request.order, &take, &accept, assets)
        .map_err(|_| NegotiationError::Binding)?;
    let stored = crate::accept_order(
        journal,
        request.order,
        &take,
        &accept,
        &market(assets)?,
        now,
    )?;
    let event = historical(&stored)?;
    attach_transcript(journal, assets, request.order, &take, &event)?;
    Ok(event)
}
/// Persists the exact maker authorization; no READY or funds permission follows.
pub fn receive_private_accept(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    storage: &str,
    raw: &[u8],
    key: &[u8; 32],
    time: VerifyTime,
) -> Result<NegotiationReception, NegotiationError> {
    journal.current_writer()?;
    let (revision, mut state) = journal.load(storage)?.ok_or(NegotiationError::Binding)?;
    if state["kind"] != "local_take_v1" || state["recovery_only"] == true {
        return Err(NegotiationError::Binding);
    }
    let order = historical(&state["order"])?;
    let take = historical(&state["take"])?;
    check_order(&order, assets)?;
    let contact = &take.value()["payload"]["contact"];
    if contact["recipient_key_id"] != purity_wire::private_key_id(key)? {
        return Err(NegotiationError::Binding);
    }
    let outer = purity_wire::verify(raw, time)?;
    if outer.author() != order.author() {
        return Err(NegotiationError::Binding);
    }
    let accept = purity_wire::open_private(
        &outer,
        key,
        contact["recipient_mailbox"]
            .as_str()
            .ok_or(NegotiationError::Binding)?,
        time,
    )?;
    if accept.kind() != "ACCEPT" {
        return Err(NegotiationError::Binding);
    }
    current(&order, time.now)?;
    current(&take, time.now)?;
    validate_signed_agreement(&order, &take, &accept, assets)
        .map_err(|_| NegotiationError::Binding)?;
    if let Some(previous) = state.get("accept") {
        if previous != accept.value() {
            return Err(NegotiationError::Binding);
        }
        let trade = attach_transcript(journal, assets, &order, &take, &accept)?;
        return Ok(NegotiationReception {
            storage_id: storage.into(),
            inner_event_id: accept.id().into(),
            trade_id: Some(trade),
            changed: false,
        });
    }
    // Saving the authorization first makes a crash before draft attachment resumable.
    state["accept"] = accept.value().clone();
    journal.commit(storage, revision, &state, &[])?;
    let trade = attach_transcript(journal, assets, &order, &take, &accept)?;
    Ok(NegotiationReception {
        storage_id: storage.into(),
        inner_event_id: accept.id().into(),
        trade_id: Some(trade),
        changed: true,
    })
}

/// Claims one network operation before any I/O; restored journals cannot activate it.
pub fn claim_order_network_slot(
    journal: &mut Journal,
    network_context: &str,
    slots: usize,
) -> Result<Option<usize>, Error> {
    journal.current_writer()?;
    if slots == 0
        || slots > 256
        || network_context.len() != 64
        || !network_context
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(Error::Conflict);
    }
    let id = purity_wire::digest(
        "Purity/LocalOrderScheduler/v1",
        &json!({"network_context":network_context}),
    )
    .map_err(|_| Error::Conflict)?;
    let (revision, mut state) = journal.load(&id)?.unwrap_or((
        0,
        json!({"kind":"order_scheduler_v1","network_context":network_context,"round":0}),
    ));
    if state["recovery_only"] == true {
        return Ok(None);
    }
    let round = state["round"].as_u64().ok_or(Error::Conflict)?;
    state["round"] = json!(round.checked_add(1).ok_or(Error::Conflict)?);
    journal.commit(&id, revision, &state, &[])?;
    Ok(Some((round % slots as u64) as usize))
}

fn validate_scheduler(
    id: &str,
    previous: Option<&Value>,
    state: &Value,
    actions: &[Action],
    restoring: bool,
) -> Result<(), Error> {
    let context = state["network_context"].as_str().ok_or(Error::Conflict)?;
    let round = state["round"].as_u64().ok_or(Error::Conflict)?;
    if state["kind"] != "order_scheduler_v1"
        || context.len() != 64
        || !context
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        || id
            != purity_wire::digest(
                "Purity/LocalOrderScheduler/v1",
                &json!({"network_context":context}),
            )
            .map_err(|_| Error::Conflict)?
        || !actions.is_empty()
        || state.as_object().ok_or(Error::Conflict)?.keys().any(|k| {
            !matches!(
                k.as_str(),
                "kind"
                    | "network_context"
                    | "round"
                    | "recovery_only"
                    | "restored_revision"
                    | "recovery_pending_actions"
            )
        })
    {
        return Err(Error::Conflict);
    }
    if let Some(old) = previous {
        if old["kind"] != state["kind"]
            || old["network_context"] != state["network_context"]
            || old["round"].as_u64().and_then(|r| r.checked_add(1)) != Some(round)
            || (old["recovery_only"] == true && state["recovery_only"] != true)
        {
            return Err(Error::Conflict);
        }
    } else if !restoring && round != 1 {
        return Err(Error::Conflict);
    }
    Ok(())
}

pub(super) fn validate_transition(
    id: &str,
    previous: Option<&Value>,
    state: &Value,
    actions: &[Action],
    restoring: bool,
) -> Result<(), Error> {
    if state["kind"] == "order_scheduler_v1"
        || previous.is_some_and(|v| v["kind"] == "order_scheduler_v1")
    {
        return validate_scheduler(id, previous, state, actions, restoring);
    }
    let is_negotiation =
        |v: &Value| matches!(v["kind"].as_str(), Some("local_take_v1" | "order_inbox_v1"));
    if !is_negotiation(state) && previous.is_none_or(|v| !is_negotiation(v)) {
        return Ok(());
    }
    let validate = || -> Result<(), NegotiationError> {
        if !is_negotiation(state) || previous.is_some_and(|v| v["kind"] != state["kind"]) {
            return Err(NegotiationError::Binding);
        }
        let local = state["kind"] == "local_take_v1";
        let fields = state.as_object().ok_or(NegotiationError::Binding)?;
        if fields.keys().any(|k| !match k.as_str() {
            "kind"
            | "order"
            | "relay_inbox_cursors"
            | "recovery_only"
            | "restored_revision"
            | "recovery_pending_actions" => true,
            "intent_id" | "proposal" | "take" | "take_id" | "accept" => local,
            "takes" => !local,
            _ => false,
        }) {
            return Err(NegotiationError::Binding);
        }
        if let Some(cursors) = state.get("relay_inbox_cursors") {
            let entries = cursors.as_object().ok_or(NegotiationError::Binding)?;
            if entries.len() > 32
                || entries.iter().any(|(source, value)| {
                    source.len() != 64
                        || !source
                            .bytes()
                            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                        || value.as_str().is_none_or(|s| {
                            s.is_empty()
                                || s.len() > 256
                                || !s.bytes().all(|b| b.is_ascii_graphic())
                        })
                })
            {
                return Err(NegotiationError::Binding);
            }
        }
        let order = historical(&state["order"])?;
        let c = &order.value()["payload"]["context"];
        let assets = ApprovedAssetLimits {
            base_asset_profile: c["base_asset_profile"]
                .as_str()
                .ok_or(NegotiationError::Binding)?,
            quote_asset_profile: c["quote_asset_profile"]
                .as_str()
                .ok_or(NegotiationError::Binding)?,
            base_chain_profile: c["base_chain_profile"]
                .as_str()
                .ok_or(NegotiationError::Binding)?,
            quote_chain_profile: c["quote_chain_profile"]
                .as_str()
                .ok_or(NegotiationError::Binding)?,
            base_max_money: 2_100_000_000_000_000,
            quote_max_money: 2_100_000_000_000_000,
            base_dust: 546,
            quote_dust: 546,
        };
        check_order(&order, &assets)?;
        let validate_candidate = |value: &Value| -> Result<VerifiedEvent, NegotiationError> {
            let take = historical(value)?;
            current(&order, purity_wire::uint(&value["created_at"])?)?;
            if purity_wire::uint(&value["expires_at"])?
                > purity_wire::uint(&order.value()["expires_at"])?
            {
                return Err(NegotiationError::Binding);
            }
            purity_order_protocol::validate_take(&order, &take, &market(&assets)?)
                .map_err(|_| NegotiationError::Binding)?;
            Ok(take)
        };
        if local {
            let intent = state["intent_id"]
                .as_str()
                .ok_or(NegotiationError::Binding)?;
            let take = validate_candidate(&state["take"])?;
            let mut proposal = take.value()["payload"].clone();
            for k in ["order_id", "base_amount", "quote_amount"] {
                proposal
                    .as_object_mut()
                    .ok_or(NegotiationError::Binding)?
                    .remove(k);
            }
            if id != local_take_storage_id(&order, intent)?
                || state["take_id"] != take.id()
                || state["proposal"] != proposal
            {
                return Err(NegotiationError::Binding);
            }
            if let Some(accept) = state.get("accept") {
                let accepted = historical(accept)?;
                let created = purity_wire::uint(&accept["created_at"])?;
                current(&order, created)?;
                current(&take, created)?;
                validate_signed_agreement(&order, &take, &accepted, &assets)
                    .map_err(|_| NegotiationError::Binding)?;
            }
            if previous.is_none() && !restoring {
                let expected = Action {
                    id: take.id().into(),
                    payload: json!({"type":"TAKE","event":take.value()}),
                };
                if actions.len() != 1
                    || actions[0].id != expected.id
                    || actions[0].payload != expected.payload
                    || state.get("accept").is_some()
                {
                    return Err(NegotiationError::Binding);
                }
            } else if !actions.is_empty() {
                return Err(NegotiationError::Binding);
            }
            if let Some(old) = previous {
                for k in ["order", "intent_id", "proposal", "take", "take_id"] {
                    if old[k] != state[k] {
                        return Err(NegotiationError::Binding);
                    }
                }
                if old
                    .get("accept")
                    .is_some_and(|v| state.get("accept") != Some(v))
                {
                    return Err(NegotiationError::Binding);
                }
            }
        } else {
            if id != order_negotiation_inbox_id(&order)? || !actions.is_empty() {
                return Err(NegotiationError::Binding);
            }
            let takes = state["takes"]
                .as_object()
                .ok_or(NegotiationError::Binding)?;
            if takes.len() > 64 {
                return Err(NegotiationError::Binding);
            }
            for (id, value) in takes {
                if validate_candidate(value)?.id() != id {
                    return Err(NegotiationError::Binding);
                }
            }
            if let Some(old) = previous {
                // A stored candidate may only leave once it expired before the newest one was made.
                let newest = takes
                    .values()
                    .map(|take| purity_wire::uint(&take["created_at"]))
                    .collect::<Result<Vec<_>, _>>()?
                    .into_iter()
                    .max();
                for (id, value) in old["takes"].as_object().ok_or(NegotiationError::Binding)? {
                    let kept = match takes.get(id) {
                        Some(current) => current == value,
                        None => newest.is_some_and(|at| {
                            purity_wire::uint(&value["expires_at"]).is_ok_and(|end| end <= at)
                        }),
                    };
                    if !kept {
                        return Err(NegotiationError::Binding);
                    }
                }
                if old["order"] != state["order"] {
                    return Err(NegotiationError::Binding);
                }
            }
        }
        Ok(())
    };
    validate().map_err(|_| Error::Conflict)
}

impl Journal {
    /// Retries an unchanged signed proposal/authorization after transport ACK only.
    pub fn requeue_negotiation(
        &mut self,
        storage: &str,
        event_id: &str,
        now: u64,
    ) -> Result<bool, Error> {
        use rusqlite::{params, OptionalExtension, TransactionBehavior};
        self.check_checkpoint()?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let epoch: i64 = tx
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |r| {
                r.get(0)
            })
            .map_err(|_| Error::Storage)?;
        if epoch != self.writer_epoch {
            return Err(Error::Conflict);
        }
        let (revision, sealed): (u64, String) = tx
            .query_row(
                "SELECT revision,state FROM trades WHERE id=?1",
                [crate::journal_trade_row(&self.key, storage)?],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|_| Error::Storage)?
            .ok_or(Error::Conflict)?;
        let state = crate::open_value(
            &self.key,
            &serde_json::to_vec(&("state", storage, revision)).map_err(|_| Error::Storage)?,
            &sealed,
        )?;
        let (raw, sent): (String, i64) = tx
            .query_row(
                "SELECT payload,sent FROM outbox WHERE trade=?1 AND id=?2",
                params![
                    crate::journal_trade_row(&self.key, storage)?,
                    crate::journal_action_row(&self.key, storage, event_id)?
                ],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|_| Error::Storage)?
            .ok_or(Error::Conflict)?;
        let payload = crate::open_value(
            &self.key,
            &serde_json::to_vec(&("action", storage, event_id)).map_err(|_| Error::Storage)?,
            &raw,
        )?;
        let event = purity_wire::verify(
            &purity_wire::canonical(&payload["event"]).map_err(|_| Error::Conflict)?,
            VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .map_err(|_| Error::Conflict)?;
        let action = Action {
            id: event_id.into(),
            payload,
        };
        if action.payload.as_object().map(|v| v.len()) != Some(2)
            || action.payload["type"] != event.kind()
            || event.id() != event_id
            || !crate::action_is_sendable(&state, &action)
        {
            return Err(Error::Conflict);
        }
        match event.kind() {
            "TAKE" => {
                validate_transition(storage, Some(&state), &state, &[], false)?;
                current(
                    &historical(&state["order"]).map_err(|_| Error::Conflict)?,
                    now,
                )
                .map_err(|_| Error::Conflict)?;
            }
            "ACCEPT" => {
                let take_id = event.value()["payload"]["take_id"]
                    .as_str()
                    .ok_or(Error::Conflict)?;
                let trade = event.value()["payload"]["trade_id"]
                    .as_str()
                    .ok_or(Error::Conflict)?;
                if state["accepted"][take_id] != *event.value()
                    || state["order_id"] != storage
                    || now
                        >= purity_wire::uint(&event.value()["payload"]["reservation_deadline"])
                            .map_err(|_| Error::Conflict)?
                    || crate::maker::inventory_has_risk(&tx, &self.key, &state)?
                    || crate::maker::accept_source_is_blocked(&tx, &self.key, &action)?
                {
                    return Err(Error::Conflict);
                }
                let (revision, sealed): (u64, String) = tx
                    .query_row(
                        "SELECT revision,state FROM trades WHERE id=?1",
                        [crate::journal_trade_row(&self.key, trade)?],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(|_| Error::Storage)?
                    .ok_or(Error::Conflict)?;
                let draft = crate::open_value(
                    &self.key,
                    &serde_json::to_vec(&("state", trade, revision)).map_err(|_| Error::Storage)?,
                    &sealed,
                )?;
                let events = crate::validate_transcript_against_state(trade, &draft)?
                    .ok_or(Error::Conflict)?;
                if events[2].value() != event.value()
                    || events[1].value() != &state["takes"][take_id]
                    || events[0].id() != storage
                {
                    return Err(Error::Conflict);
                }
                current(&events[0], now).map_err(|_| Error::Conflict)?;
                current(&events[1], now).map_err(|_| Error::Conflict)?;
            }
            _ => return Err(Error::Conflict),
        }
        if sent == 0 {
            return Ok(false);
        }
        if sent != 1
            || tx
                .execute(
                    "UPDATE outbox SET sent=0 WHERE trade=?1 AND id=?2 AND sent=1",
                    params![
                        crate::journal_trade_row(&self.key, storage)?,
                        crate::journal_action_row(&self.key, storage, event_id)?
                    ],
                )
                .map_err(|_| Error::Storage)?
                != 1
        {
            return Err(Error::Conflict);
        }
        crate::commit_journal_transaction(tx, &self.key, &mut self.checkpoint)?;
        Ok(true)
    }
}
