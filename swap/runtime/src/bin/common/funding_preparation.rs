use bitcoin::{
    secp256k1::{Secp256k1, SecretKey},
    BlockHash, OutPoint, PublicKey, Txid,
};
use purity_chain_backends::{FundingAncestorLocator, FundingInputLocator};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    FundingPreparationRequest, Journal, LocalFundingPreparationPolicy, RegtestRecoverySource,
    StageFundingError,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeSet, path::PathBuf, str::FromStr};
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Config {
    trades: Vec<Grant>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    trade_id: String,
    inputs: Vec<Input>,
    change_pubkey: String,
    change_key_path: PathBuf,
    policy: LocalFundingPreparationPolicy,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    key_path: PathBuf,
    locator: Locator,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Locator {
    outpoint: String,
    root_txid: String,
    root_height: u64,
    root_vout: u32,
    intended_root_block: String,
    opposite_root_block: String,
    #[serde(default)]
    steps: Vec<Step>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    txid: String,
    block_hash: String,
    height: u64,
    next_output_vout: u32,
}
pub(super) struct Loaded {
    trade_id: String,
    locators: Vec<FundingInputLocator>,
    public: Vec<PublicKey>,
    input_keys: Zeroizing<Vec<[u8; 32]>>,
    change: PublicKey,
    change_key: Zeroizing<[u8; 32]>,
    policy: LocalFundingPreparationPolicy,
}
impl Loaded {
    pub(super) fn key_material(&self) -> impl Iterator<Item = &[u8; 32]> {
        self.input_keys
            .iter()
            .chain(std::iter::once(&*self.change_key))
    }
}
pub(super) fn load(
    config: Option<&Config>,
    journal_key: &[u8; 32],
) -> Result<Vec<Loaded>, &'static str> {
    let Some(config) = config else {
        return Ok(vec![]);
    };
    if !(1..=4).contains(&config.trades.len()) {
        return Err("invalid funding preparation grants");
    }
    let mut trades = BTreeSet::new();
    let mut loaded = Vec::new();
    let public = |key: &[u8; 32]| {
        SecretKey::from_slice(key)
            .map(|secret| PublicKey::new(secret.public_key(&Secp256k1::new())))
            .map_err(|_| "invalid funding signer key")
    };
    for grant in &config.trades {
        if grant.trade_id.len() != 64
            || !grant
                .trade_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || !trades.insert(&grant.trade_id)
            || !grant.policy.is_valid()
            || !(1..=16).contains(&grant.inputs.len())
            || !grant.change_key_path.is_absolute()
        {
            return Err("invalid funding preparation grants");
        }
        let change_key = super::read_key(&grant.change_key_path)?;
        let change = public(&change_key)?;
        if change.to_string() != grant.change_pubkey || *change_key == *journal_key {
            return Err("funding change must match a separate private key");
        }
        let mut locators = Vec::new();
        let mut keys = Zeroizing::new(Vec::new());
        let mut pubs = Vec::new();
        let mut outpoints = BTreeSet::new();
        for input in &grant.inputs {
            let hint = &input.locator;
            if !input.key_path.is_absolute() || hint.steps.len() > 128 || hint.root_height == 0 {
                return Err("invalid funding input locator");
            }
            let outpoint =
                OutPoint::from_str(&hint.outpoint).map_err(|_| "invalid funding outpoint")?;
            if !outpoints.insert(outpoint) {
                return Err("duplicate funding input");
            }
            let key = super::read_key(&input.key_path)?;
            if *key == *journal_key {
                return Err("funding signer must be separate from journal key");
            }
            pubs.push(public(&key)?);
            keys.push(*key);
            locators.push(FundingInputLocator {
                outpoint,
                root_txid: Txid::from_str(&hint.root_txid).map_err(|_| "invalid funding root")?,
                root_height: hint.root_height,
                root_vout: hint.root_vout,
                intended_root_block: BlockHash::from_str(&hint.intended_root_block)
                    .map_err(|_| "invalid funding root block")?,
                opposite_root_block: BlockHash::from_str(&hint.opposite_root_block)
                    .map_err(|_| "invalid funding opposite root block")?,
                steps: hint
                    .steps
                    .iter()
                    .map(|step| {
                        Ok(FundingAncestorLocator {
                            txid: Txid::from_str(&step.txid)
                                .map_err(|_| "invalid funding ancestor")?,
                            block_hash: BlockHash::from_str(&step.block_hash)
                                .map_err(|_| "invalid funding ancestor block")?,
                            height: step.height,
                            next_output_vout: step.next_output_vout,
                        })
                    })
                    .collect::<Result<_, &'static str>>()?,
            });
        }
        loaded.push(Loaded {
            trade_id: grant.trade_id.clone(),
            locators,
            public: pubs,
            input_keys: keys,
            change,
            change_key,
            policy: grant.policy,
        });
    }
    Ok(loaded)
}

