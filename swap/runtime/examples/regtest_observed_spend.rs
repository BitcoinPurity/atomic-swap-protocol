// Public regtest fixture only: signs a chain-observed spend from signed agreement terms.
#[path = "common/journal.rs"]
mod fixture_journal;

use bitcoin::{
    consensus::{deserialize, serialize},
    hashes::Hash,
    secp256k1::{Secp256k1, SecretKey},
    Amount, BlockHash, OutPoint, PublicKey, Transaction, TxOut, Txid, Witness, Wtxid,
};
use purity_chain_backends::{
    ElectrumBackend, RbfPolicy, RegtestHeaderPath, RegtestRuntimeProfile, RegtestScriptSource,
    VerifiedRegtestHtlcOutput,
};
use purity_swap::{
    evaluate_reveal, validate_signed_agreement, ApprovedAssetLimits, ChainEvidence, ChainRisk,
    RevealPolicy, SettlementChainRisk, SettlementPolicy, ValidatedLeg,
};
use purity_swap_runtime::{
    advance_recovered_regtest_refund_with_quote, advance_regtest_refund_recovery,
    dispatch_queued_regtest_first_redeem_with_electrum,
    dispatch_queued_regtest_refund_with_electrum,
    dispatch_queued_regtest_second_redeem_with_electrum, load_peer_first_funding_outpoint,
    load_regtest_observed_secret, mark_regtest_secret_exposure_with_backends,
    observe_and_record_regtest_htlc_resolution, observe_and_record_regtest_secret_with_backend,
    observe_regtest_htlc_resolution, owned_frozen_regtest_htlc_outpoint,
    poll_both_regtest_htlc_resolutions, poll_durable_regtest_observations,
    poll_durable_regtest_queued_first_redeems, poll_durable_regtest_resolutions,
    poll_durable_regtest_second_redeems, poll_regtest_secret_scan_with_backend,
    prepare_regtest_first_redeem_replacement_with_fee, prepare_regtest_first_redeem_with_fee,
    prepare_regtest_refund_with_fee, queue_regtest_second_redeem, reconcile_queued_regtest_refund,
    reconcile_queued_regtest_second_redeem, reconcile_regtest_observed_secret_source,
    reprice_recovered_regtest_refund_with_quote, resume_regtest_second_redeem,
    review_paused_regtest_settlement, review_regtest_settlement,
    run_regtest_cancel_refund_agent_loop, run_regtest_htlc_resolution_loop,
    run_regtest_initiator_recovery_loop, run_regtest_observed_secret_source_loop,
    run_regtest_participant_recovery_loop, run_regtest_redeem_recovery_loop,
    run_regtest_refund_agent_loop, run_regtest_refund_agent_loop_with_reprice,
    run_regtest_refund_recovery_loop, sign_observed_regtest_htlc_spend, CancelRefundRecoveryStatus,
    ExposureRequest, FirstRedeemReplacementPreparationStatus, Journal,
    LocalRedeemReplacementPolicy, LocalRefundFeeQuotePolicy, LocalRefundReplacementPolicy,
    LocalRevealDispatchPolicy, ObservedSpendRequest, ParticipantRecoveryContext,
    ParticipantRecoveryStatus, RecoveryFirstRedeemStatus, RecoveryFundingStatus,
    RecoveryResolutionStatus, RecoverySecondRedeemStatus, RecoverySecretStatus,
    RecoveryWatchStatus, RedeemDispatchStatus, RefundRecoveryStatus,
    RegtestSettlementReviewRequest, StageFundingError,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read, Write},
    path::Path,
    str::FromStr,
    time::{Duration, Instant},
};

fn observe_output(
    data: &Value,
    leg: &ValidatedLeg,
    backend: &ElectrumBackend,
) -> Result<(RegtestHeaderPath, VerifiedRegtestHtlcOutput), Box<dyn std::error::Error>> {
    if backend.bound_runtime_profile_id() != leg.chain_profile {
        return Err("Electrum profile does not match the signed leg".into());
    }
    let txid = Txid::from_str(
        data["funding_txid"]
            .as_str()
            .ok_or("funding txid required")?,
    )?;
    let vout = u32::try_from(data["vout"].as_u64().ok_or("vout required")?)?;
    let (observed, output) = backend
        .observe_confirmed_htlc_output(
            OutPoint::new(txid, vout),
            None,
            &TxOut {
                value: Amount::from_sat(leg.amount),
                script_pubkey: leg.htlc.script_pubkey(),
            },
            1,
            30,
        )
        .map_err(|error| format!("funding Electrum observation: {error:?}"))?;
    let path = backend
        .observe_regtest_headers_at(&leg.chain_profile, &[0, output.inclusion().height])
        .map_err(|error| format!("funding Electrum positions: {error:?}"))?;
    if !observed
        .tip_observation()
        .same_chain_state(path.tip_observation())
        || path.block_hash_at(output.inclusion().height) != Some(output.inclusion().block_hash)
    {
        return Err("funding Electrum chain state changed".into());
    }
    Ok((path, output))
}

fn fixture_electrum_backend(data: &Value) -> Result<ElectrumBackend, Box<dyn std::error::Error>> {
    let endpoint = data["electrum_url"]
        .as_str()
        .ok_or("Electrum URL required")?;
    let profile = data["profile_path"]
        .as_str()
        .ok_or("Electrum profile required")?;
    let profile = RegtestRuntimeProfile::parse(&fs::read(profile)?)?;
    Ok(ElectrumBackend::from_runtime_profile(endpoint, &profile)?)
}

fn signed_chain_risk(
    terms: &Value,
    profile: &str,
) -> Result<ChainRisk, Box<dyn std::error::Error>> {
    let chain = terms["risk"]["chains"]
        .as_array()
        .ok_or("signed risk chains missing")?
        .iter()
        .find(|chain| chain["chain_profile"] == profile)
        .ok_or("signed chain risk missing")?;
    let number = |field| purity_wire::uint(&chain[field]).map_err(|_| "invalid signed risk number");
    Ok(ChainRisk {
        min_confirmations: u32::try_from(number("min_confirmations")?)?,
        min_chainwork_delta: number("min_chainwork_delta")?.into(),
        mtp_advance: number("mtp_advance_seconds")?,
        mtp_lag: number("mtp_lag_seconds")?,
        confirmation_budget: number("confirmation_budget_seconds")?,
        observation_budget: number("observation_budget_seconds")?,
        reorg_margin: number("reorg_margin_seconds")?,
        fee_bump_margin: number("fee_bump_margin_seconds")?,
        max_age: 30,
        require_mempool: chain["required_observation"] == "mempool",
        require_replacement: chain["require_replacement"] == true,
    })
}

