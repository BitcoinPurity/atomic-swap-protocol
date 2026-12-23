use bitcoin::pow::Work;
use purity_swap::{
    validate_agreement, validate_signed_agreement, AgreementApproval, ApprovedAssetLimits,
    ObservedChainCapabilities, Role,
};
use serde_json::Value;

fn fixture() -> (Value, Value) {
    let vector: Value =
        serde_json::from_str(include_str!("../../../test-vectors/derivations.json")).unwrap();
    let terms = vector["settlement"].clone();
    (vector, terms)
}

fn approval<'a>(vector: &'a Value) -> AgreementApproval<'a> {
    AgreementApproval {
        context: &vector["settlement"]["context"],
        order_id: vector["order_id"].as_str().unwrap(),
        take_id: vector["take_id"].as_str().unwrap(),
        accept_nonce: vector["accept_nonce"].as_str().unwrap(),
        maker_pubkey: vector["settlement"]["maker_pubkey"].as_str().unwrap(),
        taker_pubkey: vector["settlement"]["taker_pubkey"].as_str().unwrap(),
        maker_side: "SELL",
        initiator_party: "maker",
        base_amount: 100_000_000,
        quote_amount: 100_000,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    }
}

fn checked(vector: &Value, terms: &Value) -> bool {
    validate_agreement(
        serde_json::to_string(terms).unwrap().as_bytes(),
        vector["agreement_id"].as_str().unwrap(),
        &approval(vector),
    )
    .is_ok()
}

#[test]
fn funding_rechecks_both_chain_mtp_refund_headroom() {
    let (vector, terms) = fixture();
    let agreement = validate_agreement(
        serde_json::to_string(&terms).unwrap().as_bytes(),
        vector["agreement_id"].as_str().unwrap(),
        &approval(&vector),
    )
    .unwrap();
    let first_lock = terms["first"]["refund_locktime"]
        .as_str()
        .unwrap()
        .parse::<u64>()
        .unwrap();
    let second_lock = terms["second"]["refund_locktime"]
        .as_str()
        .unwrap()
        .parse::<u64>()
        .unwrap();
    assert!(agreement
        .check_funding_mtp_headroom(first_lock - 241, second_lock - 181)
        .is_ok());
    assert!(agreement
        .check_funding_mtp_headroom(first_lock - 240, second_lock - 181)
        .is_err());
    assert!(agreement
        .check_funding_mtp_headroom(first_lock - 241, second_lock - 180)
        .is_err());
    assert!(agreement
        .check_funding_utc_headroom(1_800_000_001, 3_586)
        .is_ok());
    assert!(agreement
        .check_funding_utc_headroom(1_800_000_001, 3_587)
        .is_err());
}

#[test]
fn signed_first_confirmation_floor_survives_agreement_validation() {
    let (vector, mut terms) = fixture();
    let first_profile = terms["first"]["chain_profile"].as_str().unwrap().to_owned();
    let first_risk = terms["risk"]["chains"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|chain| chain["chain_profile"] == first_profile)
        .unwrap();
    first_risk["min_confirmations"] = "2".into();
    first_risk["min_chainwork_delta"] = "5".into();
    let id = purity_wire::digest("Purity/Settlement/v1", &terms).unwrap();
    let agreement = validate_agreement(
        serde_json::to_string(&terms).unwrap().as_bytes(),
        &id,
        &approval(&vector),
    )
    .unwrap();
    assert_eq!(agreement.first_min_confirmations(), 2);
    assert!(agreement.check_first_funding_confirmations(1, 1).is_err());
    assert!(agreement.check_first_funding_confirmations(2, 1).is_err());
    assert!(agreement.check_first_funding_confirmations(2, 2).is_ok());
    let mut four = [0u8; 32];
    four[31] = 4;
    let mut five = [0u8; 32];
    five[31] = 5;
    assert!(agreement
        .check_first_funding_chainwork(Work::from_be_bytes(four))
        .is_err());
    assert!(agreement
        .check_first_funding_chainwork(Work::from_be_bytes(five))
        .is_ok());
}