pub(super) fn cycle<'a, B: Copy + Into<RegtestRecoverySource<'a>>>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [B; 2],
    grants: &[Loaded],
    #[cfg(feature = "regtest-fault-injection")] fault: Option<&super::native_funding_fault::Config>,
) -> Result<Vec<Value>, &'static str> {
    let mut outcomes = Vec::new();
    for grant in grants {
        let status = (|| {
            let Some((_, state)) = journal
                .load(&grant.trade_id)
                .map_err(|_| "funding journal unavailable")?
            else {
                return Ok(json!("not_ready"));
            };
            if state["ready_sent"] != true || state["recovery_only"] == true {
                return Ok(json!("not_ready"));
            }
            let agreement = match purity_swap_runtime::recover_signed_agreement_transcript(
                journal,
                &grant.trade_id,
                assets,
            ) {
                Ok(agreement) => agreement,
                Err(purity_swap_runtime::Error::Storage) => {
                    return Err("funding journal unavailable")
                }
                Err(_) => return Ok(json!("agreement_rejected")),
            };
            let terms = agreement.validated();
            let ordered = if terms.first().chain_profile == assets.base_chain_profile
                && terms.second().chain_profile == assets.quote_chain_profile
            {
                (backends[0], backends[1])
            } else if terms.first().chain_profile == assets.quote_chain_profile
                && terms.second().chain_profile == assets.base_chain_profile
            {
                (backends[1], backends[0])
            } else {
                return Ok(json!("agreement_rejected"));
            };
            let mut signatures = None;
            let result = purity_swap_runtime::prepare_native_regtest_funding(
                journal,
                &agreement,
                ordered,
                FundingPreparationRequest {
                    locators: &grant.locators,
                    input_pubkeys: &grant.public,
                    change_pubkey: grant.change,
                    policy: grant.policy,
                },
                |intent, request, index| {
                    if signatures.is_none() {
                        #[cfg(feature = "regtest-fault-injection")]
                        if let Some(fault) = fault {
                            fault
                                .signing_edge(
                                    &grant.trade_id,
                                    grant.input_keys.len(),
                                    super::native_funding_fault::Stage::BeforeSign,
                                )
                                .map_err(|_| purity_swap::Error::Contract)?;
                        }
                        signatures = Some(purity_swap::sign_funding(
                            intent,
                            request,
                            &grant.input_keys,
                            &grant.change_key,
                        )?);
                        #[cfg(feature = "regtest-fault-injection")]
                        if fault.is_some_and(|fault| fault.trade_id == grant.trade_id) {
                            println!(
                                "{}",
                                json!({"fixture_funding_sign":{"trade_id":grant.trade_id,
                                "input_count":grant.input_keys.len()}})
                            );
                        }
                        #[cfg(feature = "regtest-fault-injection")]
                        if let Some(fault) = fault {
                            fault
                                .signing_edge(
                                    &grant.trade_id,
                                    grant.input_keys.len(),
                                    super::native_funding_fault::Stage::AfterSign,
                                )
                                .map_err(|_| purity_swap::Error::Contract)?;
                        }
                    }
                    signatures
                        .as_ref()
                        .and_then(|signed| signed.get(index))
                        .copied()
                        .ok_or(purity_swap::Error::Contract)
                },
            );
            Ok(match result {
                Ok(status) => json!(status),
                Err(StageFundingError::Journal(_)) => return Err("funding journal unavailable"),
                Err(StageFundingError::Backend) => json!("backend_unavailable"),
                Err(StageFundingError::LocalPolicy) => json!("local_policy_rejected"),
                Err(_) => json!("preparation_rejected"),
            })
        })()?;
        outcomes.push(json!({"trade_id":grant.trade_id,"status":status}));
    }
    Ok(outcomes)
}
