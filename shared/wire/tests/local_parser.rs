use purity_wire::{parse_local_strict, parse_strict};
#[test]
fn archive_parser_preserves_strictness_without_widening_other_limits() {
    let raw = format!("{{\"padding\":\"{}\"}}", "x".repeat(1_048_576));
    assert!(parse_strict(raw.as_bytes()).is_err());
    assert!(parse_local_strict(raw.as_bytes()).is_err());
    assert!(purity_wire::parse_archive_strict(raw.as_bytes()).is_ok());
    assert!(purity_wire::parse_archive_strict(&vec![b' '; 8_388_609]).is_err());
    let rpc = br#"{"result":{"state":"rejected","code":-26}}"#;
    assert!(parse_strict(rpc).is_err());
    assert!(parse_local_strict(rpc).is_err());
    assert!(purity_wire::parse_archive_strict(rpc).is_ok());
    for raw in [
        r#"{"code":-26.0}"#,
        r#"{"code":0.1}"#,
        r#"{"code":9007199254740992}"#,
        r#"{"code":-9007199254740992}"#,
    ] {
        assert!(purity_wire::parse_archive_strict(raw.as_bytes()).is_err());
    }
    for raw in ["{\"a\":\"x\",\"a\":\"y\"}", "{\"a\":1}", "{\"a\":0.1}"] {
        assert!(purity_wire::parse_archive_strict(raw.as_bytes()).is_err());
    }
    let deep = format!("{}\"x\"{}", "[".repeat(34), "]".repeat(34));
    assert!(purity_wire::parse_archive_strict(deep.as_bytes()).is_err());
}
#[test]
fn local_snapshot_size_does_not_widen_wire_limits() {
    let raw = format!("{{\"source_json\":\"{}\"}}", "x".repeat(40_000));
    assert!(parse_strict(raw.as_bytes()).is_err());
    assert!(parse_local_strict(raw.as_bytes()).is_ok());
    assert!(parse_local_strict(&vec![b' '; 1_048_577]).is_err());
    for raw in ["{\"a\":\"x\",\"a\":\"y\"}", "{\"a\":1}", "{\"a\":0.1}"] {
        assert!(parse_local_strict(raw.as_bytes()).is_err());
    }
    let deep = format!("{}\"x\"{}", "[".repeat(34), "]".repeat(34));
    assert!(parse_local_strict(deep.as_bytes()).is_err());
}
