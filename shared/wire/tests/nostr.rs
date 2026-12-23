use bitcoin::secp256k1::{schnorr::Signature, Keypair, Message, Secp256k1, XOnlyPublicKey};
use purity_wire::nostr::{self, KIND_PRIVATE, KIND_PUBLIC};
use purity_wire::{canonical, verify, Error, VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const KEY: [u8; 32] = [7; 32];
const AUX: [u8; 32] = [0; 32];
const NOW: u64 = 1_800_000_100;

fn vectors() -> Vec<Value> {
    let v: Value = serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x["event"].clone())
        .collect()
}
fn event(kind: &str) -> VerifiedEvent {
    let e = vectors()
        .into_iter()
        .find(|e| e["message_type"] == kind)
        .unwrap();
    verify(
        &canonical(&e).unwrap(),
        VerifyTime {
            now: 1_800_000_000,
            future_tolerance: 0,
        },
    )
    .unwrap()
}
fn private() -> VerifiedEvent {
    let v: Value =
        serde_json::from_str(include_str!("../../../test-vectors/private.json")).unwrap();
    verify(
        &canonical(&v["outer"]).unwrap(),
        VerifyTime {
            now: 1_800_000_000,
            future_tolerance: 0,
        },
    )
    .unwrap()
}
fn raw(v: &Value) -> Vec<u8> {
    serde_json::to_vec(v).unwrap()
}
fn nostr_id(v: &Value) -> String {
    let serialized = json!([
        0,
        v["pubkey"],
        v["created_at"],
        v["kind"],
        v["tags"],
        v["content"]
    ]);
    hex::encode(Sha256::digest(serialized.to_string()))
}
fn resign(mut v: Value) -> Value {
    let secp = Secp256k1::new();
    let pair = Keypair::from_seckey_slice(&secp, &KEY).unwrap();
    v["pubkey"] = pair.x_only_public_key().0.to_string().into();
    let id = nostr_id(&v);
    let digest: [u8; 32] = hex::decode(&id).unwrap().try_into().unwrap();
    v["id"] = id.into();
    v["sig"] = secp
        .sign_schnorr_with_aux_rand(&Message::from_digest(digest), &pair, &AUX)
        .to_string()
        .into();
    v
}
fn rejects(v: &Value) -> Error {
    nostr::unwrap(&raw(v), NOW).unwrap_err()
}

