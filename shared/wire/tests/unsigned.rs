use purity_wire::{validate_unsigned, verify, VerifyTime};
use serde_json::Value;

#[test]
fn unsigned_review_validates_all_wire_fields_without_creating_signature() {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let time = VerifyTime {
        now: 1_800_000_001,
        future_tolerance: 120,
    };
    for vector in vectors.as_array().unwrap() {
        let signed = &vector["event"];
        let mut body = signed.clone();
        body.as_object_mut().unwrap().remove("signature");
        body.as_object_mut().unwrap().remove("event_id");
        validate_unsigned(&body, time).unwrap();
        assert!(body.get("signature").is_none());
        assert!(validate_unsigned(signed, time).is_err());
        assert!(verify(&serde_json::to_vec(&body).unwrap(), time).is_err());
        body["unexpected"] = true.into();
        assert!(validate_unsigned(&body, time).is_err());
    }
}
#[test]
fn unsigned_review_rejects_time_and_commitment_conflicts() {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let mut body = vectors[0]["event"].clone();
    body.as_object_mut().unwrap().remove("signature");
    body.as_object_mut().unwrap().remove("event_id");
    assert!(validate_unsigned(
        &body,
        VerifyTime {
            now: 1_800_000_300,
            future_tolerance: 0
        }
    )
    .is_err());
    body["network_context"] = "00".repeat(32).into();
    assert!(validate_unsigned(
        &body,
        VerifyTime {
            now: 1_800_000_001,
            future_tolerance: 0
        }
    )
    .is_err());
}
