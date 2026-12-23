#![recursion_limit = "256"]

#[path = "common/funding_preparation.rs"]
mod funding_preparation;
#[cfg(feature = "regtest-fault-injection")]
#[path = "common/native_funding_fault.rs"]
mod native_funding_fault;
#[cfg(feature = "regtest-fault-injection")]
#[path = "common/native_inventory_fault.rs"]
mod native_inventory_fault;
#[cfg(feature = "regtest-fault-injection")]
#[path = "common/native_reveal_fault.rs"]
mod native_reveal_fault;
#[cfg(feature = "regtest-fault-injection")]
#[path = "common/native_secret_fault.rs"]
mod native_secret_fault;
#[path = "common/negotiation.rs"]
mod negotiation;

use purity_chain_backends::{ChainKind, ElectrumBackend, RegtestRuntimeProfile};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    Journal, LocalCancelFeeQuotePolicy, LocalCancelPreparationPolicy,
    LocalFirstRedeemFeeQuotePolicy, LocalRefundFeeQuotePolicy, LocalRevealDispatchPolicy,
    LocalSecondRedeemPreparationPolicy, RecoveryResolutionStatus, RecoveryWatchStatus,
    SqliteCheckpointStore, StageFundingError, WatchError,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChainConfig {
    electrum_url: String,
    profile_path: PathBuf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentConfig {
    config_version: String,
    journal_path: PathBuf,
    checkpoint_path: PathBuf,
    journal_key_path: PathBuf,
    base_asset_profile_path: PathBuf,
    quote_asset_profile_path: PathBuf,
    base_dust_sat: u64,
    quote_dust_sat: u64,
    max_blocks: u64,
    interval_ms: u64,
    funding_queue: Option<FundingQueueConfig>,
    watch_review: Option<TradePolicyConfig<purity_swap_runtime::LocalWatchReviewPolicy>>,
    funding_preparation: Option<funding_preparation::Config>,
    funding_dispatch: Option<Vec<ElectrumFundingDispatchGrant>>,
    cancel_preparation: Option<CancelPreparationConfig>,
    cancel_dispatch: Option<Vec<ElectrumSpendDispatchGrant>>,
    refund_preparation: Option<RefundPreparationConfig>,
    refund_dispatch: Option<Vec<ElectrumSpendDispatchGrant>>,
    first_redeem_preparation: Option<FirstRedeemPreparationConfig>,
    first_redeem_dispatch: Option<Vec<ElectrumSpendDispatchGrant>>,
    second_redeem_preparation: Option<SecondRedeemPreparationConfig>,
    second_redeem_dispatch: Option<ElectrumSecondRedeemDispatchConfig>,
    maker_inventory: Option<TradePolicyConfig<purity_swap_runtime::LocalMakerInventoryPolicy>>,
    maker_cancel_inventory:
        Option<TradePolicyConfig<purity_swap_runtime::LocalMakerCancellationPolicy>>,
    maker_unreleased_inventory: Option<MakerUnreleasedInventoryConfig>,
    relay_inbox: Option<Vec<RelayInboxConfig>>,
    public_receipt_inbox: Option<Vec<PublicReceiptInboxConfig>>,
    relay_outbox: Option<Vec<RelayOutboxConfig>>,
    #[cfg(feature = "regtest-fault-injection")]
    public_regtest_inventory_fault: Option<native_inventory_fault::Config>,
    #[cfg(feature = "regtest-fault-injection")]
    public_regtest_secret_fault: Option<native_secret_fault::Config>,
    #[cfg(feature = "regtest-fault-injection")]
    public_regtest_reveal_fault: Option<native_reveal_fault::Config>,
    #[cfg(feature = "regtest-fault-injection")]
    public_regtest_funding_fault: Option<native_funding_fault::Config>,
    order_negotiation: Option<Vec<negotiation::Config>>,
    bitcoin: ChainConfig,
    purity: ChainConfig,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumFundingDispatchGrant {
    trade_id: String,
    txid: bitcoin::Txid,
    wtxid: bitcoin::Wtxid,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumSpendDispatchGrant {
    trade_id: String,
    txid: bitcoin::Txid,
    wtxid: bitcoin::Wtxid,
    max_fee_sat: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ElectrumSecondRedeemDispatchConfig {
    reveal_policy: LocalRevealDispatchPolicy,
    trades: Vec<ElectrumSpendDispatchGrant>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LocalTradeSigner {
    trade_id: String,
    key_path: PathBuf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RefundPreparationConfig {
    quote_policy: LocalRefundFeeQuotePolicy,
    trades: Vec<LocalTradeSigner>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FirstRedeemPreparationConfig {
    quote_policy: LocalFirstRedeemFeeQuotePolicy,
    trades: Vec<LocalTradeSigner>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LocalSecondRedeemSigner {
    trade_id: String,
    key_path: PathBuf,
    secret_path: Option<PathBuf>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SecondRedeemPreparationConfig {
    preparation_policy: LocalSecondRedeemPreparationPolicy,
    trades: Vec<LocalSecondRedeemSigner>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LocalCancelSigner {
    trade_id: String,
    input_key_paths: Vec<PathBuf>,
    return_script: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CancelPreparationConfig {
    quote_policy: LocalCancelFeeQuotePolicy,
    trades: Vec<LocalCancelSigner>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TradePolicy<P> {
    trade_id: String,
    policy: P,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TradePolicyConfig<P> {
    trades: Vec<TradePolicy<P>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MakerUnreleasedInventoryConfig {
    trades: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RelayInboxConfig {
    trade_id: String,
    relay_urls: Vec<String>,
    key_path: PathBuf,
    max_events: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PublicReceiptInboxConfig {
    trade_id: String,
    relay_urls: Vec<String>,
    max_events: usize,
    policy: purity_swap_runtime::LocalMakerInventoryPolicy,
}

impl PublicReceiptInboxConfig {
    fn is_valid(&self) -> bool {
        self.trade_id.len() == 64
            && self
                .trade_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            && (1..=4).contains(&self.relay_urls.len())
            && self.relay_urls.iter().collect::<BTreeSet<_>>().len() == self.relay_urls.len()
            && self
                .relay_urls
                .iter()
                .all(|url| purity_swap_runtime::valid_private_relay_url(url))
            && (1..=64).contains(&self.max_events)
            && self.policy.is_valid()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AbortPreparationConfig {
    phase: String,
    reason_code: String,
    lifetime_seconds: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReceiptCreationApproval {
    receipt_id: String,
    lifetime_seconds: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReceiptApprovalConfig {
    policy: purity_swap_runtime::LocalMakerInventoryPolicy,
    approve: Option<ReceiptCreationApproval>,
}

impl ReceiptApprovalConfig {
    fn is_valid(&self) -> bool {
        self.policy.is_valid()
            && self.approve.as_ref().is_none_or(|approval| {
                (1..=3600).contains(&approval.lifetime_seconds)
                    && approval.receipt_id.len() == 64
                    && approval
                        .receipt_id
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReceiptPublicationApproval {
    event_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReceiptPublicationConfig {
    policy: purity_swap_runtime::LocalMakerInventoryPolicy,
    approve: Option<ReceiptPublicationApproval>,
    #[serde(default)]
    send: bool,
}

impl ReceiptPublicationConfig {
    fn is_valid(&self) -> bool {
        self.policy.is_valid()
            && self.approve.as_ref().is_none_or(|approval| {
                approval.event_id.len() == 64
                    && approval
                        .event_id
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RelayOutboxConfig {
    trade_id: String,
    relay_urls: Vec<String>,
    identity_key_path: PathBuf,
    funding_notice_lifetime_seconds: Option<u64>,
    ready_lifetime_seconds: Option<u64>,
    abort: Option<AbortPreparationConfig>,
    abort_ack_lifetime_seconds: Option<u64>,
    #[serde(default)]
    send_receipt_proposals: bool,
    receipt_proposal: Option<ReceiptApprovalConfig>,
    public_receipt: Option<ReceiptApprovalConfig>,
    public_receipt_publication: Option<ReceiptPublicationConfig>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FundingQueueConfig {
    trades: Vec<FundingQueueTrade>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FundingQueueTrade {
    trade_id: String,
    policy: purity_swap_runtime::LocalFundingQueuePolicy,
}

fn load_funding_queue_policies(
    config: Option<&FundingQueueConfig>,
) -> Result<BTreeMap<String, purity_swap_runtime::LocalFundingQueuePolicy>, &'static str> {
    let mut policies = BTreeMap::new();
    if let Some(queue) = config {
        if !(1..=4).contains(&queue.trades.len()) {
            return Err("invalid funding queue grants");
        }
        for trade in &queue.trades {
            if trade.trade_id.len() != 64
                || !trade
                    .trade_id
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                || !trade.policy.is_valid()
                || policies
                    .insert(trade.trade_id.clone(), trade.policy.clone())
                    .is_some()
            {
                return Err("invalid funding queue grants");
            }
        }
    }
    Ok(policies)
}

fn load_trade_policies<P: Clone>(
    config: Option<&TradePolicyConfig<P>>,
    is_valid: impl Fn(&P) -> bool,
    [empty_error, invalid_error]: [&'static str; 2],
) -> Result<BTreeMap<String, P>, &'static str> {
    let mut policies = BTreeMap::new();
    if let Some(config) = config {
        if config.trades.is_empty() {
            return Err(empty_error);
        }
        for trade in &config.trades {
            if !is_valid(&trade.policy)
                || trade.trade_id.len() != 64
                || !trade
                    .trade_id
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                || policies
                    .insert(trade.trade_id.clone(), trade.policy.clone())
                    .is_some()
            {
                return Err(invalid_error);
            }
        }
    }
    Ok(policies)
}

fn read_profile(path: &Path, expected: ChainKind) -> Result<RegtestRuntimeProfile, &'static str> {
    let raw = fs::read(path).map_err(|_| "chain profile unavailable")?;
    let profile =
        RegtestRuntimeProfile::parse(&raw).map_err(|_| "invalid regtest chain profile")?;
    if profile.chain() != expected {
        return Err("chain profile does not match endpoint");
    }
    Ok(profile)
}

fn read_asset(path: &PathBuf, ticker: &str, chain_profile: &str) -> Result<String, &'static str> {
    let raw = fs::read(path).map_err(|_| "asset profile unavailable")?;
    let value = purity_wire::parse_strict(&raw).map_err(|_| "invalid asset profile")?;
    let fields = value.as_object().ok_or("invalid asset profile")?;
    if fields.len() != 4
        || value["asset_version"] != "1"
        || (value["ticker"] != ticker && !(ticker == "BTC1" && value["ticker"] == "PUR"))
        || value["chain_profile"] != chain_profile
        || value["decimals"] != "8"
    {
        return Err("asset profile does not match BTC1/BTC regtest chains");
    }
    purity_wire::digest("Purity/AssetProfile/v1", &value).map_err(|_| "invalid asset profile")
}

fn read_key(path: &PathBuf) -> Result<Zeroizing<[u8; 32]>, &'static str> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "journal key unavailable")?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.permissions().mode() & 0o077 != 0
    {
        return Err("journal key requires a private regular file");
    }
    let bytes = Zeroizing::new(fs::read(path).map_err(|_| "journal key unavailable")?);
    if bytes.len() != 32 {
        return Err("journal key must be exactly 32 bytes");
    }
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&bytes);
    Ok(key)
}

struct LoadedCancelPreparation {
    policies: BTreeMap<String, LocalCancelPreparationPolicy>,
    keys: BTreeMap<String, Zeroizing<Vec<[u8; 32]>>>,
}

fn load_cancel_preparation(
    config: Option<&CancelPreparationConfig>,
) -> Result<LoadedCancelPreparation, &'static str> {
    let mut cancel_policies = BTreeMap::new();
    let mut cancel_keys = BTreeMap::new();
    if let Some(preparation) = config {
        if !preparation.quote_policy.is_valid() || preparation.trades.is_empty() {
            return Err("invalid cancel preparation policy or empty authorization list");
        }
        for trade in &preparation.trades {
            if trade.trade_id.len() != 64
                || !trade
                    .trade_id
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                || trade.input_key_paths.is_empty()
                || trade.input_key_paths.iter().any(|path| !path.is_absolute())
                || trade.return_script.len() != 44
                || cancel_policies.contains_key(&trade.trade_id)
            {
                return Err("invalid or duplicate cancel signer authorization");
            }
            let bytes =
                hex::decode(&trade.return_script).map_err(|_| "invalid cancel return script")?;
            let script = bitcoin::ScriptBuf::from_bytes(bytes);
            if !script.is_p2wpkh() || script.to_hex_string() != trade.return_script {
                return Err("cancel return script must be canonical native P2WPKH");
            }
            let mut keys = Zeroizing::new(Vec::new());
            for path in &trade.input_key_paths {
                let key = read_key(path)
                    .map_err(|_| "cancel signer requires private 32-byte key files")?;
                bitcoin::secp256k1::SecretKey::from_slice(&*key)
                    .map_err(|_| "invalid cancel signing key")?;
                keys.push(*key);
            }
            cancel_policies.insert(
                trade.trade_id.clone(),
                LocalCancelPreparationPolicy {
                    quote_policy: preparation.quote_policy,
                    return_script: script,
                },
            );
            cancel_keys.insert(trade.trade_id.clone(), keys);
        }
    }
    Ok(LoadedCancelPreparation {
        policies: cancel_policies,
        keys: cancel_keys,
    })
}

fn run_agent(config: AgentConfig, once: bool, stopping: &AtomicBool) -> Result<(), &'static str> {
    if [
        &config.journal_path,
        &config.checkpoint_path,
        &config.journal_key_path,
        &config.base_asset_profile_path,
        &config.quote_asset_profile_path,
        &config.bitcoin.profile_path,
        &config.purity.profile_path,
    ]
    .iter()
    .any(|path| !path.is_absolute())
    {
        return Err("agent paths must be absolute");
    }
    if config.config_version != "1"
        || !(1..=128).contains(&config.max_blocks)
        || !(100..=60_000).contains(&config.interval_ms)
        || !(546..=2_100_000_000_000_000).contains(&config.base_dust_sat)
        || !(546..=2_100_000_000_000_000).contains(&config.quote_dust_sat)
        || config.journal_path == config.checkpoint_path
        || config.journal_path == config.journal_key_path
        || config.checkpoint_path == config.journal_key_path
    {
        return Err("invalid regtest agent limits or paths");
    }
    if !config.journal_path.is_file() || !config.checkpoint_path.is_file() {
        return Err("agent requires an existing guarded journal");
    }
    let inboxes = config.relay_inbox.as_deref().unwrap_or(&[]);
    let mut inbox_trades = BTreeSet::new();
    if inboxes.len() > 4
        || inboxes.iter().any(|inbox| {
            !inbox_trades.insert(inbox.trade_id.clone())
                || inbox.trade_id.len() != 64
                || !inbox
                    .trade_id
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                || inbox.relay_urls.is_empty()
                || inbox.relay_urls.len() > 4
                || inbox.relay_urls.iter().collect::<BTreeSet<_>>().len() != inbox.relay_urls.len()
                || inbox
                    .relay_urls
                    .iter()
                    .any(|url| !purity_swap_runtime::valid_private_relay_url(url))
                || !(1..=64).contains(&inbox.max_events)
                || !inbox.key_path.is_absolute()
                || inbox.key_path == config.journal_key_path
                || inbox.key_path == config.journal_path
                || inbox.key_path == config.checkpoint_path
        })
    {
        return Err("invalid relay inbox configuration");
    }
    let public_inboxes = config.public_receipt_inbox.as_deref().unwrap_or(&[]);
    let mut public_trades = BTreeSet::new();
    if public_inboxes.len() > 4
        || public_inboxes
            .iter()
            .any(|i| !i.is_valid() || !public_trades.insert(i.trade_id.clone()))
    {
        return Err("invalid public receipt inbox configuration");
    }
    let outboxes = config.relay_outbox.as_deref().unwrap_or(&[]);
    let mut outbox_trades = BTreeSet::new();
    if outboxes.len() > 4
        || outboxes.iter().any(|outbox| {
            !outbox_trades.insert(outbox.trade_id.clone())
                || outbox.trade_id.len() != 64
                || !outbox
                    .trade_id
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                || outbox.relay_urls.is_empty()
                || outbox.relay_urls.len() > 4
                || outbox.relay_urls.iter().collect::<BTreeSet<_>>().len()
                    != outbox.relay_urls.len()
                || outbox
                    .relay_urls
                    .iter()
                    .any(|url| !purity_swap_runtime::valid_private_relay_url(url))
                || !outbox.identity_key_path.is_absolute()
                || outbox
                    .funding_notice_lifetime_seconds
                    .is_some_and(|ttl| !(1..=3600).contains(&ttl))
                || outbox
                    .ready_lifetime_seconds
                    .is_some_and(|ttl| !(1..=3600).contains(&ttl))
                || outbox
                    .abort_ack_lifetime_seconds
                    .is_some_and(|ttl| !(1..=3600).contains(&ttl))
                || [
                    outbox.receipt_proposal.as_ref(),
                    outbox.public_receipt.as_ref(),
                ]
                .into_iter()
                .flatten()
                .any(|config| !config.is_valid())
                || outbox
                    .public_receipt_publication
                    .as_ref()
                    .is_some_and(|config| !config.is_valid())
                || outbox.abort.as_ref().is_some_and(|grant| {
                    !(1..=3600).contains(&grant.lifetime_seconds)
                        || [&grant.phase, &grant.reason_code].into_iter().any(|code| {
                            !(1..=64).contains(&code.len())
                                || !code
                                    .bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
                        })
                })
                || outbox.identity_key_path == config.journal_key_path
                || outbox.identity_key_path == config.journal_path
                || outbox.identity_key_path == config.checkpoint_path
                || inboxes
                    .iter()
                    .any(|inbox| inbox.key_path == outbox.identity_key_path)
        })
    {
        return Err("invalid relay outbox configuration");
    }
    let mut maker_unreleased_trades = BTreeSet::new();
    if let Some(authorization) = &config.maker_unreleased_inventory {
        if authorization.trades.is_empty() {
            return Err("empty maker unreleased inventory authorization list");
        }
        for trade in &authorization.trades {
            if trade.len() != 64
                || !trade
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                || !maker_unreleased_trades.insert(trade.clone())
            {
                return Err("invalid or duplicate maker unreleased inventory authorization");
            }
        }
    }
    let bitcoin_profile = read_profile(&config.bitcoin.profile_path, ChainKind::Bitcoin)?;
    let purity_profile = read_profile(&config.purity.profile_path, ChainKind::Purity)?;
    let bitcoin =
        ElectrumBackend::from_runtime_profile(&config.bitcoin.electrum_url, &bitcoin_profile)
            .map_err(|_| "invalid Bitcoin Core Electrum source")?;
    let purity =
        ElectrumBackend::from_runtime_profile(&config.purity.electrum_url, &purity_profile)
            .map_err(|_| "invalid Bitcoin Purity Electrum source")?;
    let base_asset = read_asset(&config.base_asset_profile_path, "BTC1", purity_profile.id())?;
    let quote_asset = read_asset(
        &config.quote_asset_profile_path,
        "BTC",
        bitcoin_profile.id(),
    )?;
    let assets = ApprovedAssetLimits {
        base_asset_profile: &base_asset,
        quote_asset_profile: &quote_asset,
        base_chain_profile: purity_profile.id(),
        quote_chain_profile: bitcoin_profile.id(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: config.base_dust_sat,
        quote_dust: config.quote_dust_sat,
    };
    let key = read_key(&config.journal_key_path)?;
    let funding_queue_policies = load_funding_queue_policies(config.funding_queue.as_ref())?;
    let watch_review_policies = load_trade_policies(
        config.watch_review.as_ref(),
        purity_swap_runtime::LocalWatchReviewPolicy::is_valid,
        [
            "empty watch review authorization list",
            "invalid or duplicate watch review authorization",
        ],
    )?;
    let maker_inventory_errors = [
        "empty maker inventory authorization list",
        "invalid or duplicate maker inventory authorization",
    ];
    let maker_inventory_policies = load_trade_policies(
        config.maker_inventory.as_ref(),
        purity_swap_runtime::LocalMakerInventoryPolicy::is_valid,
        maker_inventory_errors,
    )?;
    let maker_cancel_policies = load_trade_policies(
        config.maker_cancel_inventory.as_ref(),
        purity_swap_runtime::LocalMakerCancellationPolicy::is_valid,
        maker_inventory_errors,
    )?;
    let funding_grants = funding_preparation::load(config.funding_preparation.as_ref(), &key)?;
    let LoadedCancelPreparation {
        policies: cancel_policies,
        keys: cancel_keys,
    } = load_cancel_preparation(config.cancel_preparation.as_ref())?;
    if cancel_keys.len() > 4
        || cancel_keys
            .values()
            .any(|keys| keys.len() > 16 || keys.contains(&*key))
    {
        return Err("invalid Electrum cancellation signing grants");
    }
    let dispatch_grants = config.funding_dispatch.as_deref().unwrap_or(&[]);
    let mut approved_trades = BTreeSet::new();
    if config.funding_dispatch.is_some() && !(1..=4).contains(&dispatch_grants.len())
        || dispatch_grants.iter().any(|grant| {
            !funding_queue_policies.contains_key(&grant.trade_id)
                || !approved_trades.insert(&grant.trade_id)
        })
    {
        return Err("invalid Electrum funding dispatch grants");
    }
    let valid_trade = |trade: &str| {
        trade.len() == 64
            && trade
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    };
    let trade_signers = |trades: &[LocalTradeSigner], valid_policy: bool| {
        if !valid_policy || !(1..=4).contains(&trades.len()) {
            return Err("invalid Electrum spend preparation grants");
        }
        let mut signers = BTreeMap::new();
        for trade in trades {
            if !valid_trade(&trade.trade_id)
                || !trade.key_path.is_absolute()
                || signers.contains_key(&trade.trade_id)
            {
                return Err("invalid Electrum spend preparation grants");
            }
            let signer = read_key(&trade.key_path)?;
            if *signer == *key || bitcoin::secp256k1::SecretKey::from_slice(&*signer).is_err() {
                return Err("invalid Electrum spend signing key");
            }
            signers.insert(trade.trade_id.clone(), signer);
        }
        Ok(signers)
    };
    let spend_grants = |grants: Option<&[ElectrumSpendDispatchGrant]>| {
        let mut approved = BTreeMap::new();
        if let Some(grants) = grants {
            if !(1..=4).contains(&grants.len())
                || grants.iter().any(|grant| {
                    !valid_trade(&grant.trade_id)
                        || !(1..=2_100_000_000_000_000).contains(&grant.max_fee_sat)
                        || approved
                            .insert(grant.trade_id.clone(), grant.clone())
                            .is_some()
                })
            {
                return Err("invalid Electrum spend dispatch grants");
            }
        }
        Ok(approved)
    };
    let refund_signers = config
        .refund_preparation
        .as_ref()
        .map(|policy| {
            trade_signers(
                &policy.trades,
                policy.quote_policy.is_valid_for_preparation(),
            )
            .map(|keys| (policy.quote_policy, keys))
        })
        .transpose()?;
    let first_redeem_signers = config
        .first_redeem_preparation
        .as_ref()
        .map(|policy| {
            trade_signers(&policy.trades, policy.quote_policy.is_valid())
                .map(|keys| (policy.quote_policy, keys))
        })
        .transpose()?;
    let refund_grants = spend_grants(config.refund_dispatch.as_deref())?;
    let cancel_grants = spend_grants(config.cancel_dispatch.as_deref())?;
    let first_redeem_grants = spend_grants(config.first_redeem_dispatch.as_deref())?;
    let second_redeem_grants = spend_grants(
        config
            .second_redeem_dispatch
            .as_ref()
            .map(|scope| scope.trades.as_slice()),
    )?;
    if config
        .second_redeem_dispatch
        .as_ref()
        .is_some_and(|scope| !scope.reveal_policy.is_valid())
    {
        return Err("invalid Electrum second redeem dispatch policy");
    }
    let mut initiator_signers = BTreeMap::new();
    if let Some(scope) = &config.second_redeem_preparation {
        let policy = &scope.preparation_policy;
        if !policy.is_valid() || !(1..=4).contains(&scope.trades.len()) {
            return Err("invalid Electrum second redeem preparation grants");
        }
        for trade in &scope.trades {
            if !valid_trade(&trade.trade_id)
                || !trade.key_path.is_absolute()
                || initiator_signers.contains_key(&trade.trade_id)
                || match (&trade.secret_path, policy.use_bound_local_secret) {
                    (None, true) => false,
                    (Some(path), false) => {
                        !path.is_absolute()
                            || path == &trade.key_path
                            || path == &config.journal_key_path
                    }
                    _ => true,
                }
            {
                return Err("invalid Electrum second redeem preparation grants");
            }
            let signer = read_key(&trade.key_path)?;
            if *signer == *key || bitcoin::secp256k1::SecretKey::from_slice(&*signer).is_err() {
                return Err("invalid Electrum second redeem signing key");
            }
            initiator_signers.insert(
                trade.trade_id.clone(),
                (policy, signer, trade.secret_path.as_ref()),
            );
        }
    }
    let order_configs = config.order_negotiation.as_deref().unwrap_or(&[]);
    negotiation::validate(order_configs)?;
    let mut order_forbidden = Zeroizing::new(vec![*key]);
    order_forbidden.extend(
        funding_grants
            .iter()
            .flat_map(|grant| grant.key_material())
            .copied(),
    );
    order_forbidden.extend(
        refund_signers
            .iter()
            .flat_map(|(_, keys)| keys.values())
            .chain(
                first_redeem_signers
                    .iter()
                    .flat_map(|(_, keys)| keys.values()),
            )
            .map(|key| **key),
    );
    order_forbidden.extend(initiator_signers.values().map(|(_, key, _)| **key));
    order_forbidden.extend(cancel_keys.values().flat_map(|keys| keys.iter()).copied());
    let mut inbox_keys = BTreeMap::new();
    for inbox in inboxes {
        let recipient = read_key(&inbox.key_path)?;
        if order_forbidden.contains(&*recipient) {
            return Err("mailbox key must be separate from journal and signing keys");
        }
        inbox_keys.insert(inbox.trade_id.clone(), recipient);
    }
    let mut outbox_keys = BTreeMap::new();
    for outbox in outboxes {
        let identity = read_key(&outbox.identity_key_path)?;
        if order_forbidden.contains(&*identity)
            || inbox_keys.values().any(|mailbox| **mailbox == *identity)
        {
            return Err("identity key must be separate from journal, mailbox and funding signers");
        }
        outbox_keys.insert(outbox.trade_id.clone(), identity);
    }
    let existing_mailboxes =
        Zeroizing::new(inbox_keys.values().map(|key| **key).collect::<Vec<_>>());
    let existing_identities =
        Zeroizing::new(outbox_keys.values().map(|key| **key).collect::<Vec<_>>());
    let orders = negotiation::load(
        order_configs,
        &assets,
        &order_forbidden,
        &existing_mailboxes,
        &existing_identities,
    )?;
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_secret_fault {
        negotiation::validate_secret_fault(&orders, fault)?;
    }
    let checkpoint = SqliteCheckpointStore::open(&config.checkpoint_path)
        .map_err(|_| "checkpoint unavailable")?;
    #[cfg(feature = "regtest-fault-injection")]
    let (inventory_faults, checkpoint) = native_inventory_fault::wrap(
        config.public_regtest_inventory_fault.as_ref(),
        checkpoint,
        &config.journal_path,
        &key,
    )?;
    #[cfg(feature = "regtest-fault-injection")]
    let (secret_faults, checkpoint) = native_secret_fault::wrap(
        config.public_regtest_secret_fault.as_ref(),
        checkpoint,
        &config.journal_path,
        &config.checkpoint_path,
        &key,
    )?;
    #[cfg(feature = "regtest-fault-injection")]
    let checkpoint = native_reveal_fault::wrap(
        config.public_regtest_reveal_fault.as_ref(),
        checkpoint,
        &config.journal_path,
        &config.checkpoint_path,
        &key,
    )?;
    #[cfg(feature = "regtest-fault-injection")]
    let checkpoint = native_funding_fault::wrap(
        config.public_regtest_funding_fault.as_ref(),
        checkpoint,
        &config.journal_path,
        &config.checkpoint_path,
        &key,
    )?;
    let mut journal = Journal::open_guarded(&config.journal_path, &key, checkpoint).map_err(
        |error| match error {
            purity_swap_runtime::Error::Storage => "guarded journal cannot be opened: storage",
            purity_swap_runtime::Error::Conflict => "guarded journal cannot be opened: conflict",
        },
    )?;
    let backends = [&purity, &bitcoin];
    for inbox in inboxes {
        let (_, state) = journal
            .load(&inbox.trade_id)
            .map_err(|_| "mailbox journal access failed")?
            .ok_or("mailbox trade unavailable")?;
        if state["ready_sent"] != true {
            let outbox = outboxes
                .iter()
                .find(|outbox| {
                    outbox.trade_id == inbox.trade_id && outbox.ready_lifetime_seconds.is_some()
                })
                .ok_or("mailbox requires local READY or explicit creation permission")?;
            purity_swap_runtime::ready_preparation_mailbox(
                &journal,
                &assets,
                &inbox.trade_id,
                &outbox_keys[&outbox.trade_id],
                &inbox_keys[&inbox.trade_id],
            )
            .map_err(|_| "mailbox key or agreement binding rejected")?;
        } else {
            purity_swap_runtime::private_swap_mailbox(
                &journal,
                &assets,
                &inbox.trade_id,
                &inbox_keys[&inbox.trade_id],
            )
            .map_err(|_| "mailbox key or agreement binding rejected")?;
        }
    }
    for outbox in outboxes {
        let (_, state) = journal
            .load(&outbox.trade_id)
            .map_err(|_| "identity journal access failed")?
            .ok_or("identity trade unavailable")?;
        if outbox.abort.is_some() && state.get("local_abort_event").is_none() {
            purity_swap_runtime::abort_preparation_identity(
                &journal,
                &assets,
                &outbox.trade_id,
                &outbox_keys[&outbox.trade_id],
            )
            .map_err(|_| "ABORT identity or agreement binding rejected")?;
        } else if outbox.ready_lifetime_seconds.is_some()
            && state["ready_sent"] != true
            && state.get("local_abort_event").is_none()
        {
            purity_swap_runtime::ready_preparation_identity(
                &journal,
                &assets,
                &outbox.trade_id,
                &outbox_keys[&outbox.trade_id],
            )
            .map_err(|_| "READY identity or agreement binding rejected")?;
        } else {
            purity_swap_runtime::private_swap_sender(
                &journal,
                &assets,
                &outbox.trade_id,
                &outbox_keys[&outbox.trade_id],
            )
            .map_err(|_| "identity key or signed peer contact rejected")?;
        }
    }
    while !stopping.load(Ordering::Acquire) {
        let mut received = Vec::new();
        for inbox in inboxes {
            let (_, state) = journal
                .load(&inbox.trade_id)
                .map_err(|_| "relay journal access failed")?
                .ok_or("relay trade unavailable")?;
            if state["ready_sent"] != true {
                received.push(json!({"trade_id":inbox.trade_id,"status":"not_ready"}));
                continue;
            }
            for (index, url) in inbox.relay_urls.iter().enumerate() {
                let result = purity_swap_runtime::poll_private_relay_inbox(
                    &mut journal,
                    &assets,
                    &inbox.trade_id,
                    url,
                    &inbox_keys[&inbox.trade_id],
                    inbox.max_events,
                );
                let status = match result {
                    Ok(report) => {
                        serde_json::to_value(report).map_err(|_| "relay result unavailable")?
                    }
                    Err(purity_swap_runtime::RelayInboxError::Transport) => json!("unavailable"),
                    Err(purity_swap_runtime::RelayInboxError::Protocol) => {
                        json!("protocol_rejected")
                    }
                    Err(purity_swap_runtime::RelayInboxError::Binding) => json!("binding_rejected"),
                    Err(purity_swap_runtime::RelayInboxError::Journal(_)) => {
                        return Err("relay journal access failed")
                    }
                };
                received
                    .push(json!({"trade_id":inbox.trade_id,"relay_index":index,"status":status}));
            }
        }
        let mut public_receipt_inbox = Vec::new();
        for inbox in public_inboxes {
            let (_, state) = journal
                .load(&inbox.trade_id)
                .map_err(|_| "public inbox journal access failed")?
                .ok_or("public inbox trade unavailable")?;
            if state["recovery_only"] == true
                || state["ready_sent"] != true
                || state["watch_installed"] != true
            {
                public_receipt_inbox
                    .push(json!({"trade_id":inbox.trade_id,"status":"isolated_or_not_ready"}));
                continue;
            }
            let mut polls = Vec::new();
            for (index, url) in inbox.relay_urls.iter().enumerate() {
                let status = match purity_swap_runtime::poll_public_receipt_relay_inbox(
                    &mut journal,
                    &assets,
                    &inbox.trade_id,
                    url,
                    inbox.max_events,
                ) {
                    Ok(report) => serde_json::to_value(report)
                        .map_err(|_| "public inbox result unavailable")?,
                    Err(purity_swap_runtime::RelayInboxError::Transport) => json!("unavailable"),
                    Err(purity_swap_runtime::RelayInboxError::Protocol) => {
                        json!("protocol_rejected")
                    }
                    Err(purity_swap_runtime::RelayInboxError::Binding) => json!("binding_rejected"),
                    Err(purity_swap_runtime::RelayInboxError::Journal(_)) => {
                        return Err("public inbox journal access failed")
                    }
                };
                polls.push(json!({"relay_index":index,"status":status}));
            }
            let result = (|| -> Result<serde_json::Value, StageFundingError> {
                let (_, state) = journal
                    .load(&inbox.trade_id)?
                    .ok_or(StageFundingError::State)?;
                if state["local_public_receipts"]
                    .as_array()
                    .is_none_or(|v| v.is_empty())
                    || state["peer_public_receipts"]
                        .as_array()
                        .is_none_or(|v| v.is_empty())
                {
                    return Ok(json!({"status":"waiting_for_signatures"}));
                }
                let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
                    &journal,
                    &inbox.trade_id,
                    &assets,
                )?;
                let value = &state["signed_agreement_transcript"]["order"];
                let order = purity_wire::verify(
                    &purity_wire::canonical(value).map_err(|_| StageFundingError::State)?,
                    purity_wire::VerifyTime {
                        now: purity_wire::uint(&value["created_at"])
                            .map_err(|_| StageFundingError::State)?,
                        future_tolerance: 0,
                    },
                )
                .map_err(|_| StageFundingError::State)?;
                let own =
                    purity_swap_runtime::owned_frozen_regtest_htlc_outpoint(&journal, &agreement)?;
                let initiator = (state["ready_event"]["author_pubkey"]
                    == agreement.validated().terms()["maker_pubkey"])
                    == (agreement.validated().terms()["initiator_party"] == "maker");
                let (first_outpoint, second_outpoint) = if initiator {
                    (
                        own,
                        purity_swap_runtime::load_peer_second_funding_outpoint(
                            &journal, &agreement,
                        )?
                        .ok_or(StageFundingError::State)?,
                    )
                } else {
                    (
                        purity_swap_runtime::load_peer_first_funding_outpoint(
                            &journal, &agreement,
                        )?,
                        own,
                    )
                };
                let select = |profile: &str| {
                    backends
                        .iter()
                        .copied()
                        .find(|b| b.bound_runtime_profile_id() == profile)
                        .ok_or(StageFundingError::State)
                };
                let request = purity_swap_runtime::RegtestSettlementReviewRequest {
                    agreement: &agreement,
                    first_outpoint,
                    second_outpoint,
                    first_backend: select(&agreement.validated().first().chain_profile)?,
                    second_backend: select(&agreement.validated().second().chain_profile)?,
                    policy: &inbox.policy.settlement,
                    recent_reorg_depth: inbox.policy.recent_reorg_depth,
                    clock_uncertainty_seconds: inbox.policy.clock_uncertainty_seconds,
                };
                let (proof, pair) = purity_swap_runtime::review_public_trade_receipt_pair(
                    &request,
                    &order,
                    &mut journal,
                )?;
                Ok(
                    json!({"status":"verified_pair","receipt_id":proof.receipt_id(),"receipt_body":proof.body(),
                    "event_ids":[pair[0].id(),pair[1].id()],"first_tip":hex::encode(proof.review().first.tip),
                    "second_tip":hex::encode(proof.review().second.tip)}),
                )
            })();
            let mut report = match result {
                Ok(report) => report,
                Err(StageFundingError::Journal(_)) => {
                    return Err("public pair journal access failed")
                }
                Err(StageFundingError::Backend) => json!({"status":"backend_unavailable"}),
                Err(error) => json!({"status":"review_rejected","error":format!("{error:?}")}),
            };
            report["trade_id"] = inbox.trade_id.clone().into();
            report["polls"] = polls.into();
            public_receipt_inbox.push(report);
        }
        let mut control_preparations = Vec::new();
        let mut new_controls = BTreeSet::new();
        for outbox in outboxes {
            let (_, state) = journal
                .load(&outbox.trade_id)
                .map_err(|_| "control journal access failed")?
                .ok_or("control trade unavailable")?;
            if let Some(grant) = &outbox.abort {
                let status = if state["recovery_only"] == true {
                    "isolated"
                } else if state.get("local_abort_event").is_some() {
                    "already_prepared"
                } else {
                    purity_swap_runtime::prepare_local_abort(
                        &mut journal,
                        &assets,
                        purity_swap_runtime::LocalAbortRequest {
                            trade_id: &outbox.trade_id,
                            phase: &grant.phase,
                            reason_code: &grant.reason_code,
                            lifetime_seconds: grant.lifetime_seconds,
                        },
                        &outbox_keys[&outbox.trade_id],
                        0,
                    )
                    .map_err(|_| "ABORT preparation rejected; funds cycle not run")?;
                    new_controls.insert((outbox.trade_id.as_str(), "ABORT"));
                    "prepared"
                };
                control_preparations.push(
                    json!({"trade_id":outbox.trade_id,"message_type":"ABORT","status":status}),
                );
            }
            if let Some(ttl) = outbox.abort_ack_lifetime_seconds {
                let status = if state["recovery_only"] == true {
                    "isolated"
                } else if state.get("local_abort_ack_event").is_some() {
                    "already_prepared"
                } else if state.get("peer_abort_event").is_none() {
                    "no_peer_abort"
                } else {
                    match purity_swap_runtime::prepare_local_abort_ack(
                        &mut journal,
                        &assets,
                        &outbox.trade_id,
                        &outbox_keys[&outbox.trade_id],
                        ttl,
                        0,
                    ) {
                        Ok(_) => {
                            new_controls.insert((outbox.trade_id.as_str(), "ABORT_ACK"));
                            "prepared"
                        }
                        Err(purity_swap_runtime::Error::Conflict) => "preparation_rejected",
                        Err(purity_swap_runtime::Error::Storage) => {
                            return Err("control journal access failed")
                        }
                    }
                };
                control_preparations.push(
                    json!({"trade_id":outbox.trade_id,"message_type":"ABORT_ACK","status":status}),
                );
            }
        }
        let observed = purity_swap_runtime::poll_durable_regtest_watches(
            &mut journal,
            &assets,
            [&purity, &bitcoin],
            config.max_blocks,
        )
        .map_err(|_| "Electrum watch cycle failed")?;
        let funding = purity_swap_runtime::poll_durable_regtest_fundings(
            &mut journal,
            &assets,
            [&purity, &bitcoin],
        )
        .map_err(|_| "Electrum funding observation failed")?;
        let peer_funding = purity_swap_runtime::poll_durable_regtest_peer_fundings(
            &mut journal,
            &assets,
            [&purity, &bitcoin],
        )
        .map_err(|_| "Electrum peer funding observation failed")?;
        let secrets = purity_swap_runtime::poll_durable_regtest_secret_sources(
            &mut journal,
            &assets,
            [&purity, &bitcoin],
            config.max_blocks,
        )
        .map_err(|_| "Electrum public spend observation failed")?;
        let settled = purity_swap_runtime::poll_durable_regtest_resolutions(
            &mut journal,
            &assets,
            [&purity, &bitcoin],
        )
        .map_err(|_| "Electrum settlement observation failed")?;
        let maker_inventory = purity_swap_runtime::poll_durable_regtest_maker_inventories(
            &mut journal,
            &assets,
            [&purity, &bitcoin],
            &maker_inventory_policies,
            |_trade, _| {
                #[cfg(feature = "regtest-fault-injection")]
                {
                    inventory_faults.authorize(_trade)
                }
                #[cfg(not(feature = "regtest-fault-injection"))]
                {
                    true
                }
            },
        )
        .map_err(|_| "maker inventory cycle failed")?;
        let maker_cancel_inventory =
            purity_swap_runtime::poll_durable_regtest_cancelled_maker_inventories(
                &mut journal,
                &assets,
                [&purity, &bitcoin],
                &maker_cancel_policies,
                |_trade, _| {
                    #[cfg(feature = "regtest-fault-injection")]
                    {
                        inventory_faults.authorize(_trade)
                    }
                    #[cfg(not(feature = "regtest-fault-injection"))]
                    {
                        true
                    }
                },
            )
            .map_err(|_| "maker cancellation inventory cycle failed")?;
        let maker_unreleased_inventory =
            purity_swap_runtime::poll_durable_unreleased_maker_inventories(
                &mut journal,
                &assets,
                &maker_unreleased_trades,
                |_trade, _| {
                    #[cfg(feature = "regtest-fault-injection")]
                    {
                        inventory_faults.authorize(_trade)
                    }
                    #[cfg(not(feature = "regtest-fault-injection"))]
                    {
                        true
                    }
                },
            )
            .map_err(|_| "maker unreleased inventory cycle failed")?;
        let mut refund_preparations = Vec::new();
        let mut refund_dispatches = Vec::new();
        let mut refund_candidates = Vec::new();
        let mut first_redeem_preparations = Vec::new();
        let mut first_redeem_dispatches = Vec::new();
        let mut first_redeem_candidates = Vec::new();
        let mut second_redeem_preparations = Vec::new();
        let mut second_redeem_dispatches = Vec::new();
        let mut second_redeem_candidates = Vec::new();
        let status = |result: Result<serde_json::Value, StageFundingError>, rejected: &str| {
            Ok(match result {
                Ok(status) => status,
                Err(StageFundingError::Journal(_)) => return Err("spend journal unavailable"),
                Err(StageFundingError::Backend) => json!("backend_unavailable"),
                Err(StageFundingError::LocalPolicy) => json!("local_policy_rejected"),
                Err(_) => json!(rejected),
            })
        };
        let cancel_backend =
            |state: &serde_json::Value, agreement: &purity_swap::SignedAgreement| {
                let terms = agreement.validated();
                match state["ready_event"]["payload"]["sender_role"].as_str() {
                    Some("Initiator") => Some(&terms.first().chain_profile),
                    Some("Participant") => Some(&terms.second().chain_profile),
                    _ => None,
                }
                .and_then(|profile| {
                    if profile == assets.base_chain_profile {
                        Some(&purity)
                    } else if profile == assets.quote_chain_profile {
                        Some(&bitcoin)
                    } else {
                        None
                    }
                })
                .ok_or("cancel owner or chain unavailable")
            };
        let mut cancel_preparations = Vec::new();
        let mut cancel_candidates = Vec::new();
        for (trade, policy) in &cancel_policies {
            let state = journal
                .load(trade)
                .map_err(|_| "cancel journal unavailable")?;
            let value = if let Some((_, state)) = state.filter(|(_, state)| {
                state["recovery_only"] != true && state["funding_released"] == true
            }) {
                let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
                    &journal, trade, &assets,
                )
                .map_err(|_| "cancel agreement unavailable")?;
                status(
                    purity_swap_runtime::advance_recovered_regtest_cancel_with_quote(
                        &mut journal,
                        &agreement,
                        cancel_backend(&state, &agreement)?,
                        policy.return_script.clone(),
                        policy.quote_policy,
                        |intent, request| {
                            purity_swap::sign_funding_cancel(intent, request, &cancel_keys[trade])
                        },
                    )
                    .map(|status| json!(status)),
                    "preparation_rejected",
                )?
            } else {
                json!("funding_unavailable")
            };
            if let Some((_, state)) = journal
                .load(trade)
                .map_err(|_| "cancel journal unavailable")?
            {
                if state["recovery_only"] != true {
                    let latest = state["funding_cancel_replacements"]
                        .as_array()
                        .and_then(|replacements| replacements.last());
                    let candidate = latest.unwrap_or(&state["funding_cancel"]);
                    if let Some(raw) = candidate["raw_hex"].as_str() {
                        let bytes = hex::decode(raw).map_err(|_| "cancel candidate unavailable")?;
                        let tx: bitcoin::Transaction = bitcoin::consensus::deserialize(&bytes)
                            .map_err(|_| "cancel candidate unavailable")?;
                        if tx.compute_txid().to_string() != candidate["txid"] {
                            return Err("cancel candidate unavailable");
                        }
                        let submission = if latest.is_some() {
                            state["electrum_cancel_replacement_dispatches"]
                                .as_array()
                                .and_then(|attempts| attempts.last())
                                .filter(|attempt| attempt["txid"] == candidate["txid"])
                                .map_or(&serde_json::Value::Null, |attempt| &attempt["state"])
                        } else {
                            &state["electrum_cancel_dispatch"]["state"]
                        };
                        cancel_candidates.push(json!({"trade_id":trade,"txid":tx.compute_txid(),"wtxid":tx.compute_wtxid(),
                            "fee_sat":candidate["fee_sat"],"submission":submission}));
                    }
                }
            }
            cancel_preparations.push(json!({"trade_id":trade,"status":value}));
        }
        let mut cancel_dispatches = Vec::new();
        for (trade, grant) in &cancel_grants {
            let state = journal
                .load(trade)
                .map_err(|_| "cancel journal unavailable")?;
            let value = if let Some((_, state)) = state.filter(|(_, state)| {
                state["recovery_only"] != true && state.get("funding_cancel").is_some()
            }) {
                let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
                    &journal, trade, &assets,
                )
                .map_err(|_| "cancel agreement unavailable")?;
                let backend = cancel_backend(&state, &agreement)?;
                let result =
                    purity_swap_runtime::dispatch_queued_regtest_funding_cancel_with_electrum(
                        &mut journal,
                        &agreement,
                        backend,
                        |review| {
                            review.txid == grant.txid
                                && review.wtxid == grant.wtxid
                                && review.fee_sat <= grant.max_fee_sat
                        },
                    );
                status(result.map(|value| json!(value)), "cancel_dispatch_rejected")?
            } else {
                json!("candidate_unavailable")
            };
            cancel_dispatches.push(json!({"trade_id":trade,"status":value}));
        }
        let redeem_candidate =
            |trade: &str, amount: u64, state: &serde_json::Value, first: bool| {
                let (queued, attempts, original, replacements) = if first {
                    (
                        "queued_first_redeem",
                        "electrum_first_redeem_replacement_dispatches",
                        "electrum_first_redeem_dispatch",
                        "first_redeem_replacements",
                    )
                } else {
                    (
                        "queued_second_redeem",
                        "electrum_second_redeem_replacement_dispatches",
                        "electrum_second_redeem_dispatch",
                        "second_redeem_replacements",
                    )
                };
                let (candidate, submission) = if let Some(candidate) = state[replacements]
                    .as_array()
                    .and_then(|candidates| candidates.last())
                {
                    let attempt = state[attempts].as_array().and_then(|attempts| {
                        attempts
                            .iter()
                            .find(|attempt| attempt["txid"] == candidate["txid"])
                    });
                    (
                        candidate,
                        attempt.map_or(&serde_json::Value::Null, |attempt| &attempt["state"]),
                    )
                } else if let Some(candidate) = state.get(queued) {
                    (candidate, &state[original]["state"])
                } else {
                    return Ok(None);
                };
                let raw = candidate["raw_hex"]
                    .as_str()
                    .ok_or("redeem candidate unavailable")?;
                let bytes = hex::decode(raw).map_err(|_| "redeem candidate unavailable")?;
                let signed: bitcoin::Transaction = bitcoin::consensus::deserialize(&bytes)
                    .map_err(|_| "redeem candidate unavailable")?;
                let txid = signed.compute_txid();
                let fee = signed
                    .output
                    .first()
                    .and_then(|output| amount.checked_sub(output.value.to_sat()))
                    .ok_or("redeem candidate unavailable")?;
                if candidate["txid"] != txid.to_string() {
                    return Err("redeem candidate unavailable");
                }
                Ok(Some(
                    json!({"trade_id":trade,"txid":txid,"wtxid":signed.compute_wtxid(),
                "fee_sat":fee,"submission":submission}),
                ))
            };
        for item in &funding {
            let trade = &item.trade_id;
            let (_, state) = journal
                .load(trade)
                .map_err(|_| "spend journal unavailable")?
                .ok_or("spend journal unavailable")?;
            if state["recovery_only"] == true {
                continue;
            }
            let approval = refund_grants.get(trade);
            let signer = refund_signers
                .as_ref()
                .and_then(|(policy, keys)| keys.get(trade).map(|key| (*policy, key)));
            let queued = state.get("refund_attempts").is_some();
            let redeem_approval = first_redeem_grants.get(trade);
            let redeem_signer = first_redeem_signers
                .as_ref()
                .and_then(|(policy, keys)| keys.get(trade).map(|key| (*policy, key)));
            let redeem_queued = state.get("queued_first_redeem").is_some();
            let initiator_queued = state.get("queued_second_redeem").is_some();
            let initiator_signer = initiator_signers.get(trade);
            let initiator_approval = second_redeem_grants.get(trade);
            let refund_requested = queued || approval.is_some() || signer.is_some();
            let redeem_requested = state["ready_event"]["payload"]["sender_role"] == "Participant"
                && (redeem_queued || redeem_approval.is_some() || redeem_signer.is_some());
            let initiator_requested = state["ready_event"]["payload"]["sender_role"] == "Initiator"
                && (initiator_queued || initiator_signer.is_some() || initiator_approval.is_some());
            if !refund_requested && !redeem_requested && !initiator_requested {
                continue;
            }
            let agreement = match purity_swap_runtime::recover_signed_agreement_transcript(
                &journal, trade, &assets,
            ) {
                Ok(agreement) => agreement,
                Err(purity_swap_runtime::Error::Storage) => {
                    return Err("spend journal unavailable")
                }
                Err(_) => continue,
            };
            if redeem_requested {
                let leg = agreement.validated().first();
                let backend = if leg.chain_profile == assets.base_chain_profile {
                    &purity
                } else if leg.chain_profile == assets.quote_chain_profile {
                    &bitcoin
                } else {
                    continue;
                };
                if redeem_queued {
                    let result =
                        purity_swap_runtime::dispatch_queued_regtest_first_redeem_with_electrum(
                            &mut journal,
                            &agreement,
                            backend,
                            redeem_approval
                                .map_or(2_100_000_000_000_000, |grant| grant.max_fee_sat),
                            |review| {
                                redeem_approval.is_some_and(|grant| {
                                    review.trade_id == grant.trade_id
                                        && review.txid == grant.txid
                                        && review.wtxid == grant.wtxid
                                })
                            },
                        )
                        .map(|outcome| {
                            if redeem_approval.is_none()
                                && outcome == purity_swap_runtime::RedeemDispatchStatus::Rejected
                            {
                                json!("waiting_for_approval")
                            } else {
                                json!(outcome)
                            }
                        });
                    first_redeem_dispatches.push(json!({"trade_id":trade,
                        "status":status(result,"redeem_rejected")?}));
                } else if let Some((policy, key)) = redeem_signer {
                    let result = purity_swap_runtime::prepare_regtest_first_redeem_with_electrum(
                        &mut journal,
                        &agreement,
                        backend,
                        policy,
                        |intent, request, _| purity_swap::sign_htlc_spend(intent, request, key),
                    )
                    .map(|outcome| json!(outcome));
                    first_redeem_preparations.push(json!({"trade_id":trade,
                        "status":status(result,"redeem_rejected")?}));
                }
                let (_, latest) = journal
                    .load(trade)
                    .map_err(|_| "redeem journal unavailable")?
                    .ok_or("redeem journal unavailable")?;
                if let Some(candidate) = redeem_candidate(trade, leg.amount, &latest, true)? {
                    first_redeem_candidates.push(candidate);
                }
            }
            if initiator_requested {
                let terms = agreement.validated();
                let backends = if terms.first().chain_profile == assets.base_chain_profile
                    && terms.second().chain_profile == assets.quote_chain_profile
                {
                    [&purity, &bitcoin]
                } else if terms.first().chain_profile == assets.quote_chain_profile
                    && terms.second().chain_profile == assets.base_chain_profile
                {
                    [&bitcoin, &purity]
                } else {
                    continue;
                };
                if initiator_queued {
                    let result = match (initiator_approval, &config.second_redeem_dispatch) {
                        (Some(grant), Some(scope)) => purity_swap_runtime::dispatch_queued_regtest_second_redeem_with_electrum(
                            &mut journal, &agreement, backends, &scope.reveal_policy,
                            |review| review.trade_id == grant.trade_id && review.txid == grant.txid
                                && review.wtxid == grant.wtxid && review.fee_sat <= grant.max_fee_sat,
                        ),
                        _ => purity_swap_runtime::reconcile_queued_regtest_second_redeem(&mut journal, &agreement, backends[1]),
                    }.map(|outcome| {
                        if initiator_approval.is_none() && outcome == purity_swap_runtime::RedeemDispatchStatus::NotFound {
                            if state.get("second_redeem_confirmation").is_some() {
                                json!("revalidation_required")
                            } else {
                                state.get("electrum_second_redeem_dispatch").map_or(
                                    json!("waiting_for_approval"), |attempt| attempt["state"].clone())
                            }
                        } else {
                            json!(outcome)
                        }
                    });
                    second_redeem_dispatches.push(json!({"trade_id":trade,
                        "status":status(result,"redeem_rejected")?}));
                } else if let Some((policy, signer, secret_path)) = initiator_signer {
                    let result = (|| {
                        if state["funding_released"] != true
                            || state["watch_installed"] != true
                            || state["funding_cancel_requested"] == true
                            || state.get("local_abort_event").is_some()
                            || state.get("peer_abort_event").is_some()
                            || ["first", "second"].into_iter().any(|leg| {
                                state["watch_reorg_pending"][leg] == true
                                    || state["settlement_observation_fault"][leg] == true
                            })
                        {
                            return Err(StageFundingError::State);
                        }
                        let need_secret = state["secret_exposure_possible"] != true
                            && purity_swap_runtime::load_peer_second_funding_outpoint(
                                &journal, &agreement,
                            )?
                            .is_some();
                        let secret = if !need_secret {
                            Zeroizing::new([0u8; 32])
                        } else if policy.use_bound_local_secret {
                            purity_swap_runtime::load_initiator_secret(&journal, &agreement)?
                        } else {
                            read_key(secret_path.ok_or(StageFundingError::State)?)
                                .map_err(|_| StageFundingError::State)?
                        };
                        if need_secret
                            && (*secret == *key
                                || initiator_signers
                                    .values()
                                    .any(|(_, signer, _)| **signer == *secret)
                                || refund_signers
                                    .iter()
                                    .flat_map(|(_, keys)| keys.values())
                                    .chain(
                                        first_redeem_signers
                                            .iter()
                                            .flat_map(|(_, keys)| keys.values()),
                                    )
                                    .any(|signer| **signer == *secret)
                                || funding_grants
                                    .iter()
                                    .flat_map(|grant| grant.key_material())
                                    .any(|signer| *signer == *secret))
                        {
                            return Err(StageFundingError::State);
                        }
                        purity_swap_runtime::advance_recovered_regtest_second_redeem_with_quote(
                            &mut journal,
                            &agreement,
                            backends,
                            policy,
                            &secret,
                            |intent, request, _| {
                                purity_swap::sign_htlc_spend(intent, request, signer)
                            },
                        )
                    })()
                    .map(|outcome| json!(outcome));
                    second_redeem_preparations.push(json!({"trade_id":trade,
                        "status":status(result,"redeem_rejected")?}));
                }
                let (_, latest) = journal
                    .load(trade)
                    .map_err(|_| "redeem journal unavailable")?
                    .ok_or("redeem journal unavailable")?;
                if let Some(candidate) =
                    redeem_candidate(trade, terms.second().amount, &latest, false)?
                {
                    second_redeem_candidates.push(candidate);
                }
            }
            if !refund_requested {
                continue;
            }
            let leg = match state["ready_event"]["payload"]["sender_role"].as_str() {
                Some("Initiator") => agreement.validated().first(),
                Some("Participant") => agreement.validated().second(),
                _ => continue,
            };
            let backend = if leg.chain_profile == assets.base_chain_profile {
                &purity
            } else if leg.chain_profile == assets.quote_chain_profile {
                &bitcoin
            } else {
                continue;
            };
            if queued {
                let result = purity_swap_runtime::dispatch_queued_regtest_refund_with_electrum(
                    &mut journal,
                    &agreement,
                    backend,
                    approval.map_or(u64::MAX, |grant| grant.max_fee_sat),
                    |review| {
                        approval.is_some_and(|grant| {
                            review.trade_id == grant.trade_id
                                && review.txid == grant.txid
                                && review.wtxid == grant.wtxid
                        })
                    },
                )
                .map(|outcome| {
                    if approval.is_none()
                        && outcome == purity_swap_runtime::RefundDispatchStatus::Rejected
                    {
                        json!("waiting_for_approval")
                    } else {
                        json!(outcome)
                    }
                });
                refund_dispatches
                    .push(json!({"trade_id":trade,"status":status(result,"refund_rejected")?}));
            } else if let Some((policy, key)) = signer {
                let result = purity_swap_runtime::prepare_regtest_refund_with_electrum(
                    &mut journal,
                    &agreement,
                    backend,
                    policy,
                    |intent, request, _| purity_swap::sign_htlc_spend(intent, request, key),
                )
                .map(|outcome| json!(outcome));
                refund_preparations
                    .push(json!({"trade_id":trade,"status":status(result,"refund_rejected")?}));
            }
            let (_, state) = journal
                .load(trade)
                .map_err(|_| "refund journal unavailable")?
                .ok_or("refund journal unavailable")?;
            if state["recovery_only"] != true {
                if let Some(candidate) = state["refund_attempts"]
                    .as_array()
                    .and_then(|rows| rows.last())
                {
                    let raw = candidate["raw_hex"]
                        .as_str()
                        .ok_or("refund candidate unavailable")?;
                    let raw = hex::decode(raw).map_err(|_| "refund candidate unavailable")?;
                    let signed: bitcoin::Transaction = bitcoin::consensus::deserialize(&raw)
                        .map_err(|_| "refund candidate unavailable")?;
                    let txid = signed.compute_txid();
                    if candidate["txid"] != txid.to_string() {
                        return Err("refund candidate unavailable");
                    }
                    let submission = state["electrum_refund_replacement_dispatches"]
                        .as_array()
                        .and_then(|rows| rows.last())
                        .filter(|row| row["txid"] == candidate["txid"])
                        .or_else(|| {
                            state
                                .get("electrum_refund_dispatch")
                                .filter(|row| row["txid"] == candidate["txid"])
                        });
                    refund_candidates.push(json!({"trade_id":trade,"txid":txid,"wtxid":signed.compute_wtxid(),
                        "fee_sat":candidate["fee_sat"],"submission":submission.map(|row| &row["state"])}));
                }
            }
        }
        let mut funding_dispatches = Vec::new();
        for grant in dispatch_grants {
            let Some((_, state)) = journal
                .load(&grant.trade_id)
                .map_err(|_| "funding journal unavailable")?
            else {
                continue;
            };
            if state["funding_released"] != true {
                continue;
            }
            let agreement = match purity_swap_runtime::recover_signed_agreement_transcript(
                &journal,
                &grant.trade_id,
                &assets,
            ) {
                Ok(agreement) => agreement,
                Err(purity_swap_runtime::Error::Storage) => {
                    return Err("funding journal unavailable")
                }
                Err(_) => {
                    funding_dispatches
                        .push(json!({"trade_id":grant.trade_id,"status":"agreement_rejected"}));
                    continue;
                }
            };
            let terms = agreement.validated();
            let pair = if terms.first().chain_profile == assets.base_chain_profile
                && terms.second().chain_profile == assets.quote_chain_profile
            {
                (&purity, &bitcoin)
            } else if terms.first().chain_profile == assets.quote_chain_profile
                && terms.second().chain_profile == assets.base_chain_profile
            {
                (&bitcoin, &purity)
            } else {
                funding_dispatches
                    .push(json!({"trade_id":grant.trade_id,"status":"agreement_rejected"}));
                continue;
            };
            let outcome = purity_swap_runtime::dispatch_queued_regtest_funding_with_electrum(
                &mut journal,
                &agreement,
                pair,
                &funding_queue_policies[&grant.trade_id],
                |review| {
                    review.trade_id == grant.trade_id
                        && review.txid == grant.txid
                        && review.wtxid == grant.wtxid
                },
            );
            let status = match outcome {
                Ok(state) => json!(state),
                Err(StageFundingError::Journal(_)) => return Err("funding journal unavailable"),
                Err(StageFundingError::Backend) => json!("backend_unavailable"),
                Err(StageFundingError::LocalPolicy) => json!("local_policy_rejected"),
                Err(_) => json!("dispatch_rejected"),
            };
            funding_dispatches.push(json!({"trade_id":grant.trade_id,"status":status}));
        }
        let funding_queues = purity_swap_runtime::poll_durable_regtest_funding_queues(
            &mut journal,
            &assets,
            [&purity, &bitcoin],
            &funding_queue_policies,
        )
        .map_err(|_| "funding queue cycle failed")?;
        let funding_preparations = funding_preparation::cycle(
            &mut journal,
            &assets,
            [&purity, &bitcoin],
            &funding_grants,
            #[cfg(feature = "regtest-fault-injection")]
            config.public_regtest_funding_fault.as_ref(),
        )?;
        let mut funding_candidates = Vec::new();
        for trade in funding_queue_policies.keys() {
            let Some((_, state)) = journal
                .load(trade)
                .map_err(|_| "funding journal unavailable")?
            else {
                continue;
            };
            if state["recovery_only"] == true {
                continue;
            }
            if let Some(raw) = state["frozen_funding"]["raw_hex"].as_str() {
                let bytes = hex::decode(raw).map_err(|_| "funding candidate unavailable")?;
                let signed: bitcoin::Transaction = bitcoin::consensus::deserialize(&bytes)
                    .map_err(|_| "funding candidate unavailable")?;
                let txid = signed.compute_txid();
                if state["frozen_funding"]["txid"] != txid.to_string() {
                    return Err("funding candidate unavailable");
                }
                funding_candidates.push(
                    json!({"trade_id":trade,"txid":txid,"wtxid":signed.compute_wtxid(),
                    "queued":state["funding_released"] == true,
                    "submission":state["electrum_funding_dispatch"]["state"]}),
                );
            }
        }
        let watches = observed.iter().map(|outcome| {
            let status = match &outcome.status {
                RecoveryWatchStatus::NotReady => json!({"status":"not_ready"}),
                RecoveryWatchStatus::NeedsAgreement => json!({"status":"needs_agreement"}),
                RecoveryWatchStatus::Watch(Err(_)) => json!({"status":"watch_unavailable"}),
                RecoveryWatchStatus::Watch(Ok(cycle)) => json!({"status":"observed",
                    "first_tip_height":cycle.first.tip_height,"second_tip_height":cycle.second.tip_height,
                    "reorg_pending":cycle.first.reorg_pending || cycle.second.reorg_pending}),
            };
            json!({"trade_id":outcome.trade_id,"watch":status})
        }).collect::<Vec<_>>();
        let resolutions = settled
            .iter()
            .map(|outcome| {
                let status = match &outcome.status {
                    RecoveryResolutionStatus::NotReady => json!({"status":"not_ready"}),
                    RecoveryResolutionStatus::AwaitingFunding => {
                        json!({"status":"awaiting_funding"})
                    }
                    RecoveryResolutionStatus::NeedsAgreement => json!({"status":"needs_agreement"}),
                    RecoveryResolutionStatus::NeedsFundingReview => {
                        json!({"status":"needs_funding_review"})
                    }
                    RecoveryResolutionStatus::ObservedFirst(first) => {
                        json!({"status":"observed_first",
                    "first":first.as_ref().as_ref().ok().map(|observation| &observation.status)})
                    }
                    RecoveryResolutionStatus::Observed(cycle) => json!({"status":"observed",
                    "first":cycle.first.as_ref().ok().map(|observation| &observation.status),
                    "second":cycle.second.as_ref().ok().map(|observation| &observation.status),
                    "view":cycle.view.as_ref().ok()}),
                };
                json!({"trade_id":outcome.trade_id,"resolution":status})
            })
            .collect::<Vec<_>>();
        let mut sent = Vec::new();
        for outbox in outboxes {
            let (_, state) = journal
                .load(&outbox.trade_id)
                .map_err(|_| "outbox journal access failed")?
                .ok_or("outbox trade unavailable")?;
            if state["ready_sent"] != true && state.get("local_abort_event").is_none() {
                sent.push(json!({"trade_id":outbox.trade_id,"status":{"message_type":"READY","status":"not_ready","attempts":0,"accepted_relays":0}}));
                continue;
            }
            use purity_swap_runtime::PrivateControlKind;
            for kind in [
                PrivateControlKind::AbortAck,
                PrivateControlKind::Abort,
                PrivateControlKind::FundingNotice,
                PrivateControlKind::ReceiptPropose,
                PrivateControlKind::Ready,
            ] {
                if matches!(kind, PrivateControlKind::ReceiptPropose)
                    && !outbox.send_receipt_proposals
                {
                    continue;
                }
                if new_controls.contains(&(outbox.trade_id.as_str(), kind.message_type())) {
                    continue;
                }
                let result = purity_swap_runtime::dispatch_private_relay_control(
                    &mut journal,
                    &assets,
                    &outbox.trade_id,
                    kind,
                    &outbox.relay_urls,
                    &outbox_keys[&outbox.trade_id],
                );
                let status = match result {
                    Ok(report)
                        if matches!(report.status, "no_pending" | "expired")
                            && !matches!(kind, PrivateControlKind::Ready) =>
                    {
                        continue
                    }
                    Ok(report) => {
                        serde_json::to_value(report).map_err(|_| "outbox result unavailable")?
                    }
                    Err(purity_swap_runtime::PrivateRelayDispatchError::Journal(_)) => {
                        return Err("outbox journal access failed")
                    }
                    Err(purity_swap_runtime::PrivateRelayDispatchError::Binding) => {
                        json!("binding_rejected")
                    }
                    Err(purity_swap_runtime::PrivateRelayDispatchError::Encryption) => {
                        json!("encryption_unavailable")
                    }
                };
                sent.push(json!({"trade_id":outbox.trade_id,"status":status}));
                break;
            }
        }
        let mut notice_preparations = Vec::new();
        for outbox in outboxes {
            let Some(ttl) = outbox.funding_notice_lifetime_seconds else {
                continue;
            };
            let (_, state) = journal
                .load(&outbox.trade_id)
                .map_err(|_| "notice journal access failed")?
                .ok_or("notice trade unavailable")?;
            let status = if state["recovery_only"] == true {
                "isolated"
            } else if state.get("local_funding_notice_event").is_some() {
                "already_prepared"
            } else if state.get("frozen_funding").is_none() {
                "not_frozen"
            } else {
                match purity_swap_runtime::prepare_local_funding_notice(
                    &mut journal,
                    &assets,
                    &outbox.trade_id,
                    &outbox_keys[&outbox.trade_id],
                    ttl,
                    0,
                ) {
                    Ok(_) => "prepared",
                    Err(purity_swap_runtime::Error::Conflict) => "preparation_rejected",
                    Err(purity_swap_runtime::Error::Storage) => {
                        return Err("notice journal access failed")
                    }
                }
            };
            notice_preparations.push(json!({"trade_id":outbox.trade_id,"status":status}));
        }
        let mut ready_preparations = Vec::new();
        for outbox in outboxes {
            let Some(ttl) = outbox.ready_lifetime_seconds else {
                continue;
            };
            let (_, state) = journal
                .load(&outbox.trade_id)
                .map_err(|_| "READY journal access failed")?
                .ok_or("READY trade unavailable")?;
            let status = if state["recovery_only"] == true {
                "isolated"
            } else if state["ready_sent"] == true {
                "already_prepared"
            } else {
                match purity_swap_runtime::prepare_local_ready_with_electrum(
                    &mut journal,
                    &assets,
                    &outbox.trade_id,
                    &outbox_keys[&outbox.trade_id],
                    backends,
                    ttl,
                ) {
                    Ok(_) => "prepared",
                    Err(WatchError::Journal(_)) => return Err("READY journal access failed"),
                    Err(WatchError::Backend) => "backend_unavailable",
                    Err(_) => "preparation_rejected",
                }
            };
            ready_preparations.push(json!({"trade_id":outbox.trade_id,"status":status}));
        }
        let mut receipt_proposals = Vec::new();
        let mut public_receipts = Vec::new();
        let mut public_receipt_publications = Vec::new();
        #[derive(Clone, Copy)]
        enum ReceiptOperation<'a> {
            Publication(&'a ReceiptPublicationConfig),
            Proposal(&'a ReceiptApprovalConfig),
            Signature(&'a ReceiptApprovalConfig),
        }
        for outbox in outboxes {
            for operation in [
                outbox
                    .public_receipt_publication
                    .as_ref()
                    .map(ReceiptOperation::Publication),
                outbox
                    .receipt_proposal
                    .as_ref()
                    .map(ReceiptOperation::Proposal),
                outbox
                    .public_receipt
                    .as_ref()
                    .map(ReceiptOperation::Signature),
            ]
            .into_iter()
            .flatten()
            {
                let policy = match operation {
                    ReceiptOperation::Publication(config) => &config.policy,
                    ReceiptOperation::Proposal(config) | ReceiptOperation::Signature(config) => {
                        &config.policy
                    }
                };
                let (_, state) = journal
                    .load(&outbox.trade_id)
                    .map_err(|_| "receipt journal access failed")?
                    .ok_or("receipt trade unavailable")?;
                let result = if state["recovery_only"] == true {
                    Ok(json!({"status":"isolated"}))
                } else {
                    (|| -> Result<serde_json::Value, StageFundingError> {
                        let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
                            &journal,
                            &outbox.trade_id,
                            &assets,
                        )?;
                        let value = &state["signed_agreement_transcript"]["order"];
                        let order = purity_wire::verify(
                            &purity_wire::canonical(value).map_err(|_| StageFundingError::State)?,
                            purity_wire::VerifyTime {
                                now: purity_wire::uint(&value["created_at"])
                                    .map_err(|_| StageFundingError::State)?,
                                future_tolerance: 0,
                            },
                        )
                        .map_err(|_| StageFundingError::State)?;
                        let own = purity_swap_runtime::owned_frozen_regtest_htlc_outpoint(
                            &journal, &agreement,
                        )?;
                        let (first_outpoint, second_outpoint) =
                            match state["ready_event"]["payload"]["sender_role"].as_str() {
                                Some("Initiator") => (
                                    own,
                                    purity_swap_runtime::load_peer_second_funding_outpoint(
                                        &journal, &agreement,
                                    )?
                                    .ok_or(StageFundingError::State)?,
                                ),
                                Some("Participant") => (
                                    purity_swap_runtime::load_peer_first_funding_outpoint(
                                        &journal, &agreement,
                                    )?,
                                    own,
                                ),
                                _ => return Err(StageFundingError::State),
                            };
                        let select = |profile: &str| {
                            backends
                                .iter()
                                .copied()
                                .find(|backend| backend.bound_runtime_profile_id() == profile)
                                .ok_or(StageFundingError::State)
                        };
                        let request = purity_swap_runtime::RegtestSettlementReviewRequest {
                            agreement: &agreement,
                            first_outpoint,
                            second_outpoint,
                            first_backend: select(&agreement.validated().first().chain_profile)?,
                            second_backend: select(&agreement.validated().second().chain_profile)?,
                            policy: &policy.settlement,
                            recent_reorg_depth: policy.recent_reorg_depth,
                            clock_uncertainty_seconds: policy.clock_uncertainty_seconds,
                        };
                        let proof = purity_swap_runtime::observe_regtest_receipt(
                            &request,
                            &order,
                            &mut journal,
                        )?;
                        let mut result = json!({"status":"candidate","receipt_id":proof.receipt_id(),"receipt_body":proof.body(),
                        "first_tip":hex::encode(proof.review().first.tip),"second_tip":hex::encode(proof.review().second.tip)});
                        let (public, config) = match operation {
                            ReceiptOperation::Publication(config) => {
                                let event = state["local_public_receipts"]
                                    .as_array()
                                    .and_then(|records| records.last())
                                    .map(|record| &record["event"]);
                                result["event_id"] = event
                                    .map(|e| e["event_id"].clone())
                                    .unwrap_or(serde_json::Value::Null);
                                if config.approve.as_ref().is_some_and(|approval| {
                                    event.is_none_or(|event| event["event_id"] != approval.event_id)
                                }) {
                                    result["status"] = "approval_mismatch".into();
                                    return Ok(result);
                                }
                                // Dispatch only previous durable approvals; queueing occurs afterwards.
                                if config.send {
                                    result["transport"] = serde_json::to_value(
                                    purity_swap_runtime::dispatch_public_trade_receipt_via_relays(
                                        &request,
                                        &order,
                                        &mut journal,
                                        &outbox.relay_urls,
                                    )?,
                                )
                                .map_err(|_| StageFundingError::State)?;
                                }
                                let Some(approval) = &config.approve else {
                                    return Ok(result);
                                };
                                let cached = state["public_receipt_publications"]
                                    .as_array()
                                    .is_some_and(|records| {
                                        records.iter().any(|r| r["event_id"] == approval.event_id)
                                    });
                                let event = purity_swap_runtime::queue_public_trade_receipt(
                                    &request,
                                    &order,
                                    &mut journal,
                                    |event, _| event.id() == approval.event_id,
                                )?;
                                result["status"] = if cached {
                                    "already_authorized"
                                } else {
                                    "queued"
                                }
                                .into();
                                result["event"] = event.value().clone();
                                return Ok(result);
                            }
                            ReceiptOperation::Proposal(config) => (false, config),
                            ReceiptOperation::Signature(config) => (true, config),
                        };
                        let Some(approval) = &config.approve else {
                            return Ok(result);
                        };
                        if approval.receipt_id != proof.receipt_id() {
                            result["status"] = "approval_mismatch".into();
                            return Ok(result);
                        }
                        let old_id = state[if public {
                            "local_public_receipts"
                        } else {
                            "local_receipt_proposals"
                        }]
                        .as_array()
                        .and_then(|records| records.last())
                        .and_then(|record| record["event"]["event_id"].as_str());
                        let event = if public {
                            purity_swap_runtime::prepare_public_trade_receipt(
                                &request,
                                &order,
                                &mut journal,
                                &outbox_keys[&outbox.trade_id],
                                approval.lifetime_seconds,
                                |current| current.receipt_id() == approval.receipt_id,
                            )?
                        } else {
                            purity_swap_runtime::prepare_local_receipt_proposal(
                                &request,
                                &order,
                                &mut journal,
                                &outbox_keys[&outbox.trade_id],
                                approval.lifetime_seconds,
                                |current| current.receipt_id() == approval.receipt_id,
                            )?
                        };
                        let cached = old_id == Some(event.id());
                        let now = SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .map_err(|_| StageFundingError::State)?
                            .as_secs();
                        result["status"] = if cached
                            && now
                                >= purity_wire::uint(&event.value()["expires_at"])
                                    .map_err(|_| StageFundingError::State)?
                        {
                            "expired_cached"
                        } else if cached {
                            "already_prepared"
                        } else {
                            "prepared"
                        }
                        .into();
                        result["event"] = event.value().clone();
                        Ok(result)
                    })()
                };
                let mut report = match result {
                    Ok(report) => report,
                    Err(StageFundingError::Journal(_)) => {
                        return Err("receipt journal access failed")
                    }
                    Err(StageFundingError::Backend) => json!({"status":"backend_unavailable"}),
                    Err(error) => json!({"status":"review_rejected","error":format!("{error:?}")}),
                };
                report["trade_id"] = outbox.trade_id.clone().into();
                match operation {
                    ReceiptOperation::Publication(_) => public_receipt_publications.push(report),
                    ReceiptOperation::Signature(_) => public_receipts.push(report),
                    ReceiptOperation::Proposal(_) => receipt_proposals.push(report),
                }
            }
        }
        let order_negotiations = negotiation::cycle(
            &mut journal,
            &assets,
            &orders,
            [&purity, &bitcoin],
            #[cfg(feature = "regtest-fault-injection")]
            &secret_faults,
        )?;
        let watch_reviews = purity_swap_runtime::poll_durable_regtest_watch_reviews(
            &mut journal,
            &assets,
            [&purity, &bitcoin],
            &watch_review_policies,
            |_, _| true,
        )
        .map_err(|_| "Electrum watch review failed")?;
        let safety_pauses = purity_swap_runtime::load_recovery_safety_pauses(&journal)
            .map_err(|_| "safety pause journal unavailable")?;
        let watch_review_contexts = safety_pauses
            .iter()
            .filter_map(|pause| {
                purity_swap_runtime::load_watch_review_context(&journal, &pause.trade_id).ok()
            })
            .collect::<Vec<_>>();
        use purity_swap_runtime::{
            RecoveryFundingStatus, RecoveryPeerFundingStatus, RecoverySecretStatus,
        };
        let peer_fundings = peer_funding
            .iter()
            .map(|item| {
                let status = match &item.status {
                    RecoveryPeerFundingStatus::NotReady => json!("not_ready"),
                    RecoveryPeerFundingStatus::NoNotice => json!("no_notice"),
                    RecoveryPeerFundingStatus::NeedsAgreement => json!("needs_agreement"),
                    RecoveryPeerFundingStatus::NeedsFundingReview => json!("review_required"),
                    RecoveryPeerFundingStatus::Observed(Ok(status)) => json!(status),
                    RecoveryPeerFundingStatus::Observed(Err(StageFundingError::Backend)) => {
                        json!("backend_unavailable")
                    }
                    RecoveryPeerFundingStatus::Observed(Err(_)) => json!("review_required"),
                };
                json!({"trade_id":item.trade_id,"status":status})
            })
            .collect::<Vec<_>>();
        let backend_errors = observed
            .iter()
            .filter(|item| {
                matches!(
                    item.status,
                    RecoveryWatchStatus::Watch(Err(WatchError::Backend))
                )
            })
            .count()
            + funding
                .iter()
                .filter(|item| {
                    matches!(
                        item.status,
                        RecoveryFundingStatus::Observed(Err(StageFundingError::Backend))
                    )
                })
                .count()
            + settled
                .iter()
                .map(|item| match &item.status {
                    RecoveryResolutionStatus::ObservedFirst(result) => {
                        usize::from(matches!(result.as_ref(), Err(StageFundingError::Backend)))
                    }
                    RecoveryResolutionStatus::Observed(result) => {
                        usize::from(matches!(&result.first, Err(StageFundingError::Backend)))
                            + usize::from(matches!(&result.second, Err(StageFundingError::Backend)))
                            + usize::from(matches!(&result.view, Err(StageFundingError::Backend)))
                    }
                    _ => 0,
                })
                .sum::<usize>()
            + maker_inventory
                .iter()
                .chain(&maker_cancel_inventory)
                .chain(&maker_unreleased_inventory)
                .filter(|item| matches!(item.result, Err(StageFundingError::Backend)))
                .count()
            + secrets
                .iter()
                .filter(|item| matches!(item.status, RecoverySecretStatus::BackendUnavailable))
                .count()
            + [
                &peer_fundings,
                &cancel_preparations,
                &cancel_dispatches,
                &refund_preparations,
                &refund_dispatches,
                &first_redeem_preparations,
                &first_redeem_dispatches,
                &second_redeem_preparations,
                &second_redeem_dispatches,
                &funding_dispatches,
                &ready_preparations,
                &receipt_proposals,
                &public_receipts,
                &public_receipt_publications,
                &public_receipt_inbox,
            ]
            .into_iter()
            .flatten()
            .filter(|row| row["status"] == "backend_unavailable")
            .count();
        let mut cancel_requests_needing_resolution = Vec::new();
        let mut confirmed_cancelled_fundings_for_review = Vec::new();
        for item in &funding {
            let (_, state) = journal
                .load(&item.trade_id)
                .map_err(|_| "cancel recovery journal unavailable")?
                .ok_or("cancel recovery trade unavailable")?;
            if state["ready_sent"] != true || state["funding_cancel_requested"] != true {
                continue;
            }
            if matches!(
                item.status,
                RecoveryFundingStatus::Observed(Ok(
                    purity_swap_runtime::FundingDispatchStatus::Confirmed
                ))
            ) {
                if state.get("refund_attempts").is_none()
                    || state["refund_attempts"]
                        .as_array()
                        .is_some_and(Vec::is_empty)
                {
                    confirmed_cancelled_fundings_for_review.push(&item.trade_id);
                }
            } else if !state["funding_cancel"].is_object() {
                cancel_requests_needing_resolution.push(&item.trade_id);
            }
        }
        println!(
            "{}",
            json!({"source":"electrum","trades":watches.len(),"watches":watches,"resolutions":resolutions,
                "relay_inbox":received,"relay_outbox":sent,"funding_notice_preparations":notice_preparations,
                "ready_preparations":ready_preparations,"control_preparations":control_preparations,
                "receipt_proposals":receipt_proposals,"public_receipts":public_receipts,
                "public_receipt_publications":public_receipt_publications,"public_receipt_inbox":public_receipt_inbox,
                "backend_errors":backend_errors,"safety_paused_trades":safety_pauses.len(),"safety_pauses":safety_pauses,
                "peer_fundings":peer_fundings,
                "watch_review_contexts":watch_review_contexts,
                "watch_reviews":watch_reviews.iter().map(|item| {
                    let status = match &item.result {
                        Ok(status) => json!(status),
                        Err(WatchError::Backend) => json!("backend_unavailable"),
                        Err(_) => json!("review_rejected"),
                    };
                    json!({"trade_id":item.trade_id,"status":status})
                }).collect::<Vec<_>>(),
                "cancel_requests_needing_resolution":cancel_requests_needing_resolution,
                "confirmed_cancelled_fundings_for_review":confirmed_cancelled_fundings_for_review,
                "maker_inventory":maker_inventory_results(&maker_inventory),
                "maker_cancel_inventory":maker_inventory_results(&maker_cancel_inventory),
                "maker_unreleased_inventory":maker_inventory_results(&maker_unreleased_inventory),
                "order_negotiations":order_negotiations,
                "secret_checks":secrets.len(),"funds_authorized":false,
                "funding_dispatch_configured":!dispatch_grants.is_empty(),
                "funding_checks":funding.len(),"peer_funding_checks":peer_funding.len(),
                "funding_preparations":funding_preparations,
                "funding_candidates":funding_candidates,
                "funding_dispatches":funding_dispatches,
                "cancel_preparations":cancel_preparations,
                "cancel_candidates":cancel_candidates,
                "cancel_dispatches":cancel_dispatches,
                "first_redeem_preparations":first_redeem_preparations,
                "first_redeem_candidates":first_redeem_candidates,
                "first_redeem_dispatches":first_redeem_dispatches,
                "second_redeem_preparations":second_redeem_preparations,
                "second_redeem_candidates":second_redeem_candidates,
                "second_redeem_dispatches":second_redeem_dispatches,
                "refund_preparations":refund_preparations,"refund_candidates":refund_candidates,"refund_dispatches":refund_dispatches,
                "funding_queues":funding_queue_results(&funding_queues)})
        );
        if once {
            break;
        }
        std::thread::park_timeout(Duration::from_millis(config.interval_ms));
    }
    Ok(())
}

fn maker_inventory_results(
    outcomes: &[purity_swap_runtime::RecoveryMakerInventoryOutcome],
) -> Vec<serde_json::Value> {
    outcomes.iter().map(|item| {
        let status = match &item.result {
            Ok(Some(record)) => json!({"resolution":record.resolution,"already_recorded":record.already_recorded}),
            Ok(None) => json!("not_approved"),
            Err(StageFundingError::Backend) => json!("backend_unavailable"),
            Err(StageFundingError::LocalPolicy) => json!("local_policy_rejected"),
            Err(_) => json!("resolution_rejected"),
        };
        json!({"trade_id":item.trade_id,"status":status})
    }).collect()
}

fn funding_queue_results(
    outcomes: &[purity_swap_runtime::RecoveryFundingQueueOutcome],
) -> Vec<serde_json::Value> {
    outcomes
        .iter()
        .map(|item| {
            let status = match &item.result {
                Ok(status) => serde_json::to_value(status).unwrap_or(json!("queue_rejected")),
                Err(StageFundingError::Backend) => json!("backend_unavailable"),
                Err(StageFundingError::LocalPolicy) => json!("local_policy_rejected"),
                Err(_) => json!("queue_rejected"),
            };
            json!({"trade_id":item.trade_id,"status":status})
        })
        .collect()
}

fn run() -> Result<(), &'static str> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let once = match args.as_slice() {
        [flag, _, once] if flag == "--config" && once == "--once" => true,
        [flag, _] if flag == "--config" => false,
        _ => return Err("usage: purity_swap_regtest_agent --config PATH [--once]"),
    };
    let stopping = Arc::new(AtomicBool::new(false));
    if !once {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "shutdown runtime unavailable")?;
        let (mut terminate, mut interrupt) = {
            let _entered = runtime.enter();
            (
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                    .map_err(|_| "termination handler unavailable")?,
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())
                    .map_err(|_| "interrupt handler unavailable")?,
            )
        };
        let requested = Arc::clone(&stopping);
        let worker = std::thread::current();
        std::thread::spawn(move || {
            runtime.block_on(async {
                tokio::select! {
                    _ = terminate.recv() => {},
                    _ = interrupt.recv() => {},
                }
            });
            requested.store(true, Ordering::Release);
            worker.unpark();
        });
    }
    let config_path = PathBuf::from(&args[1]);
    let raw = fs::read(&config_path).map_err(|_| "agent config unavailable")?;
    if raw.len() > 64 * 1024 {
        return Err("agent config too large");
    }
    let config: AgentConfig = serde_json::from_slice(&raw)
        .map_err(|_| "invalid agent config: both chains require Electrum")?;
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_inventory_fault {
        let fields: serde_json::Value =
            serde_json::from_slice(&raw).map_err(|_| "invalid agent config")?;
        native_inventory_fault::validate_grants(&fields, &fault.trade_id)?;
        if config.checkpoint_path
            == fields["public_regtest_inventory_fault"]["marker_path"]
                .as_str()
                .map(PathBuf::from)
                .unwrap_or_default()
            || config.checkpoint_path
                == fields["public_regtest_inventory_fault"]["continue_path"]
                    .as_str()
                    .map(PathBuf::from)
                    .unwrap_or_default()
        {
            return Err("public inventory fault forbids extra grants");
        }
        let public_fixture_key = read_key(&config.journal_key_path)?;
        fault.validate(&config.journal_path, &public_fixture_key)?;
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_secret_fault {
        let fields: serde_json::Value =
            serde_json::from_slice(&raw).map_err(|_| "invalid agent config")?;
        fault.validate_grants(&fields)?;
        fault.validate(
            &config.journal_path,
            &config.checkpoint_path,
            &*read_key(&config.journal_key_path)?,
        )?;
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_reveal_fault {
        let fields: serde_json::Value =
            serde_json::from_slice(&raw).map_err(|_| "invalid agent config")?;
        fault.validate_grants(&fields)?;
        fault.validate(
            &config.journal_path,
            &config.checkpoint_path,
            &*read_key(&config.journal_key_path)?,
        )?;
    }
    #[cfg(feature = "regtest-fault-injection")]
    if let Some(fault) = &config.public_regtest_funding_fault {
        let fields: serde_json::Value =
            serde_json::from_slice(&raw).map_err(|_| "invalid agent config")?;
        fault.validate_grants(&fields)?;
        fault.validate(
            &config.journal_path,
            &config.checkpoint_path,
            &*read_key(&config.journal_key_path)?,
        )?;
    }
    run_agent(config, once, &stopping)
}

fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod receipt_transport_config_tests {
    use super::*;
    use serde_json::Value;

    fn receipt_config() -> Value {
        let risk = json!({"min_confirmations":3,"min_chainwork_delta":6,"max_recent_reorg_depth":0,"max_age":30});
        json!({"trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],
            "identity_key_path":"/private/tmp/receipt-test-identity.key",
            "receipt_proposal":{"policy":{"settlement":{"first":risk,"second":risk,"max_clock_uncertainty":0},
                "recent_reorg_depth":[0,0],"clock_uncertainty_seconds":0}}})
    }

    #[test]
    fn public_receipt_inbox_needs_no_identity_or_mailbox_private_key() {
        let value = json!({"trade_id":"ab".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],"max_events":8,
            "policy":receipt_config()["receipt_proposal"]["policy"]});
        let config: PublicReceiptInboxConfig = serde_json::from_value(value.clone()).unwrap();
        assert!(config.is_valid());
        let mut bad = value;
        bad["key_path"] = "/tmp/identity".into();
        assert!(serde_json::from_value::<PublicReceiptInboxConfig>(bad).is_err());
    }

    #[test]
    fn public_receipt_inbox_rejects_invalid_limits_urls_and_policy() {
        let value = json!({"trade_id":"ab".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],"max_events":8,
            "policy":receipt_config()["receipt_proposal"]["policy"]});
        for (field, invalid) in [
            ("trade_id", json!("AB".repeat(32))),
            ("max_events", json!(0)),
            ("max_events", json!(65)),
            ("relay_urls", json!([])),
            ("relay_urls", json!(["ws://example.org/ws"])),
            (
                "relay_urls",
                json!(["ws://127.0.0.1:1/ws", "ws://127.0.0.1:1/ws"]),
            ),
        ] {
            let mut bad = value.clone();
            bad[field] = invalid;
            assert!(!serde_json::from_value::<PublicReceiptInboxConfig>(bad)
                .unwrap()
                .is_valid());
        }
        let mut bad = value;
        bad["policy"]["settlement"]["first"]["min_confirmations"] = 0.into();
        assert!(!serde_json::from_value::<PublicReceiptInboxConfig>(bad)
            .unwrap()
            .is_valid());
    }

    #[test]
    fn publication_review_requires_no_signature_queue_or_send_grant() {
        let mut value = receipt_config();
        value["public_receipt_publication"] = value
            .as_object_mut()
            .unwrap()
            .remove("receipt_proposal")
            .unwrap();
        let config = serde_json::from_value::<RelayOutboxConfig>(value).unwrap();
        let publication = config.public_receipt_publication.unwrap();
        assert!(publication.is_valid());
        assert!(publication.approve.is_none());
        assert!(!publication.send);
        assert!(config.public_receipt.is_none());
        assert!(config.receipt_proposal.is_none());
        assert!(!config.send_receipt_proposals);
    }

    #[test]
    fn exact_publication_approval_does_not_grant_transport() {
        let mut value = receipt_config();
        value["public_receipt_publication"] = json!({"policy":value["receipt_proposal"]["policy"],
            "approve":{"event_id":"ab".repeat(32)}});
        let config = serde_json::from_value::<RelayOutboxConfig>(value).unwrap();
        let publication = config.public_receipt_publication.unwrap();
        assert!(publication.is_valid());
        assert_eq!(publication.approve.unwrap().event_id, "ab".repeat(32));
        assert!(!publication.send);
        assert!(config.public_receipt.is_none());
    }

    #[test]
    fn public_transport_grant_neither_signs_nor_queues() {
        let mut value = receipt_config();
        value["public_receipt_publication"] =
            json!({"policy":value["receipt_proposal"]["policy"],"send":true});
        let config = serde_json::from_value::<RelayOutboxConfig>(value).unwrap();
        let publication = config.public_receipt_publication.unwrap();
        assert!(publication.is_valid() && publication.send);
        assert!(publication.approve.is_none());
        assert!(config.public_receipt.is_none());
        assert!(!config.send_receipt_proposals);
    }

    #[test]
    fn publication_configuration_rejects_unknown_fields_and_non_boolean_transport() {
        let mut value = receipt_config();
        value["public_receipt_publication"] = json!({"policy":value["receipt_proposal"]["policy"],
            "approve":{"event_id":"ab".repeat(32)}});
        for invalid in [Value::Null, json!("true"), json!(1), json!({})] {
            let mut bad = value.clone();
            bad["public_receipt_publication"]["send"] = invalid;
            assert!(serde_json::from_value::<RelayOutboxConfig>(bad).is_err());
        }
        for approval in [
            json!(true),
            json!({}),
            json!({"event_id":"ab".repeat(32),"lifetime_seconds":60}),
        ] {
            let mut bad = value.clone();
            bad["public_receipt_publication"]["approve"] = approval;
            assert!(serde_json::from_value::<RelayOutboxConfig>(bad).is_err());
        }
        value["public_receipt_publication"]["publish"] = true.into();
        assert!(serde_json::from_value::<RelayOutboxConfig>(value).is_err());
    }

    #[test]
    fn publication_ids_and_risk_policy_are_validated_without_network() {
        let mut value = receipt_config();
        value["public_receipt_publication"] = json!({"policy":value["receipt_proposal"]["policy"],
            "approve":{"event_id":"ab".repeat(32)}});
        for id in [
            "AB".repeat(32),
            "ab".repeat(31),
            "gg".repeat(32),
            String::new(),
        ] {
            let mut bad = value.clone();
            bad["public_receipt_publication"]["approve"]["event_id"] = id.into();
            assert!(!serde_json::from_value::<RelayOutboxConfig>(bad)
                .unwrap()
                .public_receipt_publication
                .unwrap()
                .is_valid());
        }
        value["public_receipt_publication"]["policy"]["settlement"]["first"]["min_confirmations"] =
            0.into();
        assert!(!serde_json::from_value::<RelayOutboxConfig>(value)
            .unwrap()
            .public_receipt_publication
            .unwrap()
            .is_valid());
    }

    #[test]
    fn old_receipt_configuration_does_not_activate_publication() {
        let mut value = receipt_config();
        value["send_receipt_proposals"] = true.into();
        value["public_receipt"] = value["receipt_proposal"].clone();
        let config = serde_json::from_value::<RelayOutboxConfig>(value).unwrap();
        assert!(config.public_receipt_publication.is_none());
    }

    #[test]
    fn public_receipt_grant_is_independent_of_private_creation_and_transport() {
        let mut value = receipt_config();
        value["public_receipt"] = value
            .as_object_mut()
            .unwrap()
            .remove("receipt_proposal")
            .unwrap();
        let config = serde_json::from_value::<RelayOutboxConfig>(value.clone()).unwrap();
        assert!(config.receipt_proposal.is_none());
        assert!(!config.send_receipt_proposals);
        value["public_receipt"]["approve"] =
            json!({"receipt_id":"ab".repeat(32),"lifetime_seconds":60});
        let config = serde_json::from_value::<RelayOutboxConfig>(value).unwrap();
        assert!(config.receipt_proposal.is_none());
        assert!(!config.send_receipt_proposals);
    }

    #[test]
    fn receipt_review_configuration_does_not_require_creation_or_sending_permission() {
        let config = serde_json::from_value::<RelayOutboxConfig>(receipt_config()).unwrap();
        assert!(!config.send_receipt_proposals);
        assert!(config.receipt_proposal.as_ref().unwrap().approve.is_none());
        assert!(config.receipt_proposal.unwrap().is_valid());
    }

    #[test]
    fn receipt_creation_requires_exact_body_and_bounded_lifetime_without_transport() {
        let mut value = receipt_config();
        for lifetime in [1, 3600] {
            value["receipt_proposal"]["approve"] =
                json!({"receipt_id":"ab".repeat(32),"lifetime_seconds":lifetime});
            let config = serde_json::from_value::<RelayOutboxConfig>(value.clone()).unwrap();
            assert!(config.receipt_proposal.unwrap().is_valid());
            assert!(!config.send_receipt_proposals);
        }
        for patch in [
            json!({"receipt_id":"AB".repeat(32)}),
            json!({"receipt_id":"ab".repeat(31)}),
            json!({"receipt_id":"gg".repeat(32)}),
            json!({"lifetime_seconds":0}),
            json!({"lifetime_seconds":3601}),
        ] {
            let mut invalid = value.clone();
            invalid["receipt_proposal"]["approve"]
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert!(!serde_json::from_value::<RelayOutboxConfig>(invalid)
                .unwrap()
                .receipt_proposal
                .unwrap()
                .is_valid());
        }
        for approval in [
            json!(true),
            json!({"receipt_id":"ab".repeat(32)}),
            json!({"receipt_id":"ab".repeat(32),"lifetime_seconds":60,"publish":true}),
        ] {
            let mut invalid = value.clone();
            invalid["receipt_proposal"]["approve"] = approval;
            assert!(serde_json::from_value::<RelayOutboxConfig>(invalid).is_err());
        }
        value["receipt_proposal"]["policy"]["settlement"]["first"]["min_confirmations"] = 0.into();
        assert!(!serde_json::from_value::<RelayOutboxConfig>(value)
            .unwrap()
            .receipt_proposal
            .unwrap()
            .is_valid());
    }

    #[test]
    fn receipt_transport_requires_a_separate_boolean_grant() {
        let entry = json!({"trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],
            "identity_key_path":"/private/tmp/receipt-test-identity.key","send_receipt_proposals":true});
        assert!(
            serde_json::from_value::<RelayOutboxConfig>(entry.clone())
                .unwrap()
                .send_receipt_proposals
        );
        let mut omitted = entry.clone();
        omitted
            .as_object_mut()
            .unwrap()
            .remove("send_receipt_proposals");
        assert!(
            !serde_json::from_value::<RelayOutboxConfig>(omitted)
                .unwrap()
                .send_receipt_proposals
        );
        let mut revoked = entry.clone();
        revoked["send_receipt_proposals"] = false.into();
        assert!(
            !serde_json::from_value::<RelayOutboxConfig>(revoked)
                .unwrap()
                .send_receipt_proposals
        );
        for invalid in [Value::Null, json!("true"), json!(1), json!({})] {
            let mut bad = entry.clone();
            bad["send_receipt_proposals"] = invalid;
            assert!(serde_json::from_value::<RelayOutboxConfig>(bad).is_err());
        }
    }
}
