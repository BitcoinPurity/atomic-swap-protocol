use purity_wire::{verify, VerifyTime};
use wasm_bindgen::prelude::*;
mod cancellation;
mod chain;
mod electrum;
mod network;
pub use network::{
    add_mainnet_headers, mainnet_header_height, mainnet_header_window, select_public_network,
    selected_public_network,
};
mod nostr;
pub use cancellation::BrowserCancellationReview;
pub use electrum::inspect_electrum_script_history;
mod funding;
mod funding_fees;
pub use funding_fees::{build_browser_funding_fee, finalize_browser_funding_fee};
mod mempool;
mod participant;
mod public_redeem_history;
mod slot_name;
pub use chain::{verify_browser_chain, BrowserOutpointScan, BrowserSignetHeaderPath};
pub use electrum::{
    verify_browser_electrum_outpoint, verify_browser_electrum_transaction,
    verify_browser_electrum_unspent_output,
};
pub use funding::{
    observe_electrum_browser_funding, validate_frozen_browser_funding,
    validate_frozen_browser_spend, verify_browser_electrum_isolated_input, BrowserFundingReview,
};
pub use mempool::{
    decode_electrum_mempool_transaction, observe_browser_mempool_preimage,
    validate_browser_mempool_preimage, validate_browser_mempool_response,
    validate_browser_mempool_snapshot_response, validate_browser_mempool_transaction_response,
};
pub use participant::{
    validate_browser_initiator_redeem, validate_browser_participant_redeem,
    BrowserInitiatorRedeemPlan, BrowserParticipantRedeemPlan,
};
pub use public_redeem_history::{
    validate_browser_initiator_redeem_history, validate_browser_participant_redeem_history,
};
pub use slot_name::{open_wallet_slot, seal_wallet_slot};
mod refund;
mod refund_history;
pub use refund_history::{
    validate_browser_emergency_refund_history, validate_browser_ordinary_refund_history,
};
mod reveal;
mod risk;
mod signet_contract;
mod signet_finality;
mod signet_inventory;
pub use signet_inventory::BrowserSignetInventorySigner;
mod signet_history;
mod signet_isolation;
mod signet_public_receipt;
mod signet_public_transfer;
pub use signet_public_receipt::{
    validate_signet_public_receipt_claim, BrowserSignetPublicReceiptSigner,
};
pub use signet_public_transfer::{inspect_signet_peer_public_receipt, seal_signet_public_receipt};
mod signet_receipt;
mod signet_receipt_proposal;
pub use signet_receipt_proposal::{
    inspect_signet_peer_receipt_proposal, validate_signet_receipt_proposal_claim,
    BrowserSignetReceiptSigner,
};
mod signet_settlement;
pub use refund::{validate_browser_refund_record, BrowserRefundPlan, BrowserRefundReview};
pub use reveal::{
    validate_browser_first_redeem, validate_browser_reveal_exposure, BrowserRevealPlan,
};
pub use signet_contract::verify_signet_contract_binding;
pub use signet_finality::BrowserSignetIsolatedSettlementReview;
pub use signet_history::BrowserSignetHistoryReview;
pub use signet_isolation::{BrowserSignetFundingIsolationReview, BrowserSignetInputIsolation};
pub use signet_receipt::validate_signet_receipt_pair_claim;
pub use signet_settlement::BrowserSignetSettlementReview;
mod order_discovery;
pub use order_discovery::{
    project_browser_order, validate_browser_order_frame, validate_browser_order_market,
};
mod order_ledger;
pub use order_ledger::{
    check_browser_maker_private_action, create_browser_order_ledger, prepare_browser_order_accept,
    prepare_browser_order_control, validate_browser_order_ledger,
};
mod negotiated;
mod order_messages;
pub use negotiated::{prepare_browser_negotiated_swap, validate_browser_negotiated_binding};
mod private_intake;
mod receipt_intake;
pub use order_messages::{
    browser_order_mailbox, check_browser_taker_intent_current, check_browser_taker_reply_current,
    create_browser_taker_intent, open_browser_order_message, prepare_browser_taker_reply,
    seal_browser_order_message, validate_browser_negotiation_attempt,
    validate_browser_taker_intent,
};
mod cancellation_source;
mod inventory_private_history;
mod inventory_resolution;
mod script_scan;
mod settlement;
mod settlement_source;
pub use settlement::{
    create_browser_electrum_settlement_leg, BrowserSettlementLeg, BrowserSettlementReview,
};
mod state;
mod swap;
mod transactions;
pub use private_intake::{
    browser_swap_mailbox, browser_swap_private_disposition, open_browser_peer_abort,
    open_browser_peer_abort_ack, open_browser_peer_funding_notice, open_browser_peer_ready,
    open_browser_pre_ready_peer_abort, open_browser_pre_ready_peer_abort_ack,
    validate_browser_funding_notice, validate_browser_local_abort,
    validate_browser_local_abort_ack, validate_browser_peer_abort, validate_browser_peer_abort_ack,
    validate_browser_pre_ready_abort, validate_browser_pre_ready_local_abort_ack,
    validate_browser_pre_ready_peer_abort, validate_browser_pre_ready_peer_abort_ack,
    validate_private_mailbox_frame,
};
pub use risk::{assess_signet_swap_reveal, assess_swap_reveal};
pub use script_scan::{BrowserSignetConfirmedSpend, BrowserSignetScriptScan};
pub use state::BrowserSwapState;
pub use swap::{validate_swap_agreement, validate_swap_ready_pair};
pub use transactions::{
    assemble_signet_first_redeem, assemble_signet_participant_redeem,
    build_signet_funding_template, build_swap_funding, build_swap_spend, check_signet_funding_risk,
    finalize_swap_funding, inspect_signet_peer_funding_notice, inspect_signet_peer_ready,
    inspect_signet_peer_swap_control, open_signet_peer_ready, prepare_signet_funding_notice,
    prepare_signet_swap_control, public_signet_market_profile,
    public_signet_market_profile_for_context, seal_signet_local_funding_notice,
    seal_signet_local_ready, seal_signet_swap_control, sign_signet_funding_template,
    sign_signet_local_ready, sign_signet_redeem, sign_signet_refund, sign_signet_swap_control,
    sign_swap_funding, sign_swap_spend, verify_browser_spender, verify_signet_first_funding_notice,
    verify_signet_local_funding_notice, verify_signet_local_ready, verify_signet_refund_candidate,
    verify_signet_signed_funding, verify_signet_swap_control, verify_signet_swap_control_ack,
    verify_signet_swap_ownership, verify_swap_spend_signature,
};
pub use transactions::{
    finalize_signet_funding_cancel, prepare_signet_funding_cancel, sign_signet_funding_cancel,
    verify_signet_funding_cancel,
};
pub use transactions::{
    sign_signet_isolation_transfer, signet_auto_isolation_budget, signet_funding_mempool_wtxid,
    verify_signet_isolation_transfer,
};
#[wasm_bindgen]
pub fn validate_event(raw: &str, now_seconds: &str) -> Result<String, JsValue> {
    let now = now_seconds
        .parse()
        .map_err(|_| JsValue::from_str("invalid UTC integer"))?;
    let e = verify(
        raw.as_bytes(),
        VerifyTime {
            now,
            future_tolerance: 120,
        },
    )
    .map_err(|e| JsValue::from_str(&e.to_string()))?;
    Ok(e.value().to_string())
}
#[wasm_bindgen]
pub fn quote_amount(n: &str, d: &str, decimals: u32, base: &str) -> Result<String, JsValue> {
    let read = |s: &str| {
        purity_wire::uint(&serde_json::Value::String(s.into()))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    };
    let price = purity_order_protocol::Price::new(read(n)?, read(d)?, decimals)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    price
        .quote(read(base)?)
        .map(|x| x.to_string())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}
