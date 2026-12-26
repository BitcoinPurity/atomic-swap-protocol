use crate::network;
use bitcoin::Network;
use purity_chain_backends::{ChainKind, PublicNetwork};
use serde_json::Value;
use wasm_bindgen::prelude::*;

pub(super) fn derive_key(
    seed: &[u8],
    nonce: Option<&[u8; 32]>,
    slot: u32,
) -> Result<zeroize::Zeroizing<[u8; 32]>, &'static str> {
    Ok(derive_keys(seed, nonce, &[slot])?.remove(0))
}

pub(super) fn derive_keys(
    seed: &[u8],
    nonce: Option<&[u8; 32]>,
    slots: &[u32],
) -> Result<Vec<zeroize::Zeroizing<[u8; 32]>>, &'static str> {
    if slots.iter().any(|slot| {
        (nonce.is_none() && ![2, 3].contains(slot)) || (nonce.is_some() && !(4..=7).contains(slot))
    }) {
        return Err("invalid wallet derivation");
    }
    derive_branch(seed, nonce, slots, u32::from(nonce.is_some()))
}

fn derive_branch(
    seed: &[u8],
    nonce: Option<&[u8; 32]>,
    slots: &[u32],
    branch: u32,
) -> Result<Vec<zeroize::Zeroizing<[u8; 32]>>, &'static str> {
    use bitcoin::bip32::{ChildNumber, Xpriv};
    use bitcoin::secp256k1::Secp256k1;
    if seed.len() != 32 {
        return Err("invalid wallet seed");
    }
    // Branches 2 and 3 are the public ones; 0 and 1 always belong to regtest.
    let mainnet = branch >= 2 && network::selected() == PublicNetwork::Mainnet;
    let mut indices = vec![707552, u32::from(!mainnet), branch];
    if let Some(value) = nonce {
        for chunk in value.chunks(3) {
            indices.push(chunk.iter().fold(0, |n, byte| (n << 8) | u32::from(*byte)));
        }
    }
    let path: Vec<_> = indices
        .into_iter()
        .map(|index| ChildNumber::Hardened { index })
        .collect();
    let secp = Secp256k1::new();
    let mut root =
        Xpriv::new_master(bitcoin::NetworkKind::Test, seed).map_err(|_| "invalid wallet seed")?;
    let parent = root
        .derive_priv(&secp, &path)
        .map_err(|_| "invalid wallet derivation");
    root.private_key.non_secure_erase();
    let mut parent = parent?;
    // Share only this call's hardened prefix; never retain private keys between calls.
    let result = slots
        .iter()
        .map(|slot| {
            let mut child = parent
                .derive_priv(&secp, &[ChildNumber::Hardened { index: *slot }])
                .map_err(|_| "invalid wallet derivation")?;
            let result = zeroize::Zeroizing::new(child.private_key.secret_bytes());
            child.private_key.non_secure_erase();
            Ok(result)
        })
        .collect();
    parent.private_key.non_secure_erase();
    result
}

pub(super) fn public_wallet(seed: &[u8]) -> Result<Value, &'static str> {
    wallet_public_for_network(seed, false)
}

pub(super) fn signet_public_wallet(seed: &[u8]) -> Result<Value, &'static str> {
    wallet_public_for_network(seed, true)
}

pub(super) fn signet_swap_public(seed: &[u8], nonce: &[u8; 32]) -> Result<Value, JsValue> {
    use bitcoin::{
        hashes::{sha256, Hash},
        secp256k1::{PublicKey, Secp256k1, SecretKey},
    };
    use serde_json::json;
    let keys =
        derive_branch(seed, Some(nonce), &[1, 4, 5, 6, 7, 8], 3).map_err(JsValue::from_str)?;
    let secp = Secp256k1::new();
    let public = |slot: usize| -> Result<PublicKey, JsValue> {
        let mut key = SecretKey::from_slice(&*keys[slot])
            .map_err(|_| JsValue::from_str("invalid Signet swap key"))?;
        let result = PublicKey::from_secret_key(&secp, &key);
        key.non_secure_erase();
        Ok(result)
    };
    let secret = signet_preimage(&keys[5]);
    Ok(json!({
        "format":"purity-signet-swap-public-v1",
        "identity_pubkey":public(0)?.x_only_public_key().0.to_string(),
        "bitcoin":{"redeem_pubkey":public(1)?.to_string(),"refund_pubkey":public(2)?.to_string()},
        "purity":{"redeem_pubkey":public(3)?.to_string(),"refund_pubkey":public(4)?.to_string()},
        "secret_hash":sha256::Hash::hash(&*secret).to_string(),
    }))
}

fn signet_preimage(key: &[u8; 32]) -> zeroize::Zeroizing<[u8; 32]> {
    use bitcoin::hashes::{sha256, Hash};
    zeroize::Zeroizing::new(sha256::Hash::hash(key).to_byte_array())
}

