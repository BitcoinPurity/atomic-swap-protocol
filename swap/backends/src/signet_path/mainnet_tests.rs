use super::mainnet::{asert, retarget};
use super::*;
use bitcoin::{
    blockdata::constants::genesis_block, consensus::serialize, script::Builder, Network, OutPoint,
    Transaction, TxMerkleNode,
};
use serde_json::Value;

const CHAINS: [ChainKind; 2] = [ChainKind::Bitcoin, ChainKind::Purity];
const FIRST: u64 = 961_637;
const TIP: u64 = 961_737;

/// Recorded headers from the activation height through the last fixture height.
fn recorded(chain: ChainKind) -> Vec<Header> {
    let raw: Vec<String> = match chain {
        ChainKind::Purity => {
            let value: Value = serde_json::from_str(include_str!(
                "../../../../specs/chain-profiles/purity-mainnet-activation-headers.json"
            ))
            .unwrap();
            serde_json::from_value(value["headers"].clone()).unwrap()
        }
        ChainKind::Bitcoin => {
            let value: Value = serde_json::from_str(include_str!(
                "../../../../specs/chain-profiles/bitcoin-mainnet-boundary-headers.json"
            ))
            .unwrap();
            value["headers"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row["header_hex"].as_str().unwrap().to_owned())
                .collect()
        }
    };
    assert_eq!(raw.len(), 117);
    raw[16..]
        .iter()
        .map(|raw| decode_header(raw).unwrap())
        .collect()
}

fn encode(headers: &[Header]) -> Vec<u8> {
    headers.iter().flat_map(serialize).collect()
}

fn coinbase_fixture(chain: ChainKind) -> (Transaction, Vec<TxMerkleNode>) {
    let value: Value = serde_json::from_str(match chain {
        ChainKind::Purity => {
            include_str!("../../../../specs/chain-profiles/purity-mainnet-activation-coinbase.json")
        }
        ChainKind::Bitcoin => include_str!(
            "../../../../specs/chain-profiles/bitcoin-mainnet-same-height-coinbase.json"
        ),
    })
    .unwrap();
    let raw = hex::decode(value["coinbase_tx_hex"].as_str().unwrap()).unwrap();
    let branch = value["merkle"]
        .as_array()
        .unwrap()
        .iter()
        .map(|hash| hash.as_str().unwrap().parse().unwrap())
        .collect();
    (deserialize(&raw).unwrap(), branch)
}

#[test]
fn recorded_mainnet_headers_satisfy_every_consensus_rule_on_their_own_chain_only() {
    for (chain, other) in [(CHAINS[0], CHAINS[1]), (CHAINS[1], CHAINS[0])] {
        let headers = recorded(chain);
        let path = SignetHeaderPath::from_mainnet_headers(chain, &encode(&headers)).unwrap();
        assert_eq!(path.network(), PublicNetwork::Mainnet);
        assert_eq!(path.tip_height(), TIP);
        assert_eq!(path.tip_hash(), headers.last().unwrap().block_hash());
        assert_eq!(
            path.verified_block_hash(FIRST).unwrap().to_string(),
            PublicNetwork::Mainnet.activation_block_hash(chain)
        );
        assert_eq!(path.work_from(TIP).unwrap(), headers.last().unwrap().work());
        let mut times: Vec<_> = headers[headers.len() - 11..]
            .iter()
            .map(|h| h.time)
            .collect();
        times.sort_unstable();
        assert_eq!(path.tip_mtp(), u64::from(times[5]));
        assert!(SignetHeaderPath::from_mainnet_headers(other, &encode(&headers)).is_err());
        assert!(SignetHeaderPath::from_electrum_headers(chain, &encode(&headers)).is_err());
    }
}

