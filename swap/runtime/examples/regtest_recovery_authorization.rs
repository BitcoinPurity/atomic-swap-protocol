use bitcoin::secp256k1::{Keypair, Message, Secp256k1, SecretKey};
use purity_chain_backends::{ChainKind, ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    authorize_regtest_recovery, poll_durable_regtest_watches,
    prepare_regtest_recovery_authorization, Journal, RegtestRecoveryAuthorizationRequest,
    RegtestRecoveryKeyProof, RegtestRecoveryRole, SqliteCheckpointStore,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read},
    os::unix::fs::PermissionsExt,
    path::Path,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let mut input = String::new();
    io::stdin().take(65536).read_to_string(&mut input)?;
    let request: Value = serde_json::from_str(&input)?;
    let config = &request["config"];
    let journal_path = Path::new(config["journal_path"].as_str().ok_or("journal required")?);
    let checkpoint_path = Path::new(
        config["checkpoint_path"]
            .as_str()
            .ok_or("checkpoint required")?,
    );
    let key_path = Path::new(config["journal_key_path"].as_str().ok_or("key required")?);
    let metadata = fs::symlink_metadata(key_path)?;
    if !journal_path.is_absolute()
        || !checkpoint_path.is_absolute()
        || !key_path.is_absolute()
        || !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.permissions().mode() & 0o077 != 0
    {
        return Err("private local fixture paths required".into());
    }
    let raw_key = Zeroizing::new(fs::read(key_path)?);
    let key = Zeroizing::new(<[u8; 32]>::try_from(raw_key.as_slice()).map_err(|_| "invalid key")?);
    let mut journal = Journal::open_guarded(
        journal_path,
        &key,
        SqliteCheckpointStore::open(checkpoint_path)?,
    )?;
    let trade = request["trade_id"].as_str().ok_or("trade required")?;
    if request["operation"] == "provenance_probe" {
        let target = Path::new(
            request["target_journal_path"]
                .as_str()
                .ok_or("target journal")?,
        );
        let checkpoint = Path::new(
            request["target_checkpoint_path"]
                .as_str()
                .ok_or("target checkpoint")?,
        );
        if !target.is_absolute()
            || !checkpoint.is_absolute()
            || target.exists()
            || checkpoint.exists()
            || target == journal_path
            || checkpoint == checkpoint_path
            || target == checkpoint
        {
            return Err("fresh distinct absolute fixture targets required".into());
        }
        let before = journal.load(trade)?.ok_or("source trade")?;
        let pending = journal.pending(trade)?;
        let package = journal.export_recovery(trade, &[59; 32])?;
        let mut authenticated =
            Journal::create_guarded(target, &key, SqliteCheckpointStore::open(checkpoint)?)?;
        let wrong_key_rejected = authenticated.import_recovery(&package, &[60; 32]).is_err();
        let wrong_key_empty =
            authenticated.load(trade)?.is_none() && authenticated.pending(trade)?.is_empty();
        authenticated.import_recovery(&package, &[59; 32])?;
        let mut expected = before.1.clone();
        expected["recovery_only"] = true.into();
        expected["restored_revision"] = before.0.into();
        expected["recovery_pending_actions"] = serde_json::to_value(&pending)?;
        let imported = authenticated.load(trade)?.ok_or("imported trade")?;
        let mut claims = Vec::new();
        for (index, mode) in [
            "exact_source",
            "claim_flag",
            "without_flag",
            "without_revision",
            "without_pending",
            "without_markers",
        ]
        .iter()
        .enumerate()
        {
            let mut state = before.1.clone();
            if *mode != "exact_source" {
                state["recovery_only"] = true.into();
            }
            let fields: &[&str] = match *mode {
                "without_flag" => &["recovery_only"],
                "without_revision" => &["restored_revision"],
                "without_pending" => &["recovery_pending_actions"],
                "without_markers" => &[
                    "recovery_only",
                    "restored_revision",
                    "recovery_pending_actions",
                ],
                _ => &[],
            };
            for field in fields {
                state.as_object_mut().ok_or("state")?.remove(*field);
            }
            let claim_path = target.with_extension(format!("claim-{index}.sqlite"));
            let claim_checkpoint = checkpoint.with_extension(format!("claim-{index}.sqlite"));
            if claim_path.exists() || claim_checkpoint.exists() {
                return Err("fresh claim target required".into());
            }
            let mut proposed = Journal::create_guarded(
                &claim_path,
                &key,
                SqliteCheckpointStore::open(&claim_checkpoint)?,
            )?;
            let rejected = proposed.commit(trade, 0, &state, &[]).is_err();
            claims.push(json!({"mode":mode,"rejected":rejected,"target_empty":proposed.load(trade)?.is_none(),"pending":proposed.pending(trade)?.len()}));
        }
        let approval_fields = [
            "emergency_refunds",
            "emergency_first_redeem",
            "emergency_funding_cancel",
            "recovery_authorizations",
            "initiator_secret",
            "watch_risk_reviews",
            "settlement_risk_reviews",
            "second_redeem_publication",
            "local_funding_notice_event",
        ]
        .iter()
        .filter(|field| before.1.get(**field).is_some())
        .collect::<Vec<_>>();
        println!(
            "{}",
            json!({
                "wrong_key_rejected":wrong_key_rejected,"wrong_key_empty":wrong_key_empty,
                "authenticated_import_exact":imported.0==1 && imported.1==expected,
                "authenticated_pending":authenticated.pending(trade)?.len(),
                "source_preserved":journal.load(trade)?.ok_or("source")?==before && serde_json::to_value(journal.pending(trade)?)?==serde_json::to_value(&pending)?,
                "approval_fields": approval_fields,
                "claims":claims
            })
        );
        return Ok(());
    }
    if request["operation"] == "restore" {
        let package = journal.export_recovery(trade, &[59; 32])?;
        let target = Path::new(
            request["target_journal_path"]
                .as_str()
                .ok_or("target journal")?,
        );
        let checkpoint = Path::new(
            request["target_checkpoint_path"]
                .as_str()
                .ok_or("target checkpoint")?,
        );
        if !target.is_absolute()
            || !checkpoint.is_absolute()
            || target == journal_path
            || checkpoint == checkpoint_path
        {
            return Err("distinct absolute fixture targets required".into());
        }
        let mut restored =
            Journal::create_guarded(target, &key, SqliteCheckpointStore::open(checkpoint)?)?;
        restored.import_recovery(&package, &[59; 32])?;
        let (revision, state) = restored.load(trade)?.ok_or("restored trade")?;
        println!(
            "{}",
            json!({"revision":revision,"restored_revision":state["restored_revision"],
            "recovery_only":state["recovery_only"],"pending":restored.pending(trade)?.len(),
            "secret_exposure_possible":state["secret_exposure_possible"]==true,
            "encrypted_package":package.as_object().is_some_and(|fields|fields.len()==3 && fields.contains_key("ciphertext"))})
        );
        return Ok(());
    }
    let profiles = ["purity", "bitcoin"].map(|name| {
        RegtestRuntimeProfile::parse(&fs::read(
            config[name]["profile_path"]
                .as_str()
                .ok_or("profile path")?,
        )?)
        .map_err(Box::<dyn std::error::Error>::from)
    });
    let [base_profile, quote_profile] = profiles;
    let base_profile = base_profile?;
    let quote_profile = quote_profile?;
    if base_profile.chain() != ChainKind::Purity || quote_profile.chain() != ChainKind::Bitcoin {
        return Err("profile chain mismatch".into());
    }
    let base_asset: Value = serde_json::from_slice(&fs::read(
        config["base_asset_profile_path"]
            .as_str()
            .ok_or("base asset")?,
    )?)?;
    let quote_asset: Value = serde_json::from_slice(&fs::read(
        config["quote_asset_profile_path"]
            .as_str()
            .ok_or("quote asset")?,
    )?)?;
    if base_asset["chain_profile"] != base_profile.id()
        || quote_asset["chain_profile"] != quote_profile.id()
    {
        return Err("asset chain mismatch".into());
    }
    let base_id = purity_wire::digest("Purity/AssetProfile/v1", &base_asset)?;
    let quote_id = purity_wire::digest("Purity/AssetProfile/v1", &quote_asset)?;
    let assets = ApprovedAssetLimits {
        base_asset_profile: &base_id,
        quote_asset_profile: &quote_id,
        base_chain_profile: base_profile.id(),
        quote_chain_profile: quote_profile.id(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let make_backend = |name: &str, profile: &RegtestRuntimeProfile| {
        ElectrumBackend::from_runtime_profile(
            config[name]["electrum_url"]
                .as_str()
                .ok_or("Electrum URL required")?,
            profile,
        )
        .map_err(Box::<dyn std::error::Error>::from)
    };
    let base_backend = make_backend("purity", &base_profile)?;
    let quote_backend = make_backend("bitcoin", &quote_profile)?;
    let backends = [&base_backend, &quote_backend];
    let role: RegtestRecoveryRole = serde_json::from_value(request["role"].clone())?;
    let watches = poll_durable_regtest_watches(&mut journal, &assets, backends, 128)?;
    if watches.len() != 1 {
        return Err("single restored trade expected".into());
    }
    let review = prepare_regtest_recovery_authorization(&journal, trade, role, &assets, backends)?;
    let secp = Secp256k1::new();
    let scalar = |field: &str| -> Result<SecretKey, Box<dyn std::error::Error>> {
        let n = request[field]
            .as_u64()
            .filter(|n| (1..=255).contains(n))
            .ok_or("public fixture scalar required")?;
        let mut bytes = [0; 32];
        bytes[31] = n as u8;
        Ok(SecretKey::from_slice(&bytes)?)
    };
    let message = Message::from_digest(
        hex::decode(review.context())?
            .try_into()
            .map_err(|_| "context")?,
    );
    let mut proof = RegtestRecoveryKeyProof {
        identity_signature: secp
            .sign_schnorr_no_aux_rand(
                &message,
                &Keypair::from_secret_key(&secp, &scalar("identity_scalar")?),
            )
            .to_string(),
        first_signature: secp
            .sign_ecdsa(&message, &scalar("first_scalar")?)
            .to_string(),
        second_signature: secp
            .sign_ecdsa(&message, &scalar("second_scalar")?)
            .to_string(),
    };
    let mode = request["mode"].as_str().ok_or("mode")?;
    if mode == "writer_changed_before_authorization" {
        drop(journal);
        journal = Journal::open_guarded(
            journal_path,
            &key,
            SqliteCheckpointStore::open(checkpoint_path)?,
        )?;
    }
    if mode == "wrong_key" {
        proof.second_signature = secp
            .sign_ecdsa(&message, &scalar("first_scalar")?)
            .to_string();
    }
    let before = journal.load(trade)?.ok_or("trade")?;
    let callback_marker = request["callback_marker"].as_str().map(str::to_owned);
    let expected = before.1.clone();
    let result = authorize_regtest_recovery(
        &mut journal,
        &RegtestRecoveryAuthorizationRequest {
            trade_id: trade,
            role,
            assets: &assets,
            backends,
            review: &review,
            key_proof: &proof,
        },
        |_| {
            if let Some(marker) = callback_marker {
                fs::write(&marker, b"approval").expect("fixture callback marker");
                let until = Instant::now() + Duration::from_secs(15);
                let released = format!("{marker}.release");
                while !Path::new(&released).exists() && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(10));
                }
                assert!(
                    Path::new(&released).exists(),
                    "fixture callback release missing"
                );
            }
            mode != "deny"
        },
    );
    let after = journal.load(trade)?.ok_or("trade")?;
    let mut preserved = after.1.clone();
    preserved["recovery_only"] = expected["recovery_only"].clone();
    match expected.get("recovery_authorizations") {
        Some(value) => {
            preserved["recovery_authorizations"] = value.clone();
        }
        None => {
            preserved
                .as_object_mut()
                .ok_or("state")?
                .remove("recovery_authorizations");
        }
    }
    let status = match &result {
        Ok(Some(_)) => "authorized",
        Ok(None) => "not_approved",
        Err(_) => "rejected",
    };
    println!(
        "{}",
        json!({"status":status,"recovery_only":after.1["recovery_only"],
        "before_revision":before.0,"after_revision":after.0,"original_state_preserved":preserved==expected,
        "no_commit_on_rejection":status=="authorized" || before==after,
        "record":after.1["recovery_authorizations"].as_array().and_then(|rows|rows.last()),
        "context":review.context(),"pending_action_ids":journal.pending(trade)?.iter().map(|a|&a.id).collect::<Vec<_>>(),
        "isolated_pending_count":before.1["recovery_pending_actions"].as_array().map_or(0,Vec::len)})
    );
    Ok(())
}
