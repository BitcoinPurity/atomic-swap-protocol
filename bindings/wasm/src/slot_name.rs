use bitcoin::hashes::{sha256, Hash, HashEngine, Hmac, HmacEngine};
use std::iter::once;
use wasm_bindgen::prelude::*;

const TAG: usize = 16;
/// Every name segment has at most 64 characters. Padding hides the record type.
const SEGMENT: usize = 64;

fn mac(key: &[u8; 32], parts: &[&[u8]]) -> [u8; 32] {
    let mut engine = HmacEngine::<sha256::Hash>::new(key);
    for part in parts {
        engine.input(part);
    }
    Hmac::from_engine(engine).to_byte_array()
}

fn tag(key: &[u8; 32], parent: &str, segment: &[u8; SEGMENT]) -> [u8; TAG] {
    let mac = mac(key, &[b"tag", parent.as_bytes(), &[0], segment]);
    std::array::from_fn(|index| mac[index])
}

fn mask(key: &[u8; 32], tag: &[u8; TAG], segment: &mut [u8; SEGMENT]) {
    for (counter, half) in (0..).zip(segment.chunks_mut(32)) {
        for (byte, stream) in half.iter_mut().zip(mac(key, &[b"mask", tag, &[counter]])) {
            *byte ^= stream;
        }
    }
}

/// Maps `type/owner/key…` to `owner/…`. Each segment is encrypted deterministically under the
/// segments before it, so a prefix that ends with `/` maps to the prefix of the same rows.
fn seal(key: &[u8; 32], name: &str) -> Option<String> {
    let segments: Vec<_> = name.split('/').collect();
    let [kind, owner, middle @ .., last] = segments.as_slice() else {
        return None;
    };
    let (mut sealed, mut parent) = (owner.to_string(), owner.to_string());
    for text in once(kind)
        .chain(middle)
        .chain((!last.is_empty()).then_some(last))
    {
        let mut segment = [0; SEGMENT];
        segment
            .get_mut(..text.len())
            .filter(|bytes| !bytes.is_empty())?
            .copy_from_slice(text.as_bytes());
        let tag = tag(key, &parent, &segment);
        mask(key, &tag, &mut segment);
        sealed = format!("{sealed}/{}{}", hex::encode(tag), hex::encode(segment));
        parent = format!("{parent}/{text}");
    }
    if last.is_empty() {
        sealed.push('/');
    }
    Some(sealed)
}

fn open(key: &[u8; 32], sealed: &str) -> Option<String> {
    let mut segments = sealed.split('/');
    let owner = segments.next()?;
    let (mut names, mut parent) = (Vec::new(), owner.to_owned());
    for text in segments {
        let raw: [u8; TAG + SEGMENT] = hex::decode(text).ok()?.try_into().ok()?;
        let expected: [u8; TAG] = raw[..TAG].try_into().ok()?;
        let mut segment: [u8; SEGMENT] = raw[TAG..].try_into().ok()?;
        mask(key, &expected, &mut segment);
        if tag(key, &parent, &segment) != expected {
            return None;
        }
        let name = std::str::from_utf8(&segment).ok()?.trim_end_matches('\0');
        parent = format!("{parent}/{name}");
        names.push(name.to_owned());
    }
    let (kind, rest) = names.split_first()?;
    Some(format!("{kind}/{owner}/{}", rest.join("/")))
}

fn key32(key: &[u8]) -> Result<&[u8; 32], JsValue> {
    key.try_into()
        .map_err(|_| JsValue::from_str("invalid slot name key"))
}

/// Hides a stored wallet slot name, or the prefix of a name, under a key of the wallet.
#[wasm_bindgen]
pub fn seal_wallet_slot(key: &[u8], name: &str) -> Result<String, JsValue> {
    seal(key32(key)?, name).ok_or_else(|| JsValue::from_str("invalid wallet slot name"))
}

/// Recovers a name that `seal_wallet_slot` hid under the same key.
#[wasm_bindgen]
pub fn open_wallet_slot(key: &[u8], sealed: &str) -> Result<String, JsValue> {
    open(key32(key)?, sealed).ok_or_else(|| JsValue::from_str("invalid sealed wallet slot"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: [u8; 32] = [7; 32];

    #[test]
    fn sealed_names_open_only_under_their_key_and_keep_prefixes() {
        let (owner, trade) = ("aa".repeat(32), "bb".repeat(32));
        for name in [
            format!("input/{owner}/{trade}"),
            format!("watch-evidence-head/{owner}/{trade}/first"),
            format!("funding-preflight/{owner}/{trade}/{}", "cc".repeat(32)),
        ] {
            let sealed = seal(&KEY, &name).unwrap();
            assert_eq!(seal(&KEY, &name).unwrap(), sealed);
            assert_eq!(open(&KEY, &sealed).unwrap(), name);
            assert!(open(&[8; 32], &sealed).is_none());
            assert!(sealed.starts_with(&format!("{owner}/")));
            assert!(!sealed.contains(&trade));
            assert!(sealed
                .split('/')
                .skip(1)
                .all(|part| part.len() == 2 * (TAG + SEGMENT)));
            for (index, _) in name.match_indices('/').skip(1) {
                assert!(sealed.starts_with(&seal(&KEY, &name[..=index]).unwrap()));
            }
            let mut bent = sealed.into_bytes();
            let last = bent.last_mut().unwrap();
            *last = if *last == b'0' { b'1' } else { b'0' };
            assert!(open(&KEY, std::str::from_utf8(&bent).unwrap()).is_none());
        }
    }

    #[test]
    fn a_sealed_segment_belongs_to_its_owner_and_type() {
        let key = "bb".repeat(32);
        let seal = |kind: &str, owner: &str| seal(&KEY, &format!("{kind}/{owner}/{key}")).unwrap();
        let (a, b) = (seal("watch", "aa"), seal("record", "aa"));
        assert_ne!(a.split('/').nth(2), b.split('/').nth(2));
        assert_ne!(a.split('/').nth(1), seal("watch", "ab").split('/').nth(1));
        let mixed = format!(
            "{}/{}",
            a.rsplit_once('/').unwrap().0,
            b.rsplit_once('/').unwrap().1
        );
        assert!(open(&KEY, &mixed).is_none());
        for name in ["", "watch", "watch/aa", "/aa/bb", "watch/aa//bb"] {
            assert!(super::seal(&KEY, name).is_none());
        }
        assert!(super::seal(&KEY, &format!("watch/aa/{}", "b".repeat(65))).is_none());
    }
}
