#[path = "common/journal.rs"]
mod fixture_journal;

use bitcoin::{OutPoint, ScriptBuf};
use purity_chain_backends::{ElectrumBackend, LookupFailure, RegtestRuntimeProfile};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    observe_regtest_receipt, Journal, LocalMakerInventoryPolicy, RegtestSettlementReviewRequest,
    SqliteCheckpointStore,
};
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    path::Path,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("fixture mode required".into());
    }
    let mut input = Vec::new();
    io::stdin().take(65537).read_to_end(&mut input)?;
    if input.len() > 65536 {
        return Err("fixture too large".into());
    }
    let request: Value = serde_json::from_slice(&input)?;
    let checkpoint_injection = validate_checkpoint_request(&request)?;
    if request
        .get("pause_leg")
        .is_some_and(|v| v != "first" && v != "second")
    {
        return Err("fixture pause leg".into());
    }
    let path = Path::new(request["journal_path"].as_str().ok_or("journal")?);
    let checkpoint = Path::new(request["checkpoint_path"].as_str().ok_or("checkpoint")?);
    if !path.is_absolute() || !checkpoint.is_absolute() || !path.is_file() || !checkpoint.is_file()
    {
        return Err("existing guarded fixture required".into());
    }
    let key: [u8; 32] = std::fs::read(request["journal_key_path"].as_str().ok_or("key")?)?
        .try_into()
        .map_err(|_| "key size")?;
    if ![41, 42, 43].iter().any(|b| key == [*b; 32]) {
        return Err("public fixture key required".into());
    }
    let mut source = if checkpoint_injection {
        let byte = key[0];
        if byte == 43 {
            fixture_journal::open_with_public_key(&request, path, false, &key)?
        } else {
            let mut guarded_request = request.clone();
            guarded_request["public_fixture_journal_key_byte"] = json!(byte);
            fixture_journal::open(&guarded_request, path, false)?
        }
    } else {
        Journal::open_guarded(path, &key, SqliteCheckpointStore::open(checkpoint)?)?
    };
    let trade = request["trade_id"].as_str().ok_or("trade")?;
    let (_, state) = source.load(trade)?.ok_or("state")?;
    let context = &state["signed_agreement_transcript"]["order"]["payload"]["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().ok_or("asset")?,
        quote_asset_profile: context["quote_asset_profile"].as_str().ok_or("asset")?,
        base_chain_profile: context["base_chain_profile"].as_str().ok_or("chain")?,
        quote_chain_profile: context["quote_chain_profile"].as_str().ok_or("chain")?,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&source, trade, &assets)?;
    let value = &state["signed_agreement_transcript"]["order"];
    let order = purity_wire::verify(
        &purity_wire::canonical(value)?,
        purity_wire::VerifyTime {
            now: purity_wire::uint(&value["created_at"])?,
            future_tolerance: 0,
        },
    )?;
    let mut backends = Vec::new();
    for name in ["purity", "bitcoin"] {
        let data = &request["backends"][name];
        if !data.as_object().is_some_and(|fields| {
            fields.len() == 2
                && fields.contains_key("electrum_url")
                && fields.contains_key("profile_path")
        }) {
            return Err("Electrum backend configuration required".into());
        }
        let profile = RegtestRuntimeProfile::parse(&std::fs::read(
            data["profile_path"].as_str().ok_or("profile")?,
        )?)?;
        if profile.chain().as_str() != name {
            return Err("chain profile binding".into());
        }
        backends.push(ElectrumBackend::from_runtime_profile(
            data["electrum_url"].as_str().ok_or("Electrum URL")?,
            &profile,
        )?);
    }
    let policy: LocalMakerInventoryPolicy = serde_json::from_value(request["policy"].clone())?;
    if !policy.is_valid() {
        return Err("policy".into());
    }
    let select = |profile: &str| -> Result<&ElectrumBackend, Box<dyn std::error::Error>> {
        backends
            .iter()
            .find(|backend| backend.bound_runtime_profile_id() == profile)
            .ok_or("backend".into())
    };
    let review_request = RegtestSettlementReviewRequest {
        agreement: &agreement,
        first_outpoint: request["first_outpoint"]
            .as_str()
            .ok_or("outpoint")?
            .parse::<OutPoint>()?,
        second_outpoint: request["second_outpoint"]
            .as_str()
            .ok_or("outpoint")?
            .parse::<OutPoint>()?,
        first_backend: select(&agreement.validated().first().chain_profile)?,
        second_backend: select(&agreement.validated().second().chain_profile)?,
        policy: &policy.settlement,
        recent_reorg_depth: policy.recent_reorg_depth,
        clock_uncertainty_seconds: policy.clock_uncertainty_seconds,
    };
    if let Some(value) = request.get("peer_proposal") {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs();
        let peer = purity_wire::verify(
            &purity_wire::canonical(value)?,
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )?;
        purity_swap_runtime::record_peer_receipt_proposal(&mut source, &agreement, &peer, now)?;
    }
    let temporary = tempfile::tempdir()?;
    let mut restored;
    let journal = if request["recovery_copy"] == true {
        let package = source.export_recovery(trade, &[59; 32])?;
        restored = Journal::create_guarded(
            &temporary.path().join("restored.sqlite"),
            &[42; 32],
            SqliteCheckpointStore::open(&temporary.path().join("checkpoint.sqlite"))?,
        )?;
        restored.import_recovery(&package, &[59; 32])?;
        &mut restored
    } else {
        &mut source
    };
    if let Some(leg) = request["pause_leg"].as_str() {
        let (revision, mut state) = journal.load(trade)?.ok_or("state")?;
        state["watch_reorg_pending"][leg] = true.into();
        state["settlement_observation_fault"][leg] = true.into();
        journal.commit(trade, revision, &state, &[])?;
    }
    let digest = |v: &Value| purity_wire::digest("Purity/RegtestReceiptFixture/v1", v);
    let before = journal.load(trade)?.ok_or("state")?;
    let before_outbox = digest(&serde_json::to_value(journal.pending(trade)?)?)?;
    let before_non_public_outbox = digest(&serde_json::to_value(
        journal
            .pending(trade)?
            .into_iter()
            .filter(|a| a.payload["type"] != "TRADE_RECEIPT")
            .collect::<Vec<_>>(),
    )?)?;
    let before_ordinary_outbox = digest(&serde_json::to_value(
        journal
            .pending(trade)?
            .into_iter()
            .filter(|a| a.payload["type"] != "RECEIPT_PROPOSE")
            .collect::<Vec<_>>(),
    )?)?;
    let observe_approval_boundary = |config: &Value| {
        let backend = match config["advance_leg"].as_str() {
            Some("first") => review_request.first_backend,
            Some("second") => review_request.second_backend,
            Some(_) => return false,
            None => return true,
        };
        let Ok((_, tip)) = backend.tip_position() else {
            return false;
        };
        // Fixture transports use this reserved script query to change the tip at approval.
        let marker = ScriptBuf::from_bytes([&[0x00, 0x20][..], &[0xab; 32]].concat());
        matches!(
            backend.confirmed_script_history(&marker, 1, tip.block_hash()),
            Ok(_) | Err(LookupFailure::Stale)
        )
    };
    let mut approval_calls = 0;
    let mut publication_callbacks = Vec::new();
    let publication_mode = request.get("publication").is_some();
    let proposal_mode = request.get("proposal").is_some();
    let public_mode = request.get("public_receipt").is_some();
    let result = if let Some(config) = request.get("publication") {
        match config["operation"]
            .as_str()
            .ok_or("publication operation")?
        {
            "queue" => match purity_swap_runtime::queue_public_trade_receipt(
                &review_request,
                &order,
                journal,
                |event, proof| {
                    approval_calls += 1;
                    if !observe_approval_boundary(config) {
                        return false;
                    }
                    config["approve"] == true
                        && config["expected_event_id"] == event.id()
                        && config["expected_receipt_id"] == proof.receipt_id()
                },
            ) {
                Ok(event) => json!({"queued_public_event":event.value()}),
                Err(error) => json!({"error":format!("{error:?}")}),
            },
            "dispatch" => match purity_swap_runtime::dispatch_pending_public_trade_receipt(
                &review_request,
                &order,
                journal,
                |event| {
                    publication_callbacks.push(event.clone());
                    if config["exit_before_ack"] == true {
                        println!(
                            "{}",
                            json!({"publication_callback_event":event,"exit_before_ack":true})
                        );
                        use std::io::Write;
                        std::io::stdout().flush().expect("fixture output");
                        std::process::exit(79);
                    }
                    config["accept"] == true
                },
            ) {
                Ok(status) => json!({"publication_status":format!("{status:?}")}),
                Err(error) => json!({"error":format!("{error:?}")}),
            },
            "relay_dispatch" => {
                let urls: Vec<String> = serde_json::from_value(config["relay_urls"].clone())?;
                match purity_swap_runtime::dispatch_public_trade_receipt_via_relays(
                    &review_request,
                    &order,
                    journal,
                    &urls,
                ) {
                    Ok(report) => json!({"relay_transport":report}),
                    Err(error) => json!({"error":format!("{error:?}")}),
                }
            }
            "generic" => {
                let id = config["expected_event_id"]
                    .as_str()
                    .ok_or("public event ID")?;
                let result = journal.with_pending_action(trade, id, |action| {
                    publication_callbacks.push(action.payload["event"].clone());
                    true
                })?;
                json!({"generic_result":result})
            }
            _ => return Err("publication operation".into()),
        }
    } else if let Some(config) = request.get("receipt_transport") {
        let scalar = config["identity_scalar"]
            .as_u64()
            .ok_or("fixture identity")?;
        if !(1..=3).contains(&scalar) {
            return Err("public fixture identity required".into());
        }
        let mut identity = [0; 32];
        identity[31] = scalar as u8;
        let urls: Vec<String> = serde_json::from_value(config["relay_urls"].clone())?;
        match purity_swap_runtime::dispatch_private_relay_control(
            journal,
            &assets,
            trade,
            purity_swap_runtime::PrivateControlKind::ReceiptPropose,
            &urls,
            &identity,
        ) {
            Ok(report) => json!({"transport":report}),
            Err(error) => json!({"error":format!("{error:?}")}),
        }
    } else if let Some(config) = request.get("receipt_inbox") {
        let scalar = config["mailbox_scalar"].as_u64().ok_or("fixture mailbox")?;
        if !(21..=23).contains(&scalar) {
            return Err("public fixture mailbox required".into());
        }
        let mut mailbox = [0; 32];
        mailbox[31] = scalar as u8;
        match purity_swap_runtime::poll_private_relay_inbox(
            journal,
            &assets,
            trade,
            config["relay_url"].as_str().ok_or("relay URL")?,
            &mailbox,
            64,
        ) {
            Ok(report) => json!({"inbox":report}),
            Err(error) => json!({"error":format!("{error:?}")}),
        }
    } else if public_mode {
        let config = &request["public_receipt"];
        let scalar = config["identity_scalar"]
            .as_u64()
            .ok_or("fixture identity")?;
        if !(1..=3).contains(&scalar) {
            return Err("public fixture identity required".into());
        }
        let mut identity = [0; 32];
        identity[31] = scalar as u8;
        match purity_swap_runtime::prepare_public_trade_receipt(
            &review_request,
            &order,
            journal,
            &identity,
            config["lifetime_seconds"].as_u64().ok_or("lifetime")?,
            |proof| {
                approval_calls += 1;
                if !observe_approval_boundary(config) {
                    return false;
                }
                config["approve"] == true && config["expected_receipt_id"] == proof.receipt_id()
            },
        ) {
            Ok(event) => json!({"public_event":event.value()}),
            Err(error) => json!({"error":format!("{error:?}")}),
        }
    } else if proposal_mode {
        let config = &request["proposal"];
        let scalar = config["identity_scalar"]
            .as_u64()
            .ok_or("fixture identity")?;
        if !(1..=3).contains(&scalar) {
            return Err("public fixture identity required".into());
        }
        let mut identity = [0; 32];
        identity[31] = scalar as u8;
        let result = purity_swap_runtime::prepare_local_receipt_proposal(
            &review_request,
            &order,
            journal,
            &identity,
            config["lifetime_seconds"].as_u64().ok_or("lifetime")?,
            |proof| {
                approval_calls += 1;
                if !observe_approval_boundary(config) {
                    return false;
                }
                config["approve"] == true && config["expected_receipt_id"] == proof.receipt_id()
            },
        );
        match result {
            Ok(event) => json!({"proposal_event":event.value()}),
            Err(error) => json!({"error":format!("{error:?}")}),
        }
    } else {
        match observe_regtest_receipt(&review_request, &order, journal) {
            Ok(proof) => {
                json!({"receipt_body":proof.body(),"receipt_id":proof.receipt_id(),"review":proof.review()})
            }
            Err(error) => json!({"error":format!("{error:?}")}),
        }
    };
    let after = journal.load(trade)?.ok_or("state")?;
    let mut before_base = before.1.clone();
    before_base
        .as_object_mut()
        .unwrap()
        .remove("local_receipt_proposals");
    let mut after_base = after.1.clone();
    after_base
        .as_object_mut()
        .unwrap()
        .remove("local_receipt_proposals");
    let receipt = result;
    let mut before_public = before.1.clone();
    before_public
        .as_object_mut()
        .unwrap()
        .remove("local_public_receipts");
    let mut after_public = after.1.clone();
    after_public
        .as_object_mut()
        .unwrap()
        .remove("local_public_receipts");
    let mut before_publication = before.1.clone();
    before_publication
        .as_object_mut()
        .unwrap()
        .remove("public_receipt_publications");
    let mut after_publication = after.1.clone();
    after_publication
        .as_object_mut()
        .unwrap()
        .remove("public_receipt_publications");
    println!(
        "{}",
        json!({"scope":"live-regtest-receipt-candidate-v1","receipt":receipt,
        "revision_before":before.0,"revision_after":after.0,
        "state_before":digest(&before.1)?,"state_after":digest(&after.1)?,
        "outbox_before":before_outbox,"outbox_after":digest(&serde_json::to_value(journal.pending(trade)?)?)?,
        "state_without_local_proposals_before":digest(&before_base)?,"state_without_local_proposals_after":digest(&after_base)?,
        "ordinary_outbox_before":before_ordinary_outbox,"ordinary_outbox_after":digest(&serde_json::to_value(journal.pending(trade)?.into_iter().filter(|a|a.payload["type"]!="RECEIPT_PROPOSE").collect::<Vec<_>>())?)?,
        "recovery_only":after.1["recovery_only"],"watch_reorg_pending":after.1["watch_reorg_pending"],
        "signing_or_publication":proposal_mode||public_mode||publication_mode,"public_receipt_signing_or_publication":public_mode||publication_mode,
        "public_signature_requested":public_mode,"public_publication_requested":publication_mode,
        "publication_callback_events":publication_callbacks,
        "public_receipt_publications":after.1["public_receipt_publications"],
        "pending_public_receipts":journal.pending(trade)?.into_iter().filter(|a|a.payload["type"]=="TRADE_RECEIPT").collect::<Vec<_>>(),
        "non_public_outbox_before":before_non_public_outbox,"non_public_outbox_after":digest(&serde_json::to_value(journal.pending(trade)?.into_iter().filter(|a|a.payload["type"]!="TRADE_RECEIPT").collect::<Vec<_>>())?)?,
        "latest_public_receipt_unacked":after.1["local_public_receipts"].as_array().and_then(|r|r.last()).and_then(|r|r["event"]["event_id"].as_str()).map(|id|journal.has_unacked_action(trade,id)).transpose()?,
        "state_without_publications_before":digest(&before_publication)?,"state_without_publications_after":digest(&after_publication)?,
        "local_public_receipts":after.1["local_public_receipts"],
        "state_without_public_receipts_before":digest(&before_public)?,"state_without_public_receipts_after":digest(&after_public)?,
        "inner_proposal_creation_requested":proposal_mode,"private_transport_requested":request.get("receipt_transport").is_some(),
        "approval_calls":approval_calls,
        "local_receipt_proposals":after.1["local_receipt_proposals"],
        "peer_receipt_proposals":after.1["peer_receipt_proposals"],
        "peer_public_receipts":after.1["peer_public_receipts"],
        "relay_inbox_cursors":after.1["relay_inbox_cursors"],
        "latest_proposal_unacked":after.1["local_receipt_proposals"].as_array().and_then(|r|r.last()).and_then(|r|r["event"]["event_id"].as_str()).map(|id|journal.has_unacked_action(trade,id)).transpose()?,
        "pending_proposals":journal.pending(trade)?.iter().filter(|a|a.payload["type"]=="RECEIPT_PROPOSE").collect::<Vec<_>>()})
    );
    Ok(())
}