#[test]
fn signed_observation_and_replacement_require_backend_capabilities() {
    let (vector, mut terms) = fixture();
    let first_profile = terms["first"]["chain_profile"].as_str().unwrap().to_owned();
    for chain in terms["risk"]["chains"].as_array_mut().unwrap() {
        if chain["chain_profile"] == first_profile {
            chain["required_observation"] = "mempool".into();
        } else {
            chain["require_replacement"] = true.into();
        }
    }
    let id = purity_wire::digest("Purity/Settlement/v1", &terms).unwrap();
    let agreement = validate_agreement(
        serde_json::to_string(&terms).unwrap().as_bytes(),
        &id,
        &approval(&vector),
    )
    .unwrap();
    let complete = ObservedChainCapabilities {
        confirmed_scan: true,
        mempool_query: true,
        full_rbf: true,
    };
    assert!(agreement
        .check_funding_backend_capabilities(complete, complete)
        .is_ok());
    assert!(agreement
        .check_funding_backend_capabilities(
            ObservedChainCapabilities {
                mempool_query: false,
                ..complete
            },
            complete,
        )
        .is_err());
    assert!(agreement
        .check_funding_backend_capabilities(
            complete,
            ObservedChainCapabilities {
                full_rbf: false,
                ..complete
            },
        )
        .is_err());
    assert!(agreement
        .check_funding_backend_capabilities(
            complete,
            ObservedChainCapabilities {
                mempool_query: false,
                ..complete
            },
        )
        .is_err());
    assert!(agreement
        .check_funding_backend_capabilities(
            ObservedChainCapabilities {
                confirmed_scan: false,
                ..complete
            },
            complete,
        )
        .is_err());
}

#[test]
fn ready_pair_must_bind_both_parties_to_signed_agreement() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let verify = |i: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[i]["event"])
                .unwrap()
                .as_bytes(),
            purity_wire::VerifyTime {
                now: 1_800_000_001,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let order = verify(0);
    let take = verify(1);
    let accept = verify(2);
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&order, &take, &accept, &limits).unwrap();
    let initiator = verify(6);
    let participant = verify(7);
    let pair = agreement
        .validate_ready_pair(&initiator, &participant, 1_800_000_001)
        .unwrap();
    assert_eq!(pair.initiator_event_id(), initiator.id());
    assert_eq!(pair.participant_event_id(), participant.id());
    assert_eq!(pair.agreement_id(), agreement.validated().agreement_id());
    assert_eq!(pair.trade_id(), agreement.validated().trade_id());
    assert!(pair.is_fresh(1_800_000_001));
    assert!(!pair.is_fresh(1_800_000_300));
    assert!(agreement
        .validate_ready_pair(&participant, &initiator, 1_800_000_001)
        .is_err());
    assert!(agreement
        .validate_ready_pair(&initiator, &initiator, 1_800_000_001)
        .is_err());
    assert!(agreement
        .validate_ready_pair(&initiator, &participant, 1_800_000_300)
        .is_err());
    assert!(agreement
        .validate_ready_pair(&initiator, &accept, 1_800_000_001)
        .is_err());
}

#[test]
fn single_ready_checks_signed_role_binding_and_expiry_without_counterparty_event() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let now = 1_800_000_001;
    let verify = |i: usize| {
        purity_wire::verify(
            &serde_json::to_vec(&events[i]["event"]).unwrap(),
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let order = verify(0);
    let take = verify(1);
    let accept = verify(2);
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&order, &take, &accept, &limits).unwrap();
    let initiator = verify(6);
    let participant = verify(7);
    for (event, role, wrong) in [
        (&initiator, Role::Initiator, Role::Participant),
        (&participant, Role::Participant, Role::Initiator),
    ] {
        assert_eq!(
            agreement.validate_ready(event, role, now).unwrap(),
            1_800_000_300
        );
        assert!(agreement.validate_ready(event, wrong, now).is_err());
        let created = purity_wire::uint(&event.value()["created_at"]).unwrap();
        assert!(agreement.validate_ready(event, role, created - 1).is_err());
        assert!(agreement
            .validate_ready(event, role, 1_800_000_300)
            .is_err());
    }
    assert!(agreement
        .validate_ready(&accept, Role::Initiator, now)
        .is_err());
}