pub(super) fn signet_maker_trade_public(
    seed: &[u8],
    identity_nonce: &[u8; 32],
    trade_nonce: &[u8; 32],
) -> Result<Value, JsValue> {
    if *identity_nonce == [0; 32] || *trade_nonce == [0; 32] || identity_nonce == trade_nonce {
        return Err(JsValue::from_str("invalid Signet maker trade branch"));
    }
    let mut public = signet_swap_public(seed, trade_nonce)?;
    let identity = signet_swap_public(seed, identity_nonce)?;
    public["identity_pubkey"] = identity["identity_pubkey"].clone();
    Ok(public)
}

#[wasm_bindgen]
pub fn derive_signet_maker_trade_public(
    seed: Vec<u8>,
    identity_nonce: &str,
    trade_nonce: &str,
) -> Result<String, JsValue> {
    let seed = zeroize::Zeroizing::new(seed);
    let parent = crate::wallet_signer::encoded(identity_nonce)?;
    let child = crate::wallet_signer::encoded(trade_nonce)?;
    Ok(signet_maker_trade_public(&seed, &parent, &child)?.to_string())
}

pub(super) fn derive_signet_preimage(
    seed: &[u8],
    nonce: &[u8; 32],
) -> Result<zeroize::Zeroizing<[u8; 32]>, JsValue> {
    let key = derive_branch(seed, Some(nonce), &[8], 3)
        .map_err(JsValue::from_str)?
        .remove(0);
    Ok(signet_preimage(&key))
}

pub(super) fn signet_swap_identity_key(
    seed: &[u8],
    nonce: &[u8; 32],
) -> Result<zeroize::Zeroizing<[u8; 32]>, JsValue> {
    Ok(derive_branch(seed, Some(nonce), &[1], 3)
        .map_err(JsValue::from_str)?
        .remove(0))
}

pub(super) fn signet_swap_mailbox(
    seed: &[u8],
    nonce: &[u8; 32],
    owner: &str,
) -> Result<(zeroize::Zeroizing<[u8; 32]>, Value), JsValue> {
    let mut keys = derive_branch(seed, Some(nonce), &[9, 10], 3)
        .map_err(JsValue::from_str)?
        .into_iter();
    let key = keys.next().expect("mailbox key");
    let salt = keys.next().expect("mailbox salt");
    let invalid = |_| JsValue::from_str("invalid Signet mailbox derivation");
    let public = purity_wire::encryption_public_key(&key).map_err(invalid)?;
    let mut mailbox =
        hex::decode(owner).map_err(|_| JsValue::from_str("invalid Signet mailbox owner"))?;
    mailbox.extend(public);
    mailbox.extend_from_slice(&*salt);
    let contact = serde_json::json!({
        "owner_pubkey":owner,"encryption_pubkey":hex::encode(public),"mailbox_salt":hex::encode(salt.as_slice()),
        "recipient_key_id":purity_wire::private_key_id(&key).map_err(invalid)?,
        "recipient_mailbox":hex::encode(purity_wire::tagged("Purity/Mailbox/v1",&mailbox)),
        "transport_hints":[],
    });
    Ok((key, contact))
}

#[wasm_bindgen]
pub fn derive_signet_swap_contact(seed: Vec<u8>, session_nonce: &str) -> Result<String, JsValue> {
    let seed = zeroize::Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(JsValue::from_str("invalid Signet swap session nonce"));
    }
    let public = signet_swap_public(&seed, &nonce)?;
    let owner = public["identity_pubkey"]
        .as_str()
        .ok_or_else(|| JsValue::from_str("invalid Signet identity"))?;
    Ok(signet_swap_mailbox(&seed, &nonce, owner)?.1.to_string())
}

#[wasm_bindgen]
pub fn derive_signet_swap_public(seed: Vec<u8>, session_nonce: &str) -> Result<String, JsValue> {
    let seed = zeroize::Zeroizing::new(seed);
    let nonce = crate::wallet_signer::encoded(session_nonce)?;
    if *nonce == [0; 32] {
        return Err(JsValue::from_str("invalid Signet swap session nonce"));
    }
    Ok(signet_swap_public(&seed, &nonce)?.to_string())
}

pub(super) fn derive_signet_funding_key(
    seed: &[u8],
    chain: ChainKind,
) -> Result<zeroize::Zeroizing<[u8; 32]>, &'static str> {
    let slot = match chain {
        ChainKind::Bitcoin => 2,
        ChainKind::Purity => 3,
    };
    Ok(derive_branch(seed, None, &[slot], 2)?.remove(0))
}