#[test]
fn mainnet_extension_matches_a_full_import_and_leaves_a_rejected_path_unchanged() {
    for chain in CHAINS {
        let headers = recorded(chain);
        let full = SignetHeaderPath::from_mainnet_headers(chain, &encode(&headers)).unwrap();
        let mut path =
            SignetHeaderPath::from_mainnet_headers(chain, &encode(&headers[..40])).unwrap();
        let earlier = path.clone();
        assert!(path.extend(&encode(&headers[41..])).is_err());
        assert_eq!(path.tip_height(), FIRST + 39);
        let mut broken = headers[40..].to_vec();
        broken.last_mut().unwrap().nonce ^= 1;
        assert!(path.extend(&encode(&broken)).is_err());
        assert_eq!(
            path.transition_to(&earlier).unwrap(),
            TipTransition::Unchanged
        );
        path.extend(&encode(&headers[40..])).unwrap();
        assert_eq!(path.transition_to(&full).unwrap(), TipTransition::Unchanged);
        assert_eq!(path.segment_work(), full.segment_work());
        assert_eq!(
            earlier.transition_to(&path).unwrap(),
            TipTransition::Extended { added: 61 }
        );
    }
}

/// Appends blocks without proof of work, which only this module can do.
fn synthetic(path: &mut SignetHeaderPath, blocks: u32, bits: u32) {
    for nonce in 0..blocks {
        let mut header = path.tip();
        header.prev_blockhash = path.tip_hash();
        header.bits = bitcoin::CompactTarget::from_consensus(bits);
        header.nonce = nonce;
        header.time += 1;
        path.append(header);
    }
}

#[test]
fn shared_mainnet_headers_serve_windows_at_the_tip_and_at_earlier_blocks() {
    for chain in CHAINS {
        let headers = recorded(chain);
        let store = SignetHeaderPath::from_mainnet_headers(chain, &encode(&headers)).unwrap();
        for count in [12, 40, 60, 101_usize] {
            let direct =
                SignetHeaderPath::from_mainnet_headers(chain, &encode(&headers[..count])).unwrap();
            let height = FIRST + count as u64 - 1;
            let window = store.headers_through(height, 12).unwrap();
            assert_eq!(window, encode(&headers[count - 12..count]));
            let mut path = store.with_headers(height - 11, &window).unwrap();
            assert_eq!(
                path.transition_to(&direct).unwrap(),
                TipTransition::Unchanged
            );
            assert_eq!(path.tip_height(), height);
            assert_eq!(path.tip_hash(), direct.tip_hash());
            assert_eq!(path.tip_mtp(), direct.tip_mtp());
            assert_eq!(path.segment_work(), direct.segment_work());
            assert_eq!(path.max_header_time, direct.max_header_time);
            assert!(path.verified_block_hash(height + 1).is_err());
            assert!(path.work_from(height + 1).is_err());
            assert!(path.headers_through(height + 1, 1).is_err());
            if count < headers.len() {
                path.extend(&encode(&headers[count..])).unwrap();
                assert_eq!(
                    path.transition_to(&store).unwrap(),
                    TipTransition::Unchanged
                );
                assert_eq!(store.tip_height(), TIP);
            }
        }
        assert_eq!(
            store.headers_through(FIRST + 2, 12).unwrap(),
            encode(&headers[..3])
        );
        for (start, window) in [
            (FIRST - 1, &headers[..12]),
            (FIRST + 1, &headers[..12]),
            (TIP + 2, &headers[..1]),
            (FIRST, &headers[..0]),
        ] {
            assert!(store.with_headers(start, &encode(window)).is_err());
        }
    }
}

#[test]
fn a_known_mainnet_chain_yields_to_no_less_work_and_keeps_orphaned_windows_readable() {
    for chain in CHAINS {
        let headers = recorded(chain);
        let raw = encode(&headers);
        let now = u64::from(headers.iter().map(|header| header.time).max().unwrap());
        let mut store = SignetHeaderPath::mainnet_checkpoint(chain).unwrap();
        assert_eq!(store.tip_height(), FIRST - 1);
        assert!(store.adopt(FIRST + 1, &raw[80..], now).is_err());
        assert!(store.adopt(FIRST, &raw[..95 * 80], now).unwrap());
        // A service that lags behind repeats known headers.
        assert!(store
            .adopt(FIRST + 80, &raw[80 * 80..90 * 80], now)
            .unwrap());
        assert_eq!(store.tip_height(), FIRST + 94);

        let mut stronger = store.clone();
        synthetic(&mut stronger, 1, 0x1600_ffff);
        let kept = stronger.tip_hash();
        assert!(!stronger.adopt(FIRST + 90, &raw[90 * 80..], now).unwrap());
        assert_eq!(stronger.tip_hash(), kept);
        let orphan = stronger.with_headers(FIRST + 90, &raw[90 * 80..]).unwrap();
        assert_eq!(orphan.tip_hash(), headers[100].block_hash());
        assert_eq!(
            orphan.transition_to(&stronger).unwrap(),
            TipTransition::Reorganized {
                fork_height: FIRST + 94,
                removed: 6,
                added: 1
            }
        );
        assert!(stronger.with_headers(FIRST + 96, &raw[96 * 80..]).is_err());

        let mut rival = store.clone();
        synthetic(&mut rival, 1, headers[95].bits.to_consensus());
        let replaced = rival.tip_hash();
        assert!(rival
            .adopt(FIRST + 90, &raw[90 * 80..96 * 80], now)
            .unwrap());
        assert_ne!(rival.tip_hash(), replaced);
        assert_eq!(rival.tip_hash(), headers[95].block_hash());

        synthetic(&mut store, 3, 0x1d00_ffff);
        assert!(store.adopt(FIRST + 90, &raw[90 * 80..], now).unwrap());
        assert_eq!(store.tip_hash(), headers[100].block_hash());
        assert_eq!(store.tip_height(), TIP);
    }
}

