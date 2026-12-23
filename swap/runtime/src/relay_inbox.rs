use crate::{private_swap_mailbox, receive_private_swap_event, Error, Journal, PrivateSwapError};
use futures_util::{SinkExt, StreamExt};
use purity_swap::ApprovedAssetLimits;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    sync::OnceLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{http::Uri, protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};

#[derive(Debug, thiserror::Error)]
pub enum RelayInboxError {
    #[error("relay inbox configuration rejected")]
    Binding,
    #[error("relay unavailable")]
    Transport,
    #[error("relay protocol rejected")]
    Protocol,
    #[error("journal access rejected")]
    Journal(#[from] Error),
}

#[derive(Debug, Default, Serialize)]
pub struct RelayInboxPoll {
    pub received: usize,
    pub changed: usize,
    pub duplicates: usize,
    pub rejected: usize,
    pub cursor_reset: bool,
}

pub fn valid_private_relay_url(url: &str) -> bool {
    let Ok(uri) = url.parse::<Uri>() else {
        return false;
    };
    if url.len() > 2048
        || url.contains('#')
        || uri.authority().is_none_or(|a| a.as_str().contains('@'))
    {
        return false;
    }
    match (uri.scheme_str(), uri.host()) {
        (Some("wss"), Some(host)) => !host.is_empty(),
        (Some("ws"), Some(host)) => matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "::1"),
        _ => false,
    }
}

fn cursor(value: &Value) -> Result<String, RelayInboxError> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 256 && s.bytes().all(|b| b.is_ascii_graphic()))
        .map(str::to_owned)
        .ok_or(RelayInboxError::Protocol)
}

type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;
/// Reads the next Nostr message, skipping pings, relay notices and NIP-42
/// challenges. A message larger than a wrapped event, or one that is not
/// JSON, is `None`, so one stored event cannot break the exchange.
async fn message(ws: &mut Socket) -> Result<Option<Value>, RelayInboxError> {
    for _ in 0..8 {
        match ws
            .next()
            .await
            .ok_or(RelayInboxError::Transport)?
            .map_err(|_| RelayInboxError::Transport)?
        {
            Message::Text(raw) => {
                if raw.len() > purity_wire::nostr::MAX_MESSAGE_BYTES {
                    return Ok(None);
                }
                let Ok(message) = serde_json::from_str::<Value>(&raw) else {
                    return Ok(None);
                };
                if message[0] != "NOTICE" && message[0] != "AUTH" {
                    return Ok(Some(message));
                }
            }
            Message::Ping(_) | Message::Pong(_) => {
                ws.flush().await.map_err(|_| RelayInboxError::Transport)?
            }
            _ => return Err(RelayInboxError::Protocol),
        }
    }
    Err(RelayInboxError::Protocol)
}

async fn send(ws: &mut Socket, message: Value) -> Result<(), RelayInboxError> {
    ws.send(Message::Text(message.to_string().into()))
        .await
        .map_err(|_| RelayInboxError::Transport)
}

fn now() -> Result<u64, RelayInboxError> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| RelayInboxError::Binding)?
        .as_secs())
}

/// Events re-read before the cursor have no position and never move it.
pub(super) struct Page {
    pub(super) events: Vec<(Option<String>, Value)>,
    pub(super) boundary: String,
    pub(super) reset: bool,
}

async fn connect_relay(url: &str) -> Result<Socket, RelayInboxError> {
    let config = WebSocketConfig::default()
        .write_buffer_size(0)
        .max_write_buffer_size(131072)
        .max_message_size(Some(16 << 20))
        .max_frame_size(Some(16 << 20));
    let (ws, response) = connect_async_with_config(url, Some(config), false)
        .await
        .map_err(|_| RelayInboxError::Transport)?;
    if response.headers().contains_key("sec-websocket-extensions") {
        return Err(RelayInboxError::Protocol);
    }
    Ok(ws)
}

fn network_runtime() -> Result<&'static tokio::runtime::Runtime, RelayInboxError> {
    static IO: OnceLock<Result<tokio::runtime::Runtime, std::io::Error>> = OnceLock::new();
    IO.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .max_blocking_threads(4)
            .enable_all()
            .build()
    })
    .as_ref()
    .map_err(|_| RelayInboxError::Transport)
}

