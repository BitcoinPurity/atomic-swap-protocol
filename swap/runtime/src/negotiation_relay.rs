use crate::{
    negotiation::{attach_transcript, check_order, current, historical, identity, mailbox},
    Action, Error, Journal, NegotiationError, RelayInboxPoll,
};
use purity_swap::ApprovedAssetLimits;
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    time::{SystemTime, UNIX_EPOCH},
};
use zeroize::Zeroizing;

#[derive(Clone, Copy)]
pub struct NegotiationRelayRequest<'a> {
    pub url: &'a str,
    pub mailbox_key: &'a [u8; 32],
    pub max_events: usize,
}
#[derive(Debug, Default, serde::Serialize)]
pub struct NegotiationDispatch {
    pub events_acked: usize,
    pub attempts: usize,
    pub accepted_relays: usize,
}
fn now() -> Result<u64, NegotiationError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|v| v.as_secs())
        .map_err(|_| NegotiationError::Binding)
}
/// Publishers accept their own messages up to this far ahead of their clock.
const FUTURE_TOLERANCE: u64 = 120;
/// A message this close to valid is fetched again instead of being skipped.
const RETRY_WINDOW: u64 = 600;
fn retry_later(error: &NegotiationError, event: &Value, now: u64) -> bool {
    match error {
        NegotiationError::Capacity => true,
        NegotiationError::Wire(purity_wire::Error::Time) => event["created_at"]
            .as_str()
            .and_then(|at| at.parse::<u64>().ok())
            .is_some_and(|at| at > now && at <= now + RETRY_WINDOW),
        _ => false,
    }
}
fn configuration(request: &NegotiationRelayRequest<'_>) -> Result<(), NegotiationError> {
    if !crate::valid_private_relay_url(request.url) || !(1..=64).contains(&request.max_events) {
        return Err(NegotiationError::Binding);
    }
    Ok(())
}
fn relay_list(urls: &[String]) -> Result<(), NegotiationError> {
    if urls.is_empty()
        || urls.len() > 4
        || urls.iter().collect::<BTreeSet<_>>().len() != urls.len()
        || urls.iter().any(|v| !crate::valid_private_relay_url(v))
    {
        return Err(NegotiationError::Binding);
    }
    Ok(())
}
fn poll(
    journal: &mut Journal,
    storage: &str,
    recipient: &str,
    peer: Option<&str>,
    request: NegotiationRelayRequest<'_>,
    mut receive: impl FnMut(
        &mut Journal,
        &[u8],
        VerifyTime,
    ) -> Result<crate::NegotiationReception, NegotiationError>,
) -> Result<RelayInboxPoll, NegotiationError> {
    let source = purity_wire::digest(
        "Purity/LocalRelayInbox/v1",
        &json!({"relay_url":request.url,"recipient_mailbox":recipient}),
    )?;
    let (_, state) = journal.load(storage)?.ok_or(NegotiationError::Binding)?;
    let cursors = state.get("relay_inbox_cursors").and_then(Value::as_object);
    if cursors.is_some_and(|v| v.len() >= 32 && !v.contains_key(&source)) {
        return Err(NegotiationError::Binding);
    }
    let after = cursors.and_then(|v| v.get(&source)).and_then(Value::as_str);
    let page = crate::relay_inbox::fetch_private_relay_page(
        request.url,
        recipient,
        peer,
        after,
        request.max_events,
    )?;
    let mut report = RelayInboxPoll {
        cursor_reset: page.reset,
        ..Default::default()
    };
    let mut held = false;
    for (position, event) in &page.events {
        journal.current_writer()?;
        report.received += 1;
        let raw = purity_wire::canonical(event)?;
        let now = now()?;
        match receive(
            journal,
            &raw,
            VerifyTime {
                now,
                future_tolerance: FUTURE_TOLERANCE,
            },
        ) {
            Ok(result) if result.changed => report.changed += 1,
            Ok(_) => report.duplicates += 1,
            Err(NegotiationError::Journal(error)) => return Err(error.into()),
            Err(error) if retry_later(&error, event, now) => {
                journal.current_writer()?;
                report.rejected += 1;
                held = true;
                break;
            }
            Err(_) => {
                journal.current_writer()?;
                report.rejected += 1;
            }
        }
        if let Some(position) = position {
            crate::relay_inbox::store_cursor(journal, storage, &source, position)?;
        }
    }
    if held {
        return Ok(report);
    }
    crate::relay_inbox::store_cursor(journal, storage, &source, &page.boundary)?;
    Ok(report)
}
/// Fetches private candidates without knowing a taker's identity in advance.
pub fn poll_private_take_relay(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    order: &VerifiedEvent,
    request: NegotiationRelayRequest<'_>,
) -> Result<RelayInboxPoll, NegotiationError> {
    configuration(&request)?;
    journal.current_writer()?;
    check_order(order, assets)?;
    let recipient = mailbox(
        order,
        &order.value()["payload"]["contact"],
        request.mailbox_key,
    )?;
    current(order, now()?)?;
    let storage = crate::order_negotiation_inbox_id(order)?;
    if let Some((_, state)) = journal.load(&storage)? {
        if state["kind"] != "order_inbox_v1"
            || state["order"] != *order.value()
            || state["recovery_only"] == true
        {
            return Err(NegotiationError::Binding);
        }
    } else {
        journal.commit(
            &storage,
            0,
            &json!({"kind":"order_inbox_v1","order":order.value(),"takes":{}}),
            &[],
        )?;
    }
    poll(
        journal,
        &storage,
        &recipient,
        None,
        request,
        |j, raw, time| {
            crate::receive_private_take(j, assets, order, raw, request.mailbox_key, time)
        },
    )
}
/// Stores the exact maker ACCEPT before advancing any relay cursor.
pub fn poll_private_accept_relay(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    storage: &str,
    request: NegotiationRelayRequest<'_>,
) -> Result<RelayInboxPoll, NegotiationError> {
    configuration(&request)?;
    journal.current_writer()?;
    let (_, state) = journal.load(storage)?.ok_or(NegotiationError::Binding)?;
    if state["kind"] != "local_take_v1" || state["recovery_only"] == true {
        return Err(NegotiationError::Binding);
    }
    let order = historical(&state["order"])?;
    let take = historical(&state["take"])?;
    check_order(&order, assets)?;
    let recipient = mailbox(
        &take,
        &take.value()["payload"]["contact"],
        request.mailbox_key,
    )?;
    poll(
        journal,
        storage,
        &recipient,
        Some(order.author()),
        request,
        |j, raw, time| {
            crate::receive_private_accept(j, assets, storage, raw, request.mailbox_key, time)
        },
    )
}
fn send(
    inner: &VerifiedEvent,
    contact: &Value,
    urls: &[String],
    key: &[u8; 32],
    deadline: u64,
    report: &mut NegotiationDispatch,
) -> Result<bool, NegotiationError> {
    if identity(key)? != inner.author() {
        return Err(NegotiationError::Binding);
    }
    let mut nonce = Zeroizing::new([0; 32]);
    let mut entropy = Zeroizing::new([0; 32]);
    let mut aux = Zeroizing::new([0; 32]);
    for bytes in [&mut *nonce, &mut *entropy, &mut *aux] {
        getrandom::getrandom(bytes).map_err(|_| Error::Storage)?;
    }
    let outer = purity_wire::seal_private(
        inner,
        contact,
        purity_wire::SealKeys {
            signing_key: key,
            nonce: &nonce,
            entropy: &entropy,
            aux: &aux,
        },
        VerifyTime {
            now: now()?,
            future_tolerance: 0,
        },
    )?;
    let mut accepted = false;
    let deadline = deadline.min(purity_wire::uint(&inner.value()["expires_at"])?);
    for url in urls {
        if now()? >= deadline {
            break;
        }
        report.attempts += 1;
        if crate::relay_inbox::publish_private_relay_event_until(url, &outer, deadline)
            .unwrap_or(false)
        {
            accepted = true;
            report.accepted_relays += 1;
        }
    }
    Ok(accepted)
}
/// A relay ACK stops automatic retries; it does not imply maker acceptance.
pub fn dispatch_private_take(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    storage: &str,
    urls: &[String],
    key: &[u8; 32],
) -> Result<NegotiationDispatch, NegotiationError> {
    relay_list(urls)?;
    journal.current_writer()?;
    let (_, state) = journal.load(storage)?.ok_or(NegotiationError::Binding)?;
    if state["kind"] != "local_take_v1" || state["recovery_only"] == true {
        return Err(NegotiationError::Binding);
    }
    let order = historical(&state["order"])?;
    let take = historical(&state["take"])?;
    check_order(&order, assets)?;
    if identity(key)? != take.author() {
        return Err(NegotiationError::Binding);
    }
    let mut report = NegotiationDispatch::default();
    if state.get("accept").is_some() || !journal.has_unacked_action(storage, take.id())? {
        return Ok(report);
    }
    current(&order, now()?)?;
    current(&take, now()?)?;
    let accepted = journal
        .with_pending_action(
            storage,
            take.id(),
            |action: &Action| -> Result<bool, NegotiationError> {
                if action.payload != json!({"type":"TAKE","event":take.value()}) {
                    return Err(NegotiationError::Binding);
                }
                current(&order, now()?)?;
                current(&take, now()?)?;
                send(
                    &take,
                    &order.value()["payload"]["contact"],
                    urls,
                    key,
                    purity_wire::uint(&order.value()["expires_at"])?,
                    &mut report,
                )
            },
        )?
        .ok_or(NegotiationError::Binding)??;
    if accepted {
        journal.ack(storage, take.id())?;
        report.events_acked = 1;
    }
    Ok(report)
}
/// Swap validates/attaches durable terms before the maker's inventory-fenced send.
pub fn dispatch_private_accepts(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    order: &VerifiedEvent,
    urls: &[String],
    key: &[u8; 32],
) -> Result<NegotiationDispatch, NegotiationError> {
    dispatch_accepts(journal, assets, order, None, urls, key)
}

