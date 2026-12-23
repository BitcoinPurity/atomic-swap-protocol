use purity_wire::{open_private, verify, VerifyTime};
#[test]
fn hpke_opens_independent_js_fixture_and_binds_recipient() {
    let v: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/private.json")).unwrap();
    let time = VerifyTime {
        now: 1800000001,
        future_tolerance: 120,
    };
    let outer = verify(&serde_json::to_vec(&v["outer"]).unwrap(), time).unwrap();
    let key = hex::decode(v["test_recipient_private_key"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let result = open_private(
        &outer,
        &key,
        v["outer"]["payload"]["recipient_mailbox"].as_str().unwrap(),
        time,
    )
    .unwrap();
    assert_eq!(result.value(), &v["inner"]);
    assert!(open_private(&outer, &key, &"00".repeat(32), time).is_err());
    assert!(open_private(
        &outer,
        &[0; 32],
        v["outer"]["payload"]["recipient_mailbox"].as_str().unwrap(),
        time
    )
    .is_err());
}
#[test]
fn sealed_event_roundtrip_and_ciphertext_tampering() {
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let private: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/private.json")).unwrap();
    let time = VerifyTime {
        now: 1800000001,
        future_tolerance: 120,
    };
    let inner = verify(&serde_json::to_vec(&private["inner"]).unwrap(), time).unwrap();
    let contact = &vectors[0]["event"]["payload"]["contact"];
    let mut sk = [0u8; 32];
    sk[31] = 2;
    let outer = purity_wire::seal_private(
        &inner,
        contact,
        purity_wire::SealKeys {
            signing_key: &sk,
            nonce: &[8; 32],
            entropy: &[9; 32],
            aux: &[10; 32],
        },
        time,
    )
    .unwrap();
    let key = hex::decode(private["test_recipient_private_key"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    assert_eq!(
        open_private(
            &outer,
            &key,
            contact["recipient_mailbox"].as_str().unwrap(),
            time
        )
        .unwrap()
        .id(),
        inner.id()
    );
    let mut body = outer.value().clone();
    body.as_object_mut().unwrap().remove("signature");
    body.as_object_mut().unwrap().remove("event_id");
    body["payload"]["ciphertext"] = "AAAAAAAAAAAAAAAAAAAAAAAA".into();
    let wrong = purity_wire::sign(body, &sk, &[0; 32], time).unwrap();
    assert!(open_private(
        &wrong,
        &key,
        contact["recipient_mailbox"].as_str().unwrap(),
        time
    )
    .is_err());
}

#[test]
fn recipient_key_id_is_derived_from_private_key_and_pinned_contact() {
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/private.json")).unwrap();
    let key: [u8; 32] = hex::decode(vectors["test_recipient_private_key"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    assert_eq!(
        purity_wire::private_key_id(&key).unwrap(),
        vectors["outer"]["payload"]["recipient_key_id"]
    );
    assert_ne!(
        purity_wire::private_key_id(&[0; 32]).unwrap(),
        vectors["outer"]["payload"]["recipient_key_id"]
    );
}
