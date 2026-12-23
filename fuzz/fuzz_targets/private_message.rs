#![no_main]

use libfuzzer_sys::fuzz_target;
use purity_wire::{
    canonical, open_private, seal_private, sign, verify, SealKeys, VerifiedEvent, VerifyTime,
};
use serde_json::Value;
use std::sync::LazyLock;

const TIME: VerifyTime = VerifyTime {
    now: 1_800_000_001,
    future_tolerance: 120,
};

struct Fixture {
    inner: VerifiedEvent,
    contact: Value,
    key: [u8; 32],
    signer: [u8; 32],
}

static FIXTURE: LazyLock<Fixture> = LazyLock::new(|| {
    let events: Value =
        serde_json::from_str(include_str!("../../test-vectors/events.json")).unwrap();
    let vector: Value =
        serde_json::from_str(include_str!("../../test-vectors/private.json")).unwrap();
    let contact = events[0]["event"]["payload"]["contact"].clone();
    let key = hex::decode(vector["test_recipient_private_key"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let inner = verify(&canonical(&vector["inner"]).unwrap(), TIME).unwrap();
    let mut signer = [0; 32];
    signer[31] = 2;
    Fixture {
        inner,
        contact,
        key,
        signer,
    }
});

fuzz_target!(|data: &[u8]| {
    let Ok(inputs) = <&[u8; 97]>::try_from(data) else {
        return;
    };
    let fixture = &*FIXTURE;
    let nonce = inputs[..32].try_into().unwrap();
    let entropy = inputs[32..64].try_into().unwrap();
    let aux = inputs[64..96].try_into().unwrap();
    let outer = seal_private(
        &fixture.inner,
        &fixture.contact,
        SealKeys {
            signing_key: &fixture.signer,
            nonce,
            entropy,
            aux,
        },
        TIME,
    )
    .unwrap();
    let mailbox = fixture.contact["recipient_mailbox"].as_str().unwrap();
    assert_eq!(
        open_private(&outer, &fixture.key, mailbox, TIME)
            .unwrap()
            .id(),
        fixture.inner.id()
    );

    let mut body = outer.value().clone();
    let header = body.as_object_mut().unwrap();
    header.remove("signature");
    header.remove("event_id");
    let mut ciphertext = body["payload"]["ciphertext"].as_str().unwrap().to_owned();
    let at = usize::from(inputs[96]) % (ciphertext.len() - 2);
    let replacement = if ciphertext.as_bytes()[at] == b'A' {
        "Q"
    } else {
        "A"
    };
    ciphertext.replace_range(at..at + 1, replacement);
    body["payload"]["ciphertext"] = ciphertext.into();
    let authenticated = sign(body, &fixture.signer, aux, TIME).unwrap();
    assert!(open_private(&authenticated, &fixture.key, mailbox, TIME).is_err());
});