fn validate_checkpoint_request(request: &Value) -> Result<bool, &'static str> {
    if ![
        "checkpoint_exit_phase",
        "crash_after_state_commit_once",
        "crash_after_state_commit_count",
    ]
    .iter()
    .any(|name| request.get(name).is_some())
    {
        return Ok(false);
    }
    if !matches!(
        request["checkpoint_exit_phase"].as_str(),
        Some("before_prepare" | "after_prepare" | "after_state_commit" | "after_finish")
    ) || !match (
        request.get("crash_after_state_commit_once"),
        request.get("crash_after_state_commit_count"),
    ) {
        (Some(Value::Bool(true)), None) => true,
        (None, Some(value)) => value.as_u64() == Some(1),
        _ => false,
    } {
        return Err("receipt checkpoint requires an explicit phase and exactly one commit");
    }
    if [
        "peer_proposal",
        "recovery_copy",
        "pause_leg",
        "receipt_inbox",
        "receipt_transport",
        "public_fixture_journal_key_byte",
    ]
    .iter()
    .any(|name| request.get(name).is_some())
        || ["proposal", "public_receipt", "publication"]
            .iter()
            .filter(|name| request.get(**name).is_some())
            .count()
            != 1
    {
        return Err("receipt checkpoint requires one isolated write");
    }
    let config = if let Some(config) = request.get("publication") {
        match config["operation"].as_str() {
            Some("queue") if config["approve"] == true => config,
            Some("dispatch") if config["accept"] == true => config,
            Some("relay_dispatch")
                if config["relay_urls"].as_array().is_some_and(|urls| {
                    !urls.is_empty()
                        && urls.len() <= 4
                        && urls.iter().all(|url| {
                            url.as_str().is_some_and(|url| {
                                url.starts_with("ws://127.0.0.1:")
                                    && purity_swap_runtime::valid_private_relay_url(url)
                            })
                        })
                        && urls
                            .iter()
                            .filter_map(Value::as_str)
                            .collect::<std::collections::BTreeSet<_>>()
                            .len()
                            == urls.len()
                }) =>
            {
                config
            }
            _ => return Err("receipt checkpoint requires an approved queue or accepted callback"),
        }
    } else {
        let config = request
            .get("proposal")
            .or_else(|| request.get("public_receipt"))
            .unwrap();
        if config["approve"] != true {
            return Err("receipt checkpoint requires an approved signature");
        }
        config
    };
    if config.get("advance_leg").is_some() || config.get("exit_before_ack").is_some() {
        return Err("receipt checkpoint cannot mix other fault boundaries");
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn receipt_checkpoint_admission_binds_one_explicit_write() {
        for operation in [
            json!({"publication":{"operation":"relay_dispatch","relay_urls":["ws://127.0.0.1:1234/ws","ws://127.0.0.1:1235/ws"]}}),
            json!({"proposal":{"approve":true}}),
            json!({"public_receipt":{"approve":true}}),
            json!({"publication":{"operation":"queue","approve":true}}),
            json!({"publication":{"operation":"dispatch","accept":true}}),
        ] {
            for phase in [
                "before_prepare",
                "after_prepare",
                "after_state_commit",
                "after_finish",
            ] {
                let mut request = operation.clone();
                request["checkpoint_exit_phase"] = json!(phase);
                request["crash_after_state_commit_once"] = json!(true);
                assert_eq!(validate_checkpoint_request(&request), Ok(true));
            }
        }
        assert_eq!(validate_checkpoint_request(&json!({})), Ok(false));
    }
    #[test]
    fn receipt_checkpoint_rejects_ambiguous_or_side_effecting_requests() {
        let valid = json!({"publication":{"operation":"queue","approve":true},
            "checkpoint_exit_phase":"after_prepare","crash_after_state_commit_once":true});
        for patch in [
            json!({"checkpoint_exit_phase":"unknown"}),
            json!({"checkpoint_exit_phase":null}),
            json!({"crash_after_state_commit_once":false}),
            json!({"crash_after_state_commit_count":2}),
            json!({"peer_proposal":{}}),
            json!({"recovery_copy":false}),
            json!({"pause_leg":"first"}),
            json!({"receipt_inbox":{}}),
            json!({"receipt_transport":{}}),
            json!({"proposal":{"approve":true}}),
            json!({"public_fixture_journal_key_byte":42}),
            json!({"publication":{"operation":"relay_dispatch"}}),
            json!({"publication":{"operation":"queue","approve":false}}),
            json!({"publication":{"operation":"dispatch","accept":true,"exit_before_ack":true}}),
            json!({"publication":{"operation":"queue","approve":true,"advance_leg":"first"}}),
        ] {
            let mut bad = valid.clone();
            bad.as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert!(validate_checkpoint_request(&bad).is_err(), "{bad}");
        }
        let mut missing = valid.clone();
        missing
            .as_object_mut()
            .unwrap()
            .remove("checkpoint_exit_phase");
        assert!(validate_checkpoint_request(&missing).is_err());
        let mut count = valid;
        count
            .as_object_mut()
            .unwrap()
            .remove("crash_after_state_commit_once");
        count["crash_after_state_commit_count"] = json!(1);
        assert_eq!(validate_checkpoint_request(&count), Ok(true));
    }
}
