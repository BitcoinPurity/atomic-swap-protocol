#[cfg(feature = "regtest-fault-injection")]
#[allow(dead_code)]
#[path = "common/native_inventory_fault.rs"]
mod native_inventory_fault;
#[cfg(feature = "regtest-fault-injection")]
#[path = "common/recovery_authorization_fault.rs"]
mod recovery_authorization_fault;
#[cfg(feature = "regtest-fault-injection")]
#[path = "common/recovery_import_fault.rs"]
mod recovery_import_fault;
#[cfg(feature = "regtest-fault-injection")]
#[path = "common/recovery_initialization_fault.rs"]
mod recovery_initialization_fault;
#[cfg(feature = "regtest-fault-injection")]
#[path = "common/recovery_writer_fault.rs"]
mod recovery_writer_fault;

#[cfg(feature = "regtest-fault-injection")]
#[path = "common/recovery_export_fault.rs"]
mod recovery_export_fault;

use bitcoin::secp256k1::{Keypair, Message, Secp256k1, SecretKey};
use bitcoin::{PublicKey, ScriptBuf};
use purity_chain_backends::{ChainKind, ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    authorize_regtest_recovery, dispatch_regtest_emergency_first_redeem,
    dispatch_regtest_emergency_funding_cancel,
    dispatch_regtest_emergency_funding_cancel_with_replacement, dispatch_regtest_emergency_refund,
    dispatch_regtest_emergency_refund_with_replacement, poll_durable_regtest_watches,
    prepare_regtest_emergency_first_redeem, prepare_regtest_emergency_funding_cancel,
    prepare_regtest_emergency_funding_cancel_with_replacement, prepare_regtest_emergency_refund,
    prepare_regtest_emergency_refund_with_replacement, prepare_regtest_recovery_authorization,
    recover_signed_agreement_transcript, stage_regtest_emergency_first_redeem,
    stage_regtest_emergency_funding_cancel,
    stage_regtest_emergency_funding_cancel_with_replacement, stage_regtest_emergency_refund,
    stage_regtest_emergency_refund_with_replacement, CheckpointStore,
    EmergencyFundingCancelDispatchPolicy, Journal, LocalCancelFeePolicy,
    LocalRefundReplacementPolicy, RegtestRecoveryAuthorizationRequest, RegtestRecoveryKeyProof,
    RegtestRecoveryRole, SqliteCheckpointStore,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs,
    io::{self, BufRead, Read, Write},
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::mpsc,
    time::Duration,
};
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    config_version: String,
    journal_path: PathBuf,
    checkpoint_path: PathBuf,
    journal_key_path: PathBuf,
    command: Command,
    #[cfg(feature = "regtest-fault-injection")]
    public_regtest_recovery_fault: Option<recovery_authorization_fault::Config>,
    #[cfg(feature = "regtest-fault-injection")]
    public_regtest_import_fault: Option<recovery_import_fault::Config>,
    #[cfg(feature = "regtest-fault-injection")]
    public_regtest_initialization_fault: Option<recovery_initialization_fault::Config>,
    #[cfg(feature = "regtest-fault-injection")]
    public_regtest_writer_fault: Option<recovery_writer_fault::Config>,
    #[cfg(feature = "regtest-fault-injection")]
    public_regtest_writer_probe: Option<recovery_writer_fault::Probe>,
    #[cfg(feature = "regtest-fault-injection")]
    public_regtest_export_fault: Option<recovery_export_fault::Config>,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    Export {
        trade_id: String,
        package_path: PathBuf,
        backup_key_path: PathBuf,
    },
    Import {
        package_path: PathBuf,
        backup_key_path: PathBuf,
    },
    Inspect {
        trade_id: String,
    },
    /// Without pending_next, reports the interrupted commit; with it, releases it.
    ReleaseInterruptedCommit {
        pending_next: Option<String>,
    },
    Review {
        trade_id: String,
        role: RegtestRecoveryRole,
        chains: ChainConfig,
    },
    Authorize {
        trade_id: String,
        role: RegtestRecoveryRole,
        chains: ChainConfig,
        identity_key_path: PathBuf,
        first_key_path: PathBuf,
        second_key_path: PathBuf,
    },
    EmergencyFundingCancelReview {
        trade_id: String,
        chain: EmergencyChainConfig,
        fee_sat: u64,
        max_fee_sat: u64,
        min_fee_increment_sat: u64,
        return_script_pubkey: String,
    },
    EmergencyFundingCancelPrepare {
        trade_id: String,
        chain: EmergencyChainConfig,
        fee_sat: u64,
        max_fee_sat: u64,
        min_fee_increment_sat: u64,
        return_script_pubkey: String,
        input_key_paths: Vec<PathBuf>,
    },
    EmergencyFundingCancelDispatch {
        trade_id: String,
        chain: EmergencyChainConfig,
        max_fee_sat: u64,
        min_fee_increment_sat: u64,
    },
    EmergencyFundingCancelReplacementReview {
        trade_id: String,
        chain: EmergencyChainConfig,
        fee_sat: u64,
        max_fee_sat: u64,
        min_fee_increment_sat: u64,
    },
    EmergencyFundingCancelReplacementPrepare {
        trade_id: String,
        chain: EmergencyChainConfig,
        fee_sat: u64,
        max_fee_sat: u64,
        min_fee_increment_sat: u64,
        input_key_paths: Vec<PathBuf>,
    },
    EmergencyFundingCancelReplacementDispatch {
        trade_id: String,
        chain: EmergencyChainConfig,
        max_fee_sat: u64,
        min_fee_increment_sat: u64,
    },
    EmergencyRefundReview {
        trade_id: String,
        chain: EmergencyChainConfig,
        fee_sat: u64,
        max_fee_sat: u64,
    },
    EmergencyRefundPrepare {
        trade_id: String,
        chain: EmergencyChainConfig,
        fee_sat: u64,
        max_fee_sat: u64,
        refund_key_path: PathBuf,
    },
    EmergencyRefundDispatch {
        trade_id: String,
        chain: EmergencyChainConfig,
        max_fee_sat: u64,
    },
    EmergencyRefundReplacementReview {
        trade_id: String,
        chain: EmergencyChainConfig,
        fee_sat: u64,
        max_fee_sat: u64,
        min_fee_increment_sat: u64,
    },
    EmergencyRefundReplacementPrepare {
        trade_id: String,
        chain: EmergencyChainConfig,
        fee_sat: u64,
        max_fee_sat: u64,
        min_fee_increment_sat: u64,
        refund_key_path: PathBuf,
    },
    EmergencyRefundReplacementDispatch {
        trade_id: String,
        chain: EmergencyChainConfig,
        max_fee_sat: u64,
        min_fee_increment_sat: u64,
    },
    EmergencyFirstRedeemReview {
        trade_id: String,
        chain: EmergencyChainConfig,
        fee_sat: u64,
        max_fee_sat: u64,
    },
    EmergencyFirstRedeemPrepare {
        trade_id: String,
        chain: EmergencyChainConfig,
        fee_sat: u64,
        max_fee_sat: u64,
        redeem_key_path: PathBuf,
    },
    EmergencyFirstRedeemDispatch {
        trade_id: String,
        chain: EmergencyChainConfig,
        max_fee_sat: u64,
    },
    EmergencyFirstRedeemRefundReplacementDispatch {
        trade_id: String,
        chain: EmergencyChainConfig,
        max_fee_sat: u64,
        min_fee_increment_sat: u64,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmergencyChainConfig {
    base_asset_profile_path: PathBuf,
    quote_asset_profile_path: PathBuf,
    purity_profile_path: PathBuf,
    bitcoin_profile_path: PathBuf,
    electrum_url: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChainConfig {
    base_asset_profile_path: PathBuf,
    quote_asset_profile_path: PathBuf,
    purity: ElectrumChainConfig,
    bitcoin: ElectrumChainConfig,
    max_blocks: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumChainConfig {
    electrum_url: String,
    profile_path: PathBuf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Approval {
    approve: bool,
    context: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecoveryPackage {
    version: String,
    trade_id: String,
    ciphertext: String,
}

fn read(path: &Path, limit: usize) -> Result<Vec<u8>, &'static str> {
    if !path.is_absolute() {
        return Err("absolute path required");
    }
    let metadata = fs::symlink_metadata(path).map_err(|_| "file unavailable")?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("regular local file required");
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| "file unavailable")?
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "file unavailable")?;
    if bytes.len() > limit {
        return Err("file too large");
    }
    Ok(bytes)
}

fn value(path: &Path, limit: usize) -> Result<Value, &'static str> {
    purity_wire::parse_strict(&read(path, limit)?).map_err(|_| "invalid local JSON")
}

fn key(path: &Path) -> Result<Zeroizing<[u8; 32]>, &'static str> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "key unavailable")?;
    if metadata.permissions().mode() & 0o077 != 0 {
        return Err("private key file required");
    }
    let bytes = Zeroizing::new(read(path, 32)?);
    Ok(Zeroizing::new(
        bytes.as_slice().try_into().map_err(|_| "invalid key")?,
    ))
}