async fn publish<F>(
    url: &str,
    event: &purity_wire::VerifiedEvent,
    budget: Duration,
    before_publish: F,
) -> Result<bool, RelayInboxError>
where
    F: FnOnce() -> bool,
{
    let started = std::time::Instant::now();
    let mut ws = connect_relay(url).await?;
    if started.elapsed() >= budget {
        return Err(RelayInboxError::Transport);
    }
    // Core RPC is synchronous and must run outside Tokio's entered async context.
    if !tokio::task::block_in_place(before_publish) {
        return Err(RelayInboxError::Binding);
    }
    purity_wire::verify(
        &purity_wire::canonical(event.value()).map_err(|_| RelayInboxError::Binding)?,
        purity_wire::VerifyTime {
            now: now()?,
            future_tolerance: if event.kind() == "PRIVATE" { 120 } else { 0 },
        },
    )
    .map_err(|_| RelayInboxError::Binding)?;
    if started.elapsed() >= budget {
        return Err(RelayInboxError::Transport);
    }
    let mut key = zeroize::Zeroizing::new([0u8; 32]);
    let mut aux = [0u8; 32];
    getrandom::getrandom(&mut *key).map_err(|_| RelayInboxError::Binding)?;
    getrandom::getrandom(&mut aux).map_err(|_| RelayInboxError::Binding)?;
    let wrapped =
        purity_wire::nostr::wrap(event, &key, &aux).map_err(|_| RelayInboxError::Binding)?;
    send(&mut ws, json!(["EVENT", wrapped])).await?;
    let mut ok = None;
    for _ in 0..8 {
        ok = message(&mut ws).await?;
        if ok.is_some() {
            break;
        }
    }
    let ok = ok.ok_or(RelayInboxError::Protocol)?;
    let (Some(accepted), Some(reason)) = (ok[2].as_bool(), ok[3].as_str()) else {
        return Err(RelayInboxError::Protocol);
    };
    if ok[0] != "OK" || ok[1] != wrapped["id"] || ok.as_array().is_none_or(|v| v.len() != 4) {
        return Err(RelayInboxError::Protocol);
    }
    Ok(accepted || reason.starts_with("duplicate:"))
}

/// Transports ciphertext only. A positive ACK is not peer receipt or settlement.
pub fn publish_private_relay_event(
    url: &str,
    event: &purity_wire::VerifiedEvent,
) -> Result<bool, RelayInboxError> {
    let expires =
        purity_wire::uint(&event.value()["expires_at"]).map_err(|_| RelayInboxError::Binding)?;
    publish_private_relay_event_until(url, event, expires)
}

pub(super) fn publish_private_relay_event_until(
    url: &str,
    event: &purity_wire::VerifiedEvent,
    deadline: u64,
) -> Result<bool, RelayInboxError> {
    if !valid_private_relay_url(url) || event.kind() != "PRIVATE" {
        return Err(RelayInboxError::Binding);
    }
    publish_checked_until(url, event, deadline, || true)
}

pub(super) fn publish_public_relay_event_checked<F>(
    url: &str,
    event: &purity_wire::VerifiedEvent,
    before_publish: F,
) -> Result<bool, RelayInboxError>
where
    F: FnOnce() -> bool,
{
    if !valid_private_relay_url(url)
        || event.kind() != "TRADE_RECEIPT"
        || event.value()["protocol"] != "purity-order"
    {
        return Err(RelayInboxError::Binding);
    }
    let expires =
        purity_wire::uint(&event.value()["expires_at"]).map_err(|_| RelayInboxError::Binding)?;
    publish_checked_until(url, event, expires, before_publish)
}

fn publish_checked_until<F>(
    url: &str,
    event: &purity_wire::VerifiedEvent,
    deadline: u64,
    before_publish: F,
) -> Result<bool, RelayInboxError>
where
    F: FnOnce() -> bool,
{
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| RelayInboxError::Binding)?
        .as_secs();
    purity_wire::verify(
        &purity_wire::canonical(event.value()).map_err(|_| RelayInboxError::Binding)?,
        purity_wire::VerifyTime {
            now,
            future_tolerance: if event.kind() == "PRIVATE" { 120 } else { 0 },
        },
    )
    .map_err(|_| RelayInboxError::Binding)?;
    let remaining = UNIX_EPOCH
        .checked_add(Duration::from_secs(deadline))
        .and_then(|end| end.duration_since(SystemTime::now()).ok())
        .filter(|remaining| !remaining.is_zero())
        .ok_or(RelayInboxError::Binding)?;
    network_runtime()?.block_on(async {
        let budget = remaining.min(Duration::from_secs(3));
        tokio::time::timeout(budget, publish(url, event, budget, before_publish))
            .await
            .map_err(|_| RelayInboxError::Transport)?
    })
}