#[test]
fn an_order_is_wrapped_with_tags_derived_from_its_signed_fields() {
    let order = event("ORDER");
    let wrapped = nostr::wrap(&order, &KEY, &AUX).unwrap();
    let e = order.value();
    assert_eq!(wrapped["kind"], KIND_PUBLIC);
    assert_eq!(wrapped["created_at"], 1_800_000_000u64);
    assert_eq!(
        wrapped["content"],
        String::from_utf8(canonical(e).unwrap()).unwrap()
    );
    assert_eq!(
        wrapped["tags"],
        json!([
            ["c", e["network_context"]],
            ["y", "ORDER"],
            ["u", e["author_pubkey"]],
            ["o", e["event_id"]],
            ["expiration", e["expires_at"]]
        ])
    );
    assert_eq!(wrapped["id"], nostr_id(&wrapped));
    let sig =
        Signature::from_slice(&hex::decode(wrapped["sig"].as_str().unwrap()).unwrap()).unwrap();
    let pubkey: XOnlyPublicKey = wrapped["pubkey"].as_str().unwrap().parse().unwrap();
    let digest: [u8; 32] = hex::decode(wrapped["id"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    Secp256k1::verification_only()
        .verify_schnorr(&sig, &Message::from_digest(digest), &pubkey)
        .unwrap();
    assert_eq!(nostr::unwrap(&raw(&wrapped), NOW).unwrap().value(), e);
}

#[test]
fn order_controls_carry_the_order_id_and_cancellations_carry_no_expiration() {
    for kind in ["TAKE", "ACCEPT", "REJECT", "ORDER_UPDATE", "CANCEL"] {
        let e = event(kind);
        let mut expected = json!([
            ["c", e.value()["network_context"]],
            ["y", kind],
            ["u", e.author()],
            ["o", e.value()["payload"]["order_id"]]
        ]);
        if kind != "CANCEL" {
            expected
                .as_array_mut()
                .unwrap()
                .push(json!(["expiration", e.value()["expires_at"]]));
        }
        assert_eq!(
            nostr::wrap(&e, &KEY, &AUX).unwrap()["tags"],
            expected,
            "{kind}"
        );
    }
    let mut update = event("ORDER_UPDATE").value().clone();
    update["payload"]["status"] = "CANCELLED".into();
    assert_eq!(
        nostr::tags(&update).as_array().unwrap().last().unwrap()[0],
        "o"
    );
}

#[test]
fn events_without_an_order_omit_the_order_tag() {
    for kind in [
        "READY",
        "FUNDING_NOTICE",
        "ABORT",
        "ABORT_ACK",
        "RECEIPT_PROPOSE",
        "TRADE_RECEIPT",
    ] {
        let e = event(kind);
        let tags = nostr::wrap(&e, &KEY, &AUX).unwrap()["tags"].clone();
        assert_eq!(
            tags,
            json!([
                ["c", e.value()["network_context"]],
                ["y", kind],
                ["u", e.author()],
                ["expiration", e.value()["expires_at"]]
            ]),
            "{kind}"
        );
    }
}

#[test]
fn a_private_envelope_uses_its_own_kind_and_mailbox_tag() {
    let outer = private();
    let wrapped = nostr::wrap(&outer, &KEY, &AUX).unwrap();
    let e = outer.value();
    assert_eq!(wrapped["kind"], KIND_PRIVATE);
    assert_eq!(
        wrapped["tags"],
        json!([
            ["c", e["network_context"]],
            ["y", "PRIVATE"],
            ["u", e["author_pubkey"]],
            ["b", e["payload"]["recipient_mailbox"]],
            ["expiration", e["expires_at"]]
        ])
    );
    assert_eq!(nostr::unwrap(&raw(&wrapped), NOW).unwrap().value(), e);
}

#[test]
fn each_wrap_uses_a_different_key_when_given_one() {
    let order = event("ORDER");
    let a = nostr::wrap(&order, &KEY, &AUX).unwrap();
    let b = nostr::wrap(&order, &[8; 32], &AUX).unwrap();
    assert_ne!(a["pubkey"], b["pubkey"]);
    assert_ne!(a["id"], b["id"]);
    assert!(nostr::wrap(&order, &[0; 32], &AUX).is_err());
}

#[test]
fn the_nostr_id_hashes_the_nip01_serialization() {
    let v = json!({"pubkey":"ab".repeat(32),"created_at":1700000000u64,"kind":8787,"tags":[["c","x"]],"content":"{\"a\":\"b\\n\"}\n√"});
    let serialized = format!(
        "[0,\"{}\",1700000000,8787,[[\"c\",\"x\"]],\"{{\\\"a\\\":\\\"b\\\\n\\\"}}\\n√\"]",
        "ab".repeat(32)
    );
    assert_eq!(nostr::event_id(&v), hex::encode(Sha256::digest(serialized)));
}

#[test]
fn unwrap_rejects_a_mismatched_nostr_envelope() {
    let wrapped = nostr::wrap(&event("ORDER"), &KEY, &AUX).unwrap();
    let mut bad_id = wrapped.clone();
    bad_id["id"] = "00".repeat(32).into();
    assert!(matches!(rejects(&bad_id), Error::Signature));
    let mut bad_sig = wrapped.clone();
    bad_sig["sig"] = "00".repeat(64).into();
    assert!(matches!(rejects(&bad_sig), Error::Signature));
    let mut kind = wrapped.clone();
    kind["kind"] = KIND_PRIVATE.into();
    assert!(matches!(rejects(&resign(kind)), Error::Commitment));
    let mut time = wrapped.clone();
    time["created_at"] = 1_800_000_001u64.into();
    assert!(matches!(rejects(&resign(time)), Error::Commitment));
    for tags in [
        json!([]),
        json!([
            ["y", "ORDER"],
            ["c", wrapped["tags"][0][1]],
            ["u", wrapped["tags"][2][1]],
            ["o", wrapped["tags"][3][1]],
            ["expiration", "1800000300"]
        ]),
        json!([
            ["c", wrapped["tags"][0][1]],
            ["y", "ORDER"],
            ["u", wrapped["tags"][2][1]],
            ["o", "00".repeat(32)],
            ["expiration", "1800000300"]
        ]),
        json!([
            ["c", wrapped["tags"][0][1]],
            ["y", "ORDER"],
            ["u", wrapped["tags"][2][1]],
            ["o", wrapped["tags"][3][1]]
        ]),
        json!([
            ["c", wrapped["tags"][0][1]],
            ["y", "ORDER"],
            ["u", wrapped["tags"][2][1]],
            ["o", wrapped["tags"][3][1]],
            ["expiration", "1800000300"],
            ["t", "x"]
        ]),
    ] {
        let mut v = wrapped.clone();
        v["tags"] = tags;
        assert!(matches!(rejects(&resign(v)), Error::Commitment));
    }
    let mut extra = wrapped.clone();
    extra["extra"] = true.into();
    assert!(matches!(rejects(&extra), Error::Malformed));
    let mut missing = wrapped.clone();
    missing.as_object_mut().unwrap().remove("sig");
    assert!(matches!(rejects(&missing), Error::Malformed));
}

#[test]
fn unwrap_rejects_content_that_is_not_a_canonical_signed_event() {
    let wrapped = nostr::wrap(&event("ORDER"), &KEY, &AUX).unwrap();
    let mut spaced = wrapped.clone();
    let content: Value = serde_json::from_str(wrapped["content"].as_str().unwrap()).unwrap();
    spaced["content"] = serde_json::to_string_pretty(&content).unwrap().into();
    assert!(matches!(rejects(&resign(spaced)), Error::Commitment));
    let mut forged = content.clone();
    forged["payload"]["amount"] = "1".into();
    let mut v = wrapped.clone();
    v["content"] = String::from_utf8(canonical(&forged).unwrap())
        .unwrap()
        .into();
    assert!(matches!(rejects(&resign(v)), Error::Signature));
    let mut text = wrapped.clone();
    text["content"] = "hello".into();
    assert!(matches!(rejects(&resign(text)), Error::Malformed));
    let mut big = wrapped;
    big["content"] = "x".repeat(65536).into();
    assert!(matches!(rejects(&big), Error::TooLarge));
}

#[test]
fn unwrap_drops_expired_and_future_events_but_keeps_cancellations() {
    let order = nostr::wrap(&event("ORDER"), &KEY, &AUX).unwrap();
    assert!(nostr::unwrap(&raw(&order), 1_800_000_299).is_ok());
    assert!(matches!(
        nostr::unwrap(&raw(&order), 1_800_000_300).unwrap_err(),
        Error::Time
    ));
    assert!(matches!(
        nostr::unwrap(&raw(&order), 1_799_999_999).unwrap_err(),
        Error::Time
    ));
    assert!(nostr::unwrap(&raw(&order), 1_800_000_000).is_ok());
    let outer = private();
    let created = purity_wire::uint(&outer.value()["created_at"]).unwrap();
    let envelope = nostr::wrap(&outer, &KEY, &AUX).unwrap();
    assert!(matches!(
        nostr::unwrap(&raw(&envelope), created - 121).unwrap_err(),
        Error::Time
    ));
    assert!(nostr::unwrap(&raw(&envelope), created - 120).is_ok());
    let cancel = nostr::wrap(&event("CANCEL"), &KEY, &AUX).unwrap();
    assert!(nostr::unwrap(&raw(&cancel), 1_900_000_000).is_ok());
}

#[test]
fn session_filters_map_to_nostr_tag_filters() {
    assert_eq!(nostr::filter(&json!({})).unwrap(), json!({"kinds":[8787]}));
    assert_eq!(
        nostr::filter(
            &json!({"message_types":["ORDER","CANCEL"],"authors":["a"],"order_ids":["o"]})
        )
        .unwrap(),
        json!({"kinds":[8787],"#y":["ORDER","CANCEL"],"#u":["a"],"#o":["o"]})
    );
    assert_eq!(
        nostr::filter(&json!({"message_types":["PRIVATE"],"mailboxes":["m"],"authors":[]}))
            .unwrap(),
        json!({"#b":["m"],"limit":1024})
    );
    for bad in [
        json!({"markets":["x"]}),
        json!({"sides":["BUY"]}),
        json!({"mailboxes":"m"}),
        json!({"authors":[1]}),
        json!([]),
        json!({"authors": vec!["a"; 65]}),
    ] {
        assert!(nostr::filter(&bad).is_err(), "{bad}");
    }
}

#[test]
fn private_mailbox_queries_use_one_tag_and_match_the_full_filter_locally() {
    let outer = private();
    let mailbox = outer.value()["payload"]["recipient_mailbox"]
        .as_str()
        .unwrap();
    let filter = json!({
        "message_types":["PRIVATE"], "mailboxes":[mailbox], "authors":[outer.author()]
    });
    assert_eq!(
        nostr::filter(&filter).unwrap(),
        json!({"#b":[mailbox],"limit":1024})
    );
    assert!(nostr::matches(&filter, &outer));
    let mut wrong_author = filter.clone();
    wrong_author["authors"] = json!(["00".repeat(32)]);
    assert_eq!(
        nostr::filter(&wrong_author).unwrap(),
        nostr::filter(&filter).unwrap()
    );
    assert!(!nostr::matches(&wrong_author, &outer));
}

#[test]
fn session_filters_match_unwrapped_events_locally() {
    let order = event("ORDER");
    let cancel = event("CANCEL");
    let outer = private();
    let mailbox = outer.value()["payload"]["recipient_mailbox"]
        .as_str()
        .unwrap();
    assert!(nostr::matches(&json!({}), &order));
    assert!(!nostr::matches(&json!({}), &outer));
    assert!(nostr::matches(
        &json!({"message_types":["ORDER","CANCEL"]}),
        &cancel
    ));
    assert!(!nostr::matches(
        &json!({"message_types":["ORDER"]}),
        &cancel
    ));
    assert!(nostr::matches(&json!({"order_ids":[order.id()]}), &order));
    assert!(nostr::matches(&json!({"order_ids":[order.id()]}), &cancel));
    assert!(!nostr::matches(
        &json!({"authors":["00".repeat(32)]}),
        &order
    ));
    assert!(nostr::matches(
        &json!({"mailboxes":[mailbox],"authors":[outer.author()]}),
        &outer
    ));
    assert!(!nostr::matches(
        &json!({"mailboxes":["00".repeat(32)]}),
        &outer
    ));
    assert!(!nostr::matches(&json!({"mailboxes":[mailbox]}), &order));
}