fn asset(path: &Path, ticker: &str, chain: &str) -> Result<String, &'static str> {
    let asset = value(path, 32768)?;
    if asset.as_object().map(|fields| fields.len()) != Some(4)
        || asset["asset_version"] != "1"
        || (asset["ticker"] != ticker && !(ticker == "BTC1" && asset["ticker"] == "PUR"))
        || asset["decimals"] != "8"
        || asset["chain_profile"] != chain
    {
        return Err("BTC1/BTC regtest asset required");
    }
    purity_wire::digest("Purity/AssetProfile/v1", &asset).map_err(|_| "invalid asset")
}

fn normalized(path: &Path) -> Result<PathBuf, &'static str> {
    if !path.is_absolute() {
        return Err("absolute path required");
    }
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if !metadata.is_file() || metadata.file_type().is_symlink() {
                return Err("regular file required");
            }
            fs::canonicalize(path).map_err(|_| "file unavailable")
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            Ok(fs::canonicalize(path.parent().ok_or("parent required")?)
                .map_err(|_| "parent unavailable")?
                .join(path.file_name().ok_or("filename required")?))
        }
        Err(_) => Err("file unavailable"),
    }
}

fn summary(
    journal: &Journal,
    trade: &str,
    status: &str,
) -> Result<Value, Box<dyn std::error::Error>> {
    let (revision, state) = journal.load(trade)?.ok_or("trade unavailable")?;
    Ok(json!({"status":status,"trade_id":trade,"revision":revision,
        "restored_revision":state["restored_revision"],"recovery_only":state["recovery_only"]==true,
        "pending_count":journal.pending(trade)?.len(),
        "secret_exposure_possible":state["secret_exposure_possible"]==true,
        "emergency_refund_count":state["emergency_refunds"].as_array().map_or(0,Vec::len),
        "emergency_funding_cancel_staged":state.get("emergency_funding_cancel").is_some(),
        "emergency_funding_cancel_replacement_count":state["emergency_funding_cancel_replacements"].as_array().map_or(0,Vec::len),
        "emergency_first_redeem_staged":state.get("emergency_first_redeem").is_some(),
        "authorization_count":state["recovery_authorizations"].as_array().map_or(0,Vec::len)}))
}

fn confirm(review: &Value, context: &str) -> Result<bool, Box<dyn std::error::Error>> {
    println!(
        "{}",
        json!({"status":"awaiting_approval","review":review,
        "context":context,"approval_timeout_seconds":30})
    );
    io::stdout().flush()?;
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut input = Vec::new();
        let result = io::stdin().lock().take(1025).read_until(b'\n', &mut input);
        let approval = result
            .ok()
            .filter(|count| *count > 0 && *count <= 1024)
            .and_then(|_| purity_wire::parse_strict(&input).ok())
            .and_then(|value| serde_json::from_value::<Approval>(value).ok());
        let _ = sender.send(approval);
    });
    Ok(receiver
        .recv_timeout(Duration::from_secs(30))
        .ok()
        .flatten()
        .is_some_and(|approval| approval.approve && approval.context == context))
}