fn private_filter(mailbox: &str, peer: Option<&str>) -> Value {
    let mut filter = json!({"message_types":["PRIVATE"],"mailboxes":[mailbox]});
    if let Some(peer) = peer {
        filter["authors"] = json!([peer]);
    }
    filter
}

/// Events asked of a relay per request. A relay that caps a request returns
/// its newest matches, so only a shorter answer shows that nothing older
/// remains; relays must serve at least this many events per request.
const REQUEST_EVENTS: usize = 100;
const MAX_REQUESTS: usize = 20;
/// Cursors re-read the PRIVATE clock tolerance before them.
const WINDOW: u64 = 120;
const EMPTY_CURSOR: &str = "0:0000000000000000000000000000000000000000000000000000000000000000";

fn parse_cursor(cursor: &str) -> Option<(u64, String)> {
    let (created, id) = cursor.split_once(':')?;
    let created = created
        .parse::<u64>()
        .ok()
        .filter(|n| n.to_string() == created)?;
    (id.len() == 64 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .then(|| (created, id.to_owned()))
}

/// Reads one page of stored events after a `created_at:event_id` cursor, in
/// that order. Requests walk backwards with `until` until a relay answer is
/// short, so a relay's result cap cannot hide older events.
async fn fetch_page(
    url: &str,
    filter: &Value,
    after: Option<&str>,
    limit: usize,
) -> Result<Page, RelayInboxError> {
    let position = after.map(parse_cursor);
    let reset = matches!(position, Some(None));
    let position = position.flatten();
    let since = position
        .as_ref()
        .map(|(created, _)| created.saturating_sub(WINDOW));
    let base = purity_wire::nostr::filter(filter).map_err(|_| RelayInboxError::Binding)?;
    let mut ws = connect_relay(url).await?;
    let now = now()?;
    let mut events = std::collections::BTreeMap::<(u64, String), Value>::new();
    let mut until: Option<u64> = None;
    let mut complete = false;
    for _ in 0..MAX_REQUESTS {
        let mut request = base.clone();
        request["limit"] = REQUEST_EVENTS.into();
        if let Some(since) = since {
            request["since"] = since.into();
        }
        if let Some(until) = until {
            request["until"] = until.into();
        }
        send(&mut ws, json!(["REQ", "inbox", request])).await?;
        let (mut returned, mut oldest) = (0, u64::MAX);
        loop {
            let Some(next) = message(&mut ws).await? else {
                returned += 1;
                continue;
            };
            if next[1] != "inbox" {
                return Err(RelayInboxError::Protocol);
            }
            if next[0] == "EOSE" {
                break;
            }
            if next[0] != "EVENT" || returned == 4096 {
                return Err(RelayInboxError::Protocol);
            }
            returned += 1;
            if let Some(created) = next[2]["created_at"].as_u64() {
                oldest = oldest.min(created);
            }
            let Ok(raw) = serde_json::to_vec(&next[2]) else {
                continue;
            };
            if let Ok(event) = purity_wire::nostr::unwrap(&raw, now) {
                if purity_wire::nostr::matches(filter, &event) {
                    let created = purity_wire::uint(&event.value()["created_at"])
                        .map_err(|_| RelayInboxError::Protocol)?;
                    events.insert((created, event.id().to_owned()), event.value().clone());
                }
            }
        }
        send(&mut ws, json!(["CLOSE", "inbox"])).await?;
        if returned < REQUEST_EVENTS {
            complete = true;
            break;
        }
        if oldest == u64::MAX {
            return Err(RelayInboxError::Protocol);
        }
        // More than a request's worth in one second cannot be paged further.
        let next = if until == Some(oldest) {
            oldest.checked_sub(1)
        } else {
            Some(oldest)
        };
        if next.is_none_or(|next| since.is_some_and(|since| next < since)) {
            complete = true;
            break;
        }
        until = next;
    }
    if !complete {
        return Err(RelayInboxError::Protocol);
    }
    let mut page = Vec::new();
    let mut boundary = position.clone();
    let mut fresh = 0;
    for ((created, id), event) in events {
        if since.is_some_and(|since| created < since) {
            continue;
        }
        if position
            .as_ref()
            .is_some_and(|(at, at_id)| (created, &id) <= (*at, at_id))
        {
            page.push((None, event));
            continue;
        }
        if fresh == limit {
            break;
        }
        fresh += 1;
        page.push((Some(format!("{created}:{id}")), event));
        boundary = Some((created, id));
    }
    Ok(Page {
        events: page,
        boundary: boundary.map_or(EMPTY_CURSOR.to_owned(), |(created, id)| {
            format!("{created}:{id}")
        }),
        reset,
    })
}

pub(super) fn fetch_private_relay_page(
    url: &str,
    mailbox: &str,
    peer: Option<&str>,
    after: Option<&str>,
    limit: usize,
) -> Result<Page, RelayInboxError> {
    if !valid_private_relay_url(url) || !(1..=64).contains(&limit) {
        return Err(RelayInboxError::Binding);
    }
    network_runtime()?.block_on(async {
        tokio::time::timeout(
            Duration::from_secs(3),
            fetch_page(url, &private_filter(mailbox, peer), after, limit),
        )
        .await
        .map_err(|_| RelayInboxError::Transport)?
    })
}

pub(super) fn store_cursor(
    journal: &mut Journal,
    trade: &str,
    source: &str,
    cursor: &str,
) -> Result<(), Error> {
    journal.current_writer()?;
    let (revision, mut state) = journal.load(trade)?.ok_or(Error::Conflict)?;
    if state["relay_inbox_cursors"][source] == cursor {
        return Ok(());
    }
    if state.get("relay_inbox_cursors").is_none() {
        state["relay_inbox_cursors"] = json!({});
    }
    let entries = state["relay_inbox_cursors"]
        .as_object_mut()
        .ok_or(Error::Conflict)?;
    if entries.len() >= 32 && !entries.contains_key(source) {
        return Err(Error::Conflict);
    }
    entries.insert(source.into(), cursor.into());
    journal.commit(trade, revision, &state, &[])?;
    Ok(())
}

/// Polls one retained mailbox page. Message evidence commits before its local
/// transport cursor, so an interrupted cursor update only causes safe replay.
pub fn poll_private_relay_inbox(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    url: &str,
    key: &[u8; 32],
    max_events: usize,
) -> Result<RelayInboxPoll, RelayInboxError> {
    if !valid_private_relay_url(url) || !(1..=64).contains(&max_events) {
        return Err(RelayInboxError::Binding);
    }
    let mailbox =
        private_swap_mailbox(journal, assets, trade, key).map_err(|error| match error {
            PrivateSwapError::Journal(error) => RelayInboxError::Journal(error),
            _ => RelayInboxError::Binding,
        })?;
    let source = purity_wire::digest(
        "Purity/LocalRelayInbox/v1",
        &json!({"relay_url":url,"recipient_mailbox":mailbox.recipient_mailbox}),
    )
    .map_err(|_| RelayInboxError::Binding)?;
    let (_, state) = journal.load(trade)?.ok_or(RelayInboxError::Binding)?;
    let entries = state
        .get("relay_inbox_cursors")
        .map(|v| v.as_object().ok_or(RelayInboxError::Binding))
        .transpose()?;
    if entries.is_some_and(|v| v.len() >= 32 && !v.contains_key(&source)) {
        return Err(RelayInboxError::Binding);
    }
    let after = entries
        .and_then(|v| v.get(&source))
        .map(cursor)
        .transpose()?;
    let runtime = network_runtime()?;
    let page = runtime.block_on(async {
        tokio::time::timeout(
            Duration::from_secs(3),
            fetch_page(
                url,
                &private_filter(&mailbox.recipient_mailbox, Some(&mailbox.peer_pubkey)),
                after.as_deref(),
                max_events,
            ),
        )
        .await
        .map_err(|_| RelayInboxError::Transport)?
    })?;
    let mut report = RelayInboxPoll {
        cursor_reset: page.reset,
        ..Default::default()
    };
    for (position, event) in &page.events {
        journal.current_writer()?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| RelayInboxError::Binding)?
            .as_secs();
        let raw = serde_json::to_vec(event).map_err(|_| RelayInboxError::Protocol)?;
        report.received += 1;
        match receive_private_swap_event(
            journal,
            assets,
            trade,
            &raw,
            key,
            purity_wire::VerifyTime {
                now,
                future_tolerance: 120,
            },
        ) {
            Ok(result) if result.changed => report.changed += 1,
            Ok(_) => report.duplicates += 1,
            Err(PrivateSwapError::Journal(Error::Storage))
            | Err(PrivateSwapError::Funding(crate::StageFundingError::Journal(Error::Storage))) => {
                return Err(RelayInboxError::Journal(Error::Storage))
            }
            Err(_) => {
                journal.current_writer()?;
                report.rejected += 1;
            }
        }
        if let Some(position) = position {
            store_cursor(journal, trade, &source, position)?;
        }
    }
    store_cursor(journal, trade, &source, &page.boundary)?;
    Ok(report)
}

