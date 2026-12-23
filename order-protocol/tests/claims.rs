use purity_order_protocol::{validate_receipt_pair, validate_reject};
use purity_wire::{digest, sign, verify, VerifiedEvent, VerifyTime};
use serde_json::Value;

fn events() -> Vec<VerifiedEvent> {
    let vectors: Value =
        serde_json::from_str(include_str!("../../test-vectors/events.json")).unwrap();
    vectors
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            verify(
                &serde_json::to_vec(&v["event"]).unwrap(),
                VerifyTime {
                    now: 1800000001,
                    future_tolerance: 120,
                },
            )
            .unwrap()
        })
        .collect()
}

#[test]
fn reject_must_be_by_maker_for_the_exact_take() {
    let e = events();
    validate_reject(&e[0], &e[1], &e[3]).unwrap();
    let mut forged = e[3].value().clone();
    forged.as_object_mut().unwrap().remove("event_id");
    forged.as_object_mut().unwrap().remove("signature");
    forged["author_pubkey"] = e[1].author().into();
    let mut taker_key = [0u8; 32];
    taker_key[31] = 2;
    let forged = sign(
        forged,
        &taker_key,
        &[0; 32],
        VerifyTime {
            now: 1800000001,
            future_tolerance: 120,
        },
    )
    .unwrap();
    assert!(validate_reject(&e[0], &e[1], &forged).is_err());
}

#[test]
fn dual_receipt_must_bind_same_accepted_trade_and_amounts() {
    let e = events();
    validate_receipt_pair(&e[0], &e[1], &e[2], &e[12], &e[13]).unwrap();
    let mut altered = e[12].value().clone();
    altered.as_object_mut().unwrap().remove("event_id");
    altered.as_object_mut().unwrap().remove("signature");
    altered["payload"]["receipt_body"]["quote_amount"] = "99999".into();
    altered["payload"]["receipt_id"] =
        digest("Purity/Receipt/v1", &altered["payload"]["receipt_body"])
            .unwrap()
            .into();
    let mut maker_key = [0u8; 32];
    maker_key[31] = 1;
    let altered = sign(
        altered,
        &maker_key,
        &[0; 32],
        VerifyTime {
            now: 1800000001,
            future_tolerance: 120,
        },
    )
    .unwrap();
    assert!(validate_receipt_pair(&e[0], &e[1], &e[2], &altered, &e[13]).is_err());
    assert!(validate_receipt_pair(&e[0], &e[1], &e[2], &e[12], &e[12]).is_err());
}
