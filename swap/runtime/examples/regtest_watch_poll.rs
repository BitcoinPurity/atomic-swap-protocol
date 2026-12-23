// Public regtest fixture: persists a READY watch plan and polls one bounded batch.
#[path = "common/journal.rs"]
mod fixture_journal;

use bitcoin::{Address, BlockHash, Network};
use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits};
use purity_swap_runtime::{
    poll_confirmed_regtest_watch, review_both_funded_regtest_watch,
    review_first_funded_regtest_watch, review_participant_both_funded_regtest_watch,
    review_unfunded_regtest_watch, run_durable_regtest_watch_loop, run_regtest_watch_loop, Action,
    BothFundedRiskReviewEvidence, RecoveryWatchStatus, WatchLeg,
};
use serde_json::{json, Value};
use std::{
    io::{self, Read, Write},
    path::Path,
    str::FromStr,
};

fn backend(data: &Value) -> Result<ElectrumBackend, Box<dyn std::error::Error>> {
    let endpoint = data["electrum_url"]
        .as_str()
        .ok_or("Electrum URL required")?;
    let profile = data["profile_path"]
        .as_str()
        .ok_or("Electrum profile required")?;
    let profile = RegtestRuntimeProfile::parse(&std::fs::read(profile)?)?;
    Ok(ElectrumBackend::from_runtime_profile(endpoint, &profile)?)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let mut input = String::new();
    io::stdin().take(100_000).read_to_string(&mut input)?;
    let request: Value = serde_json::from_str(&input)?;
    let events_json = match std::env::var("PURITY_REGTEST_EVENTS_PATH") {
        Ok(path) => std::fs::read_to_string(path)?,
        Err(_) => include_str!("../../../test-vectors/events.json").to_owned(),
    };
    let events: Value = serde_json::from_str(&events_json)?;
    let verification_time = events[0]["event"]["created_at"]
        .as_str()
        .ok_or("event time missing")?
        .parse::<u64>()?
        + 1;
    let verify = |index: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[index]["event"])
                .map_err(|_| "invalid event")?
                .as_bytes(),
            purity_wire::VerifyTime {
                now: verification_time,
                future_tolerance: 0,
            },
        )
        .map_err(|_| "invalid signed event")
    };
    let order = verify(0)?;
    let take = verify(1)?;
    let accept = verify(2)?;
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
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
    let agreement = validate_signed_agreement(&order, &take, &accept, &limits)?;
    let path = request["journal_path"].as_str().ok_or("journal path")?;
    let mut journal =
        fixture_journal::open(&request, Path::new(path), request["operation"] == "init")?;
    let terms = agreement.validated();
    let ordered_backends = || -> Result<_, Box<dyn std::error::Error>> {
        let base = backend(&request["backends"]["purity"])?;
        let quote = backend(&request["backends"]["bitcoin"])?;
        if terms.first().chain_profile == limits.base_chain_profile {
            Ok([base, quote])
        } else {
            Ok([quote, base])
        }
    };
    match request["operation"].as_str() {
        Some("init" | "add" | "add_legacy") => {
            let ready = verify(6)?;
            let first_genesis = BlockHash::from_str(
                request["purity_genesis"]
                    .as_str()
                    .ok_or("Bitcoin Purity genesis")?,
            )?;
            let second_genesis = BlockHash::from_str(
                request["bitcoin_genesis"]
                    .as_str()
                    .ok_or("Bitcoin Core genesis")?,
            )?;
            let mut state = json!({
                "ready_sent":true,
                "ready_event_id":ready.id(),
                "ready_event":ready.value(),
                "watch_installed":true,
                "watch_plan":{
                    "agreement_id":terms.agreement_id(),
                    "first":{
                        "chain_profile":terms.first().chain_profile,
                        "script_pubkey":hex::encode(terms.first().htlc.script_pubkey().as_bytes()),
                        "from_height":"0",
                        "from_block_hash":first_genesis.to_string(),
                    },
                    "second":{
                        "chain_profile":terms.second().chain_profile,
                        "script_pubkey":hex::encode(terms.second().htlc.script_pubkey().as_bytes()),
                        "from_height":"0",
                        "from_block_hash":second_genesis.to_string(),
                    },
                },
                "recovery_only":false,
                "signed_agreement_transcript":{
                    "version":"1",
                    "verified_at_utc":verification_time.to_string(),
                    "future_tolerance_seconds":"0",
                    "order":order.value(),
                    "take":take.value(),
                    "accept":accept.value(),
                },
            });
            if request["operation"] == "add_legacy" {
                state
                    .as_object_mut()
                    .unwrap()
                    .remove("signed_agreement_transcript");
            }
            journal.commit(
                terms.trade_id(),
                0,
                &state,
                &[Action {
                    id: ready.id().into(),
                    payload: json!({"type":"READY","event":ready.value()}),
                }],
            )?;
            println!(
                "{}",
                json!({
                    "journal_revision":1,
                    "first_address":Address::from_script(&terms.first().htlc.script_pubkey(), Network::Regtest)?.to_string(),
                    "second_address":Address::from_script(&terms.second().htlc.script_pubkey(), Network::Regtest)?.to_string(),
                })
            );
        }
        Some("poll") => {
            let leg = match request["leg"].as_str() {
                Some("first") => WatchLeg::First,
                Some("second") => WatchLeg::Second,
                _ => return Err("leg required".into()),
            };
            let backend = backend(&request["backend"])?;
            let expected_revision = request["expected_revision"]
                .as_u64()
                .ok_or("journal revision")?;
            let result = poll_confirmed_regtest_watch(
                &mut journal,
                expected_revision,
                &agreement,
                leg,
                &backend,
                128,
            )?;
            let (_, state) = journal
                .load(terms.trade_id())?
                .ok_or("watch state missing")?;
            println!(
                "{}",
                json!({
                    "journal_revision":result.revision,
                    "next_height":result.next_height,
                    "tip_height":result.tip_height,
                    "matched_outputs":result.matched_outputs.iter().map(ToString::to_string).collect::<Vec<_>>(),
                    "reorg_detected":result.reorg_detected,
                    "reorg_pending":result.reorg_pending,
                    "caught_up":result.caught_up,
                    "watch_hit_count":state["watch_hits"].as_array().map_or(0, Vec::len),
                })
            );
        }
        Some("inspect") => {
            let (revision, state) = journal
                .load(terms.trade_id())?
                .ok_or("watch state missing")?;
            println!(
                "{}",
                json!({
                    "journal_revision":revision,
                    "watch_hits":state["watch_hits"],
                    "watch_cursors":state["watch_cursors"],
                    "watch_reorg_pending":state["watch_reorg_pending"],
                    "watch_risk_reviews":state["watch_risk_reviews"],
                })
            );
        }
        Some("review") => {
            let [first, second] = ordered_backends()?;
            let approval = request["approve"].as_bool().ok_or("approval required")?;
            let cleared =
                review_unfunded_regtest_watch(&mut journal, &agreement, &first, &second, |_| {
                    approval
                })?;
            println!(
                "{}",
                json!({"status":if cleared {"cleared"} else {"not_approved"}})
            );
        }
        Some("review_funded") => {
            let [first, second] = ordered_backends()?;
            let approval = request["approve"].as_bool().ok_or("approval required")?;
            let reserve = request["utc_reserve_seconds"]
                .as_u64()
                .ok_or("UTC reserve required")?;
            let review_delay_ms = request["review_delay_ms"].as_u64().unwrap_or(0);
            let cleared = review_first_funded_regtest_watch(
                &mut journal,
                &agreement,
                &first,
                &second,
                reserve,
                |_| {
                    if review_delay_ms > 0 {
                        eprintln!("funded review approval callback invoked");
                        std::thread::sleep(std::time::Duration::from_millis(review_delay_ms));
                    }
                    approval
                },
            )?;
            println!(
                "{}",
                json!({"status":if cleared {"cleared"} else {"not_approved"}})
            );
        }
        Some("review_both_funded") | Some("review_participant_both_funded") => {
            let [first, second] = ordered_backends()?;
            let approval = request["approve"].as_bool().ok_or("approval required")?;
            let reserve = request["utc_reserve_seconds"]
                .as_u64()
                .ok_or("UTC reserve required")?;
            let review_delay_ms = request["review_delay_ms"].as_u64().unwrap_or(0);
            let participant = request["operation"] == "review_participant_both_funded";
            let authorize = |_: &BothFundedRiskReviewEvidence| {
                if review_delay_ms > 0 {
                    eprintln!("both funded review approval callback invoked");
                    std::thread::sleep(std::time::Duration::from_millis(review_delay_ms));
                }
                approval
            };
            let cleared = if participant {
                review_participant_both_funded_regtest_watch(
                    &mut journal,
                    &agreement,
                    &first,
                    &second,
                    reserve,
                    authorize,
                )?
            } else {
                review_both_funded_regtest_watch(
                    &mut journal,
                    &agreement,
                    &first,
                    &second,
                    reserve,
                    authorize,
                )?
            };
            let (_, state) = journal
                .load(terms.trade_id())?
                .ok_or("watch state missing")?;
            println!(
                "{}",
                json!({
                    "status":if cleared {"cleared"} else {"not_approved"},
                    "watch_reorg_pending":state["watch_reorg_pending"],
                    "watch_risk_reviews":state["watch_risk_reviews"],
                    "first_confirmation_block":state["funding_confirmation"]["block_hash"],
                    "peer_first_confirmation_block":state["peer_second_funding_confirmation"]["block_hash"],
                    "participant_peer_first_confirmation_block":state["peer_first_funding_confirmation"]["block_hash"],
                })
            );
        }
        Some("run") => {
            let [first, second] = ordered_backends()?;
            let max_cycles = request["max_cycles"].as_u64().ok_or("max cycles")?;
            if !(1..=10).contains(&max_cycles) {
                return Err("invalid max cycles".into());
            }
            let interval_ms = request["interval_ms"].as_u64().ok_or("interval")?;
            let mut cycles = 0;
            run_regtest_watch_loop(
                &mut journal,
                &agreement,
                &first,
                &second,
                128,
                std::time::Duration::from_millis(interval_ms),
                |result| {
                    cycles += 1;
                    println!(
                        "{}",
                        json!({
                            "cycle":cycles,
                            "status":if result.is_ok() {"passed"} else {"failed"},
                            "journal_revision":result.as_ref().ok().map(|r| r.second.revision),
                            "first_matches":result.as_ref().ok().map(|r| r.first.matched_outputs.iter().map(ToString::to_string).collect::<Vec<_>>()),
                            "second_matches":result.as_ref().ok().map(|r| r.second.matched_outputs.iter().map(ToString::to_string).collect::<Vec<_>>()),
                        })
                    );
                    io::stdout().flush().unwrap();
                    cycles >= max_cycles
                },
            )?;
        }
        Some("run_durable") => {
            let base = backend(&request["backends"]["purity"])?;
            let quote = backend(&request["backends"]["bitcoin"])?;
            let max_cycles = request["max_cycles"].as_u64().ok_or("max cycles")?;
            if !(1..=10).contains(&max_cycles) {
                return Err("invalid max cycles".into());
            }
            let interval_ms = request["interval_ms"].as_u64().ok_or("interval")?;
            let mut cycles = 0;
            run_durable_regtest_watch_loop(
                &mut journal,
                &limits,
                [&base, &quote],
                128,
                std::time::Duration::from_millis(interval_ms),
                |outcomes| {
                    cycles += 1;
                    let trade = outcomes
                        .iter()
                        .find(|item| item.trade_id == terms.trade_id())
                        .expect("signed trade remains in journal");
                    let (status, first_matches, second_risk_paused) = match &trade.status {
                        RecoveryWatchStatus::Watch(Ok(watch)) => (
                            "passed",
                            watch
                                .first
                                .matched_outputs
                                .iter()
                                .map(ToString::to_string)
                                .collect::<Vec<_>>(),
                            Some(watch.second.reorg_pending),
                        ),
                        RecoveryWatchStatus::Watch(Err(_)) => ("failed", Vec::new(), None),
                        RecoveryWatchStatus::NeedsAgreement => {
                            ("needs_agreement", Vec::new(), None)
                        }
                        RecoveryWatchStatus::NotReady => ("not_ready", Vec::new(), None),
                    };
                    println!(
                        "{}",
                        json!({
                            "cycle":cycles,
                            "status":status,
                            "first_matches":first_matches,
                            "second_risk_paused":second_risk_paused,
                        })
                    );
                    io::stdout().flush().expect("fixture output");
                    cycles >= max_cycles
                },
            )?;
        }
        _ => return Err("unsupported watch fixture operation".into()),
    }
    Ok(())
}