pub(super) fn derive_signet_spend_key(
    seed: &[u8],
    nonce: &[u8; 32],
    chain: ChainKind,
    refund: bool,
) -> Result<zeroize::Zeroizing<[u8; 32]>, JsValue> {
    let slot = match (chain, refund) {
        (ChainKind::Bitcoin, false) => 4,
        (ChainKind::Bitcoin, true) => 5,
        (ChainKind::Purity, false) => 6,
        (ChainKind::Purity, true) => 7,
    };
    Ok(derive_branch(seed, Some(nonce), &[slot], 3)
        .map_err(JsValue::from_str)?
        .remove(0))
}

fn wallet_public_for_network(seed: &[u8], signet: bool) -> Result<Value, &'static str> {
    use bitcoin::secp256k1::{PublicKey, Secp256k1, SecretKey};
    use bitcoin::{Address, CompressedPublicKey};
    use serde_json::json;
    let selected = network::selected();
    let (network, name, format, branch) = if signet {
        let network = match selected {
            PublicNetwork::Signet => Network::Signet,
            PublicNetwork::Mainnet => Network::Bitcoin,
        };
        (
            network,
            selected.as_str(),
            "purity-signet-wallet-public-v1",
            2,
        )
    } else {
        (
            Network::Regtest,
            "regtest",
            "purity-local-wallet-public-v1",
            0,
        )
    };
    let mut result = json!({"format":format,"network":name,"funds_authorized":false,"signing_authorized":false,"broadcast_authorized":false});
    for (chain, bytes) in [ChainKind::Bitcoin, ChainKind::Purity]
        .into_iter()
        .zip(derive_branch(seed, None, &[2, 3], branch)?)
    {
        let mut key = SecretKey::from_slice(&*bytes).map_err(|_| "invalid wallet key")?;
        let public = CompressedPublicKey(PublicKey::from_secret_key(&Secp256k1::new(), &key));
        key.non_secure_erase();
        let address = Address::p2wpkh(&public, network);
        let mut asset = json!({"pubkey":public.to_string(),"address":address.to_string(),"script_pubkey":hex::encode(address.script_pubkey().as_bytes())});
        if signet {
            asset["activation_block_hash"] = json!(selected.activation_block_hash(chain));
        }
        result[chain.as_str()] = asset;
    }
    Ok(result)
}

#[wasm_bindgen]
pub fn derive_browser_signet_wallet_public(seed: Vec<u8>) -> Result<String, JsValue> {
    let seed = zeroize::Zeroizing::new(seed);
    signet_public_wallet(&seed)
        .map(|value| value.to_string())
        .map_err(JsValue::from_str)
}