#[wasm_bindgen]
pub fn htlc_script(
    hash: &str,
    redeem: &str,
    refund: &str,
    locktime: u32,
) -> Result<String, JsValue> {
    use std::str::FromStr;
    let h = hex::decode(hash)
        .map_err(|_| JsValue::from_str("hash"))?
        .try_into()
        .map_err(|_| JsValue::from_str("hash size"))?;
    let r = bitcoin::PublicKey::from_str(redeem).map_err(|_| JsValue::from_str("redeem key"))?;
    let f = bitcoin::PublicKey::from_str(refund).map_err(|_| JsValue::from_str("refund key"))?;
    let contract =
        purity_swap::Htlc::new(h, r, f, locktime).map_err(|e| JsValue::from_str(&e.to_string()))?;
    Ok(hex::encode(contract.script().as_bytes()))
}

fn key32(value: &str) -> Result<[u8; 32], JsValue> {
    hex::decode(value)
        .map_err(|_| JsValue::from_str("invalid key encoding"))?
        .try_into()
        .map_err(|_| JsValue::from_str("invalid key length"))
}
#[wasm_bindgen]
pub fn sign_event(body: &str, key: &str, aux: &str, now_seconds: &str) -> Result<String, JsValue> {
    let now = purity_wire::uint(&serde_json::Value::String(now_seconds.into()))
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let body = purity_wire::parse_strict(body.as_bytes())
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    purity_wire::sign(
        body,
        &key32(key)?,
        &key32(aux)?,
        VerifyTime {
            now,
            future_tolerance: 120,
        },
    )
    .map(|e| e.value().to_string())
    .map_err(|e| JsValue::from_str(&e.to_string()))
}
#[wasm_bindgen]
pub fn open_event(
    outer: &str,
    key: &str,
    mailbox: &str,
    now_seconds: &str,
) -> Result<String, JsValue> {
    let now = purity_wire::uint(&serde_json::Value::String(now_seconds.into()))
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let time = VerifyTime {
        now,
        future_tolerance: 120,
    };
    let event = verify(outer.as_bytes(), time).map_err(|e| JsValue::from_str(&e.to_string()))?;
    purity_wire::open_private(&event, &key32(key)?, mailbox, time)
        .map(|e| e.value().to_string())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn seal_event(
    inner_json: &str,
    recipient_event_json: &str,
    signing_key: &str,
    randomness_json: &str,
    now_seconds: &str,
) -> Result<String, JsValue> {
    let invalid = || JsValue::from_str("invalid private message context");
    let now =
        purity_wire::uint(&serde_json::Value::String(now_seconds.into())).map_err(|_| invalid())?;
    let time = VerifyTime {
        now,
        future_tolerance: 120,
    };
    let inner = verify(inner_json.as_bytes(), time).map_err(|_| invalid())?;
    let recipient_value =
        purity_wire::parse_strict(recipient_event_json.as_bytes()).map_err(|_| invalid())?;
    let created = purity_wire::uint(&recipient_value["created_at"]).map_err(|_| invalid())?;
    if created > now.saturating_add(120) {
        return Err(invalid());
    }
    let recipient = verify(
        recipient_event_json.as_bytes(),
        VerifyTime {
            now: created,
            future_tolerance: 120,
        },
    )
    .map_err(|_| invalid())?;
    if !matches!(recipient.kind(), "ORDER" | "TAKE")
        || recipient.value()["network_context"] != inner.value()["network_context"]
    {
        return Err(invalid());
    }
    let read_key = |value: &str| {
        if value.len() != 64
            || !value
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(invalid());
        }
        key32(value).map(zeroize::Zeroizing::new)
    };
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Randomness {
        nonce: String,
        entropy: String,
        aux: String,
    }
    let randomness: Randomness = serde_json::from_value(
        purity_wire::parse_strict(randomness_json.as_bytes()).map_err(|_| invalid())?,
    )
    .map_err(|_| invalid())?;
    let signing = read_key(signing_key)?;
    let nonce = read_key(&randomness.nonce)?;
    let entropy = read_key(&randomness.entropy)?;
    let aux = read_key(&randomness.aux)?;
    purity_wire::seal_private(
        &inner,
        &recipient.value()["payload"]["contact"],
        purity_wire::SealKeys {
            signing_key: &signing,
            nonce: &nonce,
            entropy: &entropy,
            aux: &aux,
        },
        time,
    )
    .map(|event| event.value().to_string())
    .map_err(|_| invalid())
}

