use crate::{Action, Journal, RegtestRecoverySource, WatchError};
use bitcoin::secp256k1::{Keypair, Secp256k1};
use purity_chain_backends::{ObservationSource, RegtestHeaderPath, RegtestScriptSource};
use purity_swap::{ApprovedAssetLimits, ObservedChainCapabilities, SignedAgreement};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use zeroize::Zeroizing;

#[derive(Clone, Copy)]
pub struct LocalReadyRequest<'a> {
    pub trade_id: &'a str,
    pub first_path: &'a RegtestHeaderPath,
    pub second_path: &'a RegtestHeaderPath,
}

pub struct LocalReadyIdentity {
    pub author_pubkey: String,
    pub sender_role: &'static str,
}

fn source(
    journal: &Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
) -> Result<(SignedAgreement, u64, Value, LocalReadyIdentity), WatchError> {
    let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
    let (revision, state) = journal.load(trade)?.ok_or(WatchError::State)?;
    if state["recovery_only"] == true {
        return Err(WatchError::State);
    }
    let author = Keypair::from_seckey_slice(&Secp256k1::new(), key)
        .map_err(|_| WatchError::State)?
        .x_only_public_key()
        .0
        .to_string();
    let terms = agreement.validated().terms();
    let maker = terms["maker_pubkey"] == author;
    if !maker && terms["taker_pubkey"] != author {
        return Err(WatchError::State);
    }
    let role = if maker == (terms["initiator_party"] == "maker") {
        "Initiator"
    } else {
        "Participant"
    };
    if state["ready_sent"] == true {
        let ready = crate::verify_ready_event(&state["ready_event"], trade)?;
        if ready.author() != author
            || state["ready_event_id"] != ready.id()
            || state["watch_installed"] != true
            || ready.value()["payload"]["sender_role"] != role
            || ready.value()["payload"]["agreement_id"] != agreement.validated().agreement_id()
            || ready.value()["network_context"]
                != state["signed_agreement_transcript"]["accept"]["network_context"]
        {
            return Err(WatchError::State);
        }
        crate::validate_watch_plan(ready.value(), &state["watch_plan"])?;
        for (name, leg) in [
            ("first", agreement.validated().first()),
            ("second", agreement.validated().second()),
        ] {
            if state["watch_plan"][name]["chain_profile"] != leg.chain_profile
                || state["watch_plan"][name]["script_pubkey"]
                    != hex::encode(leg.htlc.script_pubkey().as_bytes())
            {
                return Err(WatchError::State);
            }
        }
    } else if state["watch_installed"] == true
        || state["funding_released"] == true
        || state["secret_exposure_possible"] == true
        || state["funding_cancel_requested"] == true
        || ["first", "second"].into_iter().any(|leg| {
            state["watch_reorg_pending"][leg] == true
                || state["settlement_observation_fault"][leg] == true
        })
        || [
            "ready_event",
            "frozen_funding",
            "funding_input_locators",
            "funding_confirmation",
            "funding_cancel",
            "local_abort_event",
            "peer_abort_event",
            "first_funding_notice_event",
            "peer_second_funding_notice",
            "observed_secret",
            "secret_exposure_record",
            "queued_first_redeem",
            "queued_second_redeem",
            "refund_attempts",
            "funding_cpfp_attempts",
        ]
        .into_iter()
        .any(|field| state.get(field).is_some())
        || !journal.pending(trade)?.is_empty()
    {
        return Err(WatchError::State);
    }
    Ok((
        agreement,
        revision,
        state,
        LocalReadyIdentity {
            author_pubkey: author,
            sender_role: role,
        },
    ))
}

pub fn ready_preparation_identity(
    journal: &Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
) -> Result<LocalReadyIdentity, WatchError> {
    source(journal, assets, trade, key).map(|(_, _, _, identity)| identity)
}

/// Installs both durable watches before exposing the signed READY to transport.
pub fn prepare_local_ready(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    request: LocalReadyRequest<'_>,
    key: &[u8; 32],
    lifetime_seconds: u64,
    now_utc: u64,
) -> Result<VerifiedEvent, WatchError> {
    prepare_local_ready_with_observations(
        journal,
        assets,
        request.trade_id,
        key,
        lifetime_seconds,
        now_utc,
        [request.first_path, request.second_path],
    )
}