#[test]
fn a_known_mainnet_chain_refuses_headers_from_the_future() {
    for chain in CHAINS {
        let headers = recorded(chain);
        let raw = encode(&headers);
        let newest = u64::from(headers.iter().map(|header| header.time).max().unwrap());
        let mut store = SignetHeaderPath::mainnet_checkpoint(chain).unwrap();
        assert!(store.adopt(FIRST, &raw, newest - 7201).is_err());
        assert_eq!(store.tip_height(), FIRST - 1);
        assert!(store.adopt(FIRST, &raw, newest - 7200).unwrap());
        assert_eq!(store.tip_height(), TIP);
    }
}

#[test]
fn mainnet_headers_reject_linkage_target_work_time_and_size_faults() {
    for chain in CHAINS {
        let headers = recorded(chain);
        assert!(SignetHeaderPath::from_mainnet_headers(chain, &[]).is_err());
        assert!(SignetHeaderPath::from_mainnet_headers(chain, &encode(&headers)[..79]).is_err());
        assert!(SignetHeaderPath::from_mainnet_headers(chain, &encode(&headers[1..])).is_err());
        let faults: [fn(&mut Header); 5] = [
            |h| h.prev_blockhash = BlockHash::all_zeros(),
            |h| h.bits = bitcoin::CompactTarget::from_consensus(h.bits.to_consensus() + 1),
            |h| h.bits = bitcoin::CompactTarget::from_consensus(0x207f_ffff),
            |h| h.nonce ^= 1,
            |h| h.time = 1,
        ];
        for fault in faults {
            let mut changed = headers.clone();
            fault(changed.last_mut().unwrap());
            assert!(SignetHeaderPath::from_mainnet_headers(chain, &encode(&changed)).is_err());
        }
    }
}

#[test]
fn mainnet_header_check_names_the_required_target_and_median_time() {
    // Mined headers cannot be forged, so these rules are checked apart from proof of work.
    for chain in CHAINS {
        let headers = recorded(chain);
        let path = SignetHeaderPath::from_mainnet_headers(chain, &encode(&headers[..100])).unwrap();
        let next = headers[100];
        assert_eq!(path.required_mainnet_bits().unwrap(), next.bits);
        assert!(path.check_mainnet_context(&next).is_ok());
        for changed in [
            Header {
                prev_blockhash: BlockHash::all_zeros(),
                ..next
            },
            Header {
                bits: bitcoin::CompactTarget::from_consensus(next.bits.to_consensus() - 1),
                ..next
            },
            Header {
                bits: bitcoin::CompactTarget::from_consensus(next.bits.to_consensus() + 1),
                ..next
            },
        ] {
            assert!(path.check_mainnet_context(&changed).is_err());
        }
        for time in [path.tip_mtp() as u32, path.tip_mtp() as u32 - 1] {
            assert!(path
                .check_mainnet_context(&Header { time, ..next })
                .is_err());
        }
        assert!(path
            .check_mainnet_context(&Header {
                time: path.tip_mtp() as u32 + 1,
                ..next
            })
            .is_ok());
    }
}