#[test]
fn ready_pair_lifetime_does_not_shorten_the_second_funding_window() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let now = 1_800_000_001;
    let verify = |i: usize| {
        purity_wire::verify(
            &serde_json::to_vec(&events[i]["event"]).unwrap(),
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let order = verify(0);
    let take = verify(1);
    let accept = verify(2);
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&order, &take, &accept, &limits).unwrap();
    let first_cutoff = agreement.validated().first_funding_utc();
    let second_cutoff = agreement.validated().second_funding_utc();
    let signed_ready = |i: usize, scalar: u8, created: u64| {
        let mut body = events[i]["event"].clone();
        body.as_object_mut().unwrap().remove("event_id");
        body.as_object_mut().unwrap().remove("signature");
        body["created_at"] = created.to_string().into();
        body["expires_at"] = (now + 2000).to_string().into();
        let mut key = [0u8; 32];
        key[31] = scalar;
        purity_wire::sign(
            body,
            &key,
            &[0; 32],
            purity_wire::VerifyTime {
                now: created,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let initiator = signed_ready(6, 1, now);
    let participant = signed_ready(7, 2, now);
    let pair = agreement
        .validate_ready_pair(&initiator, &participant, now)
        .unwrap();
    assert!(pair.is_fresh(first_cutoff));
    assert!(pair.is_fresh(second_cutoff - 1));
    assert!(agreement
        .validate_ready_pair(&initiator, &participant, second_cutoff - 1)
        .is_ok());
    assert!(!pair.is_fresh(now + 2000));
    assert!(agreement
        .validate_ready_pair(&initiator, &participant, now + 2000)
        .is_err());
    let late = signed_ready(7, 2, first_cutoff);
    assert!(agreement
        .validate_ready_pair(&initiator, &late, first_cutoff)
        .is_err());
    let future = signed_ready(7, 2, now + 1);
    assert!(agreement
        .validate_ready_pair(&initiator, &future, now)
        .is_err());
}

#[test]
fn signed_events_supply_agreement_claims_but_profiles_remain_local() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let event = |n: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[n]["event"])
                .unwrap()
                .as_bytes(),
            purity_wire::VerifyTime {
                now: 1_800_000_001,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let order = event(0);
    let take = event(1);
    let accept = event(2);
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let approved = AgreementApproval::from_events(&order, &take, &accept, &limits).unwrap();
    let terms = &accept.value()["payload"]["settlement"];
    assert!(validate_agreement(
        serde_json::to_string(terms).unwrap().as_bytes(),
        accept.value()["payload"]["agreement_id"].as_str().unwrap(),
        &approved,
    )
    .is_ok());
    let mut wrong_limits = limits;
    wrong_limits.base_asset_profile = wrong_limits.quote_asset_profile;
    assert!(AgreementApproval::from_events(&order, &take, &accept, &wrong_limits).is_err());
    wrong_limits = limits;
    wrong_limits.quote_chain_profile = wrong_limits.base_chain_profile;
    assert!(AgreementApproval::from_events(&order, &take, &accept, &wrong_limits).is_err());
    assert!(AgreementApproval::from_events(&take, &order, &accept, &limits).is_err());
    assert_eq!(
        validate_signed_agreement(&order, &take, &accept, &limits)
            .unwrap()
            .validated()
            .agreement_id(),
        accept.value()["payload"]["agreement_id"].as_str().unwrap()
    );
}

#[test]
fn signed_accept_cannot_relax_take_constraints_or_change_taker_destinations() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let time = purity_wire::VerifyTime {
        now: 1_800_000_001,
        future_tolerance: 0,
    };
    let verify = |i: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[i]["event"])
                .unwrap()
                .as_bytes(),
            time,
        )
        .unwrap()
    };
    let order = verify(0);
    let take = verify(1);
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let original = events[2]["event"].clone();
    let mut cases = Vec::new();
    let mut e = original.clone();
    e["payload"]["settlement"]["first"]["refund_locktime"] = "1800010801".into();
    cases.push(e);
    let mut e = original.clone();
    e["payload"]["settlement"]["deadlines"]["first_funding_utc"] = "1800000401".into();
    cases.push(e);
    let mut e = original.clone();
    e["payload"]["settlement"]["second"]["fee_cap"] = "1001".into();
    e["payload"]["settlement"]["second"]["min_net_amount"] = "98999".into();
    cases.push(e);
    let mut e = original.clone();
    e["payload"]["settlement"]["first"]["cpfp_reserve"] = "9999".into();
    cases.push(e);
    let mut e = original.clone();
    e["payload"]["settlement"]["risk"]["chains"][0]["min_confirmations"] = "2".into();
    cases.push(e);
    let mut e = original.clone();
    e["payload"]["settlement"]["first"]["redeem_pubkey"] =
        "03a0434d9e47f3c86235477c7b1ae6ae5d3442d49b1943c2b752a68e2a47e247c7".into();
    cases.push(e);
    let mut e = original.clone();
    e["payload"]["settlement"]["first"]["payout_script"] =
        "00140000000000000000000000000000000000000000".into();
    cases.push(e);
    for (index, mut body) in cases.into_iter().enumerate() {
        body.as_object_mut().unwrap().remove("event_id");
        body.as_object_mut().unwrap().remove("signature");
        body["payload"]["agreement_id"] =
            purity_wire::digest("Purity/Settlement/v1", &body["payload"]["settlement"])
                .unwrap()
                .into();
        let mut key = [0u8; 32];
        key[31] = 1;
        let signed = purity_wire::sign(body, &key, &[0; 32], time).unwrap();
        assert!(
            validate_signed_agreement(&order, &take, &signed, &limits).is_err(),
            "case {index}"
        );
    }
}

