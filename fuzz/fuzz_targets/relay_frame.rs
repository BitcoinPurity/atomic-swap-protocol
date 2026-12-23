#![no_main]

use libfuzzer_sys::fuzz_target;
use purity_wire::nostr::{unwrap, wrap};

const NOW: u64 = 1800000001;

fuzz_target!(|data: &[u8]| {
    let Ok(event) = unwrap(data, NOW) else {
        return;
    };
    let again = serde_json::to_vec(&wrap(&event, &[1; 32], &[2; 32]).unwrap()).unwrap();
    assert_eq!(unwrap(&again, NOW).unwrap().value(), event.value());
});