#[test]
fn bitcoin_retarget_uses_the_recorded_period_and_clamps_the_timespan() {
    let value: Value = serde_json::from_str(include_str!(
        "../../../../specs/chain-profiles/bitcoin-mainnet-boundary-headers.json"
    ))
    .unwrap();
    let start = decode_header(value["period_start"]["header_hex"].as_str().unwrap()).unwrap();
    let last = decode_header(value["headers"][10]["header_hex"].as_str().unwrap()).unwrap();
    let next = decode_header(value["headers"][11]["header_hex"].as_str().unwrap()).unwrap();
    assert_ne!(last.bits, next.bits);
    assert_eq!(retarget(last.bits, start.time, last.time), next.bits);
    let quarter = retarget(last.bits, 1_000_000, 1_000_000 + 302_400);
    assert_eq!(retarget(last.bits, 1_000_000, 1_000_000), quarter);
    // A first timestamp later than the last one is a legal negative timespan.
    assert_eq!(retarget(last.bits, 1_000_100, 1_000_000), quarter);
}

#[test]
fn bitcoin_paths_retarget_at_the_next_period_boundary() {
    let headers = recorded(ChainKind::Bitcoin);
    let mut path =
        SignetHeaderPath::from_mainnet_headers(ChainKind::Bitcoin, &encode(&headers)).unwrap();
    let boundary = 961_632 + 2016;
    let template = *headers.last().unwrap();
    while path.tip_height() < boundary - 1 {
        path.append(Header {
            time: path.tip().time + 300,
            ..template
        });
    }
    let checkpoint: Value = serde_json::from_str(include_str!(
        "../../../../specs/chain-profiles/mainnet-header-checkpoint.json"
    ))
    .unwrap();
    let start = checkpoint["recent_header_hex"]["bitcoin"][6]
        .as_str()
        .unwrap();
    let start = decode_header(start).unwrap();
    let first = path.required_mainnet_bits().unwrap();
    assert_ne!(first, template.bits);
    assert_eq!(first, retarget(template.bits, start.time, path.tip().time));
    let opening = Header {
        bits: first,
        time: path.tip().time + 300,
        ..template
    };
    path.append(opening);
    assert_eq!(path.required_mainnet_bits().unwrap(), first);
    while path.tip_height() < boundary + 2015 {
        path.append(Header {
            time: path.tip().time + 300,
            ..opening
        });
    }
    assert_eq!(
        path.required_mainnet_bits().unwrap(),
        retarget(first, opening.time, path.tip().time)
    );
}

#[test]
fn asert_clamps_to_the_limit_and_never_reaches_zero() {
    let anchor = bitcoin::CompactTarget::from_consensus(0x1702_353d);
    assert_eq!(
        asert(anchor, 0, u32::MAX, 0).unwrap().to_consensus(),
        0x1d00_ffff
    );
    assert_eq!(
        asert(anchor, 0, 0, 1_000_000).unwrap().to_consensus(),
        0x0101_0000
    );
    // On schedule the reference target is unchanged.
    assert_eq!(asert(anchor, 0, 600, 0).unwrap(), anchor);
}

#[test]
fn mainnet_inclusion_requires_the_exact_branch_position_and_height() {
    for chain in CHAINS {
        let path =
            SignetHeaderPath::from_mainnet_headers(chain, &encode(&recorded(chain))).unwrap();
        let (coinbase, branch) = coinbase_fixture(chain);
        let proof = InclusionProof {
            position: 0,
            branch,
            coinbase: None,
        };
        path.check_inclusion(FIRST, &coinbase, Some(&proof))
            .unwrap();
        assert!(path.check_inclusion(FIRST, &coinbase, None).is_err());
        assert!(path
            .check_inclusion(FIRST + 1, &coinbase, Some(&proof))
            .is_err());
        assert!(path
            .check_inclusion(FIRST - 1, &coinbase, Some(&proof))
            .is_err());
        assert!(path
            .check_inclusion(TIP + 1, &coinbase, Some(&proof))
            .is_err());
        let mut other = coinbase.clone();
        other.lock_time = bitcoin::absolute::LockTime::from_consensus(1);
        assert!(path.check_inclusion(FIRST, &other, Some(&proof)).is_err());
        for position in [1, 1 << proof.branch.len(), u32::MAX] {
            let moved = InclusionProof {
                position,
                ..proof.clone()
            };
            assert!(path
                .check_inclusion(FIRST, &coinbase, Some(&moved))
                .is_err());
        }
        let mut short = proof.clone();
        short.branch.pop();
        assert!(path
            .check_inclusion(FIRST, &coinbase, Some(&short))
            .is_err());
        let mut long = proof.clone();
        long.branch.resize(33, TxMerkleNode::all_zeros());
        assert!(path.check_inclusion(FIRST, &coinbase, Some(&long)).is_err());
    }
}

