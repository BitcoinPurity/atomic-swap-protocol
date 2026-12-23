use super::*;
use bitcoin::{
    absolute, blockdata::constants::genesis_block, consensus::serialize, script::Builder,
    transaction, Amount, Network, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Witness,
};

const ROOT: u64 = PURITY_FORK + 1;
const SPEND: u64 = ROOT + 100;
const NOW: u64 = 1_792_405_000;

fn coinbase(marker: i64) -> Transaction {
    let mut transaction = genesis_block(Network::Signet).txdata.remove(0);
    transaction.input[0].script_sig = Builder::new()
        .push_int(ROOT as i64)
        .push_int(marker)
        .into_script();
    transaction
}

fn spending(previous_output: OutPoint, marker: i64) -> Transaction {
    Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output,
            script_sig: ScriptBuf::new(),
            sequence: Sequence::MAX,
            witness: Witness::new(),
        }],
        output: vec![TxOut {
            value: Amount::from_sat(20_000),
            script_pubkey: Builder::new().push_int(marker).into_script(),
        }],
    }
}

fn indexed_path(chain: ChainKind, tip: u64) -> SignetHeaderPath {
    let activation: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../specs/chain-profiles/signet-activation-coinbases.json"
    ))
    .unwrap();
    let first = decode_header(activation[chain.as_str()]["header_hex"].as_str().unwrap()).unwrap();
    let mut headers = serialize(&first);
    for height in (PURITY_FORK + 1)..=tip {
        headers.extend(serialize(&Header {
            time: NOW as u32 - 100,
            nonce: height as u32,
            ..first
        }));
    }
    SignetHeaderPath::from_electrum_headers(chain, &headers).unwrap()
}

#[test]
fn indexed_isolation_checks_ordered_descendants_and_binds_both_branches() {
    let root = coinbase(1);
    let opposite = coinbase(2);
    let first = spending(OutPoint::new(root.compute_txid(), 0), 3);
    let second = spending(OutPoint::new(first.compute_txid(), 0), 4);
    let a = indexed_path(ChainKind::Purity, SPEND + 1);
    let b = indexed_path(ChainKind::Bitcoin, ROOT + 3);
    let steps = [(SPEND, 1, &first, 0), (SPEND, 2, &second, 0)];
    let outpoint = OutPoint::new(second.compute_txid(), 0);
    let request = SignetIndexedIsolationRequest {
        root_height: ROOT,
        root_vout: 0,
        intended_coinbase: &root,
        opposite_coinbase: &opposite,
        ancestry: &steps,
        outpoint,
        policy: [10, 4, NOW, 200, 7200],
        inclusion: None,
    };
    let observed = a.verify_indexed_input_isolation(&b, request).unwrap();
    assert_eq!(observed.outpoint, outpoint);
    assert_eq!(observed.output, second.output[0]);
    assert_eq!(observed.root_txid, root.compute_txid());
    assert_eq!(observed.opposite_coinbase_txid, opposite.compute_txid());
    assert_eq!(
        observed.creation_block,
        a.verified_block_hash(SPEND).unwrap()
    );
    assert_eq!(
        observed.intended_root_block,
        a.verified_block_hash(ROOT).unwrap()
    );
    assert_eq!(
        observed.opposite_root_block,
        b.verified_block_hash(ROOT).unwrap()
    );
    for ancestry in [
        [(SPEND, 2, &first, 0), (SPEND, 1, &second, 0)],
        [(SPEND - 1, 1, &first, 0), (SPEND, 2, &second, 0)],
        [(SPEND, 1, &second, 0), (SPEND, 2, &first, 0)],
        [(SPEND, 0, &first, 0), (SPEND, 2, &second, 0)],
    ] {
        assert!(a
            .verify_indexed_input_isolation(
                &b,
                SignetIndexedIsolationRequest {
                    ancestry: &ancestry,
                    ..request
                }
            )
            .is_err());
    }
    assert!(a.verify_indexed_input_isolation(&a, request).is_err());
}