#[wasm_bindgen]
pub fn validate_relay_control(raw: &str) -> Result<String, JsValue> {
    let invalid = || JsValue::from_str("invalid relay control frame");
    if raw.len() > 8192 {
        return Err(invalid());
    }
    let frame = purity_wire::parse_strict(raw.as_bytes()).map_err(|_| invalid())?;
    let exact = |v: &serde_json::Value, names: &[&str]| {
        v.as_object().is_some_and(|o| {
            o.len() == names.len() && names.iter().all(|name| o.contains_key(*name))
        })
    };
    let ascii = |v: &serde_json::Value| {
        v.as_str().is_some_and(|s| {
            !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| (0x21..=0x7e).contains(&b))
        })
    };
    if !ascii(&frame["request_id"]) {
        return Err(invalid());
    }
    match frame["type"].as_str() {
        Some("ACK") => {
            if !exact(
                &frame,
                &["type", "request_id", "event_id", "accepted", "code"],
            ) || !frame["accepted"].is_boolean()
                || !ascii(&frame["code"])
                || !frame["event_id"].as_str().is_some_and(|s| {
                    s.len() == 64
                        && s.bytes()
                            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                })
            {
                return Err(invalid());
            }
        }
        Some("WELCOME") => {
            if !exact(
                &frame,
                &["type", "request_id", "version", "limits", "capabilities"],
            ) || frame["version"] != "1"
                || !exact(
                    &frame["limits"],
                    &["frame_bytes", "subscriptions", "events"],
                )
            {
                return Err(invalid());
            }
            for name in ["frame_bytes", "subscriptions", "events"] {
                let value = purity_wire::uint(&frame["limits"][name]).map_err(|_| invalid())?;
                if value == 0 || (name == "frame_bytes" && value > 65536) {
                    return Err(invalid());
                }
            }
            let capabilities = frame["capabilities"].as_array().ok_or_else(invalid)?;
            if capabilities.len() > 16 || capabilities.iter().any(|v| !ascii(v)) {
                return Err(invalid());
            }
            for (i, value) in capabilities.iter().enumerate() {
                if capabilities[..i].contains(value) {
                    return Err(invalid());
                }
            }
        }
        _ => return Err(invalid()),
    }
    Ok(frame.to_string())
}

