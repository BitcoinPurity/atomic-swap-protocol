use purity_wire::{canonical, parse_strict, verify, VerifyTime};
use serde_json::Value;

#[test]
fn independently_matches_all_js_signed_vectors() {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    for v in vectors.as_array().unwrap() {
        let raw = serde_json::to_vec(&v["event"]).unwrap();
        let e = verify(
            &raw,
            VerifyTime {
                now: 1_800_000_001,
                future_tolerance: 120,
            },
        )
        .unwrap();
        let mut body = v["event"].clone();
        body.as_object_mut().unwrap().remove("signature");
        body.as_object_mut().unwrap().remove("event_id");
        assert_eq!(hex::encode(canonical(&body).unwrap()), v["canonical_hex"]);
        assert_eq!(e.id(), v["event"]["event_id"].as_str().unwrap());
    }
}

#[test]
fn duplicate_keys_numeric_tokens_surrogates_and_excessive_depth_rejected() {
    for raw in [
        r#"{"x":"a","x":"b"}"#,
        r#"{"x":{"k":true,"k":false}}"#,
        r#"{"x":1}"#,
        r#"{"x":1.0}"#,
        r#"{"x":"\ud800"}"#,
    ] {
        assert!(parse_strict(raw.as_bytes()).is_err(), "{raw}");
    }
    let deep = format!("{}null{}", "[".repeat(34), "]".repeat(34));
    assert!(parse_strict(deep.as_bytes()).is_err());
}

#[test]
fn signature_tampering_expiry_and_unknown_fields_rejected() {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let mut e = vectors[0]["event"].clone();
    let time = VerifyTime {
        now: 1_800_000_001,
        future_tolerance: 120,
    };
    e["payload"]["amount"] = "200000000".into();
    assert!(verify(&serde_json::to_vec(&e).unwrap(), time).is_err());
    e = vectors[0]["event"].clone();
    e["unexpected"] = true.into();
    assert!(verify(&serde_json::to_vec(&e).unwrap(), time).is_err());
    assert!(verify(
        &serde_json::to_vec(&vectors[0]["event"]).unwrap(),
        VerifyTime {
            now: 1_800_000_300,
            future_tolerance: 120
        }
    )
    .is_err());
}

#[test]
fn noncritical_extension_data_is_signed_but_not_interpreted_as_protocol_fields() {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let mut body = vectors[0]["event"].clone();
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    body["extensions"] = serde_json::json!([{"id":"vendor.note","critical":false,"data":{"amount":"not an amount"}}]);
    let mut key = [0u8; 32];
    key[31] = 1;
    assert!(purity_wire::sign(
        body,
        &key,
        &[0; 32],
        VerifyTime {
            now: 1800000001,
            future_tolerance: 120
        }
    )
    .is_ok());
}

#[test]
fn jcs_rfc_examples_use_unescaped_utf16_key_order() {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/jcs.json")).unwrap();
    for vector in vectors.as_array().unwrap() {
        let input: Value = serde_json::from_str(vector["input"].as_str().unwrap()).unwrap();
        assert_eq!(
            String::from_utf8(canonical(&input).unwrap()).unwrap(),
            vector["canonical"].as_str().unwrap(),
            "{}",
            vector["name"]
        );
    }
}

#[test]
fn jcs_recurses_without_reordering_arrays_or_numeric_string_keys() {
    let input: Value = serde_json::from_str(
        r#"[{"2":"two","10":"ten"},{"\uE000":"bmp","💧":"pair","\n":"lf","\"":"quote"}]"#,
    )
    .unwrap();
    assert_eq!(
        String::from_utf8(canonical(&input).unwrap()).unwrap(),
        r#"[{"10":"ten","2":"two"},{"\n":"lf","\"":"quote","💧":"pair","":"bmp"}]"#
    );
}