#[test]
fn indexed_isolation_requires_both_coinbases_to_commit_to_the_root_height() {
    let root = coinbase(1);
    let opposite = coinbase(2);
    let mut elsewhere = coinbase(3);
    elsewhere.input[0].script_sig = Builder::new()
        .push_int(ROOT as i64 + 1)
        .push_int(3)
        .into_script();
    let a = indexed_path(ChainKind::Purity, SPEND + 1);
    let b = indexed_path(ChainKind::Bitcoin, ROOT + 3);
    let request = SignetIndexedIsolationRequest {
        root_height: ROOT,
        root_vout: 0,
        intended_coinbase: &root,
        opposite_coinbase: &opposite,
        ancestry: &[],
        outpoint: OutPoint::new(root.compute_txid(), 0),
        policy: [10, 4, NOW, 200, 7200],
        inclusion: None,
    };
    assert!(a.verify_indexed_input_isolation(&b, request).is_ok());
    let outpoint = OutPoint::new(elsewhere.compute_txid(), 0);
    for request in [
        SignetIndexedIsolationRequest {
            intended_coinbase: &elsewhere,
            outpoint,
            ..request
        },
        SignetIndexedIsolationRequest {
            opposite_coinbase: &elsewhere,
            ..request
        },
    ] {
        assert!(matches!(
            a.verify_indexed_input_isolation(&b, request),
            Err(Error::Chain)
        ));
    }
}

#[test]
fn indexed_isolation_preserves_the_same_height_spend_budget() {
    let root = coinbase(1);
    let opposite = coinbase(2);
    let mut previous = OutPoint::new(root.compute_txid(), 0);
    let transactions: Vec<_> = (0..1025)
        .map(|marker| {
            let tx = spending(previous, marker);
            previous = OutPoint::new(tx.compute_txid(), 0);
            tx
        })
        .collect();
    let ancestry: Vec<_> = transactions
        .iter()
        .enumerate()
        .map(|(index, transaction)| (SPEND, index as u32 + 1, transaction, 0))
        .collect();
    let a = indexed_path(ChainKind::Purity, SPEND + 1);
    let b = indexed_path(ChainKind::Bitcoin, ROOT + 3);
    for (count, accepted) in [(615, true), (1024, true), (1025, false)] {
        let outpoint = OutPoint::new(transactions[count - 1].compute_txid(), 0);
        let result = a.verify_indexed_input_isolation(
            &b,
            SignetIndexedIsolationRequest {
                root_height: ROOT,
                root_vout: 0,
                intended_coinbase: &root,
                opposite_coinbase: &opposite,
                ancestry: &ancestry[..count],
                outpoint,
                policy: [100, 3, NOW, 200, 7200],
                inclusion: None,
            },
        );
        if accepted {
            assert_eq!(result.unwrap().outpoint, outpoint);
        } else {
            assert!(matches!(result, Err(Error::Response)));
        }
    }
}

#[test]
fn indexed_isolation_requires_distinct_coinbases_a_mature_root_and_a_current_snapshot() {
    let root = coinbase(1);
    let opposite = coinbase(2);
    let a = indexed_path(ChainKind::Purity, ROOT + 99);
    let b = indexed_path(ChainKind::Bitcoin, ROOT + 2);
    let request = SignetIndexedIsolationRequest {
        root_height: ROOT,
        root_vout: 0,
        intended_coinbase: &root,
        opposite_coinbase: &opposite,
        ancestry: &[],
        outpoint: OutPoint::new(root.compute_txid(), 0),
        policy: [100, 3, NOW, 200, 7200],
        inclusion: None,
    };
    assert!(a.verify_indexed_input_isolation(&b, request).is_ok());
    let immature = indexed_path(ChainKind::Purity, ROOT + 98);
    assert!(immature
        .verify_indexed_input_isolation(
            &b,
            SignetIndexedIsolationRequest {
                policy: [1, 3, NOW, 200, 7200],
                inclusion: None,
                ..request
            }
        )
        .is_err());
    for invalid in [
        SignetIndexedIsolationRequest {
            root_height: PURITY_FORK,
            ..request
        },
        SignetIndexedIsolationRequest {
            opposite_coinbase: &root,
            ..request
        },
        SignetIndexedIsolationRequest {
            policy: [100, 3, NOW, 50, 7200],
            inclusion: None,
            ..request
        },
        SignetIndexedIsolationRequest {
            policy: [100, 4, NOW, 200, 7200],
            inclusion: None,
            ..request
        },
    ] {
        assert!(a.verify_indexed_input_isolation(&b, invalid).is_err());
    }
}
