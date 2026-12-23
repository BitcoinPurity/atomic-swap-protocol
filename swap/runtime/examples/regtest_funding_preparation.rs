#[path = "common/dispatch_gate.rs"]
mod fixture_gate;
#[path = "common/journal.rs"]
mod fixture_journal;

use bitcoin::{
    secp256k1::{Secp256k1, SecretKey},
    BlockHash, OutPoint, PublicKey, Txid,
};
use purity_chain_backends::{
    ElectrumBackend, FundingAncestorLocator, FundingInputLocator, RegtestRuntimeProfile,
    RegtestScriptSource,
};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits};
use purity_swap_runtime::{
    prepare_regtest_funding_with_quote, queue_regtest_frozen_funding,
    record_peer_first_funding_notice, record_peer_ready, Action, FundingPreparationRequest,
    FundingPreparationStatus, LocalFundingPreparationPolicy, LocalFundingQueuePolicy,
    OwnedFundingInput,
};
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    path::Path,
    str::FromStr,
    time::{SystemTime, UNIX_EPOCH},
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let mut input = String::new();
    io::stdin().take(1_000_000).read_to_string(&mut input)?;
    let request: Value = serde_json::from_str(&input)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let events: Value = serde_json::from_str(&std::fs::read_to_string(std::env::var(
        "PURITY_REGTEST_EVENTS_PATH",
    )?)?)?;
    let verify = |value: &Value, at| {
        purity_wire::verify(
            &serde_json::to_vec(value)?,
            purity_wire::VerifyTime {
                now: at,
                future_tolerance: 0,
            },
        )
        .map_err(Box::<dyn std::error::Error>::from)
    };
    let order = verify(
        &events[0]["event"],
        purity_wire::uint(&events[0]["event"]["created_at"])?,
    )?;
    let take = verify(
        &events[1]["event"],
        purity_wire::uint(&events[1]["event"]["created_at"])?,
    )?;
    let accept = verify(
        &events[2]["event"],
        purity_wire::uint(&events[2]["event"]["created_at"])?,
    )?;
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
    let terms = agreement.validated();
    let leg = request["leg"].as_str().ok_or("leg required")?;
    if !["first", "second"].contains(&leg) {
        return Err("invalid leg".into());
    }
    let first = leg == "first";
    let own = if first { terms.first() } else { terms.second() };
    let local = verify(&events[if first { 6 } else { 7 }]["event"], now)?;
    let peer = verify(&events[if first { 7 } else { 6 }]["event"], now)?;
    let backend = |field: &str| -> Result<ElectrumBackend, Box<dyn std::error::Error>> {
        let data = &request[field];
        let profile = RegtestRuntimeProfile::parse(&std::fs::read(
            data["profile_path"]
                .as_str()
                .ok_or("Electrum profile required")?,
        )?)?;
        let endpoint = data["electrum_url"]
            .as_str()
            .ok_or("Electrum URL required")?;
        Ok(ElectrumBackend::from_runtime_profile(endpoint, &profile)?)
    };
    let first_backend = backend("first_backend")?;
    let second_backend = backend("second_backend")?;
    let journal_path = Path::new(request["journal_path"].as_str().ok_or("journal path")?);
    let initialize = request["initialize"] == true;
    let mut journal = fixture_journal::open(&request, journal_path, initialize)?;
    if initialize {
        let first_path = first_backend
            .observe_regtest_headers_at(&terms.first().chain_profile, &[0])
            .map_err(|_| "first header proof unavailable")?;
        let second_path = second_backend
            .observe_regtest_headers_at(&terms.second().chain_profile, &[0])
            .map_err(|_| "second header proof unavailable")?;
        journal.commit(terms.trade_id(),0,&json!({
            "ready_sent":true,"ready_event_id":local.id(),"ready_event":local.value(),
            "watch_installed":true,"recovery_only":false,
            "watch_plan":{"agreement_id":terms.agreement_id(),
                "first":{"chain_profile":terms.first().chain_profile,
                    "script_pubkey":hex::encode(terms.first().htlc.script_pubkey().as_bytes()),
                    "from_height":"0","from_block_hash":first_path.block_hash_at(0).ok_or("genesis")?.to_string()},
                "second":{"chain_profile":terms.second().chain_profile,
                    "script_pubkey":hex::encode(terms.second().htlc.script_pubkey().as_bytes()),
                    "from_height":"0","from_block_hash":second_path.block_hash_at(0).ok_or("genesis")?.to_string()}},
            "signed_agreement_transcript":{"version":"1","verified_at_utc":purity_wire::uint(&accept.value()["created_at"])?.to_string(),
                "future_tolerance_seconds":"0","order":order.value(),"take":take.value(),"accept":accept.value()},
        }),&[Action {id:local.id().into(),payload:json!({"type":"READY","event":local.value()})}])?;
        record_peer_ready(&mut journal, &agreement, &peer, now)?;
        if !first {
            let notice = verify(&request["first_notice"], now)?;
            record_peer_first_funding_notice(&mut journal, &agreement, &notice, now)?;
        }
    }
    let locators = request["locators"]
        .as_array()
        .ok_or("locators required")?
        .iter()
        .map(|value| {
            Ok(FundingInputLocator {
                outpoint: OutPoint::from_str(value["outpoint"].as_str().ok_or("outpoint")?)?,
                root_txid: Txid::from_str(value["root_txid"].as_str().ok_or("root txid")?)?,
                root_height: value["root_height"].as_u64().ok_or("root height")?,
                root_vout: u32::try_from(value["root_vout"].as_u64().ok_or("root vout")?)?,
                intended_root_block: BlockHash::from_str(
                    value["intended_root_block"].as_str().ok_or("root block")?,
                )?,
                opposite_root_block: BlockHash::from_str(
                    value["opposite_root_block"].as_str().ok_or("other block")?,
                )?,
                steps: value.get("steps").map_or(Ok(vec![]), |steps| {
                    let steps = steps.as_array().ok_or("ancestor steps")?;
                    if steps.len() > 128 {
                        return Err("ancestor step limit".into());
                    }
                    steps
                        .iter()
                        .map(|step| {
                            Ok(FundingAncestorLocator {
                                txid: Txid::from_str(
                                    step["txid"].as_str().ok_or("ancestor txid")?,
                                )?,
                                block_hash: BlockHash::from_str(
                                    step["block_hash"].as_str().ok_or("ancestor block")?,
                                )?,
                                height: step["height"].as_u64().ok_or("ancestor height")?,
                                next_output_vout: u32::try_from(
                                    step["next_output_vout"].as_u64().ok_or("ancestor output")?,
                                )?,
                            })
                        })
                        .collect::<Result<Vec<_>, Box<dyn std::error::Error>>>()
                })?,
            })
        })
        .collect::<Result<Vec<_>, Box<dyn std::error::Error>>>()?;
    let mut owner_key = [0u8; 32];
    owner_key[31] = if own.chain_profile == limits.base_chain_profile {
        10
    } else {
        20
    };
    let owner = PublicKey::new(SecretKey::from_slice(&owner_key)?.public_key(&Secp256k1::new()));
    let signing_keys = match request.get("input_scalars") {
        None => vec![owner_key; locators.len()],
        Some(value) => {
            let scalars = value.as_array().ok_or("input scalars")?;
            if scalars.len() != locators.len() || !(1..=16).contains(&scalars.len()) {
                return Err("input scalar count".into());
            }
            scalars
                .iter()
                .map(|value| {
                    let scalar = value.as_u64().ok_or("public test scalar")?;
                    if ![10, 20, 50, 60].contains(&scalar) {
                        return Err("unknown public test scalar".into());
                    }
                    let mut key = [0; 32];
                    key[31] = scalar as u8;
                    Ok(key)
                })
                .collect::<Result<Vec<_>, Box<dyn std::error::Error>>>()?
        }
    };
    let keys = signing_keys
        .iter()
        .map(|key| {
            Ok(PublicKey::new(
                SecretKey::from_slice(key)?.public_key(&Secp256k1::new()),
            ))
        })
        .collect::<Result<Vec<_>, bitcoin::secp256k1::Error>>()?;
    let policy: LocalFundingPreparationPolicy = serde_json::from_value(request["policy"].clone())?;
    let before = journal.load(terms.trade_id())?.ok_or("state missing")?.0;
    let mut signer_calls = 0;
    if matches!(request["operation"].as_str(), Some("inspect" | "poll")) {
        if request["operation"] == "poll" {
            purity_swap_runtime::poll_both_regtest_watches(
                &mut journal,
                &agreement,
                &first_backend,
                &second_backend,
                128,
            )?;
        }
        let (revision, state) = journal.load(terms.trade_id())?.ok_or("state missing")?;
        let pending = journal.pending(terms.trade_id())?;
        println!(
            "{}",
            json!({"result":{"Ok":"Inspected"},"before_revision":before,
            "revision":revision,"signer_calls":0,"frozen_funding":state["frozen_funding"],
            "funding_input_locators":state["funding_input_locators"],
            "funding_released":state["funding_released"]==true,
            "pending_funds":pending.iter().filter(|action|action.payload["type"]=="BROADCAST_FUNDING").count(),
            "staged_at_utc":state["staged_at_utc"],"watch_cursors":state["watch_cursors"],
            "watch_reorg_pending":state["watch_reorg_pending"]})
        );
        return Ok(());
    }
    if request["operation"] == "queue" {
        if request["catch_up"] == true {
            purity_swap_runtime::poll_both_regtest_watches(
                &mut journal,
                &agreement,
                &first_backend,
                &second_backend,
                128,
            )?;
        }
        let policy = LocalFundingQueuePolicy {
            inputs: locators
                .iter()
                .zip(&keys)
                .map(|(locator, key)| OwnedFundingInput {
                    outpoint: locator.outpoint,
                    pubkey: *key,
                })
                .collect(),
            change_pubkey: owner,
            risk: policy.risk,
        };
        let result = queue_regtest_frozen_funding(
            &mut journal,
            &agreement,
            (&first_backend, &second_backend),
            &policy,
        );
        let (revision, state) = journal.load(terms.trade_id())?.ok_or("state missing")?;
        let pending = journal.pending(terms.trade_id())?;
        println!(
            "{}",
            json!({"result":result.map_err(|error|error.to_string()),"before_revision":before,
            "revision":revision,"frozen_funding":state["frozen_funding"],"funding_released":state["funding_released"]==true,
            "pending_funds":pending.iter().filter(|action|action.payload["type"]=="BROADCAST_FUNDING").count(),
            "funding_actions":pending.iter().filter(|action|action.payload["type"]=="BROADCAST_FUNDING").map(|action|&action.payload).collect::<Vec<_>>(),
            "watch_reorg_pending":state["watch_reorg_pending"],"staged_at_utc":state["staged_at_utc"],
            "watch_cursors":state["watch_cursors"]})
        );
        return Ok(());
    }
    let result = prepare_regtest_funding_with_quote(
        &mut journal,
        &agreement,
        (&first_backend, &second_backend),
        FundingPreparationRequest {
            locators: &locators,
            input_pubkeys: &keys,
            change_pubkey: owner,
            policy,
        },
        |intent, unsigned, index| {
            signer_calls += 1;
            let signatures =
                purity_swap::sign_funding(intent, unsigned, &signing_keys, &owner_key)?;
            fixture_gate::wait_for_fixture_signal(&request)
                .map_err(|_| purity_swap::Error::Contract)?;
            Ok(signatures[index])
        },
    );
    if request["crash_after_freeze"] == true
        && matches!(result, Ok(FundingPreparationStatus::Frozen { .. }))
    {
        std::process::exit(90);
    }
    let (revision, state) = journal.load(terms.trade_id())?.ok_or("state missing")?;
    let pending_funds = journal
        .pending(terms.trade_id())?
        .iter()
        .filter(|action| {
            action.payload["type"]
                .as_str()
                .is_some_and(|kind| kind.starts_with("BROADCAST_"))
        })
        .count();
    println!(
        "{}",
        json!({"result":result.map_err(|error|error.to_string()),"signer_calls":signer_calls,
        "before_revision":before,"revision":revision,"funding_released":state["funding_released"] == true,
        "pending_funds":pending_funds,"frozen_funding":state["frozen_funding"],
        "watch_reorg_pending":state["watch_reorg_pending"],"funding_input_locators":state["funding_input_locators"],
        "staged_at_utc":state["staged_at_utc"]})
    );
    Ok(())
}
