// Public-key regtest fixture: watches the participant's second-leg spend without logging secrets.
use bitcoin::{OutPoint, Txid};
use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits};
use purity_swap_runtime::{
    load_regtest_observed_secret, poll_durable_regtest_secret_sources,
    run_regtest_secret_watch_loop, Journal, RecoverySecretStatus,
};
use serde_json::{json, Value};
use std::{
    io::{self, Read, Write},
    path::Path,
    str::FromStr,
    time::{Duration, Instant},
};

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
    let vectors: Value = serde_json::from_str(&events_json)?;
    let verification_time = vectors[0]["event"]["created_at"]
        .as_str()
        .ok_or("event time missing")?
        .parse::<u64>()?
        + 1;
    let verify = |index: usize| {
        purity_wire::verify(
            serde_json::to_string(&vectors[index]["event"])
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
    if request["operation"] == "inspect" {
        let journal = Journal::open(
            Path::new(request["journal_path"].as_str().ok_or("journal path")?),
            &[42u8; 32],
        )?;
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("journal state missing")?;
        println!(
            "{}",
            json!({
                "risk_paused":state["watch_reorg_pending"]["second"] == true,
                "secret_recorded":state.get("observed_secret").is_some(),
            })
        );
        return Ok(());
    }
    let profile = RegtestRuntimeProfile::parse(&std::fs::read(
        request["profile_path"]
            .as_str()
            .ok_or("Electrum profile required")?,
    )?)?;
    let backend = ElectrumBackend::from_runtime_profile(
        request["electrum_url"]
            .as_str()
            .ok_or("Electrum URL required")?,
        &profile,
    )?;
    let mut journal = Journal::open(
        Path::new(request["journal_path"].as_str().ok_or("journal path")?),
        &[42u8; 32],
    )?;
    if request["operation"] == "poll_durable" {
        let outcomes =
            poll_durable_regtest_secret_sources(&mut journal, &limits, [&backend, &backend], 128)?;
        let outcome = outcomes
            .iter()
            .find(|item| item.trade_id == agreement.validated().trade_id())
            .ok_or("durable trade missing")?;
        let (status, secret_recorded, source_txid) = match &outcome.status {
            RecoverySecretStatus::Scanning(progress) => (
                "scanning",
                progress.secret_recorded,
                progress.source_txid.map(|txid| txid.to_string()),
            ),
            RecoverySecretStatus::Source(source) => (
                match source {
                    purity_swap_runtime::SecretSourceStatus::Confirmed => "source_confirmed",
                    purity_swap_runtime::SecretSourceStatus::InMempool => "source_mempool",
                    purity_swap_runtime::SecretSourceStatus::Orphaned => "source_orphaned",
                    purity_swap_runtime::SecretSourceStatus::NotFound => "source_not_found",
                },
                true,
                None,
            ),
            RecoverySecretStatus::AwaitingConfirmation => ("awaiting_confirmation", false, None),
            RecoverySecretStatus::BackendUnavailable => ("backend_unavailable", false, None),
            RecoverySecretStatus::AwaitingFunding => ("awaiting_funding", false, None),
            RecoverySecretStatus::NeedsAgreement => ("needs_agreement", false, None),
            RecoverySecretStatus::NeedsFundingReview => ("needs_funding_review", false, None),
            RecoverySecretStatus::NotReady => ("not_ready", false, None),
            RecoverySecretStatus::NotParticipant => ("not_participant", false, None),
            RecoverySecretStatus::RefundObserved(_) => ("refund_observed", false, None),
        };
        let (_, state) = journal
            .load(agreement.validated().trade_id())?
            .ok_or("journal state missing")?;
        println!(
            "{}",
            json!({
                "status":status,
                "secret_recorded":secret_recorded,
                "source_txid":source_txid,
                "risk_paused":state["watch_reorg_pending"]["second"] == true,
            })
        );
        return Ok(());
    }
    let outpoint = OutPoint::new(
        Txid::from_str(request["second_txid"].as_str().ok_or("second txid")?)?,
        u32::try_from(request["second_vout"].as_u64().ok_or("second vout")?)?,
    );
    let interval_ms = request["interval_ms"].as_u64().ok_or("interval")?;
    let max_cycles = request["max_cycles"].as_u64().ok_or("max cycles")?;
    if !(1..=20).contains(&max_cycles) {
        return Err("invalid max cycles".into());
    }
    let secret_already_recorded = journal
        .load(agreement.validated().trade_id())?
        .is_some_and(|(_, state)| state.get("observed_secret").is_some());
    if let Some(marker) = request["resume_before_loop_path"].as_str() {
        println!("{}", json!({"status":"ready"}));
        io::stdout().flush()?;
        let deadline = Instant::now() + Duration::from_secs(10);
        while !Path::new(marker).exists() {
            if Instant::now() >= deadline {
                return Err("watch start marker timed out".into());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    let mut cycles = 0;
    let recorded = run_regtest_secret_watch_loop(
        &mut journal,
        &agreement,
        outpoint,
        &backend,
        128,
        Duration::from_millis(interval_ms),
        |result| {
            cycles += 1;
            println!(
                "{}",
                json!({
                    "cycle":cycles,
                    "status":if result.is_ok() {"passed"} else {"failed"},
                    "error":result.as_ref().err().map(ToString::to_string),
                    "secret_recorded":secret_already_recorded
                        || result.as_ref().ok().is_some_and(|v| v.secret_recorded),
                    "source_txid":result.as_ref().ok().and_then(|v| v.source_txid),
                })
            );
            io::stdout().flush().unwrap();
            cycles >= max_cycles
        },
    )?;
    if !recorded {
        return Err("secret not observed".into());
    }
    let recovered = load_regtest_observed_secret(&journal, &agreement, outpoint)?;
    let (_, state) = journal
        .load(agreement.validated().trade_id())?
        .ok_or("journal state missing")?;
    println!(
        "{}",
        json!({
            "status":"recorded",
            "journal_revision":recovered.revision,
            "source_txid":recovered.source_txid,
            "location":recovered.location,
            "risk_paused":state["watch_reorg_pending"]["second"] == true,
        })
    );
    Ok(())
}