fn prepare_local_ready_with_observations(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade_id: &str,
    key: &[u8; 32],
    lifetime_seconds: u64,
    now_utc: u64,
    chains: [&RegtestHeaderPath; 2],
) -> Result<VerifiedEvent, WatchError> {
    let (agreement, revision, mut state, identity) = source(journal, assets, trade_id, key)?;
    if state["ready_sent"] == true {
        return Ok(crate::verify_ready_event(&state["ready_event"], trade_id)?);
    }
    let now = crate::control_utc(now_utc)?;
    if !(1..=3600).contains(&lifetime_seconds) || now >= agreement.validated().first_funding_utc() {
        return Err(WatchError::Risk);
    }
    let mut starts = Vec::new();
    let mut capabilities = Vec::new();
    let mut observed_capabilities = Vec::new();
    let mut plan = json!({"agreement_id":agreement.validated().agreement_id()});
    let genesis =
        bitcoin::blockdata::constants::genesis_block(bitcoin::Network::Regtest).block_hash();
    for ((name, leg), path) in [
        ("first", agreement.validated().first()),
        ("second", agreement.validated().second()),
    ]
    .into_iter()
    .zip(chains)
    {
        let tip = path.tip_observation();
        if tip.source != ObservationSource::Electrum
            || tip.profile != leg.chain_profile
            || !tip.is_fresh(now, 30)
            || path.block_hash_at(0) != Some(genesis)
        {
            return Err(WatchError::Risk);
        }
        starts.push(json!({"chain_profile":leg.chain_profile,"height":"0","block_hash":genesis}));
        capabilities.push(json!({"chain_profile":leg.chain_profile,"mempool":false,
            "history":"block-hint","rbf":"Unknown"}));
        observed_capabilities.push(ObservedChainCapabilities {
            confirmed_scan: true,
            mempool_query: false,
            full_rbf: false,
        });
        plan[name] = json!({"chain_profile":leg.chain_profile,"script_pubkey":hex::encode(leg.htlc.script_pubkey().as_bytes()),"from_height":"0","from_block_hash":genesis});
    }
    agreement
        .validated()
        .check_funding_backend_capabilities(observed_capabilities[0], observed_capabilities[1])
        .map_err(|_| WatchError::Risk)?;
    starts.sort_by(|a, b| {
        a["chain_profile"]
            .as_str()
            .cmp(&b["chain_profile"].as_str())
    });
    capabilities.sort_by(|a, b| {
        a["chain_profile"]
            .as_str()
            .cmp(&b["chain_profile"].as_str())
    });
    let mut nonce = Zeroizing::new([0; 32]);
    let mut aux = Zeroizing::new([0; 32]);
    getrandom::getrandom(&mut *nonce).map_err(|_| crate::Error::Storage)?;
    getrandom::getrandom(&mut *aux).map_err(|_| crate::Error::Storage)?;
    let expires = now.checked_add(lifetime_seconds).ok_or(WatchError::Risk)?;
    let event=purity_wire::sign(json!({"protocol":"purity-swap","protocol_version":"1","message_type":"READY",
        "network_context":state["signed_agreement_transcript"]["accept"]["network_context"],"author_pubkey":identity.author_pubkey,
        "created_at":now.to_string(),"expires_at":expires.to_string(),"nonce":hex::encode(*nonce),"extensions":[],
        "payload":{"trade_id":trade_id,"agreement_id":agreement.validated().agreement_id(),"sender_role":identity.sender_role,"observation_start":starts,"capabilities":capabilities}}),key,&aux,VerifyTime{now,future_tolerance:0}).map_err(|_|WatchError::State)?;
    state["ready_sent"] = true.into();
    state["watch_installed"] = true.into();
    state["ready_event_id"] = event.id().into();
    state["ready_event"] = event.value().clone();
    state["watch_plan"] = plan;
    journal.commit(
        trade_id,
        revision,
        &state,
        &[Action {
            id: event.id().into(),
            payload: json!({"type":"READY","event":event.value()}),
        }],
    )?;
    Ok(event)
}

pub fn prepare_local_ready_with_backends<'a>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
    backends: [impl Into<RegtestRecoverySource<'a>>; 2],
    lifetime_seconds: u64,
) -> Result<VerifiedEvent, WatchError> {
    let (agreement, _, state, _) = source(journal, assets, trade, key)?;
    if state["ready_sent"] == true {
        return Ok(crate::verify_ready_event(&state["ready_event"], trade)?);
    }
    if !(1..=3600).contains(&lifetime_seconds)
        || crate::control_utc(0)? >= agreement.validated().first_funding_utc()
    {
        return Err(WatchError::Risk);
    }
    let [RegtestRecoverySource::Electrum(base), RegtestRecoverySource::Electrum(quote)] =
        backends.map(Into::into);
    let backends = [base, quote];
    let select = |profile: &str| {
        backends
            .iter()
            .copied()
            .find(|backend| backend.bound_runtime_profile_id() == profile)
            .ok_or(WatchError::Backend)
    };
    let first = select(&agreement.validated().first().chain_profile)?;
    let second = select(&agreement.validated().second().chain_profile)?;
    let first_path = first
        .observe_regtest_headers_at(first.bound_runtime_profile_id(), &[0])
        .map_err(|_| WatchError::Backend)?;
    let second_path = second
        .observe_regtest_headers_at(second.bound_runtime_profile_id(), &[0])
        .map_err(|_| WatchError::Backend)?;
    let genesis =
        bitcoin::blockdata::constants::genesis_block(bitcoin::Network::Regtest).block_hash();
    for (backend, path) in [(first, &first_path), (second, &second_path)] {
        let (height, header) = backend.tip_position().map_err(|_| WatchError::Backend)?;
        if path.block_hash_at(0) != Some(genesis)
            || path.tip_observation().height != height
            || path.tip_observation().tip_hash != header.block_hash().to_string()
        {
            return Err(WatchError::Stale);
        }
    }
    prepare_local_ready_with_observations(
        journal,
        assets,
        trade,
        key,
        lifetime_seconds,
        0,
        [&first_path, &second_path],
    )
}

