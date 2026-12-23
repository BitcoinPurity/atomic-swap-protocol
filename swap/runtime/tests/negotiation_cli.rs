use std::process::Command;
#[test]
fn negotiator_requires_explicit_local_config_and_does_not_echo_invalid_input() {
    let binary = env!("CARGO_BIN_EXE_purity_swap_regtest_negotiator");
    let missing = Command::new(binary).output().unwrap();
    assert!(!missing.status.success());
    assert!(missing.stdout.is_empty());
    let root = tempfile::tempdir().unwrap();
    let config = root.path().join("invalid.json");
    std::fs::write(&config, b"{\"private_marker_do_not_echo\":\"sensitive\"}").unwrap();
    let rejected = Command::new(binary)
        .arg("--config")
        .arg(&config)
        .output()
        .unwrap();
    assert!(!rejected.status.success());
    assert!(rejected.stdout.is_empty());
    assert!(!String::from_utf8(rejected.stderr)
        .unwrap()
        .contains("sensitive"));
}