fn run(
    config: &Config,
    config_path: &Path,
    stage: &mut &'static str,
) -> Result<Value, Box<dyn std::error::Error>> {
    *stage = "files_and_keys";
    if config.config_version != "1" {
        return Err("unsupported configuration".into());
    }
    let mut paths: Vec<&Path> = vec![
        config_path,
        &config.journal_path,
        &config.checkpoint_path,
        &config.journal_key_path,
    ];
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_recovery_fault {
        if !matches!(&config.command, Command::Authorize { trade_id, .. } if *trade_id == fault.trade_id)
        {
            return Err("public recovery fault requires one matching authorization".into());
        }
        paths.extend([fault.marker_path.as_path(), fault.continue_path.as_path()]);
    }
    #[cfg(feature = "regtest-fault-injection")]
    if config.public_regtest_import_fault.is_some()
        && !matches!(config.command, Command::Import { .. })
    {
        return Err("public import fault requires Import".into());
    }
    #[cfg(feature = "regtest-fault-injection")]
    if config.public_regtest_initialization_fault.is_some()
        && (!matches!(config.command, Command::Import { .. })
            || config.public_regtest_import_fault.is_some())
    {
        return Err("public initialization fault requires exclusive Import".into());
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_writer_fault {
        if !matches!(&config.command, Command::Inspect {trade_id} if *trade_id==fault.trade_id)
            || config.public_regtest_import_fault.is_some()
            || config.public_regtest_initialization_fault.is_some()
            || config.public_regtest_recovery_fault.is_some()
            || config.public_regtest_writer_probe.is_some()
        {
            return Err("public writer fault requires exclusive matching Inspect".into());
        }
        if let Some(pause) = &fault.pause {
            paths.extend([pause.marker_path.as_path(), pause.continue_path.as_path()]);
        }
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(probe) = &config.public_regtest_writer_probe {
        if !matches!(&config.command,Command::Inspect{trade_id} if *trade_id==probe.trade_id)
            || config.public_regtest_import_fault.is_some()
            || config.public_regtest_initialization_fault.is_some()
            || config.public_regtest_recovery_fault.is_some()
        {
            return Err("public writer probe requires exclusive matching Inspect".into());
        }
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_export_fault {
        if !matches!(&config.command, Command::Export { trade_id, .. } if *trade_id == fault.trade_id)
            || config.public_regtest_import_fault.is_some()
            || config.public_regtest_initialization_fault.is_some()
            || config.public_regtest_recovery_fault.is_some()
            || config.public_regtest_writer_fault.is_some()
            || config.public_regtest_writer_probe.is_some()
        {
            return Err("public export fault requires exclusive matching Export".into());
        }
        if let Some(pause) = &fault.pause {
            paths.extend([pause.marker_path.as_path(), pause.continue_path.as_path()]);
        }
    }
    let mut backup = None;
    let mut signing_keys = None;
    let mut chain_config = None;
    let mut emergency_chain = None;
    let mut emergency_key = None;
    let mut cancel_keys = Zeroizing::new(Vec::<[u8; 32]>::new());
    let cancel_replacement = matches!(
        &config.command,
        Command::EmergencyFundingCancelReplacementReview { .. }
            | Command::EmergencyFundingCancelReplacementPrepare { .. }
            | Command::EmergencyFundingCancelReplacementDispatch { .. }
    );
    let replacement = match &config.command {
        Command::EmergencyRefundReplacementReview {
            max_fee_sat,
            min_fee_increment_sat,
            ..
        }
        | Command::EmergencyRefundReplacementPrepare {
            max_fee_sat,
            min_fee_increment_sat,
            ..
        }
        | Command::EmergencyRefundReplacementDispatch {
            max_fee_sat,
            min_fee_increment_sat,
            ..
        } => {
            if *min_fee_increment_sat == 0 {
                return Err("positive replacement increment required".into());
            }
            Some(LocalRefundReplacementPolicy {
                max_fee_sat: *max_fee_sat,
                min_fee_increment_sat: *min_fee_increment_sat,
            })
        }
        _ => None,
    };
    if let Command::EmergencyFirstRedeemRefundReplacementDispatch {
        max_fee_sat,
        min_fee_increment_sat,
        ..
    } = &config.command
    {
        if *max_fee_sat == 0 || *min_fee_increment_sat == 0 || min_fee_increment_sat > max_fee_sat {
            return Err("positive bounded replacement policy required".into());
        }
    }
    match &config.command {
        Command::Export {
            package_path,
            backup_key_path,
            ..
        }
        | Command::Import {
            package_path,
            backup_key_path,
        } => {
            paths.extend([package_path.as_path(), backup_key_path.as_path()]);
            backup = Some(key(backup_key_path)?);
        }
        Command::Review { chains, .. } => chain_config = Some(chains),
        Command::Authorize {
            chains,
            identity_key_path,
            first_key_path,
            second_key_path,
            ..
        } => {
            paths.extend([
                identity_key_path.as_path(),
                first_key_path.as_path(),
                second_key_path.as_path(),
            ]);
            let keys = [
                key(identity_key_path)?,
                key(first_key_path)?,
                key(second_key_path)?,
            ];
            for key in &keys {
                SecretKey::from_slice(key.as_ref()).map_err(|_| "invalid signing key")?;
            }
            signing_keys = Some(keys);
            chain_config = Some(chains);
        }
        Command::Inspect { .. } | Command::ReleaseInterruptedCommit { .. } => {}
        Command::EmergencyFundingCancelReview {
            chain,
            fee_sat,
            max_fee_sat,
            min_fee_increment_sat,
            ..
        }
        | Command::EmergencyFundingCancelPrepare {
            chain,
            fee_sat,
            max_fee_sat,
            min_fee_increment_sat,
            ..
        }
        | Command::EmergencyFundingCancelReplacementReview {
            chain,
            fee_sat,
            max_fee_sat,
            min_fee_increment_sat,
            ..
        }
        | Command::EmergencyFundingCancelReplacementPrepare {
            chain,
            fee_sat,
            max_fee_sat,
            min_fee_increment_sat,
            ..
        } => {
            if *fee_sat == 0 || fee_sat > max_fee_sat || *min_fee_increment_sat == 0 {
                return Err("invalid cancellation fee policy".into());
            }
            if let Command::EmergencyFundingCancelReview {
                return_script_pubkey,
                ..
            }
            | Command::EmergencyFundingCancelPrepare {
                return_script_pubkey,
                ..
            } = &config.command
            {
                if return_script_pubkey.len() != 44
                    || !return_script_pubkey
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                    || !ScriptBuf::from_bytes(hex::decode(return_script_pubkey)?).is_p2wpkh()
                {
                    return Err("native P2WPKH return required".into());
                }
            }
            if let Command::EmergencyFundingCancelPrepare {
                input_key_paths, ..
            }
            | Command::EmergencyFundingCancelReplacementPrepare {
                input_key_paths, ..
            } = &config.command
            {
                if !(1..=16).contains(&input_key_paths.len()) {
                    return Err("bounded input key set required".into());
                }
                for path in input_key_paths {
                    paths.push(path);
                    let key = key(path)?;
                    SecretKey::from_slice(key.as_ref()).map_err(|_| "invalid input key")?;
                    if cancel_keys.contains(&*key) {
                        return Err("distinct input key files required".into());
                    }
                    cancel_keys.push(*key);
                }
            }
            emergency_chain = Some(chain);
        }
        Command::EmergencyFundingCancelDispatch {
            chain,
            max_fee_sat,
            min_fee_increment_sat,
            ..
        }
        | Command::EmergencyFundingCancelReplacementDispatch {
            chain,
            max_fee_sat,
            min_fee_increment_sat,
            ..
        } => {
            if *max_fee_sat == 0 || *min_fee_increment_sat == 0 {
                return Err("positive cancellation policy required".into());
            }
            emergency_chain = Some(chain);
        }
        Command::EmergencyRefundReview {
            chain,
            fee_sat,
            max_fee_sat,
            ..
        }
        | Command::EmergencyRefundPrepare {
            chain,
            fee_sat,
            max_fee_sat,
            ..
        }
        | Command::EmergencyRefundReplacementReview {
            chain,
            fee_sat,
            max_fee_sat,
            ..
        }
        | Command::EmergencyRefundReplacementPrepare {
            chain,
            fee_sat,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFirstRedeemReview {
            chain,
            fee_sat,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFirstRedeemPrepare {
            chain,
            fee_sat,
            max_fee_sat,
            ..
        } => {
            if *fee_sat == 0 || fee_sat > max_fee_sat {
                return Err("invalid emergency fee".into());
            }
            emergency_chain = Some(chain);
            let path = match &config.command {
                Command::EmergencyRefundPrepare {
                    refund_key_path, ..
                }
                | Command::EmergencyRefundReplacementPrepare {
                    refund_key_path, ..
                } => Some(refund_key_path),
                Command::EmergencyFirstRedeemPrepare {
                    redeem_key_path, ..
                } => Some(redeem_key_path),
                _ => None,
            };
            if let Some(path) = path {
                paths.push(path);
                let key = key(path)?;
                SecretKey::from_slice(key.as_ref()).map_err(|_| "invalid branch key")?;
                emergency_key = Some(key);
            }
        }
        Command::EmergencyRefundDispatch {
            chain, max_fee_sat, ..
        }
        | Command::EmergencyRefundReplacementDispatch {
            chain, max_fee_sat, ..
        }
        | Command::EmergencyFirstRedeemRefundReplacementDispatch {
            chain, max_fee_sat, ..
        }
        | Command::EmergencyFirstRedeemDispatch {
            chain, max_fee_sat, ..
        } => {
            if *max_fee_sat == 0 {
                return Err("invalid emergency cap".into());
            }
            emergency_chain = Some(chain);
        }
    }
    if let Some(chain) = emergency_chain {
        paths.extend([
            chain.base_asset_profile_path.as_path(),
            chain.quote_asset_profile_path.as_path(),
            chain.purity_profile_path.as_path(),
            chain.bitcoin_profile_path.as_path(),
        ]);
    }
    if let Some(chains) = chain_config {
        if !(1..=128).contains(&chains.max_blocks) {
            return Err("invalid scan bound".into());
        }
        paths.extend([
            chains.base_asset_profile_path.as_path(),
            chains.quote_asset_profile_path.as_path(),
            chains.purity.profile_path.as_path(),
            chains.bitcoin.profile_path.as_path(),
        ]);
    }
    let normalized = paths
        .iter()
        .map(|path| normalized(path))
        .collect::<Result<BTreeSet<_>, _>>()?;
    if normalized.len() != paths.len() {
        return Err("independent paths required".into());
    }
    let mut inodes = BTreeSet::new();
    for path in &paths {
        if let Ok(metadata) = fs::metadata(path) {
            if !inodes.insert((metadata.dev(), metadata.ino())) {
                return Err("independent files required".into());
            }
        }
    }
    let journal_key = key(&config.journal_key_path)?;
    if let Command::ReleaseInterruptedCommit { pending_next } = &config.command {
        *stage = "interrupted_commit";
        let store = SqliteCheckpointStore::open(&config.checkpoint_path)?;
        let Some(next) = pending_next else {
            let (previous, next) = store
                .pending_checkpoint()?
                .ok_or("no interrupted commit is pending")?;
            return Ok(json!({"operation":"release_interrupted_commit",
                "previous":hex::encode(previous),"pending_next":hex::encode(next),"released":false}));
        };
        let digest: [u8; 32] = hex::decode(next)?
            .try_into()
            .map_err(|_| "pending digest must be 32 bytes")?;
        Journal::release_interrupted_commit(&config.journal_path, &journal_key, store, digest)?;
        return Ok(
            json!({"operation":"release_interrupted_commit","pending_next":next,"released":true}),
        );
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_recovery_fault {
        fault.validate(&config.journal_path, &journal_key)?;
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_import_fault {
        fault.validate(
            &journal_key,
            backup.as_deref().ok_or("backup key required")?,
        )?;
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_initialization_fault {
        fault.validate(
            &journal_key,
            backup.as_deref().ok_or("backup key required")?,
        )?;
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_writer_fault {
        fault.validate(&config.journal_path, &journal_key)?;
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(probe) = &config.public_regtest_writer_probe {
        probe.validate(&config.journal_path, &journal_key)?;
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_export_fault {
        fault.validate(
            &config.journal_path,
            &journal_key,
            backup.as_deref().ok_or("backup key required")?,
        )?;
    }
    if cancel_keys.iter().any(|key| key == &*journal_key)
        || backup.as_ref().is_some_and(|key| **key == *journal_key)
        || emergency_key
            .as_ref()
            .is_some_and(|key| **key == *journal_key)
        || signing_keys.as_ref().is_some_and(|keys| {
            keys.iter().any(|key| **key == *journal_key)
                || *keys[0] == *keys[1]
                || *keys[0] == *keys[2]
                || *keys[1] == *keys[2]
        })
    {
        return Err("independent keys required".into());
    }
    for path in [&config.journal_path, &config.checkpoint_path] {
        let parent = fs::metadata(path.parent().ok_or("parent required")?)?;
        if !parent.is_dir() || parent.permissions().mode() & 0o077 != 0 {
            return Err("private storage directory required".into());
        }
    }
    match &config.command {
        Command::Export { package_path, .. } if fs::symlink_metadata(package_path).is_ok() => {
            return Err("export target already exists".into());
        }
        Command::Import { .. } => {
            if fs::symlink_metadata(&config.journal_path).is_ok()
                || fs::symlink_metadata(&config.checkpoint_path).is_ok()
            {
                return Err("fresh import targets required".into());
            }
            for path in [&config.journal_path, &config.checkpoint_path] {
                for suffix in ["-wal", "-shm", "-journal"] {
                    let mut sidecar = path.as_os_str().to_owned();
                    sidecar.push(suffix);
                    if fs::symlink_metadata(Path::new(&sidecar)).is_ok() {
                        return Err("fresh import storage required".into());
                    }
                }
            }
        }
        _ => {
            if !config.journal_path.is_file() || !config.checkpoint_path.is_file() {
                return Err("existing guarded journal required".into());
            }
        }
    }
    if let Command::Import { package_path, .. } = &config.command {
        *stage = "import_validation";
        let bytes = read(package_path, 8 * 1024 * 1024 + 4096)?;
        let package: RecoveryPackage = serde_json::from_slice(&bytes)?;
        let package = json!({"version":package.version,"trade_id":package.trade_id,"ciphertext":package.ciphertext});
        let backup = backup.as_deref().ok_or("backup key required")?;
        let mut checked = Journal::memory()?;
        checked.import_recovery(&package, backup)?;
        let trade = package["trade_id"].as_str().ok_or("trade required")?;
        #[cfg(feature = "regtest-fault-injection")]
        if let Some(fault) = &config.public_regtest_import_fault {
            fault.bind(&bytes, trade)?;
        }
        #[cfg(feature = "regtest-fault-injection")]
        if let Some(fault) = &config.public_regtest_initialization_fault {
            fault.bind(&bytes, trade)?;
        }
        *stage = "import_storage";
        #[cfg(feature = "regtest-fault-injection")]
        if let Some(fault) = &config.public_regtest_initialization_fault {
            fault.exit_at(recovery_initialization_fault::Phase::BeforeCheckpointOpen);
        }
        #[cfg(not(feature = "regtest-fault-injection"))]
        let checkpoint = SqliteCheckpointStore::open(&config.checkpoint_path)?;
        #[cfg(feature = "regtest-fault-injection")]
        let checkpoint = SqliteCheckpointStore::open_with_regtest_after_file_create(
            &config.checkpoint_path,
            || {
                if let Some(fault) = &config.public_regtest_initialization_fault {
                    fault.exit_at(recovery_initialization_fault::Phase::AfterCheckpointFileCreate);
                }
                Ok(())
            },
        )?;
        #[cfg(feature = "regtest-fault-injection")]
        if let Some(fault) = &config.public_regtest_initialization_fault {
            fault.exit_at(recovery_initialization_fault::Phase::AfterCheckpointOpen);
        }
        #[cfg(feature = "regtest-fault-injection")]
        let checkpoint = native_inventory_fault::Store::new(
            checkpoint,
            config
                .public_regtest_import_fault
                .as_ref()
                .map(|fault| fault.phase),
            std::sync::Arc::new(std::sync::atomic::AtomicBool::new(
                config.public_regtest_import_fault.is_some(),
            )),
        );
        #[cfg(feature = "regtest-fault-injection")]
        let checkpoint = recovery_initialization_fault::Store::new(
            checkpoint,
            config
                .public_regtest_initialization_fault
                .as_ref()
                .map(|f| f.phase),
        );
        let mut journal = Journal::create_guarded(&config.journal_path, &journal_key, checkpoint)?;
        #[cfg(feature = "regtest-fault-injection")]
        if let Some(fault) = &config.public_regtest_initialization_fault {
            fault.exit_at(recovery_initialization_fault::Phase::AfterGuardCreate);
        }
        for path in [&config.journal_path, &config.checkpoint_path] {
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        }
        journal.import_recovery(&package, backup)?;
        return summary(&journal, trade, "imported");
    }
    if matches!(
        config.command,
        Command::EmergencyFirstRedeemRefundReplacementDispatch { .. }
    ) {
        *stage = "electrum_conflict_policy";
        return Err("Electrum does not report the required descendant fees and RBF policy".into());
    }
    *stage = "chain_configuration";
    // All static chain/key checks precede taking over the guarded writer.
    let profiles = chain_config
        .map(|chains| -> Result<_, Box<dyn std::error::Error>> {
            let base = RegtestRuntimeProfile::parse(&read(&chains.purity.profile_path, 32768)?)?;
            let quote = RegtestRuntimeProfile::parse(&read(&chains.bitcoin.profile_path, 32768)?)?;
            if base.chain() != ChainKind::Purity
                || quote.chain() != ChainKind::Bitcoin
                || base.id() == quote.id()
            {
                return Err("BTC1/BTC regtest profiles required".into());
            }
            let base_asset = asset(&chains.base_asset_profile_path, "BTC1", base.id())?;
            let quote_asset = asset(&chains.quote_asset_profile_path, "BTC", quote.id())?;
            let base_backend =
                ElectrumBackend::from_runtime_profile(&chains.purity.electrum_url, &base)?;
            let quote_backend =
                ElectrumBackend::from_runtime_profile(&chains.bitcoin.electrum_url, &quote)?;
            Ok((
                base,
                quote,
                base_asset,
                quote_asset,
                base_backend,
                quote_backend,
            ))
        })
        .transpose()?;
    let emergency_profiles = emergency_chain
        .map(|chain| -> Result<_, Box<dyn std::error::Error>> {
            let base = RegtestRuntimeProfile::parse(&read(&chain.purity_profile_path, 32768)?)?;
            let quote = RegtestRuntimeProfile::parse(&read(&chain.bitcoin_profile_path, 32768)?)?;
            if base.chain() != ChainKind::Purity
                || quote.chain() != ChainKind::Bitcoin
                || base.id() == quote.id()
            {
                return Err("BTC1/BTC regtest profiles required".into());
            }
            let base_asset = asset(&chain.base_asset_profile_path, "BTC1", base.id())?;
            let quote_asset = asset(&chain.quote_asset_profile_path, "BTC", quote.id())?;
            ElectrumBackend::from_runtime_profile(&chain.electrum_url, &base)?;
            Ok((base, quote, base_asset, quote_asset))
        })
        .transpose()?;
    *stage = "guarded_writer";
    let checkpoint = SqliteCheckpointStore::open(&config.checkpoint_path)?;
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_export_fault {
        fault.bind(&checkpoint)?;
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(probe) = &config.public_regtest_writer_probe {
        probe.ready(&checkpoint)?;
    }
    #[cfg(feature = "regtest-fault-injection")]
    let (writer_fault_armed, checkpoint) =
        recovery_writer_fault::wrap(config.public_regtest_writer_fault.as_ref(), checkpoint)?;
    #[cfg(feature = "regtest-fault-injection")]
    let (recovery_faults, checkpoint) = recovery_authorization_fault::wrap(
        config.public_regtest_recovery_fault.as_ref(),
        checkpoint,
    );
    let mut journal = Journal::open_guarded(&config.journal_path, &journal_key, checkpoint)?;
    #[cfg(feature = "regtest-fault-injection")]
    writer_fault_armed.store(false, std::sync::atomic::Ordering::SeqCst);
    match &config.command {
        Command::Export {
            trade_id,
            package_path,
            ..
        } => {
            *stage = "export";
            let package = journal
                .export_recovery(trade_id, backup.as_deref().ok_or("backup key required")?)?;
            let parent = package_path.parent().ok_or("parent required")?;
            let mut file = tempfile::Builder::new()
                .prefix(".purity-recovery-")
                .tempfile_in(parent)?;
            #[cfg(feature = "regtest-fault-injection")]
            if let Some(fault) = &config.public_regtest_export_fault {
                fault.reach(recovery_export_fault::Phase::TempCreated)?;
            }
            file.write_all(&purity_wire::canonical(&package)?)?;
            file.write_all(b"\n")?;
            #[cfg(feature = "regtest-fault-injection")]
            if let Some(fault) = &config.public_regtest_export_fault {
                fault.reach(recovery_export_fault::Phase::Written)?;
            }
            file.as_file().sync_all()?;
            #[cfg(feature = "regtest-fault-injection")]
            if let Some(fault) = &config.public_regtest_export_fault {
                fault.reach(recovery_export_fault::Phase::FileSynced)?;
            }
            file.persist_noclobber(package_path)
                .map_err(|_| "export package publication failed")?;
            #[cfg(feature = "regtest-fault-injection")]
            if let Some(fault) = &config.public_regtest_export_fault {
                fault.reach(recovery_export_fault::Phase::Published)?;
            }
            fs::File::open(parent)?.sync_all()?;
            #[cfg(feature = "regtest-fault-injection")]
            if let Some(fault) = &config.public_regtest_export_fault {
                fault.reach(recovery_export_fault::Phase::DirectorySynced)?;
            }
            summary(&journal, trade_id, "exported")
        }
        Command::ReleaseInterruptedCommit { .. } => {
            unreachable!("released before the journal opens")
        }
        Command::Inspect { trade_id } => {
            *stage = "inspection";
            summary(&journal, trade_id, "inspected")
        }
        Command::EmergencyFundingCancelReview {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFundingCancelPrepare {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFundingCancelDispatch {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFundingCancelReplacementReview {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFundingCancelReplacementPrepare {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFundingCancelReplacementDispatch {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyRefundReview {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyRefundPrepare {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyRefundDispatch {
            trade_id,
            chain,
            max_fee_sat,
        }
        | Command::EmergencyRefundReplacementReview {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyRefundReplacementPrepare {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyRefundReplacementDispatch {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFirstRedeemReview {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFirstRedeemPrepare {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFirstRedeemRefundReplacementDispatch {
            trade_id,
            chain,
            max_fee_sat,
            ..
        }
        | Command::EmergencyFirstRedeemDispatch {
            trade_id,
            chain,
            max_fee_sat,
        } => {
            *stage = "emergency_review";
            let (base, quote, base_asset, quote_asset) =
                emergency_profiles.as_ref().ok_or("profiles required")?;
            let assets = ApprovedAssetLimits {
                base_asset_profile: base_asset,
                quote_asset_profile: quote_asset,
                base_chain_profile: base.id(),
                quote_chain_profile: quote.id(),
                base_max_money: 2_100_000_000_000_000,
                quote_max_money: 2_100_000_000_000_000,
                base_dust: 546,
                quote_dust: 546,
            };
            let agreement = recover_signed_agreement_transcript(&journal, trade_id, &assets)?;
            let (_, state) = journal.load(trade_id)?.ok_or("trade unavailable")?;
            let redeem = matches!(
                &config.command,
                Command::EmergencyFirstRedeemReview { .. }
                    | Command::EmergencyFirstRedeemPrepare { .. }
                    | Command::EmergencyFirstRedeemDispatch { .. }
                    | Command::EmergencyFirstRedeemRefundReplacementDispatch { .. }
            );
            let leg = if redeem {
                if state["ready_event"]["payload"]["sender_role"] != "Participant" {
                    return Err("Participant required".into());
                }
                agreement.validated().first()
            } else {
                match state["ready_event"]["payload"]["sender_role"].as_str() {
                    Some("Initiator") => agreement.validated().first(),
                    Some("Participant") => agreement.validated().second(),
                    _ => return Err("local role required".into()),
                }
            };
            let profile = [base, quote]
                .into_iter()
                .find(|p| p.id() == leg.chain_profile)
                .ok_or("chain mismatch")?;
            let backend = ElectrumBackend::from_runtime_profile(&chain.electrum_url, profile)?;
            if let Command::EmergencyFundingCancelReview {
                fee_sat,
                min_fee_increment_sat,
                ..
            }
            | Command::EmergencyFundingCancelPrepare {
                fee_sat,
                min_fee_increment_sat,
                ..
            }
            | Command::EmergencyFundingCancelReplacementReview {
                fee_sat,
                min_fee_increment_sat,
                ..
            }
            | Command::EmergencyFundingCancelReplacementPrepare {
                fee_sat,
                min_fee_increment_sat,
                ..
            } = &config.command
            {
                let policy = LocalCancelFeePolicy {
                    fee_sat: *fee_sat,
                    max_fee_sat: *max_fee_sat,
                    min_fee_increment_sat: *min_fee_increment_sat,
                };
                let review = if cancel_replacement {
                    prepare_regtest_emergency_funding_cancel_with_replacement(
                        &journal, trade_id, &assets, &backend, policy,
                    )?
                } else {
                    let script = match &config.command {
                        Command::EmergencyFundingCancelReview {
                            return_script_pubkey,
                            ..
                        }
                        | Command::EmergencyFundingCancelPrepare {
                            return_script_pubkey,
                            ..
                        } => return_script_pubkey,
                        _ => unreachable!(),
                    };
                    prepare_regtest_emergency_funding_cancel(
                        &journal,
                        trade_id,
                        &assets,
                        &backend,
                        ScriptBuf::from_bytes(hex::decode(script)?),
                        policy,
                    )?
                };
                if matches!(
                    &config.command,
                    Command::EmergencyFundingCancelReview { .. }
                        | Command::EmergencyFundingCancelReplacementReview { .. }
                ) {
                    return Ok(
                        json!({"status":"review_only","review":review.body(),"context":review.context(),"reusable_after_restart":false}),
                    );
                }
                *stage = "emergency_approval";
                if !confirm(review.body(), review.context())? {
                    return summary(&journal, trade_id, "not_approved");
                }
                *stage = "emergency_prepare";
                let stage_cancel = if cancel_replacement {
                    stage_regtest_emergency_funding_cancel_with_replacement
                } else {
                    stage_regtest_emergency_funding_cancel
                };
                let txid = stage_cancel(
                    &mut journal,
                    trade_id,
                    &assets,
                    &backend,
                    &review,
                    |_: &purity_swap_runtime::EmergencyFundingCancelReview| true,
                    |intent: &purity_swap::CancelIntent<'_>,
                     request: &purity_swap::CancelSignRequest| {
                        let secp = Secp256k1::new();
                        let input_keys = Zeroizing::new(
                            intent
                                .prevouts
                                .iter()
                                .map(|prevout| {
                                    cancel_keys
                                        .iter()
                                        .find(|key| {
                                            let public = PublicKey::new(
                                                SecretKey::from_slice(*key)
                                                    .expect("prevalidated key")
                                                    .public_key(&secp),
                                            );
                                            public.wpubkey_hash().is_ok_and(|hash| {
                                                ScriptBuf::new_p2wpkh(&hash)
                                                    == prevout.script_pubkey
                                            })
                                        })
                                        .copied()
                                        .ok_or(purity_swap::Error::Contract)
                                })
                                .collect::<Result<Vec<_>, _>>()?,
                        );
                        purity_swap::sign_funding_cancel(intent, request, &input_keys)
                    },
                )?
                .ok_or("cancel not staged")?;
                let mut result = summary(&journal, trade_id, "staged")?;
                result["txid"] = txid.to_string().into();
                return Ok(result);
            }
            if let Command::EmergencyFundingCancelDispatch {
                min_fee_increment_sat,
                ..
            }
            | Command::EmergencyFundingCancelReplacementDispatch {
                min_fee_increment_sat,
                ..
            } = &config.command
            {
                *stage = "emergency_dispatch";
                let mut nonce = [0; 32];
                getrandom::getrandom(&mut nonce).map_err(|_| "approval nonce unavailable")?;
                let dispatch_cancel = if cancel_replacement {
                    dispatch_regtest_emergency_funding_cancel_with_replacement
                } else {
                    dispatch_regtest_emergency_funding_cancel
                };
                let outcome = dispatch_cancel(
                    &mut journal,
                    trade_id,
                    &assets,
                    &backend,
                    EmergencyFundingCancelDispatchPolicy {
                        max_fee_sat: *max_fee_sat,
                        min_fee_increment_sat: *min_fee_increment_sat,
                    },
                    |candidate: &Value| {
                        let (operation, domain) = if cancel_replacement {
                            (
                                "emergency_funding_cancel_replacement_dispatch",
                                "Purity/LocalEmergencyFundingCancelReplacementDispatch/v1",
                            )
                        } else {
                            (
                                "emergency_funding_cancel_dispatch",
                                "Purity/LocalEmergencyFundingCancelDispatch/v1",
                            )
                        };
                        let review = json!({"operation":operation,"approval_nonce":hex::encode(nonce),
                            "max_fee_sat":max_fee_sat.to_string(),"min_fee_increment_sat":min_fee_increment_sat.to_string(),"candidate":candidate});
                        let Ok(context) = purity_wire::digest(domain, &review) else {
                            return false;
                        };
                        confirm(&review, &context).unwrap_or(false)
                    },
                )?;
                let mut result = summary(&journal, trade_id, "emergency_funding_cancel_observed")?;
                result["dispatch"] = serde_json::to_value(outcome)?;
                return Ok(result);
            }
            if redeem {
                if let Command::EmergencyFirstRedeemReview { fee_sat, .. }
                | Command::EmergencyFirstRedeemPrepare { fee_sat, .. } = &config.command
                {
                    let review = prepare_regtest_emergency_first_redeem(
                        &journal,
                        trade_id,
                        &assets,
                        &backend,
                        *fee_sat,
                        *max_fee_sat,
                    )?;
                    if matches!(&config.command, Command::EmergencyFirstRedeemReview { .. }) {
                        return Ok(
                            json!({"status":"review_only","review":review.body(),"context":review.context(),"reusable_after_restart":false}),
                        );
                    }
                    *stage = "emergency_approval";
                    if !confirm(review.body(), review.context())? {
                        return summary(&journal, trade_id, "not_approved");
                    }
                    *stage = "emergency_prepare";
                    let key = emergency_key.as_deref().ok_or("redeem key required")?;
                    let txid = stage_regtest_emergency_first_redeem(
                        &mut journal,
                        trade_id,
                        &assets,
                        &backend,
                        &review,
                        |_| true,
                        |intent, request| purity_swap::sign_htlc_spend(intent, request, key),
                    )?
                    .ok_or("redeem not staged")?;
                    let mut result = summary(&journal, trade_id, "staged")?;
                    result["txid"] = txid.to_string().into();
                    return Ok(result);
                }
                *stage = "emergency_dispatch";
                let mut nonce = [0; 32];
                getrandom::getrandom(&mut nonce).map_err(|_| "approval nonce unavailable")?;
                let approval = |candidate: &Value| {
                    let review = json!({"operation":"emergency_first_redeem_dispatch","approval_nonce":hex::encode(nonce),
                        "max_fee_sat":max_fee_sat.to_string(),"candidate":candidate});
                    let Ok(context) =
                        purity_wire::digest("Purity/LocalEmergencyFirstRedeemDispatch/v1", &review)
                    else {
                        return false;
                    };
                    confirm(&review, &context).unwrap_or(false)
                };
                let outcome = dispatch_regtest_emergency_first_redeem(
                    &mut journal,
                    trade_id,
                    &assets,
                    &backend,
                    *max_fee_sat,
                    approval,
                )?;
                let mut result = summary(&journal, trade_id, "emergency_first_redeem_observed")?;
                result["dispatch"] = serde_json::to_value(outcome)?;
                return Ok(result);
            }
            if let Command::EmergencyRefundReview { fee_sat, .. }
            | Command::EmergencyRefundPrepare { fee_sat, .. }
            | Command::EmergencyRefundReplacementReview { fee_sat, .. }
            | Command::EmergencyRefundReplacementPrepare { fee_sat, .. } = &config.command
            {
                let review = if let Some(policy) = replacement {
                    prepare_regtest_emergency_refund_with_replacement(
                        &journal, trade_id, &assets, &backend, *fee_sat, policy,
                    )?
                } else {
                    prepare_regtest_emergency_refund(
                        &journal,
                        trade_id,
                        &assets,
                        &backend,
                        *fee_sat,
                        *max_fee_sat,
                    )?
                };
                if matches!(
                    &config.command,
                    Command::EmergencyRefundReview { .. }
                        | Command::EmergencyRefundReplacementReview { .. }
                ) {
                    return Ok(
                        json!({"status":"review_only","review":review.body(),"context":review.context(),"reusable_after_restart":false}),
                    );
                }
                *stage = "emergency_approval";
                if !confirm(review.body(), review.context())? {
                    return summary(&journal, trade_id, "not_approved");
                }
                *stage = "emergency_prepare";
                let key = emergency_key.as_deref().ok_or("refund key required")?;
                let txid = if replacement.is_some() {
                    stage_regtest_emergency_refund_with_replacement(
                        &mut journal,
                        trade_id,
                        &assets,
                        &backend,
                        &review,
                        |_| true,
                        |intent, request| purity_swap::sign_htlc_spend(intent, request, key),
                    )?
                } else {
                    stage_regtest_emergency_refund(
                        &mut journal,
                        trade_id,
                        &assets,
                        &backend,
                        &review,
                        |_| true,
                        |intent, request| purity_swap::sign_htlc_spend(intent, request, key),
                    )?
                }
                .ok_or("refund not staged")?;
                let mut result = summary(&journal, trade_id, "staged")?;
                result["txid"] = txid.to_string().into();
                return Ok(result);
            }
            *stage = "emergency_dispatch";
            let mut nonce = [0; 32];
            getrandom::getrandom(&mut nonce).map_err(|_| "approval nonce unavailable")?;
            let approve = |candidate: &Value| {
                let (operation, domain) = if replacement.is_some() {
                    (
                        "emergency_refund_replacement_dispatch",
                        "Purity/LocalEmergencyRefundReplacementDispatch/v1",
                    )
                } else {
                    (
                        "emergency_refund_dispatch",
                        "Purity/LocalEmergencyDispatch/v1",
                    )
                };
                let mut review = json!({"operation":operation,"approval_nonce":hex::encode(nonce),
                    "max_fee_sat":max_fee_sat.to_string(),"candidate":candidate});
                if let Some(policy) = replacement {
                    review["min_fee_increment_sat"] =
                        policy.min_fee_increment_sat.to_string().into();
                }
                let Ok(context) = purity_wire::digest(domain, &review) else {
                    return false;
                };
                confirm(&review, &context).unwrap_or(false)
            };
            let outcome = if let Some(policy) = replacement {
                dispatch_regtest_emergency_refund_with_replacement(
                    &mut journal,
                    trade_id,
                    &assets,
                    &backend,
                    policy,
                    approve,
                )?
            } else {
                dispatch_regtest_emergency_refund(
                    &mut journal,
                    trade_id,
                    &assets,
                    &backend,
                    *max_fee_sat,
                    approve,
                )?
            };
            let mut result = summary(&journal, trade_id, "emergency_refund_observed")?;
            result["dispatch"] = serde_json::to_value(outcome)?;
            Ok(result)
        }
        Command::Review {
            trade_id,
            role,
            chains,
        }
        | Command::Authorize {
            trade_id,
            role,
            chains,
            ..
        } => {
            let (base, quote, base_asset, quote_asset, base_backend, quote_backend) =
                profiles.as_ref().ok_or("profiles required")?;
            let assets = ApprovedAssetLimits {
                base_asset_profile: base_asset,
                quote_asset_profile: quote_asset,
                base_chain_profile: base.id(),
                quote_chain_profile: quote.id(),
                base_max_money: 2_100_000_000_000_000,
                quote_max_money: 2_100_000_000_000_000,
                base_dust: 546,
                quote_dust: 546,
            };
            let backends = [base_backend, quote_backend];
            *stage = "watch";
            poll_durable_regtest_watches(&mut journal, &assets, backends, chains.max_blocks)?;
            *stage = "review";
            let review = prepare_regtest_recovery_authorization(
                &journal, trade_id, *role, &assets, backends,
            )?;
            if matches!(&config.command, Command::Review { .. }) {
                return Ok(
                    json!({"status":"review_only","review":review.body(),"context":review.context(),"reusable_after_restart":false}),
                );
            }
            *stage = "approval";
            if !confirm(review.body(), review.context())? {
                return summary(&journal, trade_id, "not_approved");
            }
            let keys = signing_keys.as_ref().ok_or("signing keys required")?;
            let message = Message::from_digest(
                hex::decode(review.context())?
                    .try_into()
                    .map_err(|_| "invalid context")?,
            );
            let secp = Secp256k1::new();
            let secrets = keys
                .each_ref()
                .map(|key| SecretKey::from_slice(key.as_ref()));
            let [identity, first, second] = secrets;
            let proof = RegtestRecoveryKeyProof {
                identity_signature: secp
                    .sign_schnorr_no_aux_rand(
                        &message,
                        &Keypair::from_secret_key(&secp, &identity?),
                    )
                    .to_string(),
                first_signature: secp.sign_ecdsa(&message, &first?).to_string(),
                second_signature: secp.sign_ecdsa(&message, &second?).to_string(),
            };
            *stage = "authorization";
            authorize_regtest_recovery(
                &mut journal,
                &RegtestRecoveryAuthorizationRequest {
                    trade_id,
                    role: *role,
                    assets: &assets,
                    backends,
                    review: &review,
                    key_proof: &proof,
                },
                |_| {
                    #[cfg(feature = "regtest-fault-injection")]
                    {
                        recovery_faults.authorize(trade_id, review.context())
                    }
                    #[cfg(not(feature = "regtest-fault-injection"))]
                    {
                        true
                    }
                },
            )?
            .ok_or("approval rejected")?;
            let mut output = summary(&journal, trade_id, "authorized")?;
            output["context"] = review.context().into();
            output["record"] = journal.load(trade_id)?.ok_or("trade unavailable")?.1
                ["recovery_authorizations"]
                .as_array()
                .and_then(|rows| rows.last())
                .cloned()
                .ok_or("authorization missing")?;
            Ok(output)
        }
        Command::Import { .. } => unreachable!(),
    }
}

fn main() {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let mut stage = "configuration";
    let mut result = || -> Result<Value, Box<dyn std::error::Error>> {
        if args.len() != 2 || args[0] != "--config" {
            return Err("explicit local configuration required".into());
        }
        let path = Path::new(&args[1]);
        let config: Config = serde_json::from_slice(&read(path, 32768)?)?;
        run(&config, path, &mut stage)
    };
    match result() {
        Ok(value) => println!("{value}"),
        Err(_) => {
            eprintln!("local recovery rejected at stage={stage}; check private paths, signed terms, current chains and approval");
            std::process::exit(1);
        }
    }
}
