use purity_chain_backends::MempoolPackageFee;
use serde_json::json;

#[test]
fn replacement_package_sums_actual_base_fees_and_ignores_priority_deltas() {
    let id: bitcoin::Txid = "11".repeat(32).parse().unwrap();
    let parent =
        json!({"descendantcount":2,"fees":{"base":0.00001000,"descendant":99,"modified":88}});
    let descendants = json!({"22".repeat(32):{"fees":{"base":0.00000500,"modified":-10}}});
    let fee = MempoolPackageFee::from_core_with_descendants(id, &parent, &descendants).unwrap();
    assert_eq!(
        (
            fee.base_fee_sat,
            fee.descendant_fee_sat,
            fee.descendant_count
        ),
        (1000, 1500, 2)
    );
    for invalid in [
        json!({"22".repeat(32):{"fees":{"base":0.000005001}}}),
        json!({"22".repeat(32):{"fees":{"base":"0.00000500"}}}),
        json!({"22".repeat(32):{"fees":{"base":-0.00000500}}}),
        json!({"11".repeat(32):{"fees":{"base":0.00000500}}}),
        json!({"INVALID":{"fees":{"base":0.00000500}}}),
        json!({}),
    ] {
        assert!(MempoolPackageFee::from_core_with_descendants(id, &parent, &invalid).is_err());
    }
    for fee in [json!(0), json!(21000000), json!(21000000.00000001)] {
        let mut p = parent.clone();
        p["fees"]["base"] = fee;
        assert!(MempoolPackageFee::from_core_with_descendants(id, &p, &descendants).is_err());
    }
}

#[test]
fn actual_descendant_package_rejects_incomplete_counts_and_caps_256_entries() {
    let id: bitcoin::Txid = "11".repeat(32).parse().unwrap();
    let parent = json!({"descendantcount":1,"fees":{"base":0.00000001}});
    let value = MempoolPackageFee::from_core_with_descendants(id, &parent, &json!({})).unwrap();
    assert_eq!(value.descendant_fee_sat, 1);
    for count in [0, 2, 257] {
        let mut p = parent.clone();
        p["descendantcount"] = json!(count);
        assert!(MempoolPackageFee::from_core_with_descendants(id, &p, &json!({})).is_err());
    }
    let rows: serde_json::Map<String, serde_json::Value> = (0..256)
        .map(|n| (format!("{n:064x}"), json!({"fees":{"base":0}})))
        .collect();
    assert!(MempoolPackageFee::from_core_with_descendants(
        id,
        &json!({"descendantcount":257,"fees":{"base":0.00000001}}),
        &rows.into()
    )
    .is_err());
}

#[test]
fn economic_fee_and_modified_admission_floor_remain_separate_and_bounded() {
    use purity_chain_backends::{MempoolPackageObservation, ObservationSource, TipObservation};
    let id: bitcoin::Txid = "11".repeat(32).parse().unwrap();
    let fee = MempoolPackageFee::from_core_with_descendants(
        id,
        &json!({"descendantcount":2,"fees":{"base":0.000005}}),
        &json!({"22".repeat(32):{"fees":{"base":0.00004}}}),
    )
    .unwrap();
    assert_eq!(fee.descendant_fee_sat, 4500);
    let mut observed = MempoolPackageObservation {
        fee,
        modified_descendant_fee_sat: 4500,
        tip: TipObservation {
            profile: "fixture".into(),
            tip_hash: "aa".repeat(32),
            height: 1,
            mtp: 1700000000,
            block_time: 1700000001,
            chainwork: format!("{:064x}", 2),
            observed_at_utc: 1700000001,
            source: ObservationSource::LocalCoreRpc,
        },
    };
    for (modified, expected) in [(-8500, 4500), (0, 4500), (4500, 4500), (11500, 11500)] {
        observed.modified_descendant_fee_sat = modified;
        assert_eq!(observed.replacement_fee_floor_sat().unwrap(), expected);
        assert_eq!(observed.fee.descendant_fee_sat, 4500);
    }
    for invalid in [i64::MIN, i64::MAX, 2100000000000001, -2100000000000001] {
        observed.modified_descendant_fee_sat = invalid;
        assert!(observed.replacement_fee_floor_sat().is_err());
    }
}

#[test]
fn ancestor_fee_and_virtual_size_are_exact_and_include_parent() {
    use purity_chain_backends::MempoolAncestorPackageFee;
    let entry = json!({"vsize":200,"ancestorcount":2,"ancestorsize":400,
        "fees":{"base":0.000005,"ancestor":0.5,"modified":0.2}});
    let ancestors = json!({"11".repeat(32):{"vsize":200,"fees":{"base":0.000005,"modified":0.4}}});
    let fee = MempoolAncestorPackageFee::from_core(&entry, &ancestors).unwrap();
    assert_eq!(
        (
            fee.base_fee_sat,
            fee.base_vsize,
            fee.ancestor_fee_sat,
            fee.ancestor_vsize,
            fee.ancestor_count
        ),
        (500, 200, 1000, 400, 2)
    );
    for (field, value) in [
        ("vsize", json!(0)),
        ("ancestorcount", json!(0)),
        ("ancestorsize", json!(199)),
    ] {
        let mut invalid = entry.clone();
        invalid[field] = value;
        assert!(MempoolAncestorPackageFee::from_core(&invalid, &ancestors).is_err());
    }
    for amount in [json!(0.000010001), json!("0.00001"), json!(-0.00001)] {
        let mut invalid = ancestors.clone();
        invalid["11".repeat(32)]["fees"]["base"] = amount;
        assert!(MempoolAncestorPackageFee::from_core(&entry, &invalid).is_err());
    }
    let mut inconsistent = entry.clone();
    inconsistent["ancestorcount"] = json!(1);
    assert!(MempoolAncestorPackageFee::from_core(&inconsistent, &ancestors).is_err());
}
