#![no_main]

use bitcoin::{
    hashes::{sha256, Hash},
    secp256k1::{Secp256k1, SecretKey},
    Amount, OutPoint, PublicKey, ScriptBuf, Sequence, Txid,
};
use libfuzzer_sys::fuzz_target;
use purity_swap::Htlc;
use std::sync::LazyLock;

static KEYS: LazyLock<(PublicKey, PublicKey)> = LazyLock::new(|| {
    let context = Secp256k1::new();
    let key = |byte| {
        let secret = SecretKey::from_slice(&[byte; 32]).unwrap();
        PublicKey::new(secret.public_key(&context))
    };
    (key(1), key(2))
});

fuzz_target!(|data: &[u8]| {
    let Ok(input) = <&[u8; 52]>::try_from(data) else {
        return;
    };
    let secret: [u8; 32] = input[..32].try_into().unwrap();
    let locktime = u32::from_le_bytes(input[32..36].try_into().unwrap());
    let amount =
        u64::from_le_bytes(input[36..44].try_into().unwrap()) % (Amount::MAX_MONEY.to_sat() + 1);
    let fee = u64::from_le_bytes(input[44..].try_into().unwrap());
    let (redeem, refund) = *KEYS;
    let result = Htlc::new(
        sha256::Hash::hash(&secret).to_byte_array(),
        redeem,
        refund,
        locktime,
    );
    assert_eq!(result.is_ok(), locktime >= 500_000_000);
    let Ok(contract) = result else {
        return;
    };

    assert!(contract.script_pubkey().is_p2wsh());
    assert_eq!(contract.script_pubkey(), contract.script().to_p2wsh());
    assert!(!contract.refund_available(u64::from(locktime)));
    assert!(contract.refund_available(u64::from(locktime) + 1));

    let destination = ScriptBuf::new_p2wpkh(&redeem.wpubkey_hash().unwrap());
    let prevout = OutPoint::new(Txid::from_byte_array(secret), 0);
    for is_refund in [false, true] {
        let spend = contract.spend(prevout, amount, destination.clone(), fee, is_refund);
        assert_eq!(spend.is_ok(), fee > 0 && amount.saturating_sub(fee) >= 546);
        let Ok(mut tx) = spend else {
            continue;
        };
        assert_eq!(tx.input[0].previous_output, prevout);
        assert_eq!(tx.output[0].script_pubkey, destination);
        assert_eq!(tx.output[0].value.to_sat(), amount - fee);
        assert_eq!(
            tx.lock_time.to_consensus_u32(),
            if is_refund { locktime } else { 0 }
        );
        assert!(contract.validate_spend(&tx, is_refund).is_ok());
        assert!(contract.validate_spend(&tx, !is_refund).is_err());

        let witness = &mut tx.input[0].witness;
        witness.push([0x30]);
        if is_refund {
            witness.push([]);
        } else {
            witness.push(secret);
            witness.push([1]);
        }
        witness.push(contract.script().as_bytes());
        assert!(contract.validate_spend(&tx, is_refund).is_ok());
        if is_refund {
            assert!(contract.public_preimage(&tx, prevout).is_err());
        } else {
            assert_eq!(contract.public_preimage(&tx, prevout).unwrap(), secret);
        }

        tx.input[0].sequence = Sequence::MAX;
        assert!(contract.validate_spend(&tx, is_refund).is_err());
    }
});