pub fn dispatch_private_accept(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    order: &VerifiedEvent,
    take_id: &str,
    urls: &[String],
    key: &[u8; 32],
) -> Result<NegotiationDispatch, NegotiationError> {
    dispatch_accepts(journal, assets, order, Some(take_id), urls, key)
}

fn dispatch_accepts(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    order: &VerifiedEvent,
    selected_take: Option<&str>,
    urls: &[String],
    key: &[u8; 32],
) -> Result<NegotiationDispatch, NegotiationError> {
    relay_list(urls)?;
    journal.current_writer()?;
    check_order(order, assets)?;
    if identity(key)? != order.author() {
        return Err(NegotiationError::Binding);
    }
    let (_, state) = journal.load(order.id())?.ok_or(NegotiationError::Binding)?;
    if state["kind"] != "maker_order_v1" || state["recovery_only"] == true {
        return Err(NegotiationError::Binding);
    }
    let mut contacts = std::collections::BTreeMap::new();
    for action in journal.pending(order.id())? {
        if selected_take.is_some_and(|id| action.payload["event"]["payload"]["take_id"] != id) {
            continue;
        }
        let accept = historical(&action.payload["event"])?;
        let take_id = accept.value()["payload"]["take_id"]
            .as_str()
            .ok_or(NegotiationError::Binding)?;
        let take = historical(&state["takes"][take_id])?;
        attach_transcript(journal, assets, order, &take, &accept)?;
        contacts.insert(
            accept.id().to_owned(),
            take.value()["payload"]["contact"].clone(),
        );
    }
    let mut report = NegotiationDispatch::default();
    let mut failure = None;
    let count = crate::maker::dispatch_accepts(
        journal,
        order,
        selected_take,
        || now().unwrap_or(u64::MAX),
        |event, deadline| {
            let mut attempt = || -> Result<bool, NegotiationError> {
                let accept = historical(event)?;
                send(
                    &accept,
                    contacts.get(accept.id()).ok_or(NegotiationError::Binding)?,
                    urls,
                    key,
                    deadline,
                    &mut report,
                )
            };
            match attempt() {
                Ok(true) => Ok(()),
                Ok(false) => Err(()),
                Err(e) => {
                    failure = Some(e);
                    Err(())
                }
            }
        },
    );
    if let Some(e) = failure {
        return Err(e);
    }
    report.events_acked = count?;
    Ok(report)
}

