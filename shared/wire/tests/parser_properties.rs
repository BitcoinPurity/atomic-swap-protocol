use purity_wire::{canonical, parse_strict};
#[test]
fn bounded_mutation_corpus_never_panics_and_accepted_json_roundtrips() {
    let seed = include_bytes!("../../../test-vectors/events.json");
    let mut state = 0x57d13a2f_u64;
    for case in 0..4096 {
        let mut raw = seed[..(case % 512).min(seed.len())].to_vec();
        for _ in 0..4 {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
            if raw.is_empty() {
                raw.push(state as u8)
            } else {
                let at = (state as usize) % raw.len();
                raw[at] = (state >> 32) as u8;
            }
        }
        if let Ok(value) = parse_strict(&raw) {
            assert_eq!(parse_strict(&canonical(&value).unwrap()).unwrap(), value);
        }
    }
}
#[test]
fn upstream_bip340_32_byte_valid_and_invalid_vectors() {
    use bitcoin::secp256k1::{schnorr::Signature, Message, Secp256k1, XOnlyPublicKey};
    let secp = Secp256k1::verification_only();
    let mut count = 0;
    for row in include_str!("../../../test-vectors/upstream/bip340.csv")
        .lines()
        .skip(1)
    {
        let c: Vec<_> = row.split(',').collect();
        if c[4].len() != 64 {
            continue;
        }
        let valid = (|| {
            let key = XOnlyPublicKey::from_slice(&hex::decode(c[2]).ok()?).ok()?;
            let sig = Signature::from_slice(&hex::decode(c[5]).ok()?).ok()?;
            let msg = Message::from_digest_slice(&hex::decode(c[4]).ok()?).ok()?;
            Some(secp.verify_schnorr(&sig, &msg, &key).is_ok())
        })()
        .unwrap_or(false);
        assert_eq!(valid, c[6] == "TRUE", "vector {}", c[0]);
        count += 1;
    }
    assert!(count >= 15);
}
