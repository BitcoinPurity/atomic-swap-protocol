#[path = "common/journal.rs"]
mod fixture_journal;

use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{LocalAcceptRequest, LocalTakeRequest};
use serde_json::{json, Value};
use std::{
    io::Read,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture flag required".into());
    }
    let mut bytes = Vec::new();
    std::io::stdin().take(65537).read_to_end(&mut bytes)?;
    if bytes.len() > 65536 {
        return Err("public fixture request too large".into());
    }
    let request: Value = serde_json::from_slice(&bytes)?;
    let read = |field: &str| -> Result<Value, Box<dyn std::error::Error>> {
        let path = Path::new(request[field].as_str().ok_or("fixture file required")?);
        if !path.is_absolute() {
            return Err("absolute fixture file required".into());
        }
        let mut data = Vec::new();
        std::fs::File::open(path)?
            .take(32769)
            .read_to_end(&mut data)?;
        if data.len() > 32768 {
            return Err("fixture file too large".into());
        }
        Ok(purity_wire::parse_strict(&data)?)
    };
    let scalar = match request["public_fixture_journal_key_byte"].as_u64() {
        Some(41) => 1,
        Some(42) => 2,
        _ => return Err("known public fixture identity required".into()),
    };
    let mut key = [0; 32];
    key[31] = scalar;
    let order_value = read("order_path")?;
    let order = purity_wire::verify(
        &purity_wire::canonical(&order_value)?,
        purity_wire::VerifyTime {
            now: purity_wire::uint(&order_value["created_at"])?,
            future_tolerance: 0,
        },
    )?;
    let c = &order.value()["payload"]["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: c["base_asset_profile"].as_str().ok_or("base asset")?,
        quote_asset_profile: c["quote_asset_profile"].as_str().ok_or("quote asset")?,
        base_chain_profile: c["base_chain_profile"].as_str().ok_or("base chain")?,
        quote_chain_profile: c["quote_chain_profile"].as_str().ok_or("quote chain")?,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let kind = request["message_type"].as_str().ok_or("type required")?;
    let receiving = request["receive_mode"] == true;
    let storage = request["storage_id"].as_str().ok_or("storage required")?;
    if !matches!(
        kind,
        "TAKE" | "ACCEPT" | "READY" | "ABORT" | "ABORT_ACK" | "FUNDING_NOTICE"
    ) {
        return Err("invalid public control type".into());
    }
    if kind == "FUNDING_NOTICE"
        && receiving
        && !matches!(request["leg"].as_str(), Some("first" | "second"))
    {
        return Err("funding notice leg required".into());
    }
    if (kind == "TAKE" && !receiving || kind == "ACCEPT" && receiving)
        && purity_swap_runtime::local_take_storage_id(
            &order,
            request["intent_id"].as_str().ok_or("intent required")?,
        )? != storage
        || kind == "TAKE"
            && receiving
            && purity_swap_runtime::order_negotiation_inbox_id(&order)? != storage
        || kind == "ACCEPT" && !receiving && storage != order.id()
        || matches!(kind, "READY" | "ABORT" | "ABORT_ACK" | "FUNDING_NOTICE")
            && request["trade_id"] != storage
    {
        return Err("public control storage mismatch".into());
    }
    let path = Path::new(request["journal_path"].as_str().ok_or("journal required")?);
    if !path.is_absolute() || !path.is_file() {
        return Err("existing fixture journal required".into());
    }
    let mut journal = fixture_journal::open(&request, path, false)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let operation = request["operation"].as_str().ok_or("operation required")?;
    let mut poll_report = None;
    if operation != "inspect" {
        let lifetime = request["lifetime_seconds"].as_u64();
        match (kind, operation, receiving) {
            ("READY", "poll_ready", true)
            | ("ABORT", "poll_abort", true)
            | ("ABORT_ACK", "poll_abort_ack", true)
            | ("FUNDING_NOTICE", "poll_funding_notice", true) => {
                let url = request["relay_url"].as_str().ok_or("relay required")?;
                if !url.starts_with("ws://127.0.0.1:") {
                    return Err("loopback relay required".into());
                }
                let mut mailbox = [0; 32];
                mailbox[31] = scalar + 20;
                poll_report = Some(purity_swap_runtime::poll_private_relay_inbox(
                    &mut journal,
                    &assets,
                    storage,
                    url,
                    &mailbox,
                    1,
                )?);
            }
            ("TAKE", "poll_take", true) | ("ACCEPT", "poll_accept", true) => {
                let url = request["relay_url"].as_str().ok_or("relay required")?;
                if !url.starts_with("ws://127.0.0.1:")
                    || !purity_swap_runtime::valid_private_relay_url(url)
                {
                    return Err("loopback relay required".into());
                }
                let mut mailbox = [0; 32];
                mailbox[31] = scalar + 20;
                let relay = purity_swap_runtime::NegotiationRelayRequest {
                    url,
                    mailbox_key: &mailbox,
                    max_events: 1,
                };
                poll_report = Some(if kind == "TAKE" {
                    purity_swap_runtime::poll_private_take_relay(
                        &mut journal,
                        &assets,
                        &order,
                        relay,
                    )?
                } else {
                    purity_swap_runtime::poll_private_accept_relay(
                        &mut journal,
                        &assets,
                        storage,
                        relay,
                    )?
                });
            }
            ("TAKE", "receive_take", true)
            | ("ACCEPT", "receive_accept", true)
            | ("READY", "receive_ready", true)
            | ("ABORT", "receive_abort", true)
            | ("ABORT_ACK", "receive_abort_ack", true)
            | ("FUNDING_NOTICE", "receive_funding_notice", true) => {
                let outer = read("outer_path")?;
                let raw = purity_wire::canonical(&outer)?;
                let mut mailbox = [0; 32];
                mailbox[31] = scalar + 20;
                let time = purity_wire::VerifyTime {
                    now,
                    future_tolerance: 0,
                };
                if kind == "TAKE" {
                    purity_swap_runtime::receive_private_take(
                        &mut journal,
                        &assets,
                        &order,
                        &raw,
                        &mailbox,
                        time,
                    )?;
                } else if matches!(kind, "READY" | "ABORT" | "ABORT_ACK" | "FUNDING_NOTICE") {
                    purity_swap_runtime::receive_private_swap_event(
                        &mut journal,
                        &assets,
                        storage,
                        &raw,
                        &mailbox,
                        time,
                    )?;
                } else {
                    purity_swap_runtime::receive_private_accept(
                        &mut journal,
                        &assets,
                        storage,
                        &raw,
                        &mailbox,
                        time,
                    )?;
                }
            }
            ("TAKE", "take", false) => {
                let proposal = read("proposal_path")?;
                purity_swap_runtime::prepare_local_take(
                    &mut journal,
                    &assets,
                    LocalTakeRequest {
                        order: &order,
                        intent_id: request["intent_id"].as_str().ok_or("intent required")?,
                        proposal: &proposal,
                        lifetime_seconds: lifetime.ok_or("lifetime required")?,
                    },
                    &key,
                    now,
                )?;
            }
            ("ACCEPT", "accept", false) => {
                let terms = read("settlement_template_path")?;
                purity_swap_runtime::prepare_local_accept(
                    &mut journal,
                    &assets,
                    LocalAcceptRequest {
                        order: &order,
                        take_id: request["take_id"].as_str().ok_or("take required")?,
                        settlement_template: &terms,
                        reservation_deadline: request["reservation_deadline"]
                            .as_u64()
                            .ok_or("reservation required")?,
                        lifetime_seconds: lifetime.ok_or("lifetime required")?,
                    },
                    &key,
                    now,
                )?;
            }
            ("FUNDING_NOTICE", "funding_notice", false) => {
                purity_swap_runtime::prepare_local_funding_notice(
                    &mut journal,
                    &assets,
                    storage,
                    &key,
                    lifetime.ok_or("lifetime required")?,
                    now,
                )?;
            }
            ("ABORT", "abort", false) => {
                purity_swap_runtime::prepare_local_abort(
                    &mut journal,
                    &assets,
                    purity_swap_runtime::LocalAbortRequest {
                        trade_id: storage,
                        phase: request["phase"].as_str().ok_or("phase required")?,
                        reason_code: request["reason_code"].as_str().ok_or("reason required")?,
                        lifetime_seconds: lifetime.ok_or("lifetime required")?,
                    },
                    &key,
                    now,
                )?;
            }
            ("ABORT_ACK", "abort_ack", false) => {
                purity_swap_runtime::prepare_local_abort_ack(
                    &mut journal,
                    &assets,
                    storage,
                    &key,
                    lifetime.ok_or("lifetime required")?,
                    now,
                )?;
            }
            ("READY", "ready", false) => {
                let backend = |name: &str| -> Result<ElectrumBackend, Box<dyn std::error::Error>> {
                    let data = &request["backends"][name];
                    let endpoint = data["electrum_url"]
                        .as_str()
                        .ok_or("Electrum URL required")?;
                    let profile = RegtestRuntimeProfile::parse(&std::fs::read(
                        data["profile_path"].as_str().ok_or("profile required")?,
                    )?)?;
                    Ok(ElectrumBackend::from_runtime_profile(endpoint, &profile)?)
                };
                let base = backend("purity")?;
                let quote = backend("bitcoin")?;
                purity_swap_runtime::prepare_local_ready_with_backends(
                    &mut journal,
                    &assets,
                    storage,
                    &key,
                    [&base, &quote],
                    lifetime.ok_or("lifetime required")?,
                )?;
            }
            _ => return Err("public control operation mismatch".into()),
        }
    }
    let state = journal
        .load(storage)?
        .map(|(_, s)| s)
        .unwrap_or(Value::Null);
    let event = match (kind, receiving) {
        ("TAKE", true) => {
            state["takes"][request["take_id"].as_str().ok_or("take required")?].clone()
        }
        ("ACCEPT", true) => state["accept"].clone(),
        ("READY", true) => state["peer_ready_event"].clone(),
        ("ABORT", true) => state["peer_abort_event"].clone(),
        ("ABORT_ACK", true) => state["peer_abort_ack_event"].clone(),
        ("FUNDING_NOTICE", true) => match request["leg"].as_str() {
            Some("first") => state["first_funding_notice_event"].clone(),
            Some("second") => state["peer_second_funding_notice"].clone(),
            _ => unreachable!(),
        },
        ("ABORT", false) => state["local_abort_event"].clone(),
        ("ABORT_ACK", false) => state["local_abort_ack_event"].clone(),
        ("FUNDING_NOTICE", false) => state["local_funding_notice_event"].clone(),
        ("TAKE", false) => state["take"].clone(),
        ("ACCEPT", false) => {
            state["accepted"][request["take_id"].as_str().ok_or("take required")?].clone()
        }
        _ => state["ready_event"].clone(),
    };
    let trade = if kind == "ACCEPT" {
        event["payload"]["trade_id"].as_str()
    } else if matches!(kind, "READY" | "ABORT" | "ABORT_ACK" | "FUNDING_NOTICE") {
        Some(storage)
    } else {
        None
    };
    let draft = trade.map(|id| journal.load(id)).transpose()?.flatten();
    let mut output = json!({"event":event,"storage_id":storage,"draft_present":draft.is_some(),
        "pending_count":journal.pending(storage)?.len(),"funding_released":state["funding_released"]==true,"own_frozen":state.get("frozen_funding").is_some()});
    if let Some(report) = poll_report {
        output["poll_report"] = serde_json::to_value(report)?;
    }
    println!("{output}");
    Ok(())
}
