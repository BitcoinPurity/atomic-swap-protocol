#[path = "common/journal.rs"]
mod fixture_journal;

use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{Journal, LocalAcceptRequest, LocalSecretRequest, LocalTakeRequest};
use purity_wire::{SealKeys, VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use std::{io::Read, path::Path};

fn key(scalar: u8) -> [u8; 32] {
    let mut key = [0; 32];
    key[31] = scalar;
    key
}

fn encrypt(
    event: &VerifiedEvent,
    contact: &Value,
    scalar: u8,
    time: VerifyTime,
) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let outer = purity_wire::seal_private(
        event,
        contact,
        SealKeys {
            signing_key: &key(scalar),
            nonce: &key(70),
            entropy: &key(71),
            aux: &key(72),
        },
        time,
    )?;
    Ok(purity_wire::canonical(outer.value())?)
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("fixture flag required".into());
    }
    let mut bytes = Vec::new();
    std::io::stdin().take(65537).read_to_end(&mut bytes)?;
    if bytes.len() > 65536 {
        return Err("request too large".into());
    }
    let request: Value = serde_json::from_slice(&bytes)?;
    let events_path = Path::new(request["events_path"].as_str().ok_or("events required")?);
    if !events_path.is_absolute() {
        return Err("absolute events path required".into());
    }
    let events = purity_wire::parse_strict(&std::fs::read(events_path)?)?;
    let now = purity_wire::uint(&events[0]["event"]["created_at"])? + 1;
    let time = VerifyTime {
        now,
        future_tolerance: 0,
    };
    let order = purity_wire::verify(&purity_wire::canonical(&events[0]["event"])?, time)?;
    let scalar = match order.value()["payload"]["initiator_party"].as_str() {
        Some("maker") => 1,
        Some("taker") => 2,
        _ => return Err("creator required".into()),
    };
    if request["public_fixture_journal_key_byte"] != scalar + 40 {
        return Err("creator journal mismatch".into());
    }
    let context = &order.value()["payload"]["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().ok_or("base asset")?,
        quote_asset_profile: context["quote_asset_profile"]
            .as_str()
            .ok_or("quote asset")?,
        base_chain_profile: context["base_chain_profile"].as_str().ok_or("base chain")?,
        quote_chain_profile: context["quote_chain_profile"]
            .as_str()
            .ok_or("quote chain")?,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let path = Path::new(request["journal_path"].as_str().ok_or("journal required")?);
    let checkpoint = Path::new(
        request["checkpoint_path"]
            .as_str()
            .ok_or("checkpoint required")?,
    );
    let operation = request["operation"].as_str().ok_or("operation required")?;
    if !path.is_absolute()
        || !checkpoint.is_absolute()
        || !matches!(operation, "initialize" | "prepare" | "bind" | "inspect")
        || (operation == "initialize" && (path.exists() || checkpoint.exists()))
        || (operation != "initialize" && (!path.is_file() || !checkpoint.is_file()))
    {
        return Err("existing or new guarded fixture required".into());
    }
    let mut journal = fixture_journal::open(&request, path, operation == "initialize")?;
    let intent = "11".repeat(32);
    let mut reference = request["reference_id"]
        .as_str()
        .unwrap_or(&intent)
        .to_owned();
    let mut trade = request["trade_id"].as_str().map(str::to_owned);
    let mut take_output = Value::Null;
    let mut accept_output = Value::Null;
    if operation == "initialize" {
        let mode = request["mode"].as_str().ok_or("mode required")?;
        if !matches!(mode, "prepare" | "bind") {
            return Err("mode rejected".into());
        }
        journal.commit(
            "unrelated-state",
            0,
            &json!({"kind":"fixture_sentinel"}),
            &[],
        )?;
        let mut peer = Journal::memory()?;
        let mut proposal = events[1]["event"]["payload"].clone();
        for field in ["order_id", "base_amount", "quote_amount", "secret_hash"] {
            proposal
                .as_object_mut()
                .ok_or("proposal required")?
                .remove(field);
        }
        let mut handle = None;
        if mode == "bind" && scalar == 2 {
            handle = Some(purity_swap_runtime::prepare_local_swap_secret(
                &mut journal,
                &assets,
                LocalSecretRequest {
                    order: &order,
                    reference_id: &intent,
                },
                &key(2),
                now,
            )?);
            proposal["secret_hash"] = handle
                .as_ref()
                .ok_or("handle required")?
                .secret_hash
                .clone()
                .into();
        }
        if scalar == 1 || mode == "bind" {
            let (maker, taker) = if scalar == 1 {
                (&mut journal, &mut peer)
            } else {
                (&mut peer, &mut journal)
            };
            let take = purity_swap_runtime::prepare_local_take(
                taker,
                &assets,
                LocalTakeRequest {
                    order: &order,
                    intent_id: &intent,
                    proposal: &proposal,
                    lifetime_seconds: 300,
                },
                &key(2),
                now,
            )?;
            purity_swap_runtime::receive_private_take(
                maker,
                &assets,
                &order,
                &encrypt(&take.event, &order.value()["payload"]["contact"], 2, time)?,
                &key(21),
                time,
            )?;
            if scalar == 1 {
                reference = take.event.id().into();
            }
            take_output = take.event.value().clone();
            if mode == "bind" {
                if scalar == 1 {
                    handle = Some(purity_swap_runtime::prepare_local_swap_secret(
                        maker,
                        &assets,
                        LocalSecretRequest {
                            order: &order,
                            reference_id: &reference,
                        },
                        &key(1),
                        now,
                    )?);
                }
                let mut terms = events[2]["event"]["payload"]["settlement"].clone();
                for field in [
                    "trade_id",
                    "order_id",
                    "take_id",
                    "context",
                    "maker_pubkey",
                    "taker_pubkey",
                ] {
                    terms.as_object_mut().ok_or("terms required")?.remove(field);
                }
                terms["secret_hash"] = handle
                    .as_ref()
                    .ok_or("handle required")?
                    .secret_hash
                    .clone()
                    .into();
                let accept = purity_swap_runtime::prepare_local_accept(
                    maker,
                    &assets,
                    LocalAcceptRequest {
                        order: &order,
                        take_id: take.event.id(),
                        settlement_template: &terms,
                        reservation_deadline: now + 200,
                        lifetime_seconds: 300,
                    },
                    &key(1),
                    now,
                )?;
                if scalar == 2 {
                    purity_swap_runtime::receive_private_accept(
                        taker,
                        &assets,
                        &take.storage_id,
                        &encrypt(&accept, &take.event.value()["payload"]["contact"], 1, time)?,
                        &key(22),
                        time,
                    )?;
                }
                trade = Some(
                    accept.value()["payload"]["trade_id"]
                        .as_str()
                        .ok_or("trade required")?
                        .into(),
                );
                accept_output = accept.value().clone();
            }
        }
        purity_swap_runtime::prepare_local_swap_secret(
            &mut journal,
            &assets,
            LocalSecretRequest {
                order: &order,
                reference_id: &"22".repeat(32),
            },
            &key(scalar),
            now,
        )?;
    }
    let storage = purity_swap_runtime::local_swap_secret_storage_id(
        &order,
        if scalar == 1 {
            order.author()
        } else {
            events[1]["event"]["author_pubkey"]
                .as_str()
                .ok_or("taker required")?
        },
        &reference,
    )?;
    if operation == "prepare" {
        purity_swap_runtime::prepare_local_swap_secret(
            &mut journal,
            &assets,
            LocalSecretRequest {
                order: &order,
                reference_id: &reference,
            },
            &key(scalar),
            now,
        )?;
    } else if operation == "bind" {
        let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
            &journal,
            trade.as_deref().ok_or("trade required")?,
            &assets,
        )?;
        purity_swap_runtime::bind_local_swap_secret(&mut journal, &agreement, &storage)?;
    }
    let handle = purity_swap_runtime::local_swap_secret_handle(&journal, &storage)?;
    let draft = trade
        .as_deref()
        .map(|id| journal.load(id))
        .transpose()?
        .flatten();
    let bound_hash = draft
        .as_ref()
        .and_then(|(_, state)| state["initiator_secret"]["secret_hash"].as_str());
    println!(
        "{}",
        json!({"storage_id":storage,"reference_id":reference,"trade_id":trade,"handle":handle,
        "bound_hash":bound_hash,"order":order.value(),"take":take_output,"accept":accept_output})
    );
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("local secret fixture rejected");
        if let Some(error) = error.downcast_ref::<purity_wire::Error>() {
            eprintln!("wire category: {error}");
        }
        std::process::exit(1);
    }
}