#[wasm_bindgen]
pub fn derive_browser_wallet_public(seed_hex: &str) -> Result<String, JsValue> {
    if seed_hex.len() != 64
        || !seed_hex
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(JsValue::from_str("invalid wallet seed"));
    }
    let seed = zeroize::Zeroizing::new(
        hex::decode(seed_hex).map_err(|_| JsValue::from_str("invalid wallet seed"))?,
    );
    public_wallet(&seed)
        .map(|v| v.to_string())
        .map_err(JsValue::from_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::{Address, Network};
    use std::str::FromStr;

    #[test]
    fn batched_wallet_keys_match_independent_complete_bip32_paths() {
        use bitcoin::bip32::{ChildNumber, Xpriv};
        use bitcoin::secp256k1::Secp256k1;
        for seed_byte in [17, 23] {
            let seed = [seed_byte; 32];
            for nonce in [None, Some([0; 32]), Some([255; 32]), Some([1; 32])] {
                let slots: &[u32] = if nonce.is_some() {
                    &[4, 5, 6, 7]
                } else {
                    &[2, 3]
                };
                let batch = derive_keys(&seed, nonce.as_ref(), slots).unwrap();
                assert_eq!(batch.len(), slots.len());
                for (actual, slot) in batch.iter().zip(slots) {
                    let mut indices = vec![707552, 1, u32::from(nonce.is_some())];
                    if let Some(value) = nonce {
                        indices.extend(
                            value
                                .chunks(3)
                                .map(|c| c.iter().fold(0, |n, b| (n << 8) | u32::from(*b))),
                        );
                    }
                    indices.push(*slot);
                    let path: Vec<_> = indices
                        .into_iter()
                        .map(|index| ChildNumber::Hardened { index })
                        .collect();
                    let root = Xpriv::new_master(bitcoin::NetworkKind::Test, &seed).unwrap();
                    let expected = root.derive_priv(&Secp256k1::new(), &path).unwrap();
                    assert!(**actual == expected.private_key.secret_bytes());
                }
            }
        }
    }

    #[test]
    fn batched_wallet_keys_reject_cross_role_slots_and_invalid_seed() {
        assert!(derive_keys(&[17; 31], None, &[2, 3]).is_err());
        assert!(derive_keys(&[17; 32], None, &[2, 4]).is_err());
        assert!(derive_keys(&[17; 32], Some(&[0; 32]), &[3, 4]).is_err());
        assert!(derive_keys(&[17; 32], Some(&[0; 32]), &[4, 8]).is_err());
    }
    #[test]
    fn public_addresses_are_distinct_native_segwit_on_regtest() {
        let value = public_wallet(&[17; 32]).unwrap();
        assert_eq!(value["network"], "regtest");
        assert_eq!(value["funds_authorized"], false);
        assert_eq!(value["signing_authorized"], false);
        assert_eq!(value["broadcast_authorized"], false);
        assert_ne!(value["bitcoin"], value["purity"]);
        for asset in ["bitcoin", "purity"] {
            let address = Address::from_str(value[asset]["address"].as_str().unwrap())
                .unwrap()
                .require_network(Network::Regtest)
                .unwrap();
            assert_eq!(
                hex::encode(address.script_pubkey().as_bytes()),
                value[asset]["script_pubkey"]
            );
            assert!(value[asset]["script_pubkey"]
                .as_str()
                .unwrap()
                .starts_with("0014"));
        }
        assert!(!value.to_string().contains(&hex::encode([17; 32])));
    }

    #[test]
    fn seed_recovery_is_deterministic_and_a_new_seed_changes_both_assets() {
        assert_eq!(
            public_wallet(&[17; 32]).unwrap(),
            public_wallet(&[17; 32]).unwrap()
        );
        let first = public_wallet(&[17; 32]).unwrap();
        let second = public_wallet(&[18; 32]).unwrap();
        for asset in ["bitcoin", "purity"] {
            assert_ne!(first[asset], second[asset]);
        }
    }

    #[test]
    fn signer_nonce_bits_and_key_roles_are_separate() {
        let a = [0xab; 32];
        let mut b = a;
        b[0] = 0x2b;
        assert_eq!(
            *derive_key(&[17; 32], Some(&a), 4).unwrap(),
            *derive_key(&[17; 32], Some(&a), 4).unwrap()
        );
        assert_ne!(
            *derive_key(&[17; 32], Some(&a), 4).unwrap(),
            *derive_key(&[17; 32], Some(&b), 4).unwrap()
        );
        assert_ne!(
            *derive_key(&[17; 32], Some(&a), 4).unwrap(),
            *derive_key(&[17; 32], Some(&a), 5).unwrap()
        );
        assert!(derive_key(&[17; 32], None, 4).is_err());
        assert!(derive_key(&[17; 32], Some(&a), 2).is_err());
    }

    #[test]
    fn wallet_seed_is_exactly_32_bytes() {
        for length in [0, 16, 31, 33, 64] {
            assert!(public_wallet(&vec![1; length]).is_err());
        }
    }
}

#[cfg(test)]
mod signet_tests {
    use super::*;
    use bitcoin::{
        bip32::{ChildNumber, Xpriv},
        secp256k1::{PublicKey, Secp256k1},
        Address, CompressedPublicKey, Network, NetworkKind,
    };

    #[test]
    fn signet_wallet_uses_a_distinct_hardened_branch_and_pinned_networks() {
        let seed = [17; 32];
        let actual = signet_public_wallet(&seed).unwrap();
        let regtest = public_wallet(&seed).unwrap();
        assert_eq!(actual["network"], "signet");
        assert_eq!(actual["format"], "purity-signet-wallet-public-v1");
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../specs/chain-profiles/signet-activation-coinbases.json"
        ))
        .unwrap();
        let secp = Secp256k1::new();
        let root = Xpriv::new_master(NetworkKind::Test, &seed).unwrap();
        for (asset, slot) in [("bitcoin", 2), ("purity", 3)] {
            let path = [707552, 1, 2, slot].map(|index| ChildNumber::Hardened { index });
            let child = root.derive_priv(&secp, &path).unwrap();
            let pubkey = CompressedPublicKey(PublicKey::from_secret_key(&secp, &child.private_key));
            let address = Address::p2wpkh(&pubkey, Network::Signet);
            assert_eq!(
                actual[asset]["activation_block_hash"],
                fixture[asset]["block_hash"]
            );
            assert_eq!(actual[asset]["pubkey"], pubkey.to_string());
            assert_eq!(actual[asset]["address"], address.to_string());
            assert_eq!(
                actual[asset]["script_pubkey"],
                hex::encode(address.script_pubkey())
            );
            assert_ne!(
                actual[asset]["script_pubkey"],
                regtest[asset]["script_pubkey"]
            );
        }
        assert_ne!(
            actual["bitcoin"]["script_pubkey"],
            actual["purity"]["script_pubkey"]
        );
        assert!(signet_public_wallet(&[0; 31]).is_err());
        assert!(signet_public_wallet(&[0; 33]).is_err());
    }
}