#[test]
fn merkle_roots_reject_duplicated_right_nodes_and_node_sized_transactions() {
    let transaction = genesis_block(Network::Bitcoin).txdata.remove(0);
    let node = TxMerkleNode::from_byte_array(transaction.compute_txid().to_byte_array());
    let left = InclusionProof {
        position: 0,
        branch: vec![node],
        coinbase: None,
    };
    assert!(left.root(&transaction).is_ok());
    let duplicate = InclusionProof {
        position: 1,
        branch: vec![node],
        coinbase: None,
    };
    assert!(duplicate.root(&transaction).is_err());
    let mut sized = transaction.clone();
    sized.input[0].script_sig = bitcoin::ScriptBuf::new();
    sized.output[0].script_pubkey = bitcoin::ScriptBuf::from_bytes(vec![0x51; 4]);
    assert_eq!(sized.base_size(), 64);
    assert!(left.root(&sized).is_err());
}

#[test]
fn the_depth_of_the_first_transaction_tells_a_node_from_a_mined_transaction() {
    let first = genesis_block(Network::Bitcoin).txdata.remove(0);
    let mut absent = first.clone();
    absent.input[0].previous_output.vout = 0;
    let mut half = [0; 32];
    while half[4] != 1 {
        absent.lock_time =
            bitcoin::absolute::LockTime::from_consensus(absent.lock_time.to_consensus_u32() + 1);
        half = absent.compute_txid().to_byte_array();
    }
    let node = |bytes: [u8; 32]| TxMerkleNode::from_byte_array(bytes);
    let above = |left: [u8; 32], right: [u8; 32]| {
        TxMerkleNode::hash(&[left, right].concat()).to_byte_array()
    };
    let first_id = first.compute_txid().to_byte_array();
    for script in 0..=4 {
        // This half completes a transaction that can be mined and that names `absent`.
        let mut mined = first.clone();
        mined.input[0].script_sig = bitcoin::ScriptBuf::from_bytes(vec![0x51; script]);
        mined.output[0].script_pubkey = bitcoin::ScriptBuf::from_bytes(vec![0x51; 4 - script]);
        let raw = serialize(&mined);
        assert_eq!(raw.len(), 64);
        let other: [u8; 32] = raw[32..].try_into().unwrap();
        let pair = above(half, other);
        // Four real transactions, of which the third and fourth have such IDs.
        let left = above(first_id, [7; 32]);
        let proof = |coinbase| InclusionProof {
            position: 2,
            branch: vec![node(other), node(left)],
            coinbase,
        };
        let honest = vec![node([7; 32]), node(pair)];
        let root = proof(Some((first.clone(), honest.clone()))).root(&absent);
        assert_eq!(root.unwrap(), node(above(left, pair)));
        assert!(proof(None).root(&absent).is_err());
        assert!(proof(Some((absent.clone(), honest))).root(&absent).is_err());
        let elsewhere = vec![node([7; 32]), node([6; 32])];
        assert!(proof(Some((first.clone(), elsewhere)))
            .root(&absent)
            .is_err());
        // Two real transactions, of which the second is the 64-byte one.
        let forged = InclusionProof {
            position: 2,
            branch: vec![node(other), node(first_id)],
            coinbase: Some((first.clone(), vec![node(pair)])),
        };
        assert!(forged.root(&absent).is_err());
    }
}