#[test]
fn taker_initiator_funds_first_and_commits_the_secret_hash() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let time = purity_wire::VerifyTime {
        now: 1_800_000_001,
        future_tolerance: 0,
    };
    let sign = |mut body: Value, key_last: u8| {
        body.as_object_mut().unwrap().remove("event_id");
        body.as_object_mut().unwrap().remove("signature");
        let mut key = [0u8; 32];
        key[31] = key_last;
        purity_wire::sign(body, &key, &[0; 32], time).unwrap()
    };
    let mut order_body = events[0]["event"].clone();
    order_body["payload"]["initiator_party"] = "taker".into();
    let order = sign(order_body, 1);
    let mut take_body = events[1]["event"].clone();
    take_body["payload"]["order_id"] = order.id().into();
    take_body["payload"]["secret_hash"] =
        events[2]["event"]["payload"]["settlement"]["secret_hash"].clone();
    let take = sign(take_body, 2);
    let mut accept_body = events[2]["event"].clone();
    let accept_nonce = accept_body["nonce"].as_str().unwrap().to_owned();
    let payload = &mut accept_body["payload"];
    payload["order_id"] = order.id().into();
    payload["take_id"] = take.id().into();
    let mut trade_data = Vec::new();
    trade_data.extend(hex::decode(order.id()).unwrap());
    trade_data.extend(hex::decode(take.id()).unwrap());
    trade_data.extend(hex::decode(accept_nonce).unwrap());
    let trade_id = hex::encode(purity_wire::tagged("Purity/Trade/v1", &trade_data));
    payload["trade_id"] = trade_id.clone().into();
    let terms = &mut payload["settlement"];
    terms["order_id"] = order.id().into();
    terms["take_id"] = take.id().into();
    terms["trade_id"] = trade_id.into();
    terms["initiator_party"] = "taker".into();
    let old_first = terms["first"].clone();
    terms["first"] = terms["second"].clone();
    terms["second"] = old_first;
    terms["first"]["refund_locktime"] = "1800007200".into();
    terms["second"]["refund_locktime"] = "1800003600".into();
    payload["agreement_id"] = purity_wire::digest("Purity/Settlement/v1", terms)
        .unwrap()
        .into();
    let accept = sign(accept_body, 1);
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let accepted = validate_signed_agreement(&order, &take, &accept, &limits).unwrap();
    assert_eq!(accepted.validated().first().amount, 100_000);
    assert_eq!(accepted.validated().second().amount, 100_000_000);
    let mut wrong_accept_body = accept.value().clone();
    wrong_accept_body["payload"]["settlement"]["secret_hash"] =
        "0000000000000000000000000000000000000000000000000000000000000000".into();
    wrong_accept_body["payload"]["agreement_id"] = purity_wire::digest(
        "Purity/Settlement/v1",
        &wrong_accept_body["payload"]["settlement"],
    )
    .unwrap()
    .into();
    let wrong_accept = sign(wrong_accept_body, 1);
    assert!(validate_signed_agreement(&order, &take, &wrong_accept, &limits).is_err());
    let mut wrong_take_body = take.value().clone();
    wrong_take_body["payload"]["secret_hash"] =
        "0000000000000000000000000000000000000000000000000000000000000000".into();
    let wrong_take = sign(wrong_take_body, 2);
    assert!(validate_signed_agreement(&order, &wrong_take, &accept, &limits).is_err());
}