#[cfg(test)]
#[path = "public_receipt_relay_tests.rs"]
mod public_receipt_relay_tests;

/// Receives counterparty public claims only; independent settlement review is
/// required before treating a pair as evidence, and grants no local actions.
pub fn poll_public_receipt_relay_inbox(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    url: &str,
    max_events: usize,
) -> Result<RelayInboxPoll, RelayInboxError> {
    if !valid_private_relay_url(url) || !(1..=64).contains(&max_events) {
        return Err(RelayInboxError::Binding);
    }
    journal.current_writer()?;
    let (_, state) = journal.load(trade)?.ok_or(RelayInboxError::Binding)?;
    if state["recovery_only"] == true
        || state["ready_sent"] != true
        || state["watch_installed"] != true
    {
        return Err(RelayInboxError::Binding);
    }
    let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
    let local = state["ready_event"]["author_pubkey"]
        .as_str()
        .ok_or(RelayInboxError::Binding)?;
    let terms = agreement.validated().terms();
    let peer = if terms["maker_pubkey"] == local {
        terms["taker_pubkey"].as_str()
    } else if terms["taker_pubkey"] == local {
        terms["maker_pubkey"].as_str()
    } else {
        None
    }
    .ok_or(RelayInboxError::Binding)?;
    let filter = json!({"message_types":["TRADE_RECEIPT"],"authors":[peer]});
    let source = purity_wire::digest("Purity/LocalPublicReceiptInbox/v1", &json!({"relay_url":url,"trade_id":trade,
        "network_context":state["signed_agreement_transcript"]["accept"]["network_context"],"filter":filter}))
        .map_err(|_| RelayInboxError::Binding)?;
    let entries = state
        .get("relay_inbox_cursors")
        .map(|v| v.as_object().ok_or(RelayInboxError::Binding))
        .transpose()?;
    if entries.is_some_and(|v| v.len() >= 32 && !v.contains_key(&source)) {
        return Err(RelayInboxError::Binding);
    }
    let after = entries
        .and_then(|v| v.get(&source))
        .map(cursor)
        .transpose()?;
    let page = network_runtime()?.block_on(async {
        tokio::time::timeout(
            Duration::from_secs(3),
            fetch_page(url, &filter, after.as_deref(), max_events),
        )
        .await
        .map_err(|_| RelayInboxError::Transport)?
    })?;
    let mut report = RelayInboxPoll {
        cursor_reset: page.reset,
        ..Default::default()
    };
    for (position, event) in &page.events {
        journal.current_writer()?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| RelayInboxError::Binding)?
            .as_secs();
        report.received += 1;
        let verified = purity_wire::canonical(event).and_then(|bytes| {
            purity_wire::verify(
                &bytes,
                purity_wire::VerifyTime {
                    now,
                    future_tolerance: 0,
                },
            )
        });
        match verified {
            Ok(event) => {
                match crate::record_peer_public_trade_receipt(journal, &agreement, &event, now) {
                    Ok(true) => report.changed += 1,
                    Ok(false) => report.duplicates += 1,
                    Err(Error::Storage) => return Err(RelayInboxError::Journal(Error::Storage)),
                    Err(_) => {
                        journal.current_writer()?;
                        report.rejected += 1;
                    }
                }
            }
            Err(_) => report.rejected += 1,
        }
        if let Some(position) = position {
            store_cursor(journal, trade, &source, position)?;
        }
    }
    store_cursor(journal, trade, &source, &page.boundary)?;
    Ok(report)
}
