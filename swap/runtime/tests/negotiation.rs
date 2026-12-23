use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    bind_local_swap_secret, load_initiator_secret, prepare_local_accept, prepare_local_swap_secret,
    prepare_local_take, receive_private_accept, receive_private_take, Journal, LocalAcceptRequest,
    LocalSecretRequest, LocalTakeRequest,
};
use purity_wire::{SealKeys, VerifiedEvent, VerifyTime};
use serde_json::Value;
const NOW: u64 = 1_800_000_001;
fn fixtures() -> (Value, VerifiedEvent, Value, Value) {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let order = purity_wire::verify(
        &serde_json::to_vec(&events[0]["event"]).unwrap(),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let mut proposal = events[1]["event"]["payload"].clone();
    for k in ["order_id", "base_amount", "quote_amount"] {
        proposal.as_object_mut().unwrap().remove(k);
    }
    let mut terms = events[2]["event"]["payload"]["settlement"].clone();
    for k in [
        "trade_id",
        "order_id",
        "take_id",
        "context",
        "maker_pubkey",
        "taker_pubkey",
    ] {
        terms.as_object_mut().unwrap().remove(k);
    }
    (events, order, proposal, terms)
}
fn assets(e: &Value) -> ApprovedAssetLimits<'_> {
    let c = &e[0]["event"]["payload"]["context"];
    ApprovedAssetLimits {
        base_asset_profile: c["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: c["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: c["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: c["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    }
}
fn key(s: u8) -> [u8; 32] {
    let mut k = [0; 32];
    k[31] = s;
    k
}

#[test]
fn restored_journal_cannot_create_a_new_take_in_the_old_namespace() {
    let (events, order, proposal, _) = fixtures();
    let mut source = Journal::memory().unwrap();
    source
        .commit("old-trade", 0, &serde_json::json!({}), &[])
        .unwrap();
    let package = source.export_recovery("old-trade", &[9; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[9; 32]).unwrap();
    let before = restored.recovery_trade_ids().unwrap();
    assert!(prepare_local_take(
        &mut restored,
        &assets(&events),
        LocalTakeRequest {
            order: &order,
            intent_id: &"11".repeat(32),
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW
    )
    .is_err());
    assert_eq!(restored.recovery_trade_ids().unwrap(), before);
}

#[test]
fn native_maker_secret_is_frozen_before_accept_and_bound_for_encrypted_recovery() {
    use bitcoin::hashes::{sha256, Hash};
    let (events, order, proposal, mut terms) = fixtures();
    let limits = assets(&events);
    let mut maker = Journal::memory().unwrap();
    let mut taker = Journal::memory().unwrap();
    let take = prepare_local_take(
        &mut taker,
        &limits,
        LocalTakeRequest {
            order: &order,
            intent_id: &"11".repeat(32),
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW,
    )
    .unwrap();
    receive_private_take(
        &mut maker,
        &limits,
        &order,
        &encrypt(
            &take.event,
            &order.value()["payload"]["contact"],
            2,
            70,
            NOW,
        ),
        &key(21),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let request = LocalSecretRequest {
        order: &order,
        reference_id: take.event.id(),
    };
    let handle = prepare_local_swap_secret(&mut maker, &limits, request, &key(1), NOW).unwrap();
    assert_eq!(
        handle,
        prepare_local_swap_secret(&mut maker, &limits, request, &key(1), NOW + 1).unwrap()
    );
    assert_ne!(handle.secret_hash, terms["secret_hash"].as_str().unwrap());
    assert!(prepare_local_swap_secret(&mut maker, &limits, request, &key(2), NOW).is_err());
    let (_, saved) = maker.load(&handle.storage_id).unwrap().unwrap();
    assert!(maker
        .commit(&handle.storage_id, 1, &serde_json::json!({}), &[])
        .is_err());
    let mut forged = Journal::memory().unwrap();
    assert!(forged.commit(&handle.storage_id, 0, &saved, &[]).is_err());
    terms["secret_hash"] = handle.secret_hash.clone().into();
    let accept = prepare_local_accept(
        &mut maker,
        &limits,
        LocalAcceptRequest {
            order: &order,
            take_id: take.event.id(),
            settlement_template: &terms,
            reservation_deadline: NOW + 200,
            lifetime_seconds: 300,
        },
        &key(1),
        NOW,
    )
    .unwrap();
    let agreement =
        purity_swap::validate_signed_agreement(&order, &take.event, &accept, &limits).unwrap();
    bind_local_swap_secret(&mut maker, &agreement, &handle.storage_id).unwrap();
    let secret = load_initiator_secret(&maker, &agreement).unwrap();
    assert_eq!(sha256::Hash::hash(&*secret).to_string(), handle.secret_hash);
    let trade = agreement.validated().trade_id();
    let before = maker.load(trade).unwrap().unwrap();
    bind_local_swap_secret(&mut maker, &agreement, &handle.storage_id).unwrap();
    assert!(maker.load(trade).unwrap().unwrap() == before);
    let mut changed = before.1.clone();
    changed.as_object_mut().unwrap().remove("initiator_secret");
    assert!(maker.commit(trade, before.0, &changed, &[]).is_err());
    let package = maker.export_recovery(trade, &key(90)).unwrap();
    assert!(!serde_json::to_string(&package)
        .unwrap()
        .contains(&hex::encode(secret.as_slice())));
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &key(90)).unwrap();
    assert!(load_initiator_secret(&restored, &agreement).is_err());
    assert!(bind_local_swap_secret(&mut restored, &agreement, &handle.storage_id).is_err());
    assert!(
        restored.load(trade).unwrap().unwrap().1["initiator_secret"]
            == before.1["initiator_secret"]
    );
    assert!(!restored
        .load(trade)
        .unwrap()
        .unwrap()
        .1
        .get("secret_exposure_possible")
        .is_some_and(|v| v == true));
}

#[test]
fn native_taker_secret_is_scoped_to_one_intent_before_take() {
    let (events, order, mut proposal, _) = fixtures();
    let limits = assets(&events);
    let mut body = order.value().clone();
    body.as_object_mut().unwrap().remove("signature");
    body.as_object_mut().unwrap().remove("event_id");
    body["payload"]["initiator_party"] = "taker".into();
    let order = purity_wire::sign(
        body,
        &key(1),
        &key(44),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let mut journal = Journal::memory().unwrap();
    let intent = "11".repeat(32);
    let request = LocalSecretRequest {
        order: &order,
        reference_id: &intent,
    };
    assert!(prepare_local_swap_secret(&mut journal, &limits, request, &key(1), NOW).is_err());
    let handle = prepare_local_swap_secret(&mut journal, &limits, request, &key(2), NOW).unwrap();
    let other = prepare_local_swap_secret(
        &mut journal,
        &limits,
        LocalSecretRequest {
            reference_id: &"22".repeat(32),
            ..request
        },
        &key(2),
        NOW,
    )
    .unwrap();
    assert_ne!(handle.secret_hash, other.secret_hash);
    assert_ne!(handle.storage_id, other.storage_id);
    proposal["secret_hash"] = handle.secret_hash.clone().into();
    let take = prepare_local_take(
        &mut journal,
        &limits,
        LocalTakeRequest {
            order: &order,
            intent_id: &intent,
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW,
    )
    .unwrap();
    assert_eq!(
        take.event.value()["payload"]["secret_hash"],
        handle.secret_hash
    );
    assert_eq!(
        prepare_local_swap_secret(&mut journal, &limits, request, &key(2), NOW + 1).unwrap(),
        handle
    );
    assert!(take.event.value()["payload"].get("secret_hex").is_none());
    let (_, state) = journal.load(&handle.storage_id).unwrap().unwrap();
    let package = journal
        .export_recovery(&handle.storage_id, &key(91))
        .unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &key(91)).unwrap();
    assert!(prepare_local_swap_secret(&mut restored, &limits, request, &key(2), NOW).is_err());
    for field in [
        "secret_hash",
        "secret_hex",
        "reference_id",
        "creator_pubkey",
        "storage_id",
    ] {
        let mut changed = state.clone();
        changed["local_swap_secret"][field] = "ff".repeat(32).into();
        assert!(journal
            .commit(&handle.storage_id, 1, &changed, &[])
            .is_err());
    }
}
fn encrypt(inner: &VerifiedEvent, contact: &Value, scalar: u8, n: u8, time: u64) -> Vec<u8> {
    let outer = purity_wire::seal_private(
        inner,
        contact,
        SealKeys {
            signing_key: &key(scalar),
            nonce: &key(n),
            entropy: &key(n + 1),
            aux: &key(n + 2),
        },
        VerifyTime {
            now: time,
            future_tolerance: 0,
        },
    )
    .unwrap();
    purity_wire::canonical(outer.value()).unwrap()
}
#[test]
fn native_take_accept_are_locally_approved_durable_and_have_no_ready_or_funds_side_effects() {
    let (events, order, proposal, terms) = fixtures();
    let assets = assets(&events);
    let mut taker = Journal::memory().unwrap();
    let mut maker = Journal::memory().unwrap();
    let intent = "11".repeat(32);
    let take = prepare_local_take(
        &mut taker,
        &assets,
        LocalTakeRequest {
            order: &order,
            intent_id: &intent,
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW,
    )
    .unwrap();
    assert_eq!(take.event.kind(), "TAKE");
    assert_eq!(take.event.value()["payload"]["base_amount"], "100000000");
    assert_eq!(take.event.value()["payload"]["quote_amount"], "100000");
    let revision = taker.load(&take.storage_id).unwrap().unwrap().0;
    let again = prepare_local_take(
        &mut taker,
        &assets,
        LocalTakeRequest {
            order: &order,
            intent_id: &intent,
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW + 4000,
    )
    .unwrap();
    assert_eq!(again.event.value(), take.event.value());
    assert_eq!(taker.load(&take.storage_id).unwrap().unwrap().0, revision);
    let raw = encrypt(
        &take.event,
        &order.value()["payload"]["contact"],
        2,
        101,
        NOW,
    );
    let received = receive_private_take(
        &mut maker,
        &assets,
        &order,
        &raw,
        &key(21),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    assert!(received.changed);
    assert!(maker.load(order.id()).unwrap().is_none());
    assert!(
        !receive_private_take(
            &mut maker,
            &assets,
            &order,
            &raw,
            &key(21),
            VerifyTime {
                now: NOW,
                future_tolerance: 0
            }
        )
        .unwrap()
        .changed
    );
    let accepted = prepare_local_accept(
        &mut maker,
        &assets,
        LocalAcceptRequest {
            order: &order,
            take_id: take.event.id(),
            settlement_template: &terms,
            reservation_deadline: NOW + 249,
            lifetime_seconds: 300,
        },
        &key(1),
        NOW,
    )
    .unwrap();
    assert_eq!(accepted.kind(), "ACCEPT");
    assert_ne!(accepted.id(), events[2]["event"]["event_id"]);
    let trade = accepted.value()["payload"]["trade_id"].as_str().unwrap();
    let source = maker.load(order.id()).unwrap().unwrap();
    assert_eq!(source.1["inventory"]["reserved"], 100000000);
    assert!(maker.has_unacked_action(order.id(), accepted.id()).unwrap());
    let draft = maker.load(trade).unwrap().unwrap().1;
    assert_eq!(
        draft["signed_agreement_transcript"]["take"],
        *take.event.value()
    );
    assert_ne!(draft["ready_sent"], true);
    assert!(draft.get("frozen_funding").is_none());
    assert_eq!(
        prepare_local_accept(
            &mut maker,
            &assets,
            LocalAcceptRequest {
                order: &order,
                take_id: take.event.id(),
                settlement_template: &terms,
                reservation_deadline: NOW + 249,
                lifetime_seconds: 300
            },
            &key(1),
            NOW + 4000
        )
        .unwrap()
        .value(),
        accepted.value()
    );
    assert_eq!(maker.load(order.id()).unwrap(), Some(source));
    let raw = encrypt(
        &accepted,
        &take.event.value()["payload"]["contact"],
        1,
        111,
        NOW,
    );
    let result = receive_private_accept(
        &mut taker,
        &assets,
        &take.storage_id,
        &raw,
        &key(22),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    assert!(result.changed);
    assert_eq!(result.trade_id.as_deref(), Some(trade));
    let received_draft = taker.load(trade).unwrap().unwrap().1;
    assert_eq!(
        received_draft["signed_agreement_transcript"],
        draft["signed_agreement_transcript"]
    );
    assert!(
        !receive_private_accept(
            &mut taker,
            &assets,
            &take.storage_id,
            &raw,
            &key(22),
            VerifyTime {
                now: NOW,
                future_tolerance: 0
            }
        )
        .unwrap()
        .changed
    );
    assert!(taker.load(order.id()).unwrap().is_none());
    assert!(taker
        .load(trade)
        .unwrap()
        .unwrap()
        .1
        .get("watch_plan")
        .is_none());
}
#[test]
fn native_signing_refuses_conflicting_intent_identity_and_unapproved_or_invalid_settlement() {
    let (events, order, proposal, terms) = fixtures();
    let assets = assets(&events);
    let intent = "11".repeat(32);
    let mut taker = Journal::memory().unwrap();
    let mut maker = Journal::memory().unwrap();
    assert!(prepare_local_take(
        &mut taker,
        &assets,
        LocalTakeRequest {
            order: &order,
            intent_id: &intent,
            proposal: &proposal,
            lifetime_seconds: 0
        },
        &key(2),
        NOW
    )
    .is_err());
    let take = prepare_local_take(
        &mut taker,
        &assets,
        LocalTakeRequest {
            order: &order,
            intent_id: &intent,
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW,
    )
    .unwrap();
    let mut changed = proposal.clone();
    changed["fill_amount"] = "10000000".into();
    let before = taker.load(&take.storage_id).unwrap();
    for (p, k) in [(&changed, key(2)), (&proposal, key(3))] {
        assert!(prepare_local_take(
            &mut taker,
            &assets,
            LocalTakeRequest {
                order: &order,
                intent_id: &intent,
                proposal: p,
                lifetime_seconds: 300
            },
            &k,
            NOW
        )
        .is_err());
        assert_eq!(taker.load(&take.storage_id).unwrap(), before);
    }
    let request = LocalAcceptRequest {
        order: &order,
        take_id: take.event.id(),
        settlement_template: &terms,
        reservation_deadline: NOW + 249,
        lifetime_seconds: 300,
    };
    assert!(prepare_local_accept(&mut maker, &assets, request, &key(1), NOW).is_err());
    let raw = encrypt(
        &take.event,
        &order.value()["payload"]["contact"],
        2,
        121,
        NOW,
    );
    assert!(receive_private_take(
        &mut maker,
        &assets,
        &order,
        &raw,
        &key(22),
        VerifyTime {
            now: NOW,
            future_tolerance: 0
        }
    )
    .is_err());
    receive_private_take(
        &mut maker,
        &assets,
        &order,
        &raw,
        &key(21),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let mut bad = terms.clone();
    bad["first"]["refund_locktime"] = bad["second"]["refund_locktime"].clone();
    assert!(prepare_local_accept(
        &mut maker,
        &assets,
        LocalAcceptRequest {
            settlement_template: &bad,
            ..request
        },
        &key(1),
        NOW
    )
    .is_err());
    assert!(prepare_local_accept(&mut maker, &assets, request, &key(2), NOW).is_err());
    assert!(maker.load(order.id()).unwrap().is_none());
    let backup = taker.export_recovery(&take.storage_id, &[7; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&backup, &[7; 32]).unwrap();
    assert!(prepare_local_take(
        &mut restored,
        &assets,
        LocalTakeRequest {
            order: &order,
            intent_id: &intent,
            proposal: &proposal,
            lifetime_seconds: 300
        },
        &key(2),
        NOW
    )
    .is_err());
    assert!(restored.pending(&take.storage_id).unwrap().is_empty());
}

#[test]
fn negotiation_journal_rejects_rewritten_intents_and_inbox_candidates() {
    let (events, order, proposal, _) = fixtures();
    let limits = assets(&events);
    let mut taker = Journal::memory().unwrap();
    let mut maker = Journal::memory().unwrap();
    let take = prepare_local_take(
        &mut taker,
        &limits,
        LocalTakeRequest {
            order: &order,
            intent_id: &"11".repeat(32),
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW,
    )
    .unwrap();
    let (revision, original) = taker.load(&take.storage_id).unwrap().unwrap();
    for field in ["kind", "order", "proposal", "take", "take_id", "intent_id"] {
        let mut altered = original.clone();
        altered.as_object_mut().unwrap().remove(field);
        assert!(
            taker
                .commit(&take.storage_id, revision, &altered, &[])
                .is_err(),
            "removed {field}"
        );
    }
    let mut altered = original.clone();
    altered["ready_sent"] = true.into();
    assert!(taker
        .commit(&take.storage_id, revision, &altered, &[])
        .is_err());
    assert!(taker
        .commit(
            &take.storage_id,
            revision,
            &original,
            &[purity_swap_runtime::Action {
                id: "unapproved".into(),
                payload: serde_json::json!({"type":"BROADCAST_FUNDING"}),
            }]
        )
        .is_err());
    let raw = encrypt(
        &take.event,
        &order.value()["payload"]["contact"],
        2,
        101,
        NOW,
    );
    let result = receive_private_take(
        &mut maker,
        &limits,
        &order,
        &raw,
        &key(21),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let (revision, original) = maker.load(&result.storage_id).unwrap().unwrap();
    let mut altered = original.clone();
    altered["takes"] = serde_json::json!({});
    assert!(maker
        .commit(&result.storage_id, revision, &altered, &[])
        .is_err());
    let mut altered = original.clone();
    altered["takes"][take.event.id()]["payload"]["fill_amount"] = "1".into();
    assert!(maker
        .commit(&result.storage_id, revision, &altered, &[])
        .is_err());
    let mut altered = original.clone();
    altered["kind"] = "swap".into();
    assert!(maker
        .commit(&result.storage_id, revision, &altered, &[])
        .is_err());
    assert_eq!(
        maker.load(&result.storage_id).unwrap(),
        Some((revision, original))
    );
}

#[test]
fn local_take_action_must_be_atomic_exact_and_cannot_be_attached_to_another_record() {
    let (events, order, proposal, _) = fixtures();
    let mut journal = Journal::memory().unwrap();
    let take = prepare_local_take(
        &mut journal,
        &assets(&events),
        LocalTakeRequest {
            order: &order,
            intent_id: &"22".repeat(32),
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW,
    )
    .unwrap();
    let state = journal.load(&take.storage_id).unwrap().unwrap().1;
    let action = purity_swap_runtime::Action {
        id: take.event.id().into(),
        payload: serde_json::json!({"type":"TAKE","event":take.event.value()}),
    };
    let mut other = Journal::memory().unwrap();
    assert!(other.commit(&take.storage_id, 0, &state, &[]).is_err());
    assert!(other
        .commit(&"00".repeat(32), 0, &state, std::slice::from_ref(&action))
        .is_err());
    let mut altered = action.clone();
    altered.payload["event"]["payload"]["quote_amount"] = "1".into();
    assert!(other
        .commit(&take.storage_id, 0, &state, &[altered])
        .is_err());
    assert!(other.commit(&take.storage_id, 0, &state, &[action]).is_ok());
}

#[test]
fn explicit_requeue_preserves_exact_take_and_accept_and_recovery_cannot_retry() {
    let (events, order, proposal, terms) = fixtures();
    let limits = assets(&events);
    let mut taker = Journal::memory().unwrap();
    let mut maker = Journal::memory().unwrap();
    let take = prepare_local_take(
        &mut taker,
        &limits,
        LocalTakeRequest {
            order: &order,
            intent_id: &"33".repeat(32),
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW,
    )
    .unwrap();
    assert!(!taker
        .requeue_negotiation(&take.storage_id, take.event.id(), NOW)
        .unwrap());
    taker.ack(&take.storage_id, take.event.id()).unwrap();
    assert!(taker
        .requeue_negotiation(&take.storage_id, take.event.id(), NOW)
        .unwrap());
    assert_eq!(
        taker.pending(&take.storage_id).unwrap()[0].payload["event"],
        *take.event.value()
    );
    assert!(taker
        .requeue_negotiation(&take.storage_id, take.event.id(), NOW + 4000)
        .is_err());
    let raw = encrypt(
        &take.event,
        &order.value()["payload"]["contact"],
        2,
        121,
        NOW,
    );
    receive_private_take(
        &mut maker,
        &limits,
        &order,
        &raw,
        &key(21),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let accept = prepare_local_accept(
        &mut maker,
        &limits,
        LocalAcceptRequest {
            order: &order,
            take_id: take.event.id(),
            settlement_template: &terms,
            reservation_deadline: NOW + 249,
            lifetime_seconds: 300,
        },
        &key(1),
        NOW,
    )
    .unwrap();
    maker.ack(order.id(), accept.id()).unwrap();
    assert!(maker
        .requeue_negotiation(order.id(), accept.id(), NOW)
        .unwrap());
    assert_eq!(
        maker.pending(order.id()).unwrap()[0].payload["event"],
        *accept.value()
    );
    assert!(maker
        .requeue_negotiation(order.id(), accept.id(), NOW + 249)
        .is_err());
    let raw = encrypt(
        &accept,
        &take.event.value()["payload"]["contact"],
        1,
        131,
        NOW,
    );
    receive_private_accept(
        &mut taker,
        &limits,
        &take.storage_id,
        &raw,
        &key(22),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    assert!(taker.pending(&take.storage_id).unwrap().is_empty());
    assert!(taker
        .requeue_negotiation(&take.storage_id, take.event.id(), NOW)
        .is_err());
    let (revision, state) = taker.load(&take.storage_id).unwrap().unwrap();
    let mut changed = state.clone();
    changed.as_object_mut().unwrap().remove("accept");
    assert!(taker
        .commit(&take.storage_id, revision, &changed, &[])
        .is_err());
    let package = maker.export_recovery(order.id(), &[44; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[44; 32]).unwrap();
    assert!(restored
        .requeue_negotiation(order.id(), accept.id(), NOW)
        .is_err());
}

#[test]
fn negotiation_relay_configuration_and_signer_binding_fail_before_network_or_inventory() {
    use purity_swap_runtime::{
        dispatch_private_take, poll_private_take_relay, NegotiationRelayRequest,
    };
    let (events, order, proposal, _) = fixtures();
    let limits = assets(&events);
    let mut taker = Journal::memory().unwrap();
    let mut maker = Journal::memory().unwrap();
    let take = prepare_local_take(
        &mut taker,
        &limits,
        LocalTakeRequest {
            order: &order,
            intent_id: &"44".repeat(32),
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW,
    )
    .unwrap();
    for urls in [
        vec![],
        vec!["ws://untrusted.example/ws".to_string()],
        vec!["ws://127.0.0.1:1/ws".to_string(); 2],
    ] {
        assert!(
            dispatch_private_take(&mut taker, &limits, &take.storage_id, &urls, &key(2)).is_err()
        );
    }
    assert!(dispatch_private_take(
        &mut taker,
        &limits,
        &take.storage_id,
        &["ws://127.0.0.1:1/ws".into()],
        &key(1)
    )
    .is_err());
    assert!(taker
        .has_unacked_action(&take.storage_id, take.event.id())
        .unwrap());
    let before = maker.recovery_trade_ids().unwrap();
    for (url, max_events, key_scalar) in [
        ("ws://untrusted.example/ws", 64, 21),
        ("ws://127.0.0.1:1/ws", 0, 21),
        ("ws://127.0.0.1:1/ws", 64, 22),
    ] {
        assert!(poll_private_take_relay(
            &mut maker,
            &limits,
            &order,
            NegotiationRelayRequest {
                url,
                mailbox_key: &key(key_scalar),
                max_events
            }
        )
        .is_err());
        assert_eq!(maker.recovery_trade_ids().unwrap(), before);
    }
}

#[test]
fn accepted_transcript_attachment_resumes_after_authorization_commit_without_new_actions() {
    let (events, order, proposal, terms) = fixtures();
    let limits = assets(&events);
    let mut maker = Journal::memory().unwrap();
    let mut taker = Journal::memory().unwrap();
    let request = LocalTakeRequest {
        order: &order,
        intent_id: &"55".repeat(32),
        proposal: &proposal,
        lifetime_seconds: 300,
    };
    let take = prepare_local_take(&mut taker, &limits, request, &key(2), NOW).unwrap();
    let raw = encrypt(
        &take.event,
        &order.value()["payload"]["contact"],
        2,
        141,
        NOW,
    );
    receive_private_take(
        &mut maker,
        &limits,
        &order,
        &raw,
        &key(21),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let accept = prepare_local_accept(
        &mut maker,
        &limits,
        LocalAcceptRequest {
            order: &order,
            take_id: take.event.id(),
            settlement_template: &terms,
            reservation_deadline: NOW + 249,
            lifetime_seconds: 300,
        },
        &key(1),
        NOW,
    )
    .unwrap();
    let trade = accept.value()["payload"]["trade_id"].as_str().unwrap();
    // Persist the same boundary as intake, before creating the swap draft.
    let (revision, mut state) = taker.load(&take.storage_id).unwrap().unwrap();
    state["accept"] = accept.value().clone();
    taker
        .commit(&take.storage_id, revision, &state, &[])
        .unwrap();
    assert!(taker.load(trade).unwrap().is_none());
    assert_eq!(
        purity_swap_runtime::resume_local_accept(&mut taker, &limits, &take.storage_id).unwrap(),
        trade
    );
    let draft = taker.load(trade).unwrap().unwrap();
    assert_eq!(
        purity_swap_runtime::resume_local_accept(&mut taker, &limits, &take.storage_id).unwrap(),
        trade
    );
    assert_eq!(taker.load(trade).unwrap(), Some(draft.clone()));
    assert!(taker.pending(trade).unwrap().is_empty());
    assert!(draft.1.get("watch_plan").is_none());
    let backup = taker.export_recovery(&take.storage_id, &[88; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&backup, &[88; 32]).unwrap();
    assert!(
        purity_swap_runtime::resume_local_accept(&mut restored, &limits, &take.storage_id).is_err()
    );
    assert!(restored.load(trade).unwrap().is_none());
}

#[test]
fn pending_native_accept_cannot_send_or_requeue_after_signed_swap_risk_pause() {
    let (events, order, proposal, terms) = fixtures();
    let limits = assets(&events);
    let mut taker = Journal::memory().unwrap();
    let mut maker = Journal::memory().unwrap();
    let take = prepare_local_take(
        &mut taker,
        &limits,
        LocalTakeRequest {
            order: &order,
            intent_id: &"66".repeat(32),
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW,
    )
    .unwrap();
    let raw = encrypt(
        &take.event,
        &order.value()["payload"]["contact"],
        2,
        151,
        NOW,
    );
    receive_private_take(
        &mut maker,
        &limits,
        &order,
        &raw,
        &key(21),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let accept = prepare_local_accept(
        &mut maker,
        &limits,
        LocalAcceptRequest {
            order: &order,
            take_id: take.event.id(),
            settlement_template: &terms,
            reservation_deadline: NOW + 249,
            lifetime_seconds: 300,
        },
        &key(1),
        NOW,
    )
    .unwrap();
    let trade = accept.value()["payload"]["trade_id"].as_str().unwrap();
    let (revision, mut draft) = maker.load(trade).unwrap().unwrap();
    draft["watch_reorg_pending"] = serde_json::json!({"first":true,"second":true});
    maker.commit(trade, revision, &draft, &[]).unwrap();
    assert!(maker
        .with_pending_action(order.id(), accept.id(), |_| ())
        .unwrap()
        .is_none());
    assert!(maker.has_unacked_action(order.id(), accept.id()).unwrap());
    assert!(maker
        .requeue_negotiation(order.id(), accept.id(), NOW)
        .is_err());
}

#[test]
fn guarded_writer_takeover_reuses_original_take_and_fences_the_old_creator() {
    use purity_swap_runtime::SqliteCheckpointStore;
    let (events, order, proposal, _) = fixtures();
    let limits = assets(&events);
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("journal.sqlite");
    let cp = root.path().join("checkpoint.sqlite");
    let mut old =
        Journal::create_guarded(&db, &[77; 32], SqliteCheckpointStore::open(&cp).unwrap()).unwrap();
    let request = LocalTakeRequest {
        order: &order,
        intent_id: &"77".repeat(32),
        proposal: &proposal,
        lifetime_seconds: 300,
    };
    let take = prepare_local_take(&mut old, &limits, request, &key(2), NOW).unwrap();
    let before = old.load(&take.storage_id).unwrap().unwrap();
    let mut current =
        Journal::open_guarded(&db, &[77; 32], SqliteCheckpointStore::open(&cp).unwrap()).unwrap();
    let saved = prepare_local_take(&mut current, &limits, request, &key(2), NOW + 4000).unwrap();
    assert_eq!(take.event.value(), saved.event.value());
    assert_eq!(current.load(&take.storage_id).unwrap(), Some(before));
    assert!(prepare_local_take(&mut old, &limits, request, &key(2), NOW).is_err());
    assert!(old
        .requeue_negotiation(&take.storage_id, take.event.id(), NOW)
        .is_err());
    assert!(current
        .has_unacked_action(&take.storage_id, take.event.id())
        .unwrap());
}

#[test]
fn order_network_slots_are_durable_monotonic_isolated_and_cannot_queue_funds() {
    use purity_swap_runtime::claim_order_network_slot;
    use serde_json::json;
    let context = "22".repeat(32);
    let mut journal = Journal::memory().unwrap();
    assert!(claim_order_network_slot(&mut journal, &context, 0).is_err());
    assert_eq!(
        claim_order_network_slot(&mut journal, &context, 12).unwrap(),
        Some(0)
    );
    assert_eq!(
        claim_order_network_slot(&mut journal, &context, 12).unwrap(),
        Some(1)
    );
    let id = purity_wire::digest(
        "Purity/LocalOrderScheduler/v1",
        &json!({"network_context":context}),
    )
    .unwrap();
    let (revision, mut state) = journal.load(&id).unwrap().unwrap();
    assert_eq!(state["round"], 2);
    state["round"] = json!(0);
    assert!(journal.commit(&id, revision, &state, &[]).is_err());
    state["round"] = json!(3);
    let action = purity_swap_runtime::Action {
        id: "11".repeat(32),
        payload: json!({"type":"BROADCAST_FUNDING"}),
    };
    assert!(journal.commit(&id, revision, &state, &[action]).is_err());
    let (_, mut state) = journal.load(&id).unwrap().unwrap();
    state["recovery_only"] = json!(true);
    state["round"] = json!(3);
    journal.commit(&id, revision, &state, &[]).unwrap();
    assert_eq!(
        claim_order_network_slot(&mut journal, &context, 12).unwrap(),
        None
    );
    assert_eq!(journal.load(&id).unwrap().unwrap().1["round"], 3);
}

#[test]
fn passive_take_storage_matches_original_intent_without_signing() {
    let (events, order, proposal, _) = fixtures();
    let mut journal = Journal::memory().unwrap();
    let intent = "11".repeat(32);
    let expected = purity_swap_runtime::local_take_storage_id(&order, &intent).unwrap();
    assert!(journal.load(&expected).unwrap().is_none());
    let take = prepare_local_take(
        &mut journal,
        &assets(&events),
        LocalTakeRequest {
            order: &order,
            intent_id: &intent,
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key(2),
        NOW,
    )
    .unwrap();
    assert_eq!(expected, take.storage_id);
    assert!(purity_swap_runtime::local_take_storage_id(&order, "bad").is_err());
}

#[test]
fn network_round_survives_writer_takeover_and_restore_does_not_reactivate() {
    use purity_swap_runtime::{claim_order_network_slot, SqliteCheckpointStore};
    use serde_json::json;
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("journal.sqlite");
    let cp = root.path().join("checkpoint.sqlite");
    let mut old =
        Journal::create_guarded(&db, &[77; 32], SqliteCheckpointStore::open(&cp).unwrap()).unwrap();
    let context = "22".repeat(32);
    assert_eq!(
        claim_order_network_slot(&mut old, &context, 12).unwrap(),
        Some(0)
    );
    let mut current =
        Journal::open_guarded(&db, &[77; 32], SqliteCheckpointStore::open(&cp).unwrap()).unwrap();
    assert!(claim_order_network_slot(&mut old, &context, 12).is_err());
    assert_eq!(
        claim_order_network_slot(&mut current, &context, 12).unwrap(),
        Some(1)
    );
    let id = purity_wire::digest(
        "Purity/LocalOrderScheduler/v1",
        &json!({"network_context":context}),
    )
    .unwrap();
    let package = current.export_recovery(&id, &[88; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[88; 32]).unwrap();
    let before = restored.load(&id).unwrap();
    assert_eq!(
        claim_order_network_slot(&mut restored, &context, 12).unwrap(),
        None
    );
    assert_eq!(restored.load(&id).unwrap(), before);
}

#[test]
fn a_take_inbox_frees_expired_slots_and_limits_each_author() {
    let (events, order, proposal, _) = fixtures();
    let limits = assets(&events);
    let mut maker = Journal::memory().unwrap();
    let contact = &order.value()["payload"]["contact"];
    let send = |maker: &mut Journal, scalar: u8, intent: u8, at: u64| {
        let secp = bitcoin::secp256k1::Secp256k1::new();
        let owner = bitcoin::secp256k1::Keypair::from_seckey_slice(&secp, &key(scalar))
            .unwrap()
            .x_only_public_key()
            .0
            .serialize();
        let mut proposal = proposal.clone();
        let own = &mut proposal["contact"];
        own["owner_pubkey"] = hex::encode(owner).into();
        let mailbox = [
            owner.to_vec(),
            hex::decode(own["encryption_pubkey"].as_str().unwrap()).unwrap(),
            hex::decode(own["mailbox_salt"].as_str().unwrap()).unwrap(),
        ]
        .concat();
        own["recipient_mailbox"] =
            hex::encode(purity_wire::tagged("Purity/Mailbox/v1", &mailbox)).into();
        let take = prepare_local_take(
            &mut Journal::memory().unwrap(),
            &limits,
            LocalTakeRequest {
                order: &order,
                intent_id: &format!("{intent:02x}").repeat(32),
                proposal: &proposal,
                lifetime_seconds: 60,
            },
            &key(scalar),
            at,
        )
        .unwrap();
        receive_private_take(
            maker,
            &limits,
            &order,
            &encrypt(&take.event, contact, scalar, 101, at),
            &key(21),
            VerifyTime {
                now: at,
                future_tolerance: 0,
            },
        )
    };
    for scalar in 30..94 {
        assert!(send(&mut maker, scalar, 1, NOW).unwrap().changed);
    }
    assert!(matches!(
        send(&mut maker, 94, 1, NOW),
        Err(purity_swap_runtime::NegotiationError::Capacity)
    ));
    for intent in 1..=4 {
        assert!(send(&mut maker, 95, intent, NOW + 61).unwrap().changed);
    }
    assert!(matches!(
        send(&mut maker, 95, 5, NOW + 61),
        Err(purity_swap_runtime::NegotiationError::Binding)
    ));
}