#[test]
fn signet_rows_refuse_a_merkle_claim_and_networks_never_mix() {
    let activation: Value = serde_json::from_str(include_str!(
        "../../../../specs/chain-profiles/signet-activation-coinbases.json"
    ))
    .unwrap();
    let header = hex::decode(activation["purity"]["header_hex"].as_str().unwrap()).unwrap();
    let mut signet = SignetHeaderPath::from_electrum_headers(ChainKind::Purity, &header).unwrap();
    assert_eq!(signet.network(), PublicNetwork::Signet);
    let transaction = genesis_block(Network::Signet).txdata.remove(0);
    let proof = InclusionProof {
        position: 0,
        branch: vec![],
        coinbase: None,
    };
    signet.check_inclusion(327_022, &transaction, None).unwrap();
    assert!(signet
        .check_inclusion(327_022, &transaction, Some(&proof))
        .is_err());
    assert!(signet.extend(&header).is_err());
    let mainnet = SignetHeaderPath::from_mainnet_headers(
        ChainKind::Purity,
        &encode(&recorded(ChainKind::Purity)),
    )
    .unwrap();
    assert!(signet.transition_to(&mainnet).is_err());
}

/// Replaces recorded headers with unmined ones that commit to the given transactions.
fn unmined(chain: ChainKind, tip: u64, roots: &[(u64, TxMerkleNode)]) -> SignetHeaderPath {
    let first = recorded(chain)[0];
    let mut path = SignetHeaderPath::from_mainnet_headers(chain, &serialize(&first)).unwrap();
    for height in FIRST + 1..=tip {
        path.append(Header {
            time: 1_792_404_900,
            nonce: height as u32,
            merkle_root: roots
                .iter()
                .find(|root| root.0 == height)
                .map_or(TxMerkleNode::all_zeros(), |root| root.1),
            ..first
        });
    }
    path
}

#[test]
fn mainnet_isolation_requires_an_inclusion_proof_for_every_transaction() {
    let root = FIRST + 1;
    let spend_height = root + 100;
    let coinbase = |marker: i64| {
        let mut transaction = genesis_block(Network::Bitcoin).txdata.remove(0);
        transaction.input[0].script_sig = Builder::new()
            .push_int(root as i64)
            .push_int(marker)
            .into_script();
        transaction
    };
    let (intended, opposite) = (coinbase(1), coinbase(2));
    let mut spend = intended.clone();
    spend.input[0].previous_output = OutPoint::new(intended.compute_txid(), 0);
    let single = InclusionProof {
        position: 0,
        branch: vec![],
        coinbase: None,
    };
    let second = InclusionProof {
        position: 1,
        branch: vec![TxMerkleNode::from_byte_array([7; 32])],
        coinbase: None,
    };
    let a = unmined(
        ChainKind::Purity,
        spend_height + 1,
        &[
            (root, single.root(&intended).unwrap()),
            (spend_height, second.root(&spend).unwrap()),
        ],
    );
    let b = unmined(
        ChainKind::Bitcoin,
        root + 11,
        &[(root, single.root(&opposite).unwrap())],
    );
    let ancestry = [(spend_height, 1, &spend, 0)];
    let ancestry_proofs = [second.clone()];
    let inclusion = IsolationInclusion {
        intended: &single,
        opposite: &single,
        ancestry: &ancestry_proofs,
    };
    let request = SignetIndexedIsolationRequest {
        root_height: root,
        root_vout: 0,
        intended_coinbase: &intended,
        opposite_coinbase: &opposite,
        ancestry: &ancestry,
        outpoint: OutPoint::new(spend.compute_txid(), 0),
        policy: [10, 4, 1_792_405_000, 200, 200],
        inclusion: Some(inclusion),
    };
    assert_eq!(
        a.verify_indexed_input_isolation(&b, request)
            .unwrap()
            .creation_height,
        spend_height
    );
    let wrong_position = [InclusionProof {
        position: 0,
        ..second.clone()
    }];
    for inclusion in [
        None,
        Some(IsolationInclusion {
            ancestry: &[],
            ..inclusion
        }),
        Some(IsolationInclusion {
            ancestry: &wrong_position,
            ..inclusion
        }),
        Some(IsolationInclusion {
            intended: &second,
            ..inclusion
        }),
        Some(IsolationInclusion {
            opposite: &second,
            ..inclusion
        }),
    ] {
        assert!(a
            .verify_indexed_input_isolation(
                &b,
                SignetIndexedIsolationRequest {
                    inclusion,
                    ..request
                }
            )
            .is_err());
    }
    let moved = [(spend_height, 2, &spend, 0)];
    assert!(a
        .verify_indexed_input_isolation(
            &b,
            SignetIndexedIsolationRequest {
                ancestry: &moved,
                ..request
            }
        )
        .is_err());
}
