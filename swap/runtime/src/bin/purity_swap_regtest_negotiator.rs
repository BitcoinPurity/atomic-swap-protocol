use purity_chain_backends::{ChainKind, RegtestRuntimeProfile};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    Journal, LocalAcceptRequest, LocalTakeRequest, NegotiationRelayRequest, SqliteCheckpointStore,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    config_version: String,
    journal_path: PathBuf,
    checkpoint_path: PathBuf,
    journal_key_path: PathBuf,
    order_path: PathBuf,
    base_asset_profile_path: PathBuf,
    quote_asset_profile_path: PathBuf,
    purity_profile_path: PathBuf,
    bitcoin_profile_path: PathBuf,
    identity_key_path: Option<PathBuf>,
    mailbox_key_path: Option<PathBuf>,
    #[serde(default)]
    relay_urls: Vec<String>,
    command: Command,
}
#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    Take {
        intent_id: String,
        proposal_path: PathBuf,
        lifetime_seconds: u64,
    },
    PollTakes {
        max_events: usize,
    },
    Accept {
        take_id: String,
        settlement_template_path: PathBuf,
        reservation_deadline: u64,
        lifetime_seconds: u64,
    },
    SendTake {
        storage_id: String,
    },
    SendAccepts,
    PollAccept {
        storage_id: String,
        max_events: usize,
    },
    ResumeAccept {
        storage_id: String,
    },
    Requeue {
        storage_id: String,
        event_id: String,
    },
    Inspect {
        storage_id: String,
    },
}
fn read(path: &Path, limit: usize) -> Result<Vec<u8>, &'static str> {
    if !path.is_absolute() {
        return Err("absolute local path required");
    }
    let mut file = fs::File::open(path).map_err(|_| "local file unavailable")?;
    let mut bytes = Vec::new();
    file.by_ref()
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "local file unavailable")?;
    if bytes.len() > limit {
        return Err("local file too large");
    }
    Ok(bytes)
}
fn value(path: &Path) -> Result<Value, &'static str> {
    purity_wire::parse_strict(&read(path, 32768)?).map_err(|_| "invalid local JSON")
}
fn key(path: Option<&PathBuf>) -> Result<Zeroizing<[u8; 32]>, &'static str> {
    let path = path.ok_or("explicit private key file required")?;
    let metadata = fs::symlink_metadata(path).map_err(|_| "private key unavailable")?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.permissions().mode() & 0o077 != 0
    {
        return Err("private key requires a private regular file");
    }
    let bytes = Zeroizing::new(read(path, 32)?);
    if bytes.len() != 32 {
        return Err("private key must be 32 bytes");
    }
    let mut key = Zeroizing::new([0; 32]);
    key.copy_from_slice(&bytes);
    Ok(key)
}
fn asset(path: &Path, ticker: &str, chain: &str) -> Result<String, &'static str> {
    let v = value(path)?;
    if v.as_object().map(|m| m.len()) != Some(4)
        || v["asset_version"] != "1"
        || (v["ticker"] != ticker && !(ticker == "BTC1" && v["ticker"] == "PUR"))
        || v["decimals"] != "8"
        || v["chain_profile"] != chain
    {
        return Err("BTC1/BTC regtest asset profile required");
    }
    purity_wire::digest("Purity/AssetProfile/v1", &v).map_err(|_| "invalid asset profile")
}
fn run(config: &Config) -> Result<Value, Box<dyn std::error::Error>> {
    if config.config_version != "1"
        || !config.journal_path.is_absolute()
        || !config.checkpoint_path.is_absolute()
    {
        return Err("invalid negotiator configuration".into());
    }
    let mut files = vec![
        &config.journal_path,
        &config.checkpoint_path,
        &config.journal_key_path,
        &config.order_path,
        &config.base_asset_profile_path,
        &config.quote_asset_profile_path,
        &config.purity_profile_path,
        &config.bitcoin_profile_path,
    ];
    files.extend(config.identity_key_path.iter());
    files.extend(config.mailbox_key_path.iter());
    let normalized = files
        .iter()
        .map(|p| fs::canonicalize(p).unwrap_or_else(|_| (*p).clone()))
        .collect::<std::collections::BTreeSet<_>>();
    if normalized.len() != files.len() {
        return Err("configuration files must be independent".into());
    }
    let base = RegtestRuntimeProfile::parse(&read(&config.purity_profile_path, 32768)?)?;
    let quote = RegtestRuntimeProfile::parse(&read(&config.bitcoin_profile_path, 32768)?)?;
    if base.chain() != ChainKind::Purity
        || quote.chain() != ChainKind::Bitcoin
        || base.id() == quote.id()
    {
        return Err("distinct BTC1/BTC regtest profiles required".into());
    }
    let base_asset = asset(&config.base_asset_profile_path, "BTC1", base.id())?;
    let quote_asset = asset(&config.quote_asset_profile_path, "BTC", quote.id())?;
    let assets = ApprovedAssetLimits {
        base_asset_profile: &base_asset,
        quote_asset_profile: &quote_asset,
        base_chain_profile: base.id(),
        quote_chain_profile: quote.id(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let order_value = value(&config.order_path)?;
    let order = purity_wire::verify(
        &purity_wire::canonical(&order_value)?,
        purity_wire::VerifyTime {
            now: purity_wire::uint(&order_value["created_at"])?,
            future_tolerance: 0,
        },
    )?;
    if order.kind() != "ORDER"
        || order.value()["payload"]["context"]["base_asset_profile"] != base_asset
        || order.value()["payload"]["context"]["quote_asset_profile"] != quote_asset
        || order.value()["payload"]["context"]["base_chain_profile"] != base.id()
        || order.value()["payload"]["context"]["quote_chain_profile"] != quote.id()
    {
        return Err("order profile binding rejected".into());
    }
    let journal_key = key(Some(&config.journal_key_path))?;
    let identity = config
        .identity_key_path
        .as_ref()
        .map(|p| key(Some(p)))
        .transpose()?;
    let mailbox = config
        .mailbox_key_path
        .as_ref()
        .map(|p| key(Some(p)))
        .transpose()?;
    if identity.as_ref().is_some_and(|k| **k == *journal_key)
        || mailbox.as_ref().is_some_and(|k| **k == *journal_key)
        || identity
            .as_ref()
            .zip(mailbox.as_ref())
            .is_some_and(|(a, b)| **a == **b)
    {
        return Err("key roles must be independent".into());
    }
    let checkpoint = SqliteCheckpointStore::open(&config.checkpoint_path)?;
    let mut journal = if config.journal_path.exists() {
        Journal::open_guarded(&config.journal_path, &journal_key, checkpoint)?
    } else {
        Journal::create_guarded(&config.journal_path, &journal_key, checkpoint)?
    };
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    match &config.command {
        Command::Take {
            intent_id,
            proposal_path,
            lifetime_seconds,
        } => {
            let proposal = value(proposal_path)?;
            let take = purity_swap_runtime::prepare_local_take(
                &mut journal,
                &assets,
                LocalTakeRequest {
                    order: &order,
                    intent_id,
                    proposal: &proposal,
                    lifetime_seconds: *lifetime_seconds,
                },
                identity.as_deref().ok_or("identity key required")?,
                now,
            )?;
            Ok(json!({"storage_id":take.storage_id,"event":take.event.value()}))
        }
        Command::Accept {
            take_id,
            settlement_template_path,
            reservation_deadline,
            lifetime_seconds,
        } => {
            let terms = value(settlement_template_path)?;
            let event = purity_swap_runtime::prepare_local_accept(
                &mut journal,
                &assets,
                LocalAcceptRequest {
                    order: &order,
                    take_id,
                    settlement_template: &terms,
                    reservation_deadline: *reservation_deadline,
                    lifetime_seconds: *lifetime_seconds,
                },
                identity.as_deref().ok_or("identity key required")?,
                now,
            )?;
            Ok(json!({"event":event.value()}))
        }
        Command::PollTakes { max_events } | Command::PollAccept { max_events, .. } => {
            if config.relay_urls.is_empty()
                || config.relay_urls.len() > 4
                || config
                    .relay_urls
                    .iter()
                    .collect::<std::collections::BTreeSet<_>>()
                    .len()
                    != config.relay_urls.len()
                || config
                    .relay_urls
                    .iter()
                    .any(|v| !purity_swap_runtime::valid_private_relay_url(v))
                || !(1..=64).contains(max_events)
            {
                return Err("invalid relay selection".into());
            }
            let key = mailbox.as_deref().ok_or("mailbox key required")?;
            let mut reports = Vec::new();
            for url in &config.relay_urls {
                let req = NegotiationRelayRequest {
                    url,
                    mailbox_key: key,
                    max_events: *max_events,
                };
                let result = if let Command::PollAccept { storage_id, .. } = &config.command {
                    purity_swap_runtime::poll_private_accept_relay(
                        &mut journal,
                        &assets,
                        storage_id,
                        req,
                    )
                } else {
                    purity_swap_runtime::poll_private_take_relay(&mut journal, &assets, &order, req)
                };
                match result {
                    Ok(report) => reports.push(json!({"url":url,"report":report})),
                    Err(purity_swap_runtime::NegotiationError::Relay(_)) => {
                        journal.recovery_trade_ids()?;
                        reports.push(json!({"url":url,"unavailable":true}));
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            Ok(json!({"relays":reports}))
        }
        Command::SendTake { storage_id } => Ok(serde_json::to_value(
            purity_swap_runtime::dispatch_private_take(
                &mut journal,
                &assets,
                storage_id,
                &config.relay_urls,
                identity.as_deref().ok_or("identity key required")?,
            )?,
        )?),
        Command::SendAccepts => Ok(serde_json::to_value(
            purity_swap_runtime::dispatch_private_accepts(
                &mut journal,
                &assets,
                &order,
                &config.relay_urls,
                identity.as_deref().ok_or("identity key required")?,
            )?,
        )?),
        Command::ResumeAccept { storage_id } => Ok(
            json!({"trade_id":purity_swap_runtime::resume_local_accept(&mut journal,&assets,storage_id)?}),
        ),
        Command::Requeue {
            storage_id,
            event_id,
        } => Ok(json!({"changed":journal.requeue_negotiation(storage_id,event_id,now)?})),
        Command::Inspect { storage_id } => {
            journal.recovery_trade_ids()?;
            let state = journal.load(storage_id)?;
            let Some((revision, state)) = state else {
                return Ok(json!({"present":false}));
            };
            if !matches!(
                state["kind"].as_str(),
                Some(
                    "local_take_v1" | "order_inbox_v1" | "maker_order_v1" | "local_swap_secret_v1"
                )
            ) && state.get("signed_agreement_transcript").is_none()
            {
                return Err("record is not a negotiation or signed swap".into());
            }
            Ok(
                json!({"present":true,"revision":revision,"kind":state["kind"],"take":state["take"],"accept":state["accept"],"takes":state["takes"],"accepted":state["accepted"],"inventory":state["inventory"],"transcript":state["signed_agreement_transcript"],"ready_event":state["ready_event"],"peer_ready_event_id":state["peer_ready_event_id"],"initiator_secret_hash":state["initiator_secret"]["secret_hash"],"local_secret_hash":state["local_swap_secret"]["secret_hash"],"local_secret_storage_id":state["initiator_secret"]["storage_id"],"own_frozen":state.get("frozen_funding").is_some(),"funding_released":state["funding_released"]==true,"recovery_only":state["recovery_only"]==true,"pending_count":journal.pending(storage_id)?.len()}),
            )
        }
    }
}
fn main() {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let result = || -> Result<Value, Box<dyn std::error::Error>> {
        if args.len() != 2 || args[0] != "--config" {
            return Err(
                "usage: purity_swap_regtest_negotiator --config /absolute/config.json".into(),
            );
        }
        let config: Config = serde_json::from_slice(&read(Path::new(&args[1]), 32768)?)
            .map_err(|_| "invalid negotiator configuration")?;
        run(&config)
    };
    match result() {
        Ok(value) => println!("{value}"),
        Err(_) => {
            eprintln!("local negotiation rejected; check configuration, signed terms, deadlines and journal state");
            std::process::exit(1);
        }
    }
}