fn chain_evidence(
    leg: &ValidatedLeg,
    path: &RegtestHeaderPath,
    output: &VerifiedRegtestHtlcOutput,
    mempool: bool,
    replacement: bool,
    locktime: u64,
) -> Result<ChainEvidence, Box<dyn std::error::Error>> {
    let inclusion = output.inclusion();
    let work = path
        .accumulated_work_from(inclusion.height)
        .ok_or("missing work")?
        .to_be_bytes();
    if work[..24].iter().any(|byte| *byte != 0) {
        return Err("regtest work out of range".into());
    }
    Ok(ChainEvidence {
        profile: hex::decode(&leg.chain_profile)?
            .try_into()
            .map_err(|_| "profile length")?,
        tip: hex::decode(&path.tip_observation().tip_hash)?
            .try_into()
            .map_err(|_| "tip length")?,
        funding_txid: output.outpoint().txid.to_byte_array(),
        funding_vout: output.outpoint().vout,
        observed_utc: output.checked_at_utc(),
        mtp: path.tip_observation().mtp,
        refund_locktime: locktime,
        confirmations: u32::try_from(inclusion.confirmations)?,
        chainwork_delta: u64::from_be_bytes(work[24..].try_into()?).into(),
        unspent: true,
        mempool,
        replacement_reliable: replacement,
        fee_reserve_sufficient: true,
    })
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let mut input = String::new();
    io::stdin().take(20_000_000).read_to_string(&mut input)?;
    let request: Value = serde_json::from_str(&input)?;
    let approve = |txid: Txid, wtxid: Wtxid| {
        request["approved_txid"] == txid.to_string()
            && request["approved_wtxid"] == wtxid.to_string()
    };
    if request["operation"] == "inspect_second_redeem_publication" {
        let publication = Journal::inspect_second_redeem_publication_read_only(
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            &[42u8; 32],
            request["trade_id"].as_str().ok_or("trade ID required")?,
        )?;
        println!("{}", json!({"publication":publication}));
        return Ok(());
    }
    if request["operation"] == "inspect_reveal_reviews" {
        let reviews = Journal::inspect_reveal_dispatch_reviews_read_only(
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            &[42u8; 32],
            request["trade_id"].as_str().ok_or("trade ID required")?,
        )?
        .ok_or("trade missing")?;
        let mut result = json!({"reviews":reviews});
        if request["include_exposure"] == true {
            let inspection = Journal::inspect_trade_read_only(
                Path::new(request["journal_path"].as_str().ok_or("journal path")?),
                &[42u8; 32],
                request["trade_id"].as_str().ok_or("trade ID required")?,
            )?
            .ok_or("trade missing")?;
            result["exposure"] = json!({
                "revision":inspection.revision,
                "secret_exposure_possible":inspection.secret_exposure_possible,
                "recovery_only":inspection.recovery_only,
            });
        }
        println!("{result}");
        return Ok(());
    }
    let now = request["observed_at_utc"]
        .as_u64()
        .ok_or("observation time required")?;
    let refund = request["refund"].as_bool().ok_or("refund flag required")?;
    let verification_time = if refund {
        request["agreement_at_utc"]
            .as_u64()
            .ok_or("historical agreement time required for refund")?
    } else {
        request["verification_at_utc"].as_u64().unwrap_or(now)
    };
    let events_json = match std::env::var("PURITY_REGTEST_EVENTS_PATH") {
        Ok(path) => std::fs::read_to_string(path)?,
        Err(_) => include_str!("../../../test-vectors/events.json").to_owned(),
    };
    let events: Value = serde_json::from_str(&events_json)?;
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
        .map_err(|error| format!("invalid signed event {index}: {error:?}"))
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
    if matches!(
        request["operation"].as_str(),
        Some("seed_agreement_draft" | "inspect_local_ready" | "restore_ready_control")
    ) {
        let trade = agreement.validated().trade_id();
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            request["operation"] == "seed_agreement_draft",
        )?;
        if request["operation"] == "seed_agreement_draft" {
            journal.commit(trade,0,&json!({"signed_agreement_transcript":{"version":"1","verified_at_utc":verification_time.to_string(),"future_tolerance_seconds":"0","order":order.value(),"take":take.value(),"accept":accept.value()}}),&[])?;
        }
        if request["operation"] == "restore_ready_control" {
            let package = journal.export_recovery(trade, &[7; 32])?;
            let mut restored = fixture_journal::open(
                &json!({"checkpoint_path":request["recovery_checkpoint_path"]}),
                Path::new(request["recovery_path"].as_str().ok_or("recovery path")?),
                true,
            )?;
            restored.import_recovery(&package, &[7; 32])?;
            assert!(restored.pending(trade)?.is_empty());
            let (_, state) = restored.load(trade)?.ok_or("restored trade missing")?;
            println!(
                "{}",
                json!({"recovery_only":state["recovery_only"],"local_abort_event":state["local_abort_event"],"local_abort_ack_event":state["local_abort_ack_event"],"watch_plan":state["watch_plan"],"outbox_empty":true})
            );
            return Ok(());
        }
        let (revision, state) = journal.load(trade)?.ok_or("trade missing")?;
        let pending = state["ready_event_id"]
            .as_str()
            .map(|id| journal.has_unacked_action(trade, id))
            .transpose()?
            .unwrap_or(false);
        let control_pending = ["local_abort_event_id", "local_abort_ack_event_id"]
            .into_iter()
            .filter_map(|field| state[field].as_str())
            .map(|id| journal.has_unacked_action(trade, id))
            .collect::<Result<Vec<_>, _>>()?;
        println!(
            "{}",
            json!({"revision":revision,"event":state["ready_event"],"watch_plan":state["watch_plan"],"pending":pending,"peer_ready_event_id":state["peer_ready_event_id"],"own_frozen":state.get("frozen_funding").is_some(),"funding_released":state["funding_released"]==true,
                "local_abort_event":state["local_abort_event"],"peer_abort_event":state["peer_abort_event"],
                "local_abort_ack_event":state["local_abort_ack_event"],"peer_abort_ack_event":state["peer_abort_ack_event"],
                "control_pending": control_pending})
        );
        return Ok(());
    }
    let ready = agreement.validate_ready_pair(&verify(6)?, &verify(7)?, verification_time)?;
    if matches!(
        request["operation"].as_str(),
        Some(
            "inspect_local_funding_notice"
                | "prepare_local_funding_notice"
                | "requeue_local_funding_notice"
                | "dispatch_local_funding_notice"
                | "dispatch_local_funding_notice_before_ack_crash"
        )
    ) {
        let trade = agreement.validated().trade_id();
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            false,
        )?;
        let mut key = [0u8; 32];
        key[31] = u8::try_from(
            request["identity_scalar"]
                .as_u64()
                .ok_or("identity scalar")?,
        )?;
        if !matches!(key[31], 1 | 2) {
            return Err("public fixture identity scalar must be 1 or 2".into());
        }
        if request["operation"] == "prepare_local_funding_notice" {
            purity_swap_runtime::prepare_local_funding_notice(
                &mut journal,
                &limits,
                trade,
                &key,
                3600,
                now,
            )?;
        } else if request["operation"] == "requeue_local_funding_notice" {
            assert!(journal.requeue_local_funding_notice(trade, now)?);
        } else if request["operation"] == "dispatch_local_funding_notice" {
            let urls = request["relay_urls"]
                .as_array()
                .ok_or("relay URLs")?
                .iter()
                .map(|url| url.as_str().map(str::to_owned).ok_or("relay URL"))
                .collect::<Result<Vec<_>, _>>()?;
            purity_swap_runtime::dispatch_private_relay_control(
                &mut journal,
                &limits,
                trade,
                purity_swap_runtime::PrivateControlKind::FundingNotice,
                &urls,
                &key,
            )?;
        } else if request["operation"] == "dispatch_local_funding_notice_before_ack_crash" {
            let sender = purity_swap_runtime::private_swap_sender(&journal, &limits, trade, &key)?;
            let contact = if sender.author_pubkey == order.author() {
                &take.value()["payload"]["contact"]
            } else {
                &order.value()["payload"]["contact"]
            };
            purity_swap_runtime::dispatch_pending_local_funding_notice(
                &mut journal,
                trade,
                now,
                |event| {
                    let time = purity_wire::VerifyTime {
                        now,
                        future_tolerance: 0,
                    };
                    let inner =
                        purity_wire::verify(&purity_wire::canonical(event).unwrap(), time).unwrap();
                    let mut nonce = [0u8; 32];
                    let mut entropy = [0u8; 32];
                    let mut aux = [0u8; 32];
                    for bytes in [&mut nonce, &mut entropy, &mut aux] {
                        getrandom::getrandom(bytes).unwrap();
                    }
                    let outer = purity_wire::seal_private(
                        &inner,
                        contact,
                        purity_wire::SealKeys {
                            signing_key: &key,
                            nonce: &nonce,
                            entropy: &entropy,
                            aux: &aux,
                        },
                        time,
                    )
                    .unwrap();
                    for url in request["relay_urls"].as_array().unwrap() {
                        assert!(purity_swap_runtime::publish_private_relay_event(
                            url.as_str().unwrap(),
                            &outer
                        )
                        .unwrap());
                    }
                    std::process::exit(83);
                },
            )?;
            return Err("fixture did not reach transport acceptance crash".into());
        }
        let (revision, state) = journal.load(trade)?.ok_or("trade missing")?;
        let pending = match state["local_funding_notice_event_id"].as_str() {
            Some(id) => journal.has_unacked_action(trade, id)?,
            None => false,
        };
        println!(
            "{}",
            json!({"revision":revision,"event":state["local_funding_notice_event"],
                "pending":pending,"frozen_funding":state["frozen_funding"],
                "funding_released":state["funding_released"]})
        );
        return Ok(());
    }
    if request["operation"] == "seed_participant_ready"
        || request["operation"] == "record_peer_first_notice"
        || request["operation"] == "record_peer_ready"
    {
        let trade = agreement.validated().trade_id();
        let seed = request["operation"] == "seed_participant_ready";
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            seed,
        )?;
        if seed {
            let first = fixture_electrum_backend(&request["first_backend"])?;
            let second = fixture_electrum_backend(&request["second_backend"])?;
            let first_profile = &agreement.validated().first().chain_profile;
            let second_profile = &agreement.validated().second().chain_profile;
            let first_path = first
                .observe_regtest_headers_at(first_profile, &[0])
                .map_err(|error| format!("first Electrum observation: {error:?}"))?;
            let second_path = second
                .observe_regtest_headers_at(second_profile, &[0])
                .map_err(|error| format!("second Electrum observation: {error:?}"))?;
            let first_start = first_path
                .block_hash_at(0)
                .ok_or("first watch start missing")?;
            let second_start = second_path
                .block_hash_at(0)
                .ok_or("second watch start missing")?;
            let local = ready.participant_event();
            journal.commit(trade, 0, &json!({
                "ready_sent":true,"ready_event_id":ready.participant_event_id(),"ready_event":local,
                "watch_installed":true,"recovery_only":false,
                "watch_plan":{"agreement_id":agreement.validated().agreement_id(),
                    "first":{"chain_profile":agreement.validated().first().chain_profile,
                        "script_pubkey":hex::encode(agreement.validated().first().htlc.script_pubkey().as_bytes()),
                        "from_height":"0","from_block_hash":first_start},
                    "second":{"chain_profile":agreement.validated().second().chain_profile,
                        "script_pubkey":hex::encode(agreement.validated().second().htlc.script_pubkey().as_bytes()),
                        "from_height":"0","from_block_hash":second_start}},
                "signed_agreement_transcript":{"version":"1","verified_at_utc":verification_time.to_string(),
                    "future_tolerance_seconds":"0","order":order.value(),"take":take.value(),"accept":accept.value()}
            }), &[purity_swap_runtime::Action {id:ready.participant_event_id().into(), payload:json!({"type":"READY","event":local})}])?;
        } else if request["operation"] == "record_peer_ready" {
            let event = &request["ready"];
            let created = purity_wire::uint(&event["created_at"])?;
            let ready = purity_wire::verify(
                &serde_json::to_vec(event)?,
                purity_wire::VerifyTime {
                    now: created,
                    future_tolerance: 0,
                },
            )?;
            purity_swap_runtime::record_peer_ready(&mut journal, &agreement, &ready, now)?;
        } else {
            let event = &request["notice"];
            let created = purity_wire::uint(&event["created_at"])?;
            let notice = purity_wire::verify(
                &serde_json::to_vec(event)?,
                purity_wire::VerifyTime {
                    now: created,
                    future_tolerance: 0,
                },
            )?;
            purity_swap_runtime::record_peer_first_funding_notice(
                &mut journal,
                &agreement,
                &notice,
                now,
            )?;
        }
        let (revision, state) = journal.load(trade)?.ok_or("trade missing")?;
        println!(
            "{}",
            json!({"revision":revision,"first_notice_id":state["first_funding_notice_event_id"],
            "peer_ready_id":state["peer_ready_event_id"],"first_confirmation":state["peer_first_funding_confirmation"],
            "own_frozen":state.get("frozen_funding").is_some(),"funding_released":state["funding_released"]==true,
            "pending_types":journal.pending(trade)?.iter().map(|action|action.payload["type"].clone()).collect::<Vec<_>>() })
        );
        return Ok(());
    }
    if matches!(
        request["operation"].as_str(),
        Some(
            "inspect_watch_review"
                | "review_watch"
                | "check_watch_review_guards"
                | "poll_watch_only"
        )
    ) {
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            false,
        )?;
        let trade = agreement.validated().trade_id();
        let mut statuses = None;
        if request["operation"] == "poll_watch_only" {
            let first = fixture_electrum_backend(&request["first_backend"])?;
            let second = fixture_electrum_backend(&request["second_backend"])?;
            let result = purity_swap_runtime::poll_both_regtest_watches(
                &mut journal,
                &agreement,
                &first,
                &second,
                128,
            );
            statuses = Some(vec![json!(if result.is_ok() {
                "observed"
            } else {
                "watch_fault"
            })]);
        }
        if request["operation"] == "review_watch" {
            let policy: purity_swap_runtime::LocalWatchReviewPolicy =
                serde_json::from_value(request["policy"].clone())?;
            let policies = std::collections::BTreeMap::from([(trade.to_owned(), policy)]);
            let first = fixture_electrum_backend(&request["first_backend"])?;
            let second = fixture_electrum_backend(&request["second_backend"])?;
            let backends =
                if agreement.validated().first().chain_profile == limits.base_chain_profile {
                    [&first, &second]
                } else {
                    [&second, &first]
                };
            let result = purity_swap_runtime::poll_durable_regtest_watch_reviews(
                &mut journal,
                &limits,
                backends,
                &policies,
                |_, _| {
                    if let Some(marker) = request["approval_marker"].as_str() {
                        fs::write(marker, "watch review approval reached").unwrap();
                        let release = request["approval_release"].as_str().unwrap();
                        let deadline = std::time::Instant::now() + Duration::from_secs(30);
                        while !Path::new(release).exists() {
                            assert!(std::time::Instant::now() < deadline);
                            std::thread::sleep(Duration::from_millis(10));
                        }
                    }
                    request["approve"] == true
                },
            )?;
            statuses = Some(
                result
                    .iter()
                    .map(|outcome| match &outcome.result {
                        Ok(status) => serde_json::to_value(status).unwrap(),
                        Err(error) => json!(format!("{error:?}")),
                    })
                    .collect::<Vec<_>>(),
            );
        }
        let (revision, state) = journal.load(trade)?.ok_or("state")?;
        if request["operation"] == "check_watch_review_guards" {
            let mut mutations = Vec::new();
            let mut clear = state.clone();
            clear["watch_reorg_pending"] = json!({"first":false,"second":false});
            mutations.push(clear);
            let mut erase = state.clone();
            erase.as_object_mut().unwrap().remove("watch_risk_reviews");
            mutations.push(erase);
            let mut rewrite = state.clone();
            rewrite["watch_risk_reviews"][0]["reviewed_at_utc"] = "1".into();
            mutations.push(rewrite);
            let mut duplicate = state.clone();
            duplicate["watch_risk_reviews"]
                .as_array_mut()
                .unwrap()
                .push(state["watch_risk_reviews"][0].clone());
            mutations.push(duplicate);
            for mutation in &mutations {
                assert!(journal.commit(trade, revision, mutation, &[]).is_err());
            }
            assert_eq!(journal.load(trade)?.unwrap(), (revision, state.clone()));
            let backup = journal.export_recovery(trade, &[7u8; 32])?;
            let recovery_path =
                Path::new(request["recovery_path"].as_str().ok_or("recovery path")?);
            let mut restored = fixture_journal::open(
                &json!({"checkpoint_path":request["recovery_checkpoint_path"]}),
                recovery_path,
                true,
            )?;
            restored.import_recovery(&backup, &[7u8; 32])?;
            let first = fixture_electrum_backend(&request["first_backend"])?;
            let second = fixture_electrum_backend(&request["second_backend"])?;
            let policy: purity_swap_runtime::LocalWatchReviewPolicy =
                serde_json::from_value(request["policy"].clone())?;
            let policies = std::collections::BTreeMap::from([(trade.to_owned(), policy)]);
            let result = purity_swap_runtime::poll_durable_regtest_watch_reviews(
                &mut restored,
                &limits,
                [&first, &second],
                &policies,
                |_, _| panic!("recovery approval"),
            )?;
            assert!(matches!(
                result[0].result,
                Err(purity_swap_runtime::WatchError::State)
            ));
            assert!(restored.pending(trade)?.is_empty());
            println!(
                "{}",
                json!({"rejected_mutations":mutations.len(),"unchanged":true,"recovery_rejected":true,"outbox_empty":true})
            );
            return Ok(());
        }
        let context = purity_swap_runtime::load_watch_review_context(&journal, trade).ok();
        println!(
            "{}",
            json!({"revision":revision,"context":context,"statuses":statuses,
            "watch_reorg_pending":state["watch_reorg_pending"],"settlement_observation_fault":state["settlement_observation_fault"],
            "review_count":state["watch_risk_reviews"].as_array().map_or(0,Vec::len),"reviews":state["watch_risk_reviews"]})
        );
        return Ok(());
    }
    if matches!(
        request["operation"].as_str(),
        Some("inspect_peer_funding" | "poll_peer_fundings" | "check_peer_funding_guards")
    ) {
        let trade = agreement.validated().trade_id();
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            false,
        )?;
        let backends = || {
            let first = fixture_electrum_backend(&request["first_backend"])?;
            let second = fixture_electrum_backend(&request["second_backend"])?;
            Ok::<_, Box<dyn std::error::Error>>(
                if agreement.validated().first().chain_profile == limits.base_chain_profile {
                    [first, second]
                } else {
                    [second, first]
                },
            )
        };
        let statuses = if request["operation"] == "poll_peer_fundings" {
            let [base, quote] = backends()?;
            Some(
                purity_swap_runtime::poll_durable_regtest_peer_fundings(
                    &mut journal,
                    &limits,
                    [&base, &quote],
                )?
                .into_iter()
                .map(|item| format!("{:?}", item.status))
                .collect::<Vec<_>>(),
            )
        } else {
            None
        };
        let (revision, state) = journal.load(trade)?.ok_or("trade missing")?;
        if request["operation"] == "check_peer_funding_guards" {
            let field = if state["ready_event"]["payload"]["sender_role"] == "Initiator" {
                "peer_second_funding_confirmation"
            } else {
                "peer_first_funding_confirmation"
            };
            assert!(state[field].is_object());
            let mut erase = state.clone();
            erase.as_object_mut().unwrap().remove(field);
            let mut rewrite = state.clone();
            rewrite[field]["block_hash"] = "00".repeat(32).into();
            let mut rebind = state.clone();
            rebind[field]["txid"] = "00".repeat(32).into();
            for mutation in [erase, rewrite, rebind] {
                assert!(journal.commit(trade, revision, &mutation, &[]).is_err());
            }
            assert_eq!(journal.load(trade)?.unwrap(), (revision, state.clone()));
            let backup = journal.export_recovery(trade, &[7; 32])?;
            let mut restored = fixture_journal::open(
                &json!({"checkpoint_path":request["recovery_checkpoint_path"]}),
                Path::new(request["recovery_path"].as_str().ok_or("recovery path")?),
                true,
            )?;
            restored.import_recovery(&backup, &[7; 32])?;
            let [base, quote] = backends()?;
            let outcomes = purity_swap_runtime::poll_durable_regtest_peer_fundings(
                &mut restored,
                &limits,
                [&base, &quote],
            )?;
            assert_eq!(outcomes.len(), 1);
            let (_, recovered) = restored.load(trade)?.ok_or("restored trade")?;
            assert_eq!(recovered[field], state[field]);
            assert_eq!(recovered["recovery_only"], true);
            assert!(restored.pending(trade)?.is_empty());
            println!(
                "{}",
                json!({"rejected_mutations":3,"unchanged":true,"recovery_only":true,"outbox_empty":true,"recovery_observation":format!("{:?}",outcomes[0].status)})
            );
            return Ok(());
        }
        println!(
            "{}",
            json!({"revision":revision,"statuses":statuses,"peer_ready_id":state["peer_ready_event_id"],"first_notice_id":state["first_funding_notice_event_id"],"relay_cursor_count":state["relay_inbox_cursors"].as_object().map_or(0,serde_json::Map::len),"own_frozen":state.get("frozen_funding").is_some(),"funding_released":state["funding_released"]==true,"first_confirmation":state["peer_first_funding_confirmation"],"second_confirmation":state["peer_second_funding_confirmation"],"watch_reorg_pending":state["watch_reorg_pending"],"settlement_observation_fault":state["settlement_observation_fault"],"recovery_only":state["recovery_only"]==true})
        );
        return Ok(());
    }
    if request["operation"] == "seed_maker_unreleased" {
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            true,
        )?;
        let market = purity_order_protocol::MarketLimits::new(
            limits.base_asset_profile,
            8,
            limits.base_max_money,
            limits.quote_asset_profile,
            8,
            limits.quote_max_money,
        )?;
        purity_swap_runtime::accept_order(
            &mut journal,
            &order,
            &take,
            &accept,
            &market,
            verification_time,
        )?;
        let mut state = json!({"signed_agreement_transcript":{"version":"1","verified_at_utc":verification_time.to_string(),"future_tolerance_seconds":"0",
            "order":order.value(),"take":take.value(),"accept":accept.value()}});
        let mut actions = vec![];
        if request["before_ready"] != true {
            let local = if verify(6)?.author() == order.author() {
                verify(6)?
            } else {
                verify(7)?
            };
            let starts = local.value()["payload"]["observation_start"]
                .as_array()
                .ok_or("birthdays")?;
            let first = agreement.validated().first();
            let second = agreement.validated().second();
            let birthday = |profile: &str| {
                starts
                    .iter()
                    .find(|start| start["chain_profile"] == profile)
                    .ok_or("profile birthday")
            };
            state["ready_sent"] = true.into();
            state["watch_installed"] = true.into();
            state["ready_event_id"] = local.id().into();
            state["ready_event"] = local.value().clone();
            state["watch_plan"] = json!({"agreement_id":agreement.validated().agreement_id(),
                "first":{"chain_profile":first.chain_profile,"script_pubkey":hex::encode(first.htlc.script_pubkey().as_bytes()),"from_height":birthday(&first.chain_profile)?["height"],"from_block_hash":birthday(&first.chain_profile)?["block_hash"]},
                "second":{"chain_profile":second.chain_profile,"script_pubkey":hex::encode(second.htlc.script_pubkey().as_bytes()),"from_height":birthday(&second.chain_profile)?["height"],"from_block_hash":birthday(&second.chain_profile)?["block_hash"]}});
            actions.push(purity_swap_runtime::Action {
                id: local.id().into(),
                payload: json!({"type":"READY","event":local.value()}),
            });
        }
        journal.commit(agreement.validated().trade_id(), 0, &state, &actions)?;
        println!(
            "{}",
            json!({"reserved":100_000_000,"before_ready":request["before_ready"]==true})
        );
        return Ok(());
    }
    if matches!(
        request["operation"].as_str(),
        Some(
            "reserve_maker_inventory"
                | "resolve_maker_inventory"
                | "inspect_maker_inventory"
                | "check_maker_inventory_guards"
                | "protect_maker_inventory"
                | "check_maker_inventory_source_guards"
                | "stage_maker_abort"
                | "resolve_maker_unreleased"
                | "resolve_maker_cancellation"
        )
    ) {
        let path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, path, false)?;
        let market = purity_order_protocol::MarketLimits::new(
            limits.base_asset_profile,
            8,
            limits.base_max_money,
            limits.quote_asset_profile,
            8,
            limits.quote_max_money,
        )?;
        if request["operation"] == "reserve_maker_inventory" {
            purity_swap_runtime::accept_order(
                &mut journal,
                &order,
                &take,
                &accept,
                &market,
                verification_time,
            )?;
        }
        let mut result = None;
        let mut error = None;
        if request["operation"] == "resolve_maker_cancellation" {
            let profile = if agreement.validated().terms()["initiator_party"] == "maker" {
                "first_backend"
            } else {
                "second_backend"
            };
            let own_backend = fixture_electrum_backend(&request[profile])?;
            let policy = purity_swap::CancellationPolicy {
                chain: SettlementChainRisk {
                    min_confirmations: request["min_confirmations"]
                        .as_u64()
                        .map(u32::try_from)
                        .transpose()?
                        .unwrap_or(1),
                    min_chainwork_delta: request["min_chainwork_delta"]
                        .as_u64()
                        .unwrap_or(0)
                        .into(),
                    max_recent_reorg_depth: 0,
                    max_age: 30,
                },
                max_clock_uncertainty: 0,
            };
            let outcome = purity_swap_runtime::resolve_cancelled_regtest_maker_inventory(
                &purity_swap_runtime::RegtestMakerCancellationRequest {
                    agreement: &agreement,
                    order: &order,
                    limits: &market,
                    backend: &own_backend,
                    policy: &policy,
                    recent_reorg_depth: 0,
                    clock_uncertainty_seconds: 0,
                },
                &mut journal,
                |_| {
                    if let Some(marker) = request["approval_marker"].as_str() {
                        fs::write(marker, "approval reached").unwrap();
                        let release = request["approval_release"].as_str().unwrap();
                        let deadline = std::time::Instant::now() + Duration::from_secs(30);
                        while !Path::new(release).exists() {
                            assert!(
                                std::time::Instant::now() < deadline,
                                "cancel inventory approval timeout"
                            );
                            std::thread::sleep(Duration::from_millis(10));
                        }
                    }
                    request["approve"] == true
                },
            );
            match outcome {
                Ok(value) => result = value,
                Err(value) => error = Some(format!("{value:?}")),
            };
        }
        if request["operation"] == "stage_maker_abort" {
            let state = journal
                .load(agreement.validated().trade_id())?
                .ok_or("source missing")?
                .1;
            if state["ready_sent"] == true {
                purity_swap_runtime::stage_local_abort(&mut journal, &agreement, &verify(9)?, now)?;
            } else {
                purity_swap_runtime::stage_pre_ready_maker_abort(
                    &mut journal,
                    &agreement,
                    &verify(9)?,
                    now,
                )?;
            }
        }
        if request["operation"] == "resolve_maker_unreleased" {
            let outcome = purity_swap_runtime::resolve_unreleased_maker_inventory(
                &purity_swap_runtime::MakerAbortInventoryRequest {
                    agreement: &agreement,
                    order: &order,
                    limits: &market,
                },
                &mut journal,
                |_| {
                    if let Some(marker) = request["approval_marker"].as_str() {
                        fs::write(marker, "approval reached").unwrap();
                        let release = request["approval_release"].as_str().unwrap();
                        let deadline = std::time::Instant::now() + Duration::from_secs(30);
                        while !Path::new(release).exists() {
                            assert!(
                                std::time::Instant::now() < deadline,
                                "abort inventory approval timeout"
                            );
                            std::thread::sleep(Duration::from_millis(10));
                        }
                    }
                    request["approve"] == true
                },
            );
            match outcome {
                Ok(value) => result = value,
                Err(value) => error = Some(format!("{value:?}")),
            };
        }
        if request["operation"] == "protect_maker_inventory" {
            purity_swap_runtime::protect_durable_maker_inventories(&mut journal)?;
        }
        if request["operation"] == "check_maker_inventory_source_guards" {
            let before = journal.load(order.id())?.ok_or("maker missing")?;
            assert!(journal.has_unacked_action(order.id(), accept.id())?);
            assert!(journal
                .with_pending_action(order.id(), accept.id(), |_| {
                    panic!("inventory source risk must block delivery")
                })?
                .is_none());
            assert!(purity_swap_runtime::accept_order(
                &mut journal,
                &order,
                &take,
                &accept,
                &market,
                verification_time
            )
            .is_err());
            assert!(journal
                .commit(
                    order.id(),
                    before.0,
                    &before.1,
                    &[purity_swap_runtime::Action {
                        id: accept.id().into(),
                        payload: json!({"type":"ACCEPT","event":accept.value()})
                    }]
                )
                .is_err());
            if before.1["inventory"]["closed"] == true {
                let mut reopened = before.1.clone();
                reopened["inventory"]["closed"] = false.into();
                assert!(journal
                    .commit(order.id(), before.0, &reopened, &[])
                    .is_err());
            }
            assert_eq!(journal.load(order.id())?, Some(before.clone()));
            assert!(journal.has_unacked_action(order.id(), accept.id())?);
            println!(
                "{}",
                json!({"closed":before.1["inventory"]["closed"],
                "delivery_blocked":true,"accept_blocked":true,"commit_blocked":true,"unchanged":true})
            );
            return Ok(());
        }
        if request["operation"] == "resolve_maker_inventory"
            || request["operation"] == "check_maker_inventory_guards"
        {
            let first_backend = fixture_electrum_backend(&request["first_backend"])?;
            let second_backend = fixture_electrum_backend(&request["second_backend"])?;
            let chain = SettlementChainRisk {
                min_confirmations: request["min_confirmations"]
                    .as_u64()
                    .map(u32::try_from)
                    .transpose()?
                    .unwrap_or(1),
                min_chainwork_delta: request["min_chainwork_delta"].as_u64().unwrap_or(0).into(),
                max_recent_reorg_depth: 0,
                max_age: 30,
            };
            let policy = SettlementPolicy {
                first: chain.clone(),
                second: chain,
                max_clock_uncertainty: 0,
            };
            let settlement = purity_swap_runtime::RegtestMakerSettlementRequest {
                order: &order,
                limits: &market,
                settlement: RegtestSettlementReviewRequest {
                    agreement: &agreement,
                    first_outpoint: OutPoint::from_str(
                        request["first_outpoint"]
                            .as_str()
                            .ok_or("first outpoint required")?,
                    )?,
                    second_outpoint: OutPoint::from_str(
                        request["second_outpoint"]
                            .as_str()
                            .ok_or("second outpoint required")?,
                    )?,
                    first_backend: &first_backend,
                    second_backend: &second_backend,
                    policy: &policy,
                    recent_reorg_depth: [0, 0],
                    clock_uncertainty_seconds: 0,
                },
            };
            if request["operation"] == "check_maker_inventory_guards" {
                let trade = agreement.validated().trade_id();
                let (revision, original) =
                    journal.load(order.id())?.ok_or("maker state missing")?;
                let record = &original["maker_inventory_resolutions"][trade];
                if record["resolution"] == "CancelConfirmed" {
                    assert!(journal.has_unacked_action(order.id(), accept.id())?);
                    assert!(journal
                        .with_pending_action(order.id(), accept.id(), |_| panic!(
                            "cancelled ACCEPT must remain fenced"
                        ))?
                        .is_none());
                    assert!(purity_swap_runtime::accept_order(
                        &mut journal,
                        &order,
                        &take,
                        &accept,
                        &market,
                        verification_time
                    )
                    .is_err());
                }
                let fields = record.as_object().ok_or("resolution missing")?;
                let mut rejected = 0;
                for field in fields.keys() {
                    let mut changed = original.clone();
                    changed["maker_inventory_resolutions"][trade][field] = Value::Null;
                    assert!(journal.commit(order.id(), revision, &changed, &[]).is_err());
                    rejected += 1;
                }
                let mut removed = original.clone();
                removed
                    .as_object_mut()
                    .unwrap()
                    .remove("maker_inventory_resolutions");
                assert!(journal.commit(order.id(), revision, &removed, &[]).is_err());
                rejected += 1;
                let mut appended = original.clone();
                appended["maker_inventory_resolutions"]["99".repeat(32)] = record.clone();
                assert!(journal
                    .commit(order.id(), revision, &appended, &[])
                    .is_err());
                rejected += 1;
                let mut reverted = original.clone();
                reverted["inventory"]["trades"][trade]["resolution"] = Value::Null;
                reverted["inventory"]["reserved"] =
                    reverted["inventory"]["trades"][trade]["amount"].clone();
                assert!(journal
                    .commit(order.id(), revision, &reverted, &[])
                    .is_err());
                rejected += 1;
                assert_eq!(
                    journal.load(order.id())?,
                    Some((revision, original.clone()))
                );
                let order_backup = journal.export_recovery(order.id(), &[5u8; 32])?;
                let trade_backup = journal.export_recovery(trade, &[5u8; 32])?;
                let mut recovery_request = request.clone();
                recovery_request["checkpoint_path"] = request["recovery_checkpoint_path"].clone();
                let mut restored = fixture_journal::open(
                    &recovery_request,
                    Path::new(
                        request["recovery_path"]
                            .as_str()
                            .ok_or("recovery path required")?,
                    ),
                    true,
                )?;
                restored.import_recovery(&order_backup, &[5u8; 32])?;
                restored.import_recovery(&trade_backup, &[5u8; 32])?;
                let (_, restored_order) =
                    restored.load(order.id())?.ok_or("restored maker missing")?;
                assert_eq!(
                    restored_order["maker_inventory_resolutions"],
                    original["maker_inventory_resolutions"]
                );
                assert_eq!(restored_order["inventory"], original["inventory"]);
                assert_eq!(restored_order["recovery_only"], true);
                assert!(restored.pending(order.id())?.is_empty());
                assert!(matches!(
                    purity_swap_runtime::resolve_regtest_maker_inventory(
                        &settlement,
                        &mut restored,
                        |_| panic!("recovery must not reach approval")
                    ),
                    Err(purity_swap_runtime::StageFundingError::State)
                ));
                if record["resolution"] == "CancelConfirmed" {
                    let cancellation_policy = purity_swap::CancellationPolicy {
                        chain: policy.first.clone(),
                        max_clock_uncertainty: 0,
                    };
                    let own_backend = if agreement.validated().terms()["initiator_party"] == "maker"
                    {
                        &first_backend
                    } else {
                        &second_backend
                    };
                    assert!(matches!(
                        purity_swap_runtime::resolve_cancelled_regtest_maker_inventory(
                            &purity_swap_runtime::RegtestMakerCancellationRequest {
                                agreement: &agreement,
                                order: &order,
                                limits: &market,
                                backend: own_backend,
                                policy: &cancellation_policy,
                                recent_reorg_depth: 0,
                                clock_uncertainty_seconds: 0
                            },
                            &mut restored,
                            |_| panic!("cancel recovery must not approve")
                        ),
                        Err(purity_swap_runtime::StageFundingError::State)
                    ));
                }
                println!(
                    "{}",
                    json!({"rejected_mutations":rejected, "unchanged":true,
                    "recovery_only":true, "recovery_release_rejected":true, "outbox_empty":true})
                );
                return Ok(());
            }
            let resolved = purity_swap_runtime::resolve_regtest_maker_inventory(
                &settlement,
                &mut journal,
                |_| {
                    if let Some(marker) = request["approval_marker"].as_str() {
                        fs::write(marker, "approval reached").unwrap();
                        let release = request["approval_release"].as_str().unwrap();
                        let deadline = std::time::Instant::now() + Duration::from_secs(30);
                        while !Path::new(release).exists() {
                            assert!(
                                std::time::Instant::now() < deadline,
                                "approval fixture timeout"
                            );
                            std::thread::sleep(Duration::from_millis(10));
                        }
                    }
                    request["approve"] == true
                },
            );
            match resolved {
                Ok(value) => result = value,
                Err(value) => error = Some(format!("{value:?}")),
            }
        }
        let (revision, state) = journal.load(order.id())?.ok_or("maker order missing")?;
        println!(
            "{}",
            json!({"error":error, "approved":result.is_some(),
            "resolution":result.as_ref().map(|value| value.resolution),
            "already_recorded":result.as_ref().map(|value| value.already_recorded),
            "order_revision":revision, "remaining":state["inventory"]["remaining"],
            "reserved":state["inventory"]["reserved"],
            "closed":state["inventory"]["closed"],
            "decision_hash":state["maker_inventory_resolutions"].get(agreement.validated().trade_id())
                .map(|record| purity_wire::digest("Purity/MakerDecisionFixture/v1", record)).transpose()?,
            "resolution_count":state["maker_inventory_resolutions"].as_object().map_or(0, |values| values.len())})
        );
        return Ok(());
    }
    if request["operation"] == "dispatch_second_redeem_replacement"
        || request["operation"] == "check_second_redeem_replacement_guards"
    {
        let mut journal = fixture_journal::open(
            &request,
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            false,
        )?;
        let trade = agreement.validated().trade_id();
        let first_backend = fixture_electrum_backend(&request["first_backend"])?;
        let second_backend = fixture_electrum_backend(&request["second_backend"])?;
        let policy: Option<LocalRevealDispatchPolicy> = request
            .get("reveal_policy")
            .filter(|value| !value.is_null())
            .map(|value| serde_json::from_value(value.clone()))
            .transpose()?;
        if request["operation"] == "check_second_redeem_replacement_guards" {
            let (revision, original) = journal.load(trade)?.ok_or("state missing")?;
            let replacements = original["second_redeem_replacements"]
                .as_array()
                .ok_or("replacements missing")?;
            let mut rejected = 0;
            for field in [
                "agreement_id",
                "second_outpoint",
                "txid",
                "raw_hex",
                "previous_txid",
            ] {
                let mut changed = original.clone();
                changed["second_redeem_replacements"][0][field] = "99".repeat(32).into();
                assert!(journal.commit(trade, revision, &changed, &[]).is_err());
                rejected += 1;
            }
            let mut removed = original.clone();
            removed
                .as_object_mut()
                .ok_or("invalid state")?
                .remove("second_redeem_replacements");
            assert!(journal.commit(trade, revision, &removed, &[]).is_err());
            let mut appended = original.clone();
            appended["second_redeem_replacements"]
                .as_array_mut()
                .ok_or("invalid array")?
                .push(replacements[0].clone());
            assert!(journal.commit(trade, revision, &appended, &[]).is_err());
            let leg = agreement.validated().second();
            let last = replacements.last().ok_or("last candidate missing")?;
            let mut candidate: bitcoin::Transaction = bitcoin::consensus::deserialize(
                &hex::decode(last["raw_hex"].as_str().ok_or("candidate raw missing")?)?,
            )?;
            candidate.output[0].value = Amount::from_sat(candidate.output[0].value.to_sat() - 100);
            let secp = Secp256k1::new();
            let key = (1..=64u8)
                .find_map(|scalar| {
                    let mut bytes = [0u8; 32];
                    bytes[31] = scalar;
                    let key = SecretKey::from_slice(&bytes).ok()?;
                    (PublicKey::new(key.public_key(&secp)).to_string()
                        == agreement.validated().terms()["second"]["redeem_pubkey"])
                        .then_some(key)
                })
                .ok_or("fixture key missing")?;
            let hash = bitcoin::sighash::SighashCache::new(&candidate).p2wsh_signature_hash(
                0,
                &leg.htlc.script(),
                Amount::from_sat(leg.amount),
                bitcoin::sighash::EcdsaSighashType::All,
            )?;
            let signature = bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
                &bitcoin::secp256k1::Message::from_digest(hash.to_byte_array()),
                &key,
            ));
            let mut witness = candidate.input[0].witness.to_vec();
            witness[0] = signature.to_vec();
            candidate.input[0].witness = Witness::from_slice(&witness);
            leg.htlc.verify_signed_spend(
                &candidate,
                candidate.input[0].previous_output,
                &TxOut {
                    value: Amount::from_sat(leg.amount),
                    script_pubkey: leg.htlc.script_pubkey(),
                },
                false,
            )?;
            let mut without_outbox = original.clone();
            let mut record = last.clone();
            record["previous_txid"] = last["txid"].clone();
            record["txid"] = candidate.compute_txid().to_string().into();
            record["raw_hex"] = hex::encode(serialize(&candidate)).into();
            without_outbox["second_redeem_replacements"]
                .as_array_mut()
                .ok_or("invalid array")?
                .push(record);
            assert!(journal
                .commit(trade, revision, &without_outbox, &[])
                .is_err());
            assert_eq!(
                journal.load(trade)?.ok_or("state missing")?,
                (revision, original.clone())
            );
            let encrypted = journal.export_recovery(trade, &[5u8; 32])?;
            let mut restored = Journal::open(
                Path::new(
                    request["recovery_path"]
                        .as_str()
                        .ok_or("recovery path required")?,
                ),
                &[42u8; 32],
            )?;
            restored.import_recovery(&encrypted, &[5u8; 32])?;
            let (_, state) = restored.load(trade)?.ok_or("recovery state missing")?;
            assert_eq!(
                state["second_redeem_replacements"],
                original["second_redeem_replacements"]
            );
            assert_eq!(
                state["second_redeem_publication"],
                original["second_redeem_publication"]
            );
            assert_eq!(state["exposure_record"], original["exposure_record"]);
            assert_eq!(state["recovery_only"], true);
            assert!(restored.pending(trade)?.is_empty());
            let status =
                reconcile_queued_regtest_second_redeem(&mut restored, &agreement, &second_backend)?;
            let policy = policy.as_ref().ok_or("reveal policy required")?;
            assert!(matches!(
                dispatch_queued_regtest_second_redeem_with_electrum(
                    &mut restored,
                    &agreement,
                    [&first_backend, &second_backend],
                    policy,
                    |_| panic!("recovery-only must not request broadcast approval"),
                ),
                Ok(purity_swap_runtime::RedeemDispatchStatus::NoPending)
                    | Err(StageFundingError::State)
            ));
            assert!(restored.pending(trade)?.is_empty());
            println!(
                "{}",
                json!({"rewrite_probes_rejected":rejected,"deletion_rejected":true,
                "append_rejected":true,"valid_append_without_outbox_rejected":true,
                "recovery_dispatch_rejected":true,"revision_unchanged":true,"recovery_only":true,
                "recovery_pending":0,"recovery_observation":status})
            );
        } else {
            let before_revision = journal.load(trade)?.ok_or("state missing")?.0;
            let outcome = match policy.as_ref() {
                Some(policy) => dispatch_queued_regtest_second_redeem_with_electrum(
                    &mut journal,
                    &agreement,
                    [&first_backend, &second_backend],
                    policy,
                    |review| approve(review.txid, review.wtxid),
                ),
                None => reconcile_queued_regtest_second_redeem(
                    &mut journal,
                    &agreement,
                    &second_backend,
                ),
            };
            let (revision, state) = journal.load(trade)?.ok_or("state missing")?;
            println!(
                "{}",
                json!({"status":outcome.as_ref().ok(),
                "before_revision":before_revision,"journal_revision":revision,
                "error":outcome.as_ref().err().map(|error| format!("{error:?}")),
                "publication":state["second_redeem_publication"],
                "initial_txid":state["queued_second_redeem"]["txid"],
                "confirmed_blocks":state["second_redeem_confirmed_blocks"],
                "reorg_pending":state["watch_reorg_pending"]["second"] == true})
            );
        }
        return Ok(());
    }
    if request["operation"] == "check_second_redeem_publication_guards" {
        let mut journal = fixture_journal::open(
            &request,
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            false,
        )?;
        let trade_id = agreement.validated().trade_id();
        let (revision, original) = journal.load(trade_id)?.ok_or("state missing")?;
        if original.get("second_redeem_publication").is_none() {
            let mut forged = original.clone();
            forged["second_redeem_publication"] = request["candidate_record"].clone();
            if journal.commit(trade_id, revision, &forged, &[]).is_ok() {
                return Err("ordinary commit forged publication".into());
            }
            if journal.load(trade_id)?.ok_or("state missing")? != (revision, original) {
                return Err("creation probe mutated state".into());
            }
            println!(
                "{}",
                json!({"creation_rejected":true,"revision_unchanged":true})
            );
            return Ok(());
        }
        let publication = original
            .get("second_redeem_publication")
            .ok_or("publication missing")?;
        let mut rejected = 0;
        for field in [
            "txid",
            "agreement_id",
            "second_outpoint",
            "chain_profile",
            "tip_hash",
            "tip_height",
            "tip_mtp",
            "tip_chainwork",
            "observed_at_utc",
            "source",
        ] {
            let mut changed = original.clone();
            changed["second_redeem_publication"][field] = match field {
                "tip_height" | "tip_mtp" | "observed_at_utc" => "1".into(),
                "source" => "confirmed".into(),
                "second_outpoint" => format!("{}:0", "99".repeat(32)).into(),
                _ => "99".repeat(32).into(),
            };
            if journal.commit(trade_id, revision, &changed, &[]).is_ok() {
                return Err("ordinary commit rewrote publication".into());
            }
            rejected += 1;
        }
        let mut removed = original.clone();
        removed
            .as_object_mut()
            .ok_or("state invalid")?
            .remove("second_redeem_publication");
        if journal.commit(trade_id, revision, &removed, &[]).is_ok() {
            return Err("ordinary commit erased publication".into());
        }
        if journal.load(trade_id)?.ok_or("state missing")? != (revision, original.clone()) {
            return Err("guard probes mutated state".into());
        }
        let encrypted = journal.export_recovery(trade_id, &[5u8; 32])?;
        let imported_path = Path::new(
            request["recovery_path"]
                .as_str()
                .ok_or("recovery path required")?,
        );
        let mut imported = Journal::open(imported_path, &[42u8; 32])?;
        imported.import_recovery(&encrypted, &[5u8; 32])?;
        let (_, restored) = imported.load(trade_id)?.ok_or("restored state missing")?;
        if restored["second_redeem_publication"] != *publication
            || restored["recovery_only"] != true
        {
            return Err("recovery did not preserve isolated publication".into());
        }
        if !imported.pending(trade_id)?.is_empty() {
            return Err("backup import authorized pending effects".into());
        }
        println!(
            "{}",
            json!({"rewrite_probes_rejected":rejected,"deletion_rejected":true,
            "revision_unchanged":true,"recovery_preserved_publication":true,"recovery_only":true,"recovery_pending":0})
        );
        return Ok(());
    }
    if request["operation"] == "inspect_second_redeem_preparation" {
        let journal = fixture_journal::open(
            &request,
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            false,
        )?;
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("state missing")?;
        let prepared =
            purity_swap_runtime::load_regtest_second_redeem_preparation(&journal, &agreement)?;
        println!(
            "{}",
            json!({
                "second_redeem_preparation":prepared.is_some(),
                "secret_exposure_possible":state["secret_exposure_possible"] == true,
                "queued_second_redeem":state.get("queued_second_redeem").is_some(),
                "template_has_witness":prepared.is_some_and(|prepared|prepared.unsigned_tx.input.iter().any(|input|!input.witness.is_empty())),
            })
        );
        return Ok(());
    }
    if request["operation"] == "advance_refund_with_quote"
        || request["operation"] == "reprice_refund_with_quote"
        || request["operation"] == "advance_first_redeem_with_quote"
        || request["operation"] == "reprice_first_redeem_with_quote"
        || request["operation"] == "advance_second_redeem_with_quote"
        || request["operation"] == "reprice_second_redeem_with_quote"
    {
        let first_redeem = request["operation"] == "advance_first_redeem_with_quote"
            || request["operation"] == "reprice_first_redeem_with_quote";
        let second_redeem = request["operation"] == "advance_second_redeem_with_quote"
            || request["operation"] == "reprice_second_redeem_with_quote";
        let mut journal = fixture_journal::open(
            &request,
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            false,
        )?;
        let leg_name = request["leg"].as_str().ok_or("leg required")?;
        if first_redeem && (leg_name != "first" || refund) {
            return Err("first redeem fixture requires first redeem intent".into());
        }
        if second_redeem && (leg_name != "second" || refund) {
            return Err("second redeem fixture requires second redeem intent".into());
        }
        let key_field = if first_redeem || second_redeem {
            "redeem_pubkey"
        } else {
            "refund_pubkey"
        };
        let expected_key = agreement.validated().terms()[leg_name][key_field]
            .as_str()
            .ok_or("refund key missing")?;
        let secp = Secp256k1::new();
        let key = (1..=64u8)
            .find_map(|last| {
                let mut bytes = [0u8; 32];
                bytes[31] = last;
                let key = SecretKey::from_slice(&bytes).ok()?;
                (PublicKey::new(key.public_key(&secp)).to_string() == expected_key).then_some(bytes)
            })
            .ok_or("fixture refund key missing")?;
        let mut signer_calls = 0;
        let mut signer_wait_released = false;
        let signer = |intent: &purity_swap::SpendIntent<'_>,
                      signing: &purity_swap::SignRequest,
                      context: ObservedSpendRequest<'_>| {
            if request["panic_on_signer"] == true {
                panic!("refund signer must not be called");
            }
            signer_calls += 1;
            if request["reject_on_signer"] == true {
                return Err(purity_swap::Error::Contract);
            }
            assert!(
                intent.refund != (first_redeem || second_redeem)
                    && context.first_leg == (leg_name == "first")
                    && signing
                        .unsigned_tx
                        .input
                        .iter()
                        .all(|input| input.witness.is_empty())
            );
            let mut signing_key = key;
            if request["wrong_key"] == true {
                signing_key[31] += 1;
            }
            let mut signature = purity_swap::sign_htlc_spend(intent, signing, &signing_key)?;
            if request["wrong_signature"] == true {
                signature = bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
                    &bitcoin::secp256k1::Message::from_digest([1; 32]),
                    &SecretKey::from_slice(&key).expect("public HTLC fixture key"),
                ));
            }
            if request["reorg_on_sign"] == true {
                let marker = request["signer_reorg_marker"]
                    .as_str()
                    .ok_or(purity_swap::Error::Risk)?;
                let release = request["signer_reorg_release"]
                    .as_str()
                    .ok_or(purity_swap::Error::Risk)?;
                std::fs::write(marker, context.output.inclusion().block_hash.to_string())
                    .map_err(|_| purity_swap::Error::Risk)?;
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
                while !Path::new(release).exists() {
                    if std::time::Instant::now() >= deadline {
                        return Err(purity_swap::Error::Risk);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                signer_wait_released = true;
            }
            Ok(signature)
        };
        let outcome = if request["operation"] == "advance_second_redeem_with_quote" {
            let first_backend = fixture_electrum_backend(&request["first_backend"])?;
            let backend = fixture_electrum_backend(&request["backend"])?;
            purity_swap_runtime::advance_recovered_regtest_second_redeem_with_quote(
                &mut journal,
                &agreement,
                [&first_backend, &backend],
                &serde_json::from_value(request["preparation_policy"].clone())?,
                &[7u8; 32],
                signer,
            )
            .map(|status| json!(status))
        } else {
            let backend = fixture_electrum_backend(&request["backend"])?;
            if request["operation"] == "reprice_second_redeem_with_quote" {
                purity_swap_runtime::reprice_recovered_regtest_second_redeem_with_quote(
                    &mut journal,
                    &agreement,
                    &backend,
                    serde_json::from_value(request["replacement_quote_policy"].clone())?,
                    signer,
                )
                .map(|status| json!(status))
            } else if request["operation"] == "reprice_first_redeem_with_quote" {
                purity_swap_runtime::reprice_recovered_regtest_first_redeem_with_quote(
                    &mut journal,
                    &agreement,
                    &backend,
                    serde_json::from_value(request["replacement_quote_policy"].clone())?,
                    signer,
                )
                .map(|status| json!(status))
            } else if first_redeem {
                purity_swap_runtime::advance_recovered_regtest_first_redeem_with_quote(
                    &mut journal,
                    &agreement,
                    &backend,
                    serde_json::from_value(request["quote_policy"].clone())?,
                    signer,
                )
                .map(|status| json!(status))
            } else if request["operation"] == "reprice_refund_with_quote" {
                purity_swap_runtime::reprice_recovered_regtest_refund_with_quote(
                    &mut journal,
                    &agreement,
                    &backend,
                    serde_json::from_value(request["quote_policy"].clone())?,
                    signer,
                )
                .map(|status| json!(status))
            } else {
                advance_recovered_regtest_refund_with_quote(
                    &mut journal,
                    &agreement,
                    &backend,
                    serde_json::from_value(request["quote_policy"].clone())?,
                    signer,
                )
                .map(|status| json!(status))
            }
        };
        if request["crash_after_queue"] == true
            && outcome
                .as_ref()
                .is_ok_and(|status| status.get("queued").is_some())
        {
            std::process::exit(89);
        }
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("state missing")?;
        let attempts = state["refund_attempts"].as_array();
        let last = attempts.and_then(|items| items.last());
        let first_candidate = state["first_redeem_replacements"]
            .as_array()
            .and_then(|items| items.last())
            .or_else(|| state.get("queued_first_redeem"));
        let first_fee = first_candidate
            .map(|record| -> Result<u64, Box<dyn std::error::Error>> {
                let transaction: bitcoin::Transaction = bitcoin::consensus::deserialize(
                    &hex::decode(record["raw_hex"].as_str().ok_or("first raw missing")?)?,
                )?;
                Ok(agreement.validated().first().amount - transaction.output[0].value.to_sat())
            })
            .transpose()?;
        let second_candidate = state["second_redeem_replacements"]
            .as_array()
            .and_then(|items| items.last())
            .or_else(|| state.get("queued_second_redeem"));
        let second_fee = second_candidate
            .map(|record| -> Result<u64, Box<dyn std::error::Error>> {
                let tx: bitcoin::Transaction = bitcoin::consensus::deserialize(&hex::decode(
                    record["raw_hex"].as_str().ok_or("second raw missing")?,
                )?)?;
                Ok(agreement.validated().second().amount - tx.output[0].value.to_sat())
            })
            .transpose()?;
        println!(
            "{}",
            json!({"status":outcome.as_ref().ok(),
                "error":outcome.as_ref().err().map(|error|format!("{error:?}")),
                "signer_calls":signer_calls, "signer_wait_released":signer_wait_released,
                "refund_attempts":attempts.map_or(0,Vec::len),
                "first_redeem_candidates":usize::from(state.get("queued_first_redeem").is_some()) + state["first_redeem_replacements"].as_array().map_or(0,Vec::len),
                "first_redeem_fee_sat":first_fee,
                "second_redeem_candidates":usize::from(state.get("queued_second_redeem").is_some()) + state["second_redeem_replacements"].as_array().map_or(0,Vec::len),
                "second_redeem_fee_sat":second_fee,
                "second_redeem_preparation":state.get("second_redeem_preparation").is_some(),
                "secret_exposure_possible":state["secret_exposure_possible"] == true,
                "queued_second_redeem":state.get("queued_second_redeem").is_some(),
                "fee_sat":last.map(|last|&last["fee_sat"]),
                "txid":if first_redeem { first_candidate.map(|candidate|&candidate["txid"]) } else if second_redeem {second_candidate.map(|candidate|&candidate["txid"])} else {last.map(|last|&last["txid"])},
                "own_risk_paused":state["watch_reorg_pending"][leg_name] == true,
            })
        );
        return Ok(());
    }
    if request["operation"] == "poll_durable_resolutions" {
        let base = fixture_electrum_backend(&request["base_backend"])?;
        let quote = fixture_electrum_backend(&request["quote_backend"])?;
        let mut journal = Journal::open(
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            &[42u8; 32],
        )?;
        let outcomes = poll_durable_regtest_resolutions(&mut journal, &limits, [&base, &quote])?;
        let outcome = outcomes
            .iter()
            .find(|item| item.trade_id == agreement.validated().trade_id())
            .ok_or("durable trade missing")?;
        let (revision, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("durable state missing")?;
        let value = match &outcome.status {
            RecoveryResolutionStatus::ObservedFirst(observed) => json!({
                "status":"observed_first",
                "journal_revision":revision,
                "first_status":observed.as_ref().as_ref().ok().map(|value| &value.status),
                "first_error":observed.as_ref().as_ref().err().map(|error| format!("{error:?}")),
                "first_risk_paused":state["watch_reorg_pending"]["first"] == true,
                "first_history_count":state["htlc_spend_history"]["first"].as_array().map_or(0,Vec::len),
            }),
            RecoveryResolutionStatus::Observed(cycle) => json!({
                "status":"observed",
                "journal_revision":revision,
                "first_status":cycle.first.as_ref().ok().map(|value| &value.status),
                "second_status":cycle.second.as_ref().ok().map(|value| &value.status),
                "first_error":cycle.first.as_ref().err().map(|error| format!("{error:?}")),
                "second_error":cycle.second.as_ref().err().map(|error| format!("{error:?}")),
                "view":cycle.view.as_ref().ok(),
                "first_risk_paused":state["watch_reorg_pending"]["first"] == true,
                "second_risk_paused":state["watch_reorg_pending"]["second"] == true,
                "first_history_count":state["htlc_spend_history"]["first"].as_array().map_or(0,Vec::len),
                "second_history_count":state["htlc_spend_history"]["second"].as_array().map_or(0,Vec::len),
            }),
            RecoveryResolutionStatus::NotReady => json!({"status":"not_ready"}),
            RecoveryResolutionStatus::AwaitingFunding => json!({"status":"awaiting_funding"}),
            RecoveryResolutionStatus::NeedsAgreement => json!({"status":"needs_agreement"}),
            RecoveryResolutionStatus::NeedsFundingReview => {
                json!({"status":"needs_funding_review"})
            }
        };
        println!("{value}");
        return Ok(());
    }
    if request["operation"] == "poll_durable_observations" {
        let base = fixture_electrum_backend(&request["base_backend"])?;
        let quote = fixture_electrum_backend(&request["quote_backend"])?;
        let mut journal = Journal::open(
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            &[42u8; 32],
        )?;
        let cycle = poll_durable_regtest_observations(&mut journal, &limits, [&base, &quote], 128)?;
        let trade = agreement.validated().trade_id();
        let watch = cycle
            .watches
            .iter()
            .find(|item| item.trade_id == trade)
            .ok_or("watch outcome missing")?;
        let funding = cycle
            .fundings
            .iter()
            .find(|item| item.trade_id == trade)
            .ok_or("funding outcome missing")?;
        let secret = cycle
            .secrets
            .iter()
            .find(|item| item.trade_id == trade)
            .ok_or("secret outcome missing")?;
        let resolution = cycle
            .resolutions
            .iter()
            .find(|item| item.trade_id == trade)
            .ok_or("resolution outcome missing")?;
        let (_, state) = journal.load(trade)?.ok_or("durable state missing")?;
        let watch_status = match &watch.status {
            RecoveryWatchStatus::NotReady => "not_ready",
            RecoveryWatchStatus::NeedsAgreement => "needs_agreement",
            RecoveryWatchStatus::Watch(Ok(_)) => "scanned",
            RecoveryWatchStatus::Watch(Err(_)) => "fault",
        };
        let funding_status = match &funding.status {
            RecoveryFundingStatus::NotReady => json!("not_ready"),
            RecoveryFundingStatus::AwaitingFunding => json!("awaiting_funding"),
            RecoveryFundingStatus::NeedsAgreement => json!("needs_agreement"),
            RecoveryFundingStatus::NeedsFundingReview => json!("needs_funding_review"),
            RecoveryFundingStatus::Observed(Ok(status)) => json!(status),
            RecoveryFundingStatus::Observed(Err(_)) => json!("backend_unavailable"),
        };
        let (secret_status, secret_recorded) = match &secret.status {
            RecoverySecretStatus::NotReady => ("not_ready", false),
            RecoverySecretStatus::NotParticipant => ("not_participant", false),
            RecoverySecretStatus::AwaitingFunding => ("awaiting_funding", false),
            RecoverySecretStatus::AwaitingConfirmation => ("awaiting_confirmation", false),
            RecoverySecretStatus::NeedsAgreement => ("needs_agreement", false),
            RecoverySecretStatus::NeedsFundingReview => ("needs_funding_review", false),
            RecoverySecretStatus::BackendUnavailable => ("backend_unavailable", false),
            RecoverySecretStatus::Scanning(progress) => ("scanning", progress.secret_recorded),
            RecoverySecretStatus::Source(_) => ("source", true),
            RecoverySecretStatus::RefundObserved(_) => ("refund_observed", false),
        };
        let (resolution_status, settlement_view) = match &resolution.status {
            RecoveryResolutionStatus::NotReady => ("not_ready", None),
            RecoveryResolutionStatus::AwaitingFunding => ("awaiting_funding", None),
            RecoveryResolutionStatus::NeedsAgreement => ("needs_agreement", None),
            RecoveryResolutionStatus::NeedsFundingReview => ("needs_funding_review", None),
            RecoveryResolutionStatus::ObservedFirst(_) => ("observed_first", None),
            RecoveryResolutionStatus::Observed(observed) => {
                ("observed", observed.view.as_ref().ok())
            }
        };
        println!(
            "{}",
            json!({
                "watch_status":watch_status,
                "funding_status":funding_status,
                "funding_confirmation_recorded":state["funding_confirmation"].is_object(),
                "secret_status":secret_status,
                "secret_recorded":secret_recorded,
                "resolution_status":resolution_status,
                "settlement_view":settlement_view,
                "first_risk_paused":state["watch_reorg_pending"]["first"] == true,
                "second_risk_paused":state["watch_reorg_pending"]["second"] == true,
                "first_history_count":state["htlc_spend_history"]["first"].as_array().map_or(0, Vec::len),
                "second_history_count":state["htlc_spend_history"]["second"].as_array().map_or(0, Vec::len),
            })
        );
        return Ok(());
    }
    if matches!(
        request["operation"].as_str(),
        Some("seed_conflicting_resolution_history" | "inspect_resolution_history")
    ) {
        let leg = request["leg"].as_str().ok_or("leg required")?;
        if !matches!(leg, "first" | "second") {
            return Err("invalid leg".into());
        }
        let mut journal = Journal::open(
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            &[42u8; 32],
        )?;
        let trade_id = agreement.validated().trade_id();
        let (revision, mut state) = journal.load(trade_id)?.ok_or("state missing")?;
        if state["ready_event"]["payload"]["agreement_id"] != agreement.validated().agreement_id() {
            return Err("wrong journal agreement".into());
        }
        if request["operation"] == "seed_conflicting_resolution_history" {
            if !state["htlc_spend_history"][leg].is_null() {
                return Err("spend history already present".into());
            }
            let outpoint =
                OutPoint::from_str(request["outpoint"].as_str().ok_or("outpoint required")?)?;
            let txid = Txid::from_str(request["txid"].as_str().ok_or("txid required")?)?;
            let block = BlockHash::from_str(
                request["block_hash"]
                    .as_str()
                    .ok_or("block hash required")?,
            )?;
            if !state["htlc_spend_history"].is_object() {
                state["htlc_spend_history"] = json!({});
            }
            state["htlc_spend_history"][leg] = json!([{
                "outpoint":outpoint.to_string(),
                "txid":txid.to_string(),
                "block_hash":block.to_string(),
                "refund":false,
            }]);
            journal.commit(trade_id, revision, &state, &[])?;
        }
        let (_, state) = journal.load(trade_id)?.ok_or("state missing")?;
        println!(
            "{}",
            json!({"history":state["htlc_spend_history"][leg],
                   "risk_paused":state["watch_reorg_pending"][leg] == true,
                   "settlement_fault":state["settlement_observation_fault"][leg] == true})
        );
        return Ok(());
    }
    if matches!(
        request["operation"].as_str(),
        Some(
            "poll_both_resolution"
                | "run_resolution_loop"
                | "review_settlement"
                | "review_paused_settlement"
        )
    ) {
        let first_backend = fixture_electrum_backend(&request["first_backend"])?;
        let second_backend = fixture_electrum_backend(&request["second_backend"])?;
        let first_outpoint = OutPoint::from_str(
            request["first_outpoint"]
                .as_str()
                .ok_or("first outpoint required")?,
        )?;
        let second_outpoint = OutPoint::from_str(
            request["second_outpoint"]
                .as_str()
                .ok_or("second outpoint required")?,
        )?;
        let mut journal = fixture_journal::open(
            &request,
            Path::new(
                request["journal_path"]
                    .as_str()
                    .ok_or("journal path required")?,
            ),
            false,
        )?;
        if matches!(
            request["operation"].as_str(),
            Some("review_settlement" | "review_paused_settlement")
        ) {
            let paused_review = request["operation"] == "review_paused_settlement";
            let maximum_reorg_depth = request["max_recent_reorg_depth"]
                .as_u64()
                .map(u32::try_from)
                .transpose()?
                .unwrap_or(if paused_review { 1 } else { 0 });
            let chain = SettlementChainRisk {
                min_confirmations: 1,
                min_chainwork_delta: 0,
                max_recent_reorg_depth: maximum_reorg_depth,
                max_age: 30,
            };
            let policy = SettlementPolicy {
                first: chain.clone(),
                second: chain,
                max_clock_uncertainty: 0,
            };
            let recent_reorg_depth = if let Some(depths) = request["recent_reorg_depth"].as_array()
            {
                if depths.len() != 2 {
                    return Err("two reorg depths required".into());
                }
                [
                    u32::try_from(depths[0].as_u64().ok_or("invalid first reorg depth")?)?,
                    u32::try_from(depths[1].as_u64().ok_or("invalid second reorg depth")?)?,
                ]
            } else {
                [if paused_review { 1 } else { 0 }, 0]
            };
            let approved = request["approve"].as_bool().ok_or("approval required")?;
            let review_request = RegtestSettlementReviewRequest {
                agreement: &agreement,
                first_outpoint,
                second_outpoint,
                first_backend: &first_backend,
                second_backend: &second_backend,
                policy: &policy,
                recent_reorg_depth,
                clock_uncertainty_seconds: 0,
            };
            let review = if paused_review {
                review_paused_regtest_settlement(&review_request, &mut journal, |_| approved)?
            } else {
                review_regtest_settlement(&review_request, &mut journal, |_| approved)?
            };
            let (_, state) = journal
                .load(agreement.validated().trade_id())?
                .ok_or("state missing")?;
            println!(
                "{}",
                json!({
                    "approved":review.is_some(),
                    "outcome":review.as_ref().map(|review| review.outcome),
                    "review_count":state["settlement_risk_reviews"].as_array().map_or(0, Vec::len),
                    "first_risk_paused":state["watch_reorg_pending"]["first"] == true,
                    "second_risk_paused":state["watch_reorg_pending"]["second"] == true,
                    "first_settlement_fault":state["settlement_observation_fault"]["first"] == true,
                    "second_settlement_fault":state["settlement_observation_fault"]["second"] == true,
                })
            );
            return Ok(());
        }
        let cycle_value = |cycle: &purity_swap_runtime::RegtestResolutionCycle| {
            json!({
                "first_error":cycle.first.as_ref().err().map(|error| format!("{error:?}")),
                "second_error":cycle.second.as_ref().err().map(|error| format!("{error:?}")),
                "first_status":cycle.first.as_ref().ok().map(|value| &value.status),
                "second_status":cycle.second.as_ref().ok().map(|value| &value.status),
                "view":cycle.view.as_ref().ok(),
                "view_error":cycle.view.as_ref().err().map(|error| format!("{error:?}")),
            })
        };
        let mut result = if request["operation"] == "run_resolution_loop" {
            let max_cycles = request["max_cycles"]
                .as_u64()
                .ok_or("max cycles required")?;
            if max_cycles == 0 || max_cycles > 100 {
                return Err("invalid max cycles".into());
            }
            let interval_ms = request["interval_ms"].as_u64().ok_or("interval required")?;
            let mut cycles = Vec::new();
            run_regtest_htlc_resolution_loop(
                &agreement,
                first_outpoint,
                second_outpoint,
                [&first_backend, &second_backend],
                &mut journal,
                Duration::from_millis(interval_ms),
                |cycle| {
                    cycles.push(cycle_value(cycle));
                    cycles.len() >= max_cycles as usize
                },
            )?;
            json!({"cycles":cycles})
        } else {
            let cycle = poll_both_regtest_htlc_resolutions(
                &agreement,
                first_outpoint,
                second_outpoint,
                &first_backend,
                &second_backend,
                &mut journal,
            );
            cycle_value(&cycle)
        };
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("state missing")?;
        result["first_risk_paused"] = json!(state["watch_reorg_pending"]["first"] == true);
        result["second_risk_paused"] = json!(state["watch_reorg_pending"]["second"] == true);
        result["first_settlement_fault"] =
            json!(state["settlement_observation_fault"]["first"] == true);
        result["second_settlement_fault"] =
            json!(state["settlement_observation_fault"]["second"] == true);
        result["first_history_count"] = json!(state["htlc_spend_history"]["first"]
            .as_array()
            .map_or(0, Vec::len));
        result["second_history_count"] = json!(state["htlc_spend_history"]["second"]
            .as_array()
            .map_or(0, Vec::len));
        result["settlement_review_count"] = json!(state["settlement_risk_reviews"]
            .as_array()
            .map_or(0, Vec::len));
        println!("{result}");
        return Ok(());
    }
    if matches!(
        request["operation"].as_str(),
        Some("observe_resolution" | "record_resolution")
    ) {
        let backend = fixture_electrum_backend(&request["backend"])?;
        let first_leg = match request["leg"].as_str() {
            Some("first") => true,
            Some("second") => false,
            _ => return Err("leg required".into()),
        };
        let outpoint = OutPoint::new(
            Txid::from_str(
                request["funding_txid"]
                    .as_str()
                    .ok_or("funding txid required")?,
            )?,
            u32::try_from(request["vout"].as_u64().ok_or("vout required")?)?,
        );
        let recorded = request["operation"] == "record_resolution";
        let (observed, history_count, funding_history_count, risk_paused, settlement_fault) =
            if recorded {
                let mut journal = Journal::open(
                    Path::new(
                        request["journal_path"]
                            .as_str()
                            .ok_or("journal path required")?,
                    ),
                    &[42u8; 32],
                )?;
                let observed = observe_and_record_regtest_htlc_resolution(
                    &agreement,
                    first_leg,
                    outpoint,
                    &backend,
                    &mut journal,
                )?;
                let (_, state) = journal
                    .load(agreement.validated().trade_id())?
                    .ok_or("state missing")?;
                let leg = if first_leg { "first" } else { "second" };
                let count = state["htlc_spend_history"][leg]
                    .as_array()
                    .map_or(0, Vec::len);
                let funding_count = state["htlc_funding_history"][leg]
                    .as_array()
                    .map_or(0, Vec::len);
                let paused = state["watch_reorg_pending"][leg] == true;
                let fault = state["settlement_observation_fault"][leg] == true;
                (
                    observed,
                    Some(count),
                    Some(funding_count),
                    Some(paused),
                    Some(fault),
                )
            } else {
                (
                    observe_regtest_htlc_resolution(&agreement, first_leg, outpoint, &backend)?,
                    None,
                    None,
                    None,
                    None,
                )
            };
        println!(
            "{}",
            json!({"tip_hash":observed.tip.tip_hash,"funding_block":observed.funding_block,
                   "funding_confirmations":observed.funding_confirmations,"status":observed.status,
                   "history_count":history_count,"funding_history_count":funding_history_count,
                   "risk_paused":risk_paused,"settlement_fault":settlement_fault})
        );
        return Ok(());
    }
    if request["operation"] == "queue_first_redeem_replacement" {
        let backend = fixture_electrum_backend(&request["first_backend"])?;
        let first_outpoint = OutPoint::new(
            Txid::from_str(request["first_txid"].as_str().ok_or("first txid")?)?,
            u32::try_from(request["first_vout"].as_u64().ok_or("first vout")?)?,
        );
        let second_outpoint = OutPoint::new(
            Txid::from_str(request["second_txid"].as_str().ok_or("second txid")?)?,
            u32::try_from(request["second_vout"].as_u64().ok_or("second vout")?)?,
        );
        let fee = request["replacement_fee_sat"]
            .as_u64()
            .ok_or("replacement fee required")?;
        let expected_key = agreement.validated().terms()["first"]["redeem_pubkey"]
            .as_str()
            .ok_or("first redeem pubkey")?;
        let secp = Secp256k1::new();
        let key = (1..=32u8)
            .find_map(|last| {
                let mut bytes = [0u8; 32];
                bytes[31] = last;
                let secret = SecretKey::from_slice(&bytes).ok()?;
                (PublicKey::new(secret.public_key(&secp)).to_string() == expected_key)
                    .then_some(bytes)
            })
            .ok_or("fixture first redeem key missing")?;
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            false,
        )?;
        let (_, before) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("participant state missing")?;
        if load_peer_first_funding_outpoint(&journal, &agreement)? != first_outpoint
            || owned_frozen_regtest_htlc_outpoint(&journal, &agreement)? != second_outpoint
        {
            return Err("funding outpoints disagree with the journal".into());
        }
        let policy = LocalRedeemReplacementPolicy {
            max_fee_sat: request["max_fee_sat"].as_u64().ok_or("fee cap required")?,
            min_fee_increment_sat: request["min_fee_increment_sat"]
                .as_u64()
                .ok_or("fee increment required")?,
        };
        let prepared = prepare_regtest_first_redeem_replacement_with_fee(
            &mut journal,
            &agreement,
            &backend,
            fee,
            policy,
            |intent, unsigned, _| purity_swap::sign_htlc_spend(intent, unsigned, &key),
        )?;
        let FirstRedeemReplacementPreparationStatus::Queued(txid) = prepared else {
            println!("{}", json!({"status":prepared}));
            return Ok(());
        };
        let (_, after) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("replacement missing")?;
        let replacement = after["first_redeem_replacements"]
            .as_array()
            .and_then(|items| items.last())
            .ok_or("replacement missing")?;
        let signed: Transaction = deserialize(&hex::decode(
            replacement["raw_hex"].as_str().ok_or("replacement bytes")?,
        )?)?;
        println!(
            "{}",
            json!({
                "txid":txid.to_string(),
                "wtxid":signed.compute_wtxid(),
                "fee_sat":fee,
                "original_txid":before["queued_first_redeem"]["txid"],
                "previous_txid":replacement["previous_txid"],
                "original_retained":after["queued_first_redeem"] == before["queued_first_redeem"],
                "outbox_retained":journal.pending(agreement.validated().trade_id())?.iter().any(|action| action.id == format!("redeem:{txid}")),
            })
        );
        return Ok(());
    }
    if request["operation"] == "dispatch_first_redeem_replacement" {
        let backend = fixture_electrum_backend(&request["first_backend"])?;
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            false,
        )?;
        let max_fee = request["max_fee_sat"].as_u64().ok_or("fee cap required")?;
        let (_, before) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("participant state missing")?;
        if before["first_redeem_replacements"]
            .as_array()
            .is_none_or(Vec::is_empty)
        {
            return Err("replacement missing".into());
        }
        let status = dispatch_queued_regtest_first_redeem_with_electrum(
            &mut journal,
            &agreement,
            &backend,
            max_fee,
            |review| approve(review.txid, review.wtxid),
        )?;
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("participant state missing")?;
        println!(
            "{}",
            json!({
                "status":status,
                "txid":state["first_redeem_replacements"].as_array().and_then(|items| items.last()).ok_or("replacement missing")?["txid"],
                "reorg_pending":state["watch_reorg_pending"]["first"] == true,
                "confirmed_blocks":state["first_redeem_confirmed_blocks"],
            })
        );
        return Ok(());
    }
    if request["operation"] == "reconcile_observed_secret_source" {
        let second_backend = fixture_electrum_backend(&request["second_backend"])?;
        let second_outpoint = OutPoint::new(
            Txid::from_str(request["second_txid"].as_str().ok_or("second txid")?)?,
            u32::try_from(request["second_vout"].as_u64().ok_or("second vout")?)?,
        );
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            false,
        )?;
        let status = reconcile_regtest_observed_secret_source(
            &mut journal,
            &agreement,
            second_outpoint,
            &second_backend,
        )?;
        let recovered = load_regtest_observed_secret(&journal, &agreement, second_outpoint)?;
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("participant state missing")?;
        println!(
            "{}",
            json!({
                "status":status,
                "second_risk_paused":state["watch_reorg_pending"]["second"] == true,
                "secret_retained":recovered.source_txid.to_string() == state["observed_secret"]["spending_txid"],
                "source_confirmation":state["observed_secret_source_confirmation"],
            })
        );
        return Ok(());
    }
    if request["operation"] == "run_observed_secret_source_loop" {
        let second_backend = fixture_electrum_backend(&request["second_backend"])?;
        let second_outpoint = OutPoint::new(
            Txid::from_str(request["second_txid"].as_str().ok_or("second txid")?)?,
            u32::try_from(request["second_vout"].as_u64().ok_or("second vout")?)?,
        );
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            false,
        )?;
        let interval_ms = request["interval_ms"].as_u64().ok_or("interval")?;
        let max_cycles = request["max_cycles"].as_u64().ok_or("max cycles")?;
        if !(1..=100).contains(&max_cycles) {
            return Err("invalid max cycles".into());
        }
        let stop_path = request["stop_path"].as_str().ok_or("stop path")?;
        let mut cycles = 0;
        let status = run_regtest_observed_secret_source_loop(
            &mut journal,
            &agreement,
            second_outpoint,
            &second_backend,
            Duration::from_millis(interval_ms),
            |result| {
                cycles += 1;
                println!(
                    "{}",
                    json!({
                        "cycle":cycles,
                        "status":result.as_ref().ok(),
                        "error":result.as_ref().err().map(ToString::to_string),
                    })
                );
                io::stdout().flush().unwrap();
                cycles >= max_cycles
                    || (Path::new(stop_path).exists()
                        && matches!(
                            result,
                            Ok(purity_swap_runtime::SecretSourceStatus::Confirmed)
                        ))
            },
        )?;
        println!("{}", json!({"final_status":status,"cycles":cycles}));
        return Ok(());
    }
    if request["operation"] == "inspect_participant_agent" {
        let journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            false,
        )?;
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("participant state missing")?;
        let queued_txid = state["queued_first_redeem"]["txid"]
            .as_str()
            .ok_or("queued redeem missing")?;
        let outbox_retained = journal
            .pending(agreement.validated().trade_id())?
            .iter()
            .any(|action| {
                action.id == format!("redeem:{queued_txid}")
                    && action.payload["type"] == "BROADCAST_REDEEM"
                    && action.payload["txid"] == queued_txid
                    && action.payload["raw_hex"] == state["queued_first_redeem"]["raw_hex"]
            });
        println!(
            "{}",
            json!({
                "first_risk_paused":state["watch_reorg_pending"]["first"] == true,
                "queued_redeem_txid":queued_txid,
                "outbox_retained":outbox_retained,
            })
        );
        return Ok(());
    }
    if request["operation"] == "run_participant_agent" {
        let first_backend = fixture_electrum_backend(&request["first_backend"])?;
        let second_backend = fixture_electrum_backend(&request["second_backend"])?;
        let first_outpoint = OutPoint::new(
            Txid::from_str(request["first_txid"].as_str().ok_or("first txid")?)?,
            u32::try_from(request["first_vout"].as_u64().ok_or("first vout")?)?,
        );
        let second_outpoint = OutPoint::new(
            Txid::from_str(request["second_txid"].as_str().ok_or("second txid")?)?,
            u32::try_from(request["second_vout"].as_u64().ok_or("second vout")?)?,
        );
        let expected_key = agreement.validated().terms()["first"]["redeem_pubkey"]
            .as_str()
            .ok_or("first redeem pubkey")?;
        let secp = Secp256k1::new();
        let key = (1..=32u8)
            .find_map(|last| {
                let mut bytes = [0u8; 32];
                bytes[31] = last;
                let secret = SecretKey::from_slice(&bytes).ok()?;
                (PublicKey::new(secret.public_key(&secp)).to_string() == expected_key)
                    .then_some(bytes)
            })
            .ok_or("fixture first redeem key missing")?;
        let interval_ms = request["interval_ms"].as_u64().ok_or("interval")?;
        let max_cycles = request["max_cycles"].as_u64().ok_or("max cycles")?;
        if !(1..=20).contains(&max_cycles) {
            return Err("invalid max cycles".into());
        }
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            false,
        )?;
        if load_peer_first_funding_outpoint(&journal, &agreement)? != first_outpoint
            || owned_frozen_regtest_htlc_outpoint(&journal, &agreement)? != second_outpoint
        {
            return Err("funding outpoints disagree with the journal".into());
        }
        let mut cycles = 0;
        let status = run_regtest_participant_recovery_loop(
            &mut journal,
            ParticipantRecoveryContext {
                agreement: &agreement,
                second_outpoint,
                second_backend: Some(&second_backend),
                first_backend: &first_backend,
                max_blocks: 128,
                interval: Duration::from_millis(interval_ms),
            },
            |journal, _| match prepare_regtest_first_redeem_with_fee(
                journal,
                &agreement,
                &first_backend,
                500,
                700,
                |intent, unsigned, _| purity_swap::sign_htlc_spend(intent, unsigned, &key),
            )? {
                ParticipantRecoveryStatus::Queued(txid) => Ok(txid),
                _ => Err(StageFundingError::State),
            },
            |result| {
                cycles += 1;
                let (label, txid) = match result {
                    Ok(ParticipantRecoveryStatus::Watching) => ("watching", None),
                    Ok(ParticipantRecoveryStatus::SecretRecorded) => ("secret_recorded", None),
                    Ok(ParticipantRecoveryStatus::Queued(txid)) => ("queued", Some(*txid)),
                    Ok(ParticipantRecoveryStatus::Redeem(
                        RedeemDispatchStatus::BroadcastAccepted,
                    )) => ("broadcast_accepted", None),
                    Ok(ParticipantRecoveryStatus::Redeem(RedeemDispatchStatus::InMempool)) => {
                        ("in_mempool", None)
                    }
                    Ok(ParticipantRecoveryStatus::Redeem(_)) => ("redeem_other", None),
                    Err(_) => ("failed", None),
                };
                println!("{}", json!({"cycle":cycles,"status":label,"txid":txid}));
                io::stdout().flush().unwrap();
                if label == "secret_recorded" && request["crash_after_secret"] == true {
                    std::process::exit(87);
                }
                if label == "secret_recorded" {
                    if let Some(marker) = request["resume_after_secret_path"].as_str() {
                        let deadline = Instant::now() + Duration::from_secs(10);
                        while !Path::new(marker).exists() {
                            if Instant::now() >= deadline {
                                std::process::exit(89);
                            }
                            std::thread::sleep(Duration::from_millis(10));
                        }
                    }
                }
                if label == "queued" && request["crash_after_queue"] == true {
                    std::process::exit(88);
                }
                if label == "queued" {
                    if let Some(marker) = request["resume_after_queue_path"].as_str() {
                        let deadline = Instant::now() + Duration::from_secs(10);
                        while !Path::new(marker).exists() {
                            if Instant::now() >= deadline {
                                std::process::exit(89);
                            }
                            std::thread::sleep(Duration::from_millis(10));
                        }
                    }
                }
                let retry_backend = matches!(result, Err(StageFundingError::Backend))
                    && request["retry_backend_errors"] == true;
                matches!(
                    result,
                    Ok(ParticipantRecoveryStatus::Queued(_) | ParticipantRecoveryStatus::Redeem(_))
                ) || label == "failed" && !retry_backend
                    || cycles >= max_cycles
            },
        )?;
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("participant journal missing")?;
        let original = state.get("queued_first_redeem");
        let queued = state["first_redeem_replacements"]
            .as_array()
            .and_then(|rows| rows.last())
            .or(original);
        let candidate = queued
            .map(
                |record| -> Result<Transaction, Box<dyn std::error::Error>> {
                    Ok(deserialize(&hex::decode(
                        record["raw_hex"].as_str().ok_or("redeem bytes")?,
                    )?)?)
                },
            )
            .transpose()?;
        println!(
            "{}",
            json!({
                "status":status,
                "txid":candidate.as_ref().map(Transaction::compute_txid),
                "wtxid":candidate.as_ref().map(Transaction::compute_wtxid)
            })
        );
        return Ok(());
    }
    if request["operation"] == "reconcile_second_redeem" {
        let journal_path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("initiator journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, journal_path, false)?;
        let backend = fixture_electrum_backend(&request["second_backend"])?;
        let status = reconcile_queued_regtest_second_redeem(&mut journal, &agreement, &backend)?;
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("initiator state missing")?;
        println!(
            "{}",
            json!({
                "status":status,
                "confirmation_recorded":state.get("second_redeem_confirmation").is_some(),
                "historical_block_hash":state["second_redeem_confirmation"]["block_hash"],
                "reorg_pending":state["watch_reorg_pending"]["second"] == true,
            })
        );
        return Ok(());
    }
    if request["operation"] == "durable_observe_second_redeem"
        || request["operation"] == "durable_observe_second_redeem_recovery"
    {
        let journal_path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("initiator journal path required")?,
        );
        let source = fixture_journal::open(&request, journal_path, false)?;
        let mut journal = if request["operation"] == "durable_observe_second_redeem_recovery" {
            let backup = source.export_recovery(agreement.validated().trade_id(), &[59u8; 32])?;
            let mut recovered = Journal::memory()?;
            recovered.import_recovery(&backup, &[59u8; 32])?;
            recovered
        } else {
            source
        };
        let base = fixture_electrum_backend(&request["base_backend"])?;
        let quote = fixture_electrum_backend(&request["quote_backend"])?;
        let outcomes = poll_durable_regtest_second_redeems(&mut journal, &limits, [&base, &quote])?;
        let outcome = outcomes
            .into_iter()
            .find(|item| item.trade_id == agreement.validated().trade_id())
            .ok_or("durable trade missing")?;
        let status = match outcome.status {
            RecoverySecondRedeemStatus::Observed(Ok(status)) => status,
            RecoverySecondRedeemStatus::Observed(Err(error)) => return Err(error.into()),
            _ => return Err("second redeem was not reconciled".into()),
        };
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("initiator state missing")?;
        if state["recovery_only"] == true
            && !journal
                .pending(agreement.validated().trade_id())?
                .is_empty()
        {
            return Err("recovery-only redeem must have an empty outbox".into());
        }
        println!(
            "{}",
            json!({
                "status":status,
                "confirmation_recorded":state.get("second_redeem_confirmation").is_some(),
                "reorg_pending":state["watch_reorg_pending"]["second"] == true,
                "recovery_only":state["recovery_only"] == true,
                "outbox_present":journal.has_unacked_action(
                    agreement.validated().trade_id(),
                    &format!("second-redeem:{}", state["queued_second_redeem"]["txid"].as_str().ok_or("second redeem txid missing")?),
                )?,
            })
        );
        return Ok(());
    }
    if matches!(
        request["operation"].as_str(),
        Some("retry_second_redeem" | "probe_second_redeem_retry_fault")
    ) {
        let journal_path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("initiator journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, journal_path, false)?;
        let backend = fixture_electrum_backend(&request["second_backend"])?;
        let (_, before) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("initiator state missing")?;
        let outcome = if before["recovery_only"] == true {
            Err(StageFundingError::State)
        } else {
            reconcile_queued_regtest_second_redeem(&mut journal, &agreement, &backend)
        };
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("initiator state missing")?;
        if request["operation"] == "probe_second_redeem_retry_fault" {
            let action_id = format!(
                "second-redeem:{}",
                state["queued_second_redeem"]["txid"]
                    .as_str()
                    .ok_or("redeem txid missing")?
            );
            println!(
                "{}",
                json!({
                    "status":outcome.as_ref().ok(),
                    "error":outcome.as_ref().err().map(|error| format!("{error:?}")),
                    "paused_before":before["watch_reorg_pending"]["second"] == true,
                    "paused_after":state["watch_reorg_pending"]["second"] == true,
                    "publication_unchanged":before["second_redeem_publication"] == state["second_redeem_publication"],
                    "outbox_retained":journal.pending(agreement.validated().trade_id())?.iter()
                        .any(|action| action.id == action_id),
                })
            );
            return Ok(());
        }
        let status = outcome?;
        println!(
            "{}",
            json!({
                "status":status,
                "reorg_pending":state["watch_reorg_pending"]["second"] == true,
            })
        );
        return Ok(());
    }
    if request["operation"] == "run_redeem_recovery_loop" {
        let journal_path = request["participant_journal_path"]
            .as_str()
            .or_else(|| request["journal_path"].as_str())
            .ok_or("local journal path required")?;
        let mut journal = fixture_journal::open(&request, Path::new(journal_path), false)?;
        let (_, before) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("local state missing")?;
        let (backend_name, risk_leg) =
            match before["ready_event"]["payload"]["sender_role"].as_str() {
                Some("Initiator") => ("second_backend", "second"),
                Some("Participant") => ("first_backend", "first"),
                _ => return Err("local role required".into()),
            };
        let backend = fixture_electrum_backend(&request[backend_name])?;
        let max_cycles = request["max_cycles"]
            .as_u64()
            .ok_or("max cycles required")?;
        let interval_ms = request["interval_ms"].as_u64().ok_or("interval required")?;
        if !(1..=20).contains(&max_cycles) || !(1..=60_000).contains(&interval_ms) {
            return Err("bounded loop parameters required".into());
        }
        let mut cycles = Vec::new();
        let mut record = |result: &Result<RedeemDispatchStatus, StageFundingError>| {
            cycles.push(match result {
                Ok(status) => json!(status),
                Err(_) => json!("error"),
            });
            cycles.len() >= max_cycles as usize
        };
        let status = run_regtest_redeem_recovery_loop(
            &mut journal,
            &agreement,
            &backend,
            Duration::from_millis(interval_ms),
            &mut record,
        )?;
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("local state missing")?;
        println!(
            "{}",
            json!({
                "status":status,
                "cycles":cycles,
                "reorg_pending":state["watch_reorg_pending"][risk_leg] == true,
            })
        );
        return Ok(());
    }
    if request["operation"] == "durable_recovery_cycle_first_redeem"
        || request["operation"] == "durable_dispatch_first_redeem"
        || request["operation"] == "dispatch_first_redeem"
        || request["operation"] == "dispatch_first_redeem_crash_after_broadcast"
    {
        let journal_path = Path::new(
            request["participant_journal_path"]
                .as_str()
                .ok_or("participant journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, journal_path, false)?;
        let status = if request["operation"] == "durable_recovery_cycle_first_redeem" {
            let base = fixture_electrum_backend(&request["base_backend"])?;
            let quote = fixture_electrum_backend(&request["quote_backend"])?;
            poll_durable_regtest_observations(&mut journal, &limits, [&base, &quote], 128)?;
            let outcome =
                poll_durable_regtest_queued_first_redeems(&mut journal, &limits, [&base, &quote])?
                    .into_iter()
                    .find(|item| item.trade_id == agreement.validated().trade_id())
                    .ok_or("durable trade missing")?;
            match outcome.status {
                RecoveryFirstRedeemStatus::Dispatched(Ok(status)) => status,
                RecoveryFirstRedeemStatus::Dispatched(Err(error)) => return Err(error.into()),
                _ => return Err("durable recovery cycle did not dispatch first redeem".into()),
            }
        } else if request["operation"] == "durable_dispatch_first_redeem" {
            let backend = fixture_electrum_backend(&request["first_backend"])?;
            let outcomes = poll_durable_regtest_queued_first_redeems(
                &mut journal,
                &limits,
                [&backend, &backend],
            )?;
            let outcome = outcomes
                .into_iter()
                .find(|item| item.trade_id == agreement.validated().trade_id())
                .ok_or("durable trade missing")?;
            match outcome.status {
                RecoveryFirstRedeemStatus::Dispatched(Ok(status)) => status,
                RecoveryFirstRedeemStatus::Dispatched(Err(error)) => return Err(error.into()),
                _ => return Err("durable first redeem was not reconciled".into()),
            }
        } else {
            let backend = fixture_electrum_backend(&request["first_backend"])?;
            dispatch_queued_regtest_first_redeem_with_electrum(
                &mut journal,
                &agreement,
                &backend,
                agreement.validated().first().fee_cap,
                |review| approve(review.txid, review.wtxid),
            )?
        };
        if request["operation"] == "dispatch_first_redeem_crash_after_broadcast"
            && status == purity_swap_runtime::RedeemDispatchStatus::BroadcastAccepted
        {
            std::process::exit(85);
        }
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("participant journal state required")?;
        println!(
            "{}",
            json!({
                "status":status,
                "confirmation_recorded":state.get("first_redeem_confirmation").is_some(),
                "historical_block_hash":state["first_redeem_confirmation"]["block_hash"],
                "reorg_pending":state["watch_reorg_pending"]["first"] == true,
            })
        );
        return Ok(());
    }
    if request["operation"] == "run_refund_agent_from_journal"
        || request["operation"] == "run_refund_reprice_agent_from_journal"
        || request["operation"] == "run_cancel_refund_agent_from_journal"
    {
        if !refund {
            return Err("refund agent requires refund branch".into());
        }
        let (first_leg, leg) = match request["leg"].as_str() {
            Some("first") => (true, agreement.validated().first()),
            Some("second") => (false, agreement.validated().second()),
            _ => return Err("refund leg required".into()),
        };
        let expected_key = agreement.validated().terms()
            [if first_leg { "first" } else { "second" }]["refund_pubkey"]
            .as_str()
            .ok_or("refund key required")?;
        let secp = Secp256k1::new();
        let key = (1..=64u8)
            .find_map(|last| {
                let mut bytes = [0u8; 32];
                bytes[31] = last;
                let secret = SecretKey::from_slice(&bytes).ok()?;
                (PublicKey::new(secret.public_key(&secp)).to_string() == expected_key)
                    .then_some(bytes)
            })
            .ok_or("fixture refund key missing")?;
        let journal_path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("refund journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, journal_path, false)?;
        let trade = agreement.validated().trade_id();
        let (_, state) = journal.load(trade)?.ok_or("refund journal missing")?;
        if state["ready_event"]["payload"]["sender_role"]
            != if first_leg {
                "Initiator"
            } else {
                "Participant"
            }
        {
            return Err("refund leg disagrees with the journal".into());
        }
        let backend = fixture_electrum_backend(&request["backend"])?;
        let explicit_fee = request["fee_sat"].as_u64();
        let fee_target_blocks = request["fee_target_blocks"].as_u64();
        if explicit_fee.is_some() == fee_target_blocks.is_some() {
            return Err("choose exactly one refund fee source".into());
        }
        let local_fee_cap = if fee_target_blocks.is_some() {
            request["max_fee_sat"].as_u64().ok_or("fee cap required")?
        } else {
            700
        };
        let reprice_policy = if request["operation"] == "run_refund_reprice_agent_from_journal" {
            Some(LocalRefundReplacementPolicy {
                max_fee_sat: local_fee_cap.min(leg.fee_cap),
                min_fee_increment_sat: request["min_fee_increment_sat"]
                    .as_u64()
                    .filter(|step| *step > 0)
                    .ok_or("replacement fee increment required")?,
            })
        } else {
            None
        };
        let max_cycles = request["max_cycles"]
            .as_u64()
            .filter(|cycles| *cycles > 0 && *cycles <= 500)
            .ok_or("bounded refund cycles required")?;
        let interval_ms = request["interval_ms"]
            .as_u64()
            .filter(|interval| *interval > 0 && *interval <= 500)
            .ok_or("bounded refund interval required")?;
        let mut statuses = Vec::new();
        let quote_policy = fee_target_blocks
            .map(|target| -> Result<_, std::num::TryFromIntError> {
                Ok(LocalRefundFeeQuotePolicy {
                    target_blocks: u32::try_from(target)?,
                    max_fee_sat: local_fee_cap.min(leg.fee_cap),
                    min_fee_increment_sat: reprice_policy
                        .map_or(1, |policy| policy.min_fee_increment_sat),
                    min_net_amount_sat: leg.min_net_amount,
                    max_quote_age_seconds: 30,
                })
            })
            .transpose()?;
        let sign = |intent: &purity_swap::SpendIntent<'_>,
                    unsigned: &purity_swap::SignRequest,
                    _: ObservedSpendRequest<'_>| {
            purity_swap::sign_htlc_spend(intent, unsigned, &key)
        };
        let mut prepare_refund = |journal: &mut Journal, _| {
            let result = if let Some(policy) = quote_policy {
                advance_recovered_regtest_refund_with_quote(
                    journal, &agreement, &backend, policy, sign,
                )?
            } else {
                prepare_regtest_refund_with_fee(
                    journal,
                    &agreement,
                    &backend,
                    explicit_fee.ok_or(StageFundingError::State)?,
                    local_fee_cap,
                    sign,
                )?
            };
            match result {
                RefundRecoveryStatus::Queued(txid) => Ok(txid),
                _ => Err(StageFundingError::Backend),
            }
        };
        let mut record = |status: Value| {
            statuses.push(status);
            if let Some(progress_path) = request["progress_path"].as_str() {
                fs::write(
                    progress_path,
                    serde_json::to_vec(&statuses).expect("status serialization"),
                )
                .expect("progress file write");
            }
            statuses.len() as u64 >= max_cycles
        };
        let status = if request["operation"] == "run_cancel_refund_agent_from_journal" {
            let status = run_regtest_cancel_refund_agent_loop(
                &mut journal,
                &agreement,
                &backend,
                None,
                Duration::from_millis(interval_ms),
                (
                    |_, _| panic!("queued cancellation must not be signed again"),
                    &mut prepare_refund,
                ),
                |result| {
                    let limit = record(match result {
                        Ok(status) => serde_json::to_value(status).expect("status serialization"),
                        Err(_) => json!("backend_error"),
                    });
                    result.as_ref().is_ok_and(|status| {
                        matches!(
                            status,
                            CancelRefundRecoveryStatus::Refund(RefundRecoveryStatus::Refund(
                                purity_swap_runtime::RefundDispatchStatus::InMempool
                            ))
                        )
                    }) || limit
                },
            )?;
            serde_json::to_value(status)?
        } else if let Some(policy) = reprice_policy {
            let quote = quote_policy.ok_or("replacement requires a fee target")?;
            let mut prepare_replacement = |journal: &mut Journal, _, _| {
                assert!(
                    request["panic_on_prepare_replacement"] != true,
                    "queued replacement must not be signed again"
                );
                let (_, before) = journal.load(trade)?.ok_or(StageFundingError::State)?;
                let previous = before["refund_attempts"]
                    .as_array()
                    .and_then(|attempts| attempts.last())
                    .ok_or(StageFundingError::State)?;
                match reprice_recovered_regtest_refund_with_quote(
                    journal, &agreement, &backend, quote, sign,
                )? {
                    RefundRecoveryStatus::Queued(txid) => {
                        Ok((previous["txid"] != txid.to_string()).then_some(txid))
                    }
                    _ => Err(StageFundingError::Backend),
                }
            };
            let status = run_regtest_refund_agent_loop_with_reprice(
                &mut journal,
                &agreement,
                &backend,
                policy,
                Duration::from_millis(interval_ms),
                (&mut prepare_refund, &mut prepare_replacement),
                |result| {
                    let limit = record(match result {
                        Ok(status) => serde_json::to_value(status).expect("status serialization"),
                        Err(_) => json!("backend_error"),
                    });
                    if request["crash_after_reprice_queue"] == true
                        && matches!(result, Ok(RefundRecoveryStatus::Queued(_)))
                    {
                        std::process::exit(90);
                    }
                    result.as_ref().is_ok_and(|status| {
                        matches!(
                            status,
                            RefundRecoveryStatus::Refund(
                                purity_swap_runtime::RefundDispatchStatus::InMempool
                            )
                        )
                    }) || limit
                },
            )?;
            serde_json::to_value(status)?
        } else {
            let status = run_regtest_refund_agent_loop(
                &mut journal,
                &agreement,
                &backend,
                None,
                Duration::from_millis(interval_ms),
                &mut prepare_refund,
                |result| {
                    let limit = record(match result {
                        Ok(status) => serde_json::to_value(status).expect("status serialization"),
                        Err(_) => json!("backend_error"),
                    });
                    result.as_ref().is_ok_and(|status| {
                        matches!(
                            status,
                            RefundRecoveryStatus::Refund(
                                purity_swap_runtime::RefundDispatchStatus::InMempool
                            )
                        )
                    }) || limit
                },
            )?;
            serde_json::to_value(status)?
        };
        let (_, final_state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("refund journal missing")?;
        let queued = final_state["refund_attempts"]
            .as_array()
            .and_then(|attempts| attempts.last());
        println!(
            "{}",
            json!({
                "status":status,
                "statuses":statuses,
                "txid":queued.map(|attempt| &attempt["txid"]),
                "reorg_pending":final_state["watch_reorg_pending"]
                    [request["leg"].as_str().ok_or("refund leg required")?] == true,
            })
        );
        return Ok(());
    }
    if request["operation"] == "advance_refund_queued" {
        let journal_path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("refund journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, journal_path, false)?;
        let backend = fixture_electrum_backend(&request["backend"])?;
        let status =
            advance_regtest_refund_recovery(&mut journal, &agreement, &backend, None, |_, _| {
                panic!("queued refund must not sign again")
            })?;
        println!("{}", json!({"status":status}));
        return Ok(());
    }
    if request["operation"] == "durable_dispatch_refund"
        || request["operation"] == "dispatch_refund"
        || request["operation"] == "dispatch_refund_crash_after_broadcast"
        || request["operation"] == "dispatch_refund_with_replacement"
        || request["operation"] == "dispatch_refund_replacement_crash_after_broadcast"
        || request["operation"] == "run_refund_recovery_loop"
    {
        let journal_path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("refund journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, journal_path, false)?;
        let mut loop_statuses = Vec::new();
        let status = if request["operation"] == "durable_dispatch_refund" {
            let backend = fixture_electrum_backend(&request["backend"])?;
            reconcile_queued_regtest_refund(&mut journal, &agreement, &backend)?
        } else if request["operation"] == "run_refund_recovery_loop" {
            let backend = fixture_electrum_backend(&request["backend"])?;
            let max_cycles = request["max_cycles"]
                .as_u64()
                .filter(|cycles| *cycles > 0 && *cycles <= 100)
                .ok_or("bounded recovery cycles required")?;
            let interval_ms = request["interval_ms"].as_u64().unwrap_or(1);
            if interval_ms == 0 || interval_ms > 1000 {
                return Err("bounded recovery interval required".into());
            }
            if let (Some(ready), Some(release)) = (
                request["ready_path"].as_str(),
                request["release_path"].as_str(),
            ) {
                fs::write(ready, b"ready")?;
                for _ in 0..1000 {
                    if Path::new(release).exists() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                if !Path::new(release).exists() {
                    return Err("recovery start barrier timed out".into());
                }
            }
            let policy = LocalRefundReplacementPolicy {
                max_fee_sat: request["max_fee_sat"]
                    .as_u64()
                    .ok_or("local max fee required")?,
                min_fee_increment_sat: request["min_fee_increment_sat"]
                    .as_u64()
                    .ok_or("local fee step required")?,
            };
            run_regtest_refund_recovery_loop(
                &mut journal,
                &agreement,
                &backend,
                Some(policy),
                Duration::from_millis(interval_ms),
                |result| {
                    loop_statuses.push(match result {
                        Ok(status) => serde_json::to_value(status).expect("status serialization"),
                        Err(_) => json!("backend_error"),
                    });
                    if let Some(progress_path) = request["progress_path"].as_str() {
                        fs::write(
                            progress_path,
                            serde_json::to_vec(&loop_statuses).expect("progress serialization"),
                        )
                        .expect("progress file write");
                    }
                    loop_statuses.len() as u64 >= max_cycles
                        || request["stop_on"]
                            .as_str()
                            .is_some_and(|target| loop_statuses.last().is_some_and(|s| s == target))
                },
            )?
        } else {
            let backend = fixture_electrum_backend(&request["backend"])?;
            let terms = agreement.validated();
            let fee_cap = match request["leg"].as_str() {
                Some("first") => terms.first().fee_cap,
                Some("second") => terms.second().fee_cap,
                _ => return Err("refund leg required".into()),
            };
            let operation = request["operation"].as_str().ok_or("operation required")?;
            let max_fee_sat = if matches!(
                operation,
                "dispatch_refund_with_replacement"
                    | "dispatch_refund_replacement_crash_after_broadcast"
            ) {
                request["max_fee_sat"]
                    .as_u64()
                    .ok_or("local max fee required")?
                    .min(fee_cap)
            } else {
                fee_cap
            };
            let status = dispatch_queued_regtest_refund_with_electrum(
                &mut journal,
                &agreement,
                &backend,
                max_fee_sat,
                |review| approve(review.txid, review.wtxid),
            )?;
            match (operation, status) {
                (
                    "dispatch_refund_crash_after_broadcast",
                    purity_swap_runtime::RefundDispatchStatus::BroadcastAccepted,
                ) => std::process::exit(86),
                (
                    "dispatch_refund_replacement_crash_after_broadcast",
                    purity_swap_runtime::RefundDispatchStatus::ReplacementBroadcastAccepted,
                ) => std::process::exit(87),
                _ => status,
            }
        };
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("refund journal missing")?;
        let mut pending_refunds = 0;
        for attempt in state["refund_attempts"]
            .as_array()
            .ok_or("refund attempts missing")?
        {
            let txid = attempt["txid"].as_str().ok_or("refund txid missing")?;
            if journal
                .has_unacked_action(agreement.validated().trade_id(), &format!("refund:{txid}"))?
            {
                pending_refunds += 1;
            }
        }
        let sendable_refunds = journal
            .pending(agreement.validated().trade_id())?
            .into_iter()
            .filter(|action| action.payload["type"] == "BROADCAST_REFUND")
            .count();
        let generic_refund_callback_blocked = if state.get("observed_secret").is_some() {
            let latest = state["refund_attempts"]
                .as_array()
                .and_then(|attempts| attempts.last())
                .ok_or("refund attempt missing")?;
            let txid = latest["txid"].as_str().ok_or("refund txid missing")?;
            journal
                .with_pending_action(
                    agreement.validated().trade_id(),
                    &format!("refund:{txid}"),
                    |_| false,
                )?
                .is_none()
        } else {
            false
        };
        let leg = request["leg"].as_str().ok_or("refund leg required")?;
        println!(
            "{}",
            json!({
                "status":status,
                "pending_refunds":pending_refunds,
                "sendable_refunds":sendable_refunds,
                "generic_refund_callback_blocked":generic_refund_callback_blocked,
                "reorg_pending":state["watch_reorg_pending"][leg] == true,
                "statuses":loop_statuses,
            })
        );
        return Ok(());
    }
    if matches!(
        request["operation"].as_str(),
        Some(
            "run_initiator_recovery_loop"
                | "advance_second_redeem"
                | "dispatch_second_redeem"
                | "dispatch_second_redeem_crash_after_broadcast"
                | "dispatch_second_redeem_unknown_after_broadcast"
                | "dispatch_second_redeem_unknown_before_send"
        )
    ) {
        let first_backend = fixture_electrum_backend(&request["first_backend"])?;
        let second_backend = fixture_electrum_backend(&request["second_backend"])?;
        let (interval_ms, max_cycles) = if request["operation"] == "run_initiator_recovery_loop" {
            (
                request["interval_ms"]
                    .as_u64()
                    .filter(|millis| *millis > 0 && *millis <= 1000)
                    .ok_or("bounded recovery interval required")?,
                request["max_cycles"]
                    .as_u64()
                    .filter(|cycles| *cycles > 0 && *cycles <= 100)
                    .ok_or("bounded recovery cycles required")?,
            )
        } else {
            (1, 1)
        };
        let policy: Option<LocalRevealDispatchPolicy> = request
            .get("reveal_policy")
            .filter(|value| !value.is_null())
            .map(|value| serde_json::from_value(value.clone()))
            .transpose()?;
        let mut journal = fixture_journal::open(
            &request,
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            false,
        )?;
        let mut statuses = Vec::new();
        let mut approval_reviews = 0;
        let status = run_regtest_initiator_recovery_loop(
            &mut journal,
            &agreement,
            [&first_backend, &second_backend],
            policy.as_ref(),
            Duration::from_millis(interval_ms),
            |review| {
                approval_reviews += 1;
                approve(review.txid, review.wtxid)
            },
            |result| {
                statuses.push(match result {
                    Ok(status) => json!(status),
                    Err(_) => json!("backend_error"),
                });
                statuses.len() as u64 >= max_cycles
            },
        )?;
        if request["operation"] == "dispatch_second_redeem_crash_after_broadcast"
            && status == purity_swap_runtime::RedeemDispatchStatus::BroadcastAccepted
        {
            std::process::exit(84);
        }
        let trade = agreement.validated().trade_id();
        let (_, state) = journal.load(trade)?.ok_or("initiator journal missing")?;
        let txid = state["queued_second_redeem"]["txid"]
            .as_str()
            .ok_or("queued redeem missing")?;
        let outbox_retained = journal.pending(trade)?.iter().any(|action| {
            action.id == format!("second-redeem:{txid}")
                && action.payload["txid"] == txid
                && action.payload["raw_hex"] == state["queued_second_redeem"]["raw_hex"]
        });
        println!(
            "{}",
            json!({
                "status":status,
                "statuses":statuses,
                "approval_reviews":approval_reviews,
                "outbox_retained":outbox_retained,
                "reorg_pending":state["watch_reorg_pending"]["second"] == true,
                "exposure_possible":state["secret_exposure_possible"] == true,
                "confirmation_recorded":state.get("second_redeem_confirmation").is_some(),
                "orphan_publication_recorded":state.get("second_redeem_orphaned").is_some(),
                "orphan_publication_block_hash":state["second_redeem_orphaned"]["block_hash"]
            })
        );
        return Ok(());
    }
    let (initiator, participant) = match agreement.validated().terms()["initiator_party"].as_str() {
        Some("maker") => (order.author(), take.author()),
        Some("taker") => (take.author(), order.author()),
        _ => return Err("initiator party required".into()),
    };
    let (first_leg, leg, identity) = match request["leg"].as_str() {
        Some("first") => (
            true,
            agreement.validated().first(),
            if refund { initiator } else { participant },
        ),
        Some("second") => (
            false,
            agreement.validated().second(),
            if refund { participant } else { initiator },
        ),
        _ => return Err("leg must be first or second".into()),
    };
    let expected_key = agreement.validated().terms()[if first_leg { "first" } else { "second" }]
        [if refund {
            "refund_pubkey"
        } else {
            "redeem_pubkey"
        }]
    .as_str()
    .ok_or("spend key required")?;
    let secp = Secp256k1::new();
    let key = (1..=64u8)
        .find_map(|last| {
            let mut bytes = [0u8; 32];
            bytes[31] = last;
            let secret = SecretKey::from_slice(&bytes).ok()?;
            (PublicKey::new(secret.public_key(&secp)).to_string() == expected_key).then_some(bytes)
        })
        .ok_or("fixture spend key missing")?;
    if matches!(
        request["operation"].as_str(),
        Some("queue_refund" | "advance_refund" | "run_refund_agent_loop")
    ) {
        if !refund {
            return Err("refund queue requires refund branch".into());
        }
        let journal_path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("refund journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, journal_path, false)?;
        let trade = agreement.validated().trade_id();
        let (_, state) = journal.load(trade)?.ok_or("refund journal missing")?;
        if state["ready_event"]["payload"]["sender_role"]
            != if first_leg {
                "Initiator"
            } else {
                "Participant"
            }
        {
            return Err("refund leg disagrees with the journal".into());
        }
        let backend = fixture_electrum_backend(&request["backend"])?;
        let fee = request["fee_sat"].as_u64().ok_or("refund fee required")?;
        let prepare = |journal: &mut Journal| {
            prepare_regtest_refund_with_fee(
                journal,
                &agreement,
                &backend,
                fee,
                700,
                |intent, unsigned, _| {
                    assert!(
                        request["panic_on_prepare"] != true,
                        "refund must not sign again"
                    );
                    purity_swap::sign_htlc_spend(intent, unsigned, &key)
                },
            )
        };
        let queue = |journal: &mut Journal, _| match prepare(journal)? {
            RefundRecoveryStatus::Queued(txid) => Ok(txid),
            _ => Err(StageFundingError::Backend),
        };
        let mut statuses = Vec::new();
        let status = match request["operation"].as_str() {
            Some("run_refund_agent_loop") => {
                let max_cycles = request["max_cycles"]
                    .as_u64()
                    .filter(|cycles| *cycles > 0 && *cycles <= 200)
                    .ok_or("bounded refund cycles required")?;
                let interval_ms = request["interval_ms"]
                    .as_u64()
                    .filter(|interval| *interval > 0 && *interval <= 500)
                    .unwrap_or(1);
                run_regtest_refund_agent_loop(
                    &mut journal,
                    &agreement,
                    &backend,
                    None,
                    Duration::from_millis(interval_ms),
                    queue,
                    |result| {
                        statuses.push(match result {
                            Ok(status) => {
                                serde_json::to_value(status).expect("status serialization")
                            }
                            Err(_) => json!("backend_error"),
                        });
                        if let Some(progress_path) = request["progress_path"].as_str() {
                            fs::write(
                                progress_path,
                                serde_json::to_vec(&statuses).expect("status serialization"),
                            )
                            .expect("progress file write");
                        }
                        if request["crash_after_queue"] == true
                            && matches!(result, Ok(RefundRecoveryStatus::Queued(_)))
                        {
                            std::process::exit(90);
                        }
                        result.as_ref().is_ok_and(|status| {
                            matches!(
                                status,
                                RefundRecoveryStatus::Refund(
                                    purity_swap_runtime::RefundDispatchStatus::InMempool
                                )
                            )
                        }) || statuses.len() as u64 >= max_cycles
                    },
                )?
            }
            Some("advance_refund") => {
                advance_regtest_refund_recovery(&mut journal, &agreement, &backend, None, queue)?
            }
            _ => prepare(&mut journal)?,
        };
        let (revision, state) = journal.load(trade)?.ok_or("refund journal missing")?;
        let queued = state["refund_attempts"]
            .as_array()
            .and_then(|attempts| attempts.last());
        let signed = queued
            .map(
                |attempt| -> Result<Transaction, Box<dyn std::error::Error>> {
                    Ok(deserialize(&hex::decode(
                        attempt["raw_hex"].as_str().ok_or("refund bytes missing")?,
                    )?)?)
                },
            )
            .transpose()?;
        println!(
            "{}",
            json!({
                "agreement_id":agreement.validated().agreement_id(),
                "leg":request["leg"],
                "refund":true,
                "status":status,
                "statuses":statuses,
                "txid":signed.as_ref().map(Transaction::compute_txid),
                "wtxid":signed.as_ref().map(Transaction::compute_wtxid),
                "raw":queued.map(|attempt| &attempt["raw_hex"]),
                "journal_revision":revision,
                "reorg_pending":state["watch_reorg_pending"][if first_leg {"first"} else {"second"}] == true,
            })
        );
        return Ok(());
    }
    if first_leg && !refund {
        let mode = request["secret_mode"].as_str().unwrap_or("observe");
        if !matches!(mode, "observe" | "record_only" | "resume" | "scan_page") {
            return Err("invalid secret mode".into());
        }
        let second_outpoint = OutPoint::new(
            Txid::from_str(
                request["observed_second_funding_txid"]
                    .as_str()
                    .ok_or("second funding txid required")?,
            )?,
            u32::try_from(
                request["observed_second_funding_vout"]
                    .as_u64()
                    .ok_or("second funding vout required")?,
            )?,
        );
        let participant_journal_path = Path::new(
            request["participant_journal_path"]
                .as_str()
                .ok_or("participant journal path required")?,
        );
        if mode != "resume" {
            let second_backend = fixture_electrum_backend(&request["observed_second_backend"])?;
            let mut participant_journal =
                fixture_journal::open(&request, participant_journal_path, false)?;
            let (revision, _) = participant_journal
                .load(agreement.validated().trade_id())?
                .ok_or("participant journal missing")?;
            if mode == "scan_page" {
                let page = poll_regtest_secret_scan_with_backend(
                    &mut participant_journal,
                    revision,
                    &agreement,
                    second_outpoint,
                    &second_backend,
                    128,
                )?;
                println!(
                    "{}",
                    json!({
                        "revision":page.revision,
                        "next_height":page.next_height,
                        "tip_height":page.tip_height,
                        "caught_up":page.caught_up,
                        "reorg_detected":page.reorg_detected,
                        "secret_recorded":page.secret.is_some(),
                    })
                );
                return Ok(());
            }
            observe_and_record_regtest_secret_with_backend(
                &mut participant_journal,
                revision,
                &agreement,
                second_outpoint,
                &second_backend,
            )?;
        }
        let mut reopened = fixture_journal::open(&request, participant_journal_path, false)?;
        let recovered = load_regtest_observed_secret(&reopened, &agreement, second_outpoint)?;

        if mode == "record_only" {
            println!(
                "{}",
                json!({
                    "agreement_id":agreement.validated().agreement_id(),
                    "leg":"first",
                    "refund":false,
                    "secret_source_txid":recovered.source_txid,
                    "secret_source_location":recovered.location,
                    "observed_secret_journal_revision":recovered.revision,
                })
            );
            return Ok(());
        }
        let first_backend = fixture_electrum_backend(&request["first_backend"])?;
        let status = prepare_regtest_first_redeem_with_fee(
            &mut reopened,
            &agreement,
            &first_backend,
            500,
            700,
            |intent, unsigned, _| purity_swap::sign_htlc_spend(intent, unsigned, &key),
        )?;
        let ParticipantRecoveryStatus::Queued(queued_txid) = status else {
            return Err("participant redeem was not queued".into());
        };
        let action = reopened
            .pending(agreement.validated().trade_id())?
            .into_iter()
            .find(|action| action.id == format!("redeem:{queued_txid}"))
            .ok_or("queued redeem action missing")?;
        println!(
            "{}",
            json!({
                "agreement_id":agreement.validated().agreement_id(),
                "leg":"first",
                "refund":false,
                "secret_source_txid":recovered.source_txid,
                "secret_source_location":recovered.location,
                "observed_secret_journal_revision":recovered.revision,
                "raw":action.payload["raw_hex"],
                "txid":queued_txid.to_string(),
                "queued_redeem":true,
                "participant_recovery_status":"queued",
            })
        );
        return Ok(());
    }
    let backend = fixture_electrum_backend(
        &request[if first_leg {
            "first_backend"
        } else {
            "second_backend"
        }],
    )?;
    let (path, output) = observe_output(&request, leg, &backend)?;
    let now = now
        .max(path.tip_observation().observed_at_utc)
        .max(output.checked_at_utc());
    let fee = 500;
    let unsigned = leg.htlc.spend(
        output.outpoint(),
        leg.amount,
        if refund {
            leg.refund_script.clone()
        } else {
            leg.payout_script.clone()
        },
        fee,
        refund,
    )?;
    let signature = sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            agreement: &agreement,
            ready: &ready,
            first_leg,
            refund,
            output: &output,
            current_path: &path,
            local_identity: identity,
            now_utc: now,
            unsigned_tx: &unsigned,
            local_fee_cap: 700,
        },
        &key,
    )?;
    let secret = [7u8; 32];
    let mut exposure_revision = None;
    let mut resumed_second = None;
    if !first_leg && !refund {
        let first_backend = fixture_electrum_backend(&request["first_backend"])?;
        let (first_path, first_output) = observe_output(
            &request["first_output"],
            agreement.validated().first(),
            &first_backend,
        )?;
        let first_capabilities = first_backend.funding_capabilities(&first_path)?;
        let second_capabilities = backend.funding_capabilities(&path)?;
        let now = now
            .max(first_path.tip_observation().observed_at_utc)
            .max(first_output.checked_at_utc());
        let policy = RevealPolicy {
            first: signed_chain_risk(
                agreement.validated().terms(),
                &agreement.validated().first().chain_profile,
            )?,
            second: signed_chain_risk(agreement.validated().terms(), &leg.chain_profile)?,
            latest_reveal: agreement.validated().latest_reveal_utc(),
            max_clock_uncertainty: purity_wire::uint(
                &agreement.validated().terms()["risk"]["clock_uncertainty_seconds"],
            )
            .map_err(|_| "signed clock uncertainty missing")?,
        };
        let first_evidence = chain_evidence(
            agreement.validated().first(),
            &first_path,
            &first_output,
            first_capabilities.mempool_query,
            first_capabilities.rbf == RbfPolicy::Always,
            purity_wire::uint(&agreement.validated().terms()["first"]["refund_locktime"])
                .map_err(|_| "first locktime missing")?,
        )?;
        let second_evidence = chain_evidence(
            leg,
            &path,
            &output,
            second_capabilities.mempool_query,
            second_capabilities.rbf == RbfPolicy::Always,
            purity_wire::uint(&agreement.validated().terms()["second"]["refund_locktime"])
                .map_err(|_| "second locktime missing")?,
        )?;
        let evidence = evaluate_reveal(&policy, &first_evidence, &second_evidence, now, now)?;
        let journal_path = Path::new(
            request["journal_path"]
                .as_str()
                .ok_or("journal path required")?,
        );
        let mut journal = fixture_journal::open(&request, journal_path, false)?;
        let (revision, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("initiator journal missing")?;
        let newly_exposed = state["secret_exposure_possible"] != true;
        let next = if newly_exposed {
            mark_regtest_secret_exposure_with_backends(
                &mut journal,
                revision,
                ExposureRequest {
                    agreement: &agreement,
                    first_output: &first_output,
                    second_output: &output,
                    current_first: &first_path,
                    current_second: &path,
                    first_capabilities,
                    second_capabilities,
                    evidence: &evidence,
                    unsigned_redeem: &unsigned,
                    secret: &[7u8; 32],
                },
                &first_backend,
                &backend,
            )?
        } else {
            revision
        };
        drop(journal);
        let mut reopened = fixture_journal::open(&request, journal_path, false)?;
        let (stored_revision, stored) = reopened
            .load(agreement.validated().trade_id())?
            .ok_or("exposure state missing")?;
        if stored_revision != next
            || stored["secret_exposure_possible"] != true
            || stored["exposure_record"]["redeem_txid"] != unsigned.compute_txid().to_string()
        {
            return Err("exposure evidence not durable".into());
        }
        if request["operation"] == "crash_after_exposure" {
            if !newly_exposed {
                return Err("exposure already recorded".into());
            }
            std::process::exit(83);
        }
        let (recovered_revision, signed) =
            resume_regtest_second_redeem(&reopened, &agreement, &output, &unsigned, &signature)?;
        if recovered_revision != next {
            return Err("exposure revision mismatch".into());
        }
        let (queued_revision, queued_state) = reopened
            .load(agreement.validated().trade_id())?
            .ok_or("queue state missing")?;
        if queued_state.get("queued_second_redeem").is_none() {
            let queued_txid = queue_regtest_second_redeem(
                &mut reopened,
                queued_revision,
                &agreement,
                &output,
                &unsigned,
                &signature,
            )?;
            if queued_txid != signed.compute_txid() {
                return Err("queued redeem mismatch".into());
            }
        }
        resumed_second = Some(signed);
        exposure_revision = Some(next);
    }
    let mut signed = resumed_second.unwrap_or(unsigned);
    if first_leg || refund {
        signed.input[0].witness = if refund {
            Witness::from_slice(&[
                signature.to_vec(),
                vec![],
                leg.htlc.script().as_bytes().to_vec(),
            ])
        } else {
            Witness::from_slice(&[
                signature.to_vec(),
                secret.to_vec(),
                vec![1u8],
                leg.htlc.script().as_bytes().to_vec(),
            ])
        };
    }
    leg.htlc
        .verify_signed_spend(&signed, output.outpoint(), output.output(), refund)?;
    println!(
        "{}",
        json!({
            "agreement_id":agreement.validated().agreement_id(),
            "leg":request["leg"],
            "refund":refund,
            "secret_source_txid":Value::Null,
            "secret_source_location":Value::Null,
            "observed_secret_journal_revision":Value::Null,
            "raw":hex::encode(serialize(&signed)),
            "txid":signed.compute_txid().to_string(),
            "exposure_journal_revision":exposure_revision,
            "queued_second_redeem":!first_leg && !refund,
        })
    );
    Ok(())
}