mod recovery_keys;
pub use recovery_keys::{browser_recovery_key_commitment, verify_browser_recovery_key_proof};
mod recovery_candidates;
pub use recovery_candidates::BrowserRecoveryCandidateScan;
mod recovery_contract;
pub use recovery_contract::{validate_browser_recovery_binding, BrowserRecoveryPoolScan};

mod recovery_authorization;
pub use recovery_authorization::validate_browser_recovery_authorization;
mod watch_authorization;
pub use watch_authorization::validate_browser_watch_resume_authorization;

pub use inventory_resolution::{
    browser_unreleased_inventory_resolution_request,
    prepare_browser_unreleased_inventory_resolution,
};

mod reveal_history;
pub use reveal_history::validate_browser_first_reveal_history;

mod funding_fee_history;
pub use funding_fee_history::validate_browser_funding_fee_history;

mod funding_history;
pub use funding_history::validate_browser_funding_history;

mod control_history;
pub use control_history::validate_browser_control_history;

mod private_history;
pub use private_history::validate_browser_private_history;

mod preserved_metadata;
pub use preserved_metadata::validate_browser_preserved_metadata;

pub use receipt_intake::{
    open_browser_peer_receipt_proposal, validate_browser_peer_receipt_history,
    validate_browser_peer_receipt_proposal,
};

mod local_receipt;
pub use local_receipt::validate_browser_local_receipt_history;

mod receipt_transport;
pub use receipt_transport::{
    prepare_browser_receipt_send_attempt, prepare_browser_receipt_send_delivery,
    validate_browser_receipt_send_permission,
};

mod public_receipt_signature;
pub use public_receipt_signature::validate_browser_public_receipt_signature_history;

mod public_receipt_publication;
pub use public_receipt_publication::validate_browser_public_receipt_publication_history;

mod public_receipt_transport;
pub use public_receipt_transport::prepare_browser_public_receipt_interrupted_outcome;

mod peer_public_receipt;
pub use peer_public_receipt::{
    browser_public_receipt_subscription, validate_browser_peer_public_receipt,
    validate_browser_peer_public_receipt_history,
};

pub use peer_public_receipt::validate_public_receipt_frame;

mod wallet;
pub use wallet::{
    derive_browser_signet_wallet_public, derive_browser_wallet_public,
    derive_signet_maker_trade_public, derive_signet_swap_contact, derive_signet_swap_public,
};
mod wallet_signer;
pub use wallet_signer::{
    derive_wallet_encryption_public, derive_wallet_signer_public,
    prepare_wallet_funding_fee_signature, prepare_wallet_inventory_ownership,
    prepare_wallet_recovery_ownership, sign_wallet_funding_fee, sign_wallet_inventory_ownership,
    sign_wallet_recovery_ownership, sign_wallet_swap_funding, sign_wallet_swap_spend,
    validate_wallet_swap_binding,
};
mod wallet_orders;
pub use wallet_orders::{
    prepare_signet_maker_order, prepare_wallet_maker_order, sign_signet_maker_order,
    sign_wallet_maker_order, verify_signet_maker_order,
};

mod wallet_take;
pub use wallet_take::{prepare_wallet_take, sign_wallet_take};
mod signet_order_actions;
pub use signet_order_actions::{
    prepare_signet_order_control, prepare_signet_reject, sign_signet_order_control,
    sign_signet_reject,
};
mod signet_accept_recovery;
pub use signet_accept_recovery::recover_signet_accept_signature;
mod signet_control_recovery;
pub use signet_control_recovery::recover_signet_control_signature;
mod signet_reject_recovery;
pub use signet_reject_recovery::recover_signet_reject_signature;
mod signet_negotiation;
pub use signet_negotiation::{
    open_signet_order_message, prepare_signet_accept, prepare_signet_take, project_signet_order,
    seal_signet_order_message, sign_signet_accept, sign_signet_take, signet_order_mailbox,
};

mod wallet_accept;
pub use wallet_accept::{prepare_wallet_accept, sign_wallet_accept};
mod wallet_negotiated;
pub use wallet_negotiated::prepare_wallet_negotiated_swap;

mod history_input;