#[test]
fn validates_vector_and_rejects_changed_identity_and_amounts() {
    let (vector, terms) = fixture();
    let validated = validate_agreement(
        serde_json::to_string(&terms).unwrap().as_bytes(),
        vector["agreement_id"].as_str().unwrap(),
        &approval(&vector),
    )
    .unwrap();
    assert_eq!(validated.first().amount, 100_000_000);
    assert_eq!(validated.second().amount, 100_000);
    assert_eq!(validated.terms(), &terms);
    assert_eq!(
        validated.first().htlc.script_pubkey().to_hex_string(),
        "0020955092d0dfe095325187e55b7b0a43f69207936ee4ba33e504aeb054167c2a04"
    );
    assert!(!checked(&vector, &{
        let mut changed = terms.clone();
        changed["first"]["amount"] = "100000001".into();
        changed
    }));
    let mut wrong_approval = approval(&vector);
    wrong_approval.base_amount = 100_000_001;
    assert!(validate_agreement(
        serde_json::to_string(&terms).unwrap().as_bytes(),
        vector["agreement_id"].as_str().unwrap(),
        &wrong_approval,
    )
    .is_err());
    wrong_approval = approval(&vector);
    wrong_approval.initiator_party = "taker";
    assert!(validate_agreement(
        serde_json::to_string(&terms).unwrap().as_bytes(),
        vector["agreement_id"].as_str().unwrap(),
        &wrong_approval,
    )
    .is_err());
    wrong_approval = approval(&vector);
    wrong_approval.maker_side = "BUY";
    assert!(validate_agreement(
        serde_json::to_string(&terms).unwrap().as_bytes(),
        vector["agreement_id"].as_str().unwrap(),
        &wrong_approval,
    )
    .is_err());
    wrong_approval = approval(&vector);
    wrong_approval.quote_max_money = 99_999;
    assert!(validate_agreement(
        serde_json::to_string(&terms).unwrap().as_bytes(),
        vector["agreement_id"].as_str().unwrap(),
        &wrong_approval,
    )
    .is_err());
    wrong_approval = approval(&vector);
    wrong_approval.quote_dust = 99_000;
    assert!(validate_agreement(
        serde_json::to_string(&terms).unwrap().as_bytes(),
        vector["agreement_id"].as_str().unwrap(),
        &wrong_approval,
    )
    .is_err());
}

#[test]
fn rejects_semantically_invalid_terms_even_with_a_correct_new_digest() {
    let (vector, terms) = fixture();
    let mut cases = Vec::new();
    let mut t = terms.clone();
    t["first"]["refund_locktime"] = "1800003500".into();
    cases.push(t);
    let mut t = terms.clone();
    t["second"]["refund_locktime"] = "1800000800".into();
    cases.push(t);
    let mut t = terms.clone();
    t["first"]["refund_locktime"] = "1800003601".into();
    cases.push(t);
    let mut t = terms.clone();
    t["first"]["redeem_pubkey"] = t["first"]["refund_pubkey"].clone();
    cases.push(t);
    let mut t = terms.clone();
    t["second"]["redeem_pubkey"] = t["first"]["redeem_pubkey"].clone();
    cases.push(t);
    let mut t = terms.clone();
    t["first"]["payout_script"] = "00150000000000000000000000000000000000000000".into();
    cases.push(t);
    let mut t = terms.clone();
    t["first"]["fee_cap"] = "100000000".into();
    cases.push(t);
    let mut t = terms.clone();
    t["second"]["refund_script"] = "00152fbd32c8dd59ee7c17e66cb6ebea7e9846c3040f".into();
    cases.push(t);
    let mut t = terms.clone();
    t["first"]["chain_profile"] = t["second"]["chain_profile"].clone();
    cases.push(t);
    let mut t = terms.clone();
    t["risk"]["chains"].as_array_mut().unwrap().reverse();
    cases.push(t);
    let mut t = terms.clone();
    t["deadlines"]["first_funding_utc"] = "1800000900".into();
    cases.push(t);
    let mut t = terms.clone();
    t["deadlines"]["latest_reveal_utc"] = "1800003470".into();
    cases.push(t);
    let mut t = terms.clone();
    t["first"]["amount"] = "18446744073709551616".into();
    cases.push(t);
    let mut t = terms.clone();
    t["risk"]["chains"][0]["min_confirmations"] = "4294967296".into();
    cases.push(t);
    let mut t = terms.clone();
    t["unexpected"] = true.into();
    cases.push(t);
    for (case, t) in cases.into_iter().enumerate() {
        let digest = purity_wire::digest("Purity/Settlement/v1", &t).unwrap();
        assert!(
            validate_agreement(
                serde_json::to_string(&t).unwrap().as_bytes(),
                &digest,
                &approval(&vector)
            )
            .is_err(),
            "case {case}"
        );
    }
}