/// Repairs only a missing draft attachment; it never signs or authorizes funds.
pub fn resume_local_accept(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    storage: &str,
) -> Result<String, NegotiationError> {
    journal.current_writer()?;
    let (_, state) = journal.load(storage)?.ok_or(NegotiationError::Binding)?;
    if state["kind"] != "local_take_v1" || state["recovery_only"] == true {
        return Err(NegotiationError::Binding);
    }
    let order = historical(&state["order"])?;
    let take = historical(&state["take"])?;
    let accept = historical(&state["accept"])?;
    check_order(&order, assets)?;
    attach_transcript(journal, assets, &order, &take, &accept)
}

#[cfg(test)]
mod intake_tests {
    use super::*;

    #[test]
    fn only_a_message_that_becomes_valid_soon_keeps_the_relay_cursor() {
        let now = 1_800_000_000;
        let at = |delta: u64| json!({"created_at":(now + delta).to_string()});
        let time = NegotiationError::Wire(purity_wire::Error::Time);
        assert!(retry_later(&time, &at(300), now));
        assert!(!retry_later(&time, &at(601), now));
        assert!(!retry_later(
            &time,
            &json!({"created_at":"1799999000"}),
            now
        ));
        assert!(!retry_later(&NegotiationError::Binding, &at(300), now));
        assert!(retry_later(&NegotiationError::Capacity, &at(0), now));
    }
}