pub use prepare_local_ready_with_backends as prepare_local_ready_with_electrum;

pub fn ready_preparation_mailbox(
    journal: &Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    identity_key: &[u8; 32],
    mailbox_key: &[u8; 32],
) -> Result<crate::PrivateMailbox, WatchError> {
    let (_, _, state, identity) = source(journal, assets, trade, identity_key)?;
    let transcript = &state["signed_agreement_transcript"];
    let (local, peer) = if transcript["order"]["author_pubkey"] == identity.author_pubkey {
        (&transcript["order"], &transcript["take"])
    } else {
        (&transcript["take"], &transcript["order"])
    };
    let contact = &local["payload"]["contact"];
    if contact["owner_pubkey"] != identity.author_pubkey
        || contact["recipient_key_id"]
            != purity_wire::private_key_id(mailbox_key).map_err(|_| WatchError::State)?
    {
        return Err(WatchError::State);
    }
    Ok(crate::PrivateMailbox {
        recipient_mailbox: contact["recipient_mailbox"]
            .as_str()
            .ok_or(WatchError::State)?
            .into(),
        recipient_key_id: contact["recipient_key_id"]
            .as_str()
            .ok_or(WatchError::State)?
            .into(),
        peer_pubkey: peer["author_pubkey"]
            .as_str()
            .ok_or(WatchError::State)?
            .into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::{blockdata::constants::genesis_block, Network};
    use purity_chain_backends::TipObservation;

    #[test]
    fn indexed_ready_stores_a_signed_confirmed_only_watch_without_mempool_claims() {
        let now = 1_800_000_001;
        let events: Value =
            serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
        let [order, take, accept] = [0, 1, 2].map(|index| &events[index]["event"]);
        let context = &order["payload"]["context"];
        let assets = ApprovedAssetLimits {
            base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
            quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
            base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
            quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
            base_max_money: 2_100_000_000_000_000,
            quote_max_money: 2_100_000_000_000_000,
            base_dust: 546,
            quote_dust: 546,
        };
        let trade = accept["payload"]["trade_id"].as_str().unwrap();
        let mut journal = Journal::memory().unwrap();
        journal
            .commit(
                trade,
                0,
                &json!({"signed_agreement_transcript":{"version":"1",
            "verified_at_utc":now.to_string(),"future_tolerance_seconds":"0",
            "order":order,"take":take,"accept":accept}}),
                &[],
            )
            .unwrap();
        let genesis = genesis_block(Network::Regtest).header;
        let paths = ["first", "second"].map(|name| {
            let profile = accept["payload"]["settlement"][name]["chain_profile"]
                .as_str()
                .unwrap();
            let tip = TipObservation {
                profile: profile.into(),
                tip_hash: genesis.block_hash().to_string(),
                height: 0,
                mtp: u64::from(genesis.time),
                block_time: u64::from(genesis.time),
                chainwork: hex::encode(genesis.work().to_be_bytes()),
                observed_at_utc: now,
                source: ObservationSource::Electrum,
            };
            purity_chain_backends::test_fixtures::path(tip, [genesis])
        });
        let mut signing_key = [0; 32];
        signing_key[31] = 1;
        let ready = prepare_local_ready_with_observations(
            &mut journal,
            &assets,
            trade,
            &signing_key,
            3600,
            now,
            paths.each_ref(),
        )
        .unwrap();
        let capabilities = ready.value()["payload"]["capabilities"].as_array().unwrap();
        assert!(capabilities.iter().all(|chain| chain["mempool"] == false
            && chain["rbf"] == "Unknown"
            && chain["history"] == "block-hint"));
        let (_, state) = journal.load(trade).unwrap().unwrap();
        assert_eq!(state["watch_installed"], true);
        assert_eq!(state["ready_event_id"], ready.id());
        assert_ne!(state["funding_released"], true);
        assert!(journal.has_unacked_action(trade, ready.id()).unwrap());
    }
}
