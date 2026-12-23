use purity_swap_runtime::{Journal, SqliteCheckpointStore};
use serde_json::{json, Value};
use std::{
    fs,
    os::unix::{
        fs::{symlink, PermissionsExt},
        process::ExitStatusExt,
    },
    path::{Path, PathBuf},
    process::{Command, Output},
};

fn fixture(root: &Path) -> (Value, Journal) {
    fs::set_permissions(root, fs::Permissions::from_mode(0o700)).unwrap();
    let journal_path = root.join("source.sqlite");
    let checkpoint_path = root.join("source-checkpoint.sqlite");
    let journal_key_path = root.join("journal.key");
    let backup_key_path = root.join("backup.key");
    for (path, bytes) in [(&journal_key_path, [42; 32]), (&backup_key_path, [57; 32])] {
        fs::write(path, bytes).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
    }
    let mut journal = Journal::create_guarded(
        &journal_path,
        &[42; 32],
        SqliteCheckpointStore::open(&checkpoint_path).unwrap(),
    )
    .unwrap();
    journal
        .commit(
            "trade",
            0,
            &json!({"local_note":"private_marker_do_not_echo"}),
            &[],
        )
        .unwrap();
    (
        json!({"config_version":"1","journal_path":journal_path,
            "checkpoint_path":checkpoint_path,"journal_key_path":journal_key_path,
            "command":{"operation":"export","trade_id":"trade",
                "backup_key_path":backup_key_path,"package_path":root.join("package.json")}}),
        journal,
    )
}

fn run(root: &Path, config: &Value) -> Output {
    let path = root.join("config.json");
    fs::write(&path, serde_json::to_vec(config).unwrap()).unwrap();
    Command::new(env!("CARGO_BIN_EXE_purity_swap_regtest_recovery"))
        .arg("--config")
        .arg(path)
        .output()
        .unwrap()
}

fn target(root: &Path, config: &Value) -> Value {
    let mut config = config.clone();
    config["journal_path"] = json!(root.join("restored.sqlite"));
    config["checkpoint_path"] = json!(root.join("restored-checkpoint.sqlite"));
    config["command"]
        .as_object_mut()
        .unwrap()
        .remove("trade_id");
    config["command"]["operation"] = json!("import");
    config
}

#[test]
fn encrypted_export_import_and_inspect_do_not_expose_plaintext_or_activate_outbox() {
    let root = tempfile::tempdir().unwrap();
    let (config, source) = fixture(root.path());
    drop(source);
    let exported = run(root.path(), &config);
    assert!(
        exported.status.success(),
        "{}",
        String::from_utf8_lossy(&exported.stderr)
    );
    assert!(!String::from_utf8_lossy(&exported.stdout).contains("private_marker"));
    let package = root.path().join("package.json");
    assert!(!fs::read_to_string(&package)
        .unwrap()
        .contains("private_marker"));
    assert_eq!(
        fs::metadata(&package).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let mut imported_config = target(root.path(), &config);
    let imported = run(root.path(), &imported_config);
    assert!(
        imported.status.success(),
        "{}",
        String::from_utf8_lossy(&imported.stderr)
    );
    let summary: Value = serde_json::from_slice(&imported.stdout).unwrap();
    assert_eq!(summary["recovery_only"], true);
    assert_eq!(summary["pending_count"], 0);
    for name in ["restored.sqlite", "restored-checkpoint.sqlite"] {
        assert_eq!(
            fs::metadata(root.path().join(name))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
    imported_config["command"] = json!({"operation":"inspect","trade_id":"trade"});
    let inspected = run(root.path(), &imported_config);
    assert!(inspected.status.success());
    assert!(!String::from_utf8_lossy(&inspected.stdout).contains("private_marker"));
    let mut restored = Journal::open_guarded(
        &root.path().join("restored.sqlite"),
        &[42; 32],
        SqliteCheckpointStore::open(&root.path().join("restored-checkpoint.sqlite")).unwrap(),
    )
    .unwrap();
    let (revision, state) = restored.load("trade").unwrap().unwrap();
    assert_eq!(state["local_note"], "private_marker_do_not_echo");
    assert_eq!(state["restored_revision"], 1);
    assert!(restored.pending("trade").unwrap().is_empty());
    let mut changed = state;
    changed["recovery_only"] = false.into();
    assert!(restored.commit("trade", revision, &changed, &[]).is_err());
}

#[test]
fn interrupted_export_does_not_publish_a_partial_recovery_package() {
    let root = tempfile::tempdir().unwrap();
    let (config, mut source) = fixture(root.path());
    source
        .commit(
            "trade",
            1,
            &json!({"local_note":"private_marker_do_not_echo","padding":"x".repeat(256 * 1024)}),
            &[],
        )
        .unwrap();
    drop(source);
    let path = root.path().join("limited-config.json");
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let result = Command::new("sh")
        .args([
            "-c",
            r#"ulimit -c 0; ulimit -f 128; exec "$1" --config "$2""#,
            "recovery-export-limit",
        ])
        .arg(env!("CARGO_BIN_EXE_purity_swap_regtest_recovery"))
        .arg(&path)
        .output()
        .unwrap();
    assert!(
        result.status.signal().is_some(),
        "export did not reach the file-size signal"
    );
    assert!(
        !root.path().join("package.json").exists(),
        "partial package was published at the final path"
    );
    assert!(!String::from_utf8_lossy(&result.stdout).contains("private_marker"));
    assert!(!String::from_utf8_lossy(&result.stderr).contains("private_marker"));
    let source = Journal::open_guarded(
        &root.path().join("source.sqlite"),
        &[42; 32],
        SqliteCheckpointStore::open(&root.path().join("source-checkpoint.sqlite")).unwrap(),
    )
    .unwrap();
    assert_eq!(source.load("trade").unwrap().unwrap().0, 2);
    assert!(source.pending("trade").unwrap().is_empty());
    drop(source);
    let partial = fs::read_dir(root.path())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(".purity-recovery-")
        })
        .collect::<Vec<_>>();
    assert_eq!(
        partial.len(),
        1,
        "signal must interrupt the temporary package write"
    );
    let metadata = fs::metadata(&partial[0]).unwrap();
    assert_eq!(metadata.permissions().mode() & 0o777, 0o600);
    assert!(metadata.len() > 0 && metadata.len() < 256 * 1024);
    assert!(!fs::read_to_string(&partial[0])
        .unwrap()
        .contains("private_marker"));
    let retry = run(root.path(), &config);
    assert!(retry.status.success(), "unlimited retry failed");
    let package: Value =
        serde_json::from_slice(&fs::read(root.path().join("package.json")).unwrap()).unwrap();
    assert_eq!(package["version"], "1");
    let imported = run(root.path(), &target(root.path(), &config));
    assert!(
        imported.status.success(),
        "complete retry package cannot be imported"
    );
    let restored: Value = serde_json::from_slice(&imported.stdout).unwrap();
    assert_eq!(restored["recovery_only"], true);
    assert_eq!(restored["pending_count"], 0);
    let journal = Journal::open_guarded(
        &root.path().join("restored.sqlite"),
        &[42; 32],
        SqliteCheckpointStore::open(&root.path().join("restored-checkpoint.sqlite")).unwrap(),
    )
    .unwrap();
    let (_, state) = journal.load("trade").unwrap().unwrap();
    assert_eq!(state["restored_revision"], 2);
    assert!(
        state["local_note"] == "private_marker_do_not_echo",
        "restored note differs"
    );
    assert!(
        state["padding"] == "x".repeat(256 * 1024),
        "restored payload differs"
    );
    assert!(journal.pending("trade").unwrap().is_empty());
}

#[test]
fn existing_export_or_import_targets_are_rejected_before_writer_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (config, source) = fixture(root.path());
    fs::write(root.path().join("package.json"), b"existing").unwrap();
    assert!(!run(root.path(), &config).status.success());
    assert_eq!(
        fs::read(root.path().join("package.json")).unwrap(),
        b"existing"
    );
    assert!(source.load("trade").is_ok());
    let mut imported = config.clone();
    imported["command"] = json!({"operation":"import","backup_key_path":root.path().join("backup.key"),"package_path":root.path().join("package.json")});
    assert!(!run(root.path(), &imported).status.success());
    assert!(source.load("trade").is_ok());
}

#[test]
fn wrong_backup_key_or_malformed_package_does_not_create_target_files() {
    let root = tempfile::tempdir().unwrap();
    let (config, source) = fixture(root.path());
    drop(source);
    assert!(run(root.path(), &config).status.success());
    fs::write(root.path().join("backup.key"), [58; 32]).unwrap();
    assert!(!run(root.path(), &target(root.path(), &config))
        .status
        .success());
    assert!(!root.path().join("restored.sqlite").exists());
    assert!(!root.path().join("restored-checkpoint.sqlite").exists());
    fs::write(
        root.path().join("package.json"),
        b"{\"ciphertext\":\"private_marker\"}",
    )
    .unwrap();
    let rejected = run(root.path(), &target(root.path(), &config));
    assert!(!rejected.status.success());
    assert!(!String::from_utf8_lossy(&rejected.stderr).contains("private_marker"));
    assert!(!root.path().join("restored.sqlite").exists());
}

#[test]
fn key_aliases_symlinks_and_public_permissions_are_rejected_before_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (config, source) = fixture(root.path());
    for mode in ["alias", "same_key", "symlink", "permissions"] {
        let mut bad = config.clone();
        match mode {
            "alias" => bad["command"]["backup_key_path"] = config["journal_key_path"].clone(),
            "same_key" => fs::write(root.path().join("backup.key"), [42; 32]).unwrap(),
            "symlink" => {
                let link = root.path().join("linked.key");
                symlink(root.path().join("journal.key"), &link).unwrap();
                bad["journal_key_path"] = json!(link);
            }
            "permissions" => fs::set_permissions(
                root.path().join("journal.key"),
                fs::Permissions::from_mode(0o644),
            )
            .unwrap(),
            _ => unreachable!(),
        }
        assert!(!run(root.path(), &bad).status.success());
        assert!(source.load("trade").is_ok());
        fs::write(root.path().join("backup.key"), [57; 32]).unwrap();
    }
}

#[test]
fn invalid_or_duplicate_config_fields_do_not_echo_input_or_create_storage() {
    let root = tempfile::tempdir().unwrap();
    let binary = env!("CARGO_BIN_EXE_purity_swap_regtest_recovery");
    assert!(!Command::new(binary).output().unwrap().status.success());
    let path: PathBuf = root.path().join("invalid.json");
    fs::write(
        &path,
        br#"{"config_version":"1","config_version":"2","private_marker_do_not_echo":"sensitive"}"#,
    )
    .unwrap();
    let rejected = Command::new(binary)
        .arg("--config")
        .arg(path)
        .output()
        .unwrap();
    assert!(!rejected.status.success());
    assert!(rejected.stdout.is_empty());
    assert!(String::from_utf8_lossy(&rejected.stderr).contains("stage=configuration"));
    assert!(!String::from_utf8_lossy(&rejected.stderr).contains("sensitive"));
}

#[test]
fn recovery_fault_field_is_disabled_by_default_and_cannot_target_other_operations() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, source) = fixture(root.path());
    config["public_regtest_recovery_fault"] = json!({
        "phase":"before_prepare","trade_id":"11".repeat(32),"fault_id":"22".repeat(32),
        "marker_path":root.path().join("fault.json"),"continue_path":root.path().join("continue.json")
    });
    let rejected = run(root.path(), &config);
    assert!(!rejected.status.success());
    assert!(rejected.stdout.is_empty());
    let stage = if cfg!(feature = "regtest-fault-injection") {
        "stage=files_and_keys"
    } else {
        "stage=configuration"
    };
    assert!(String::from_utf8_lossy(&rejected.stderr).contains(stage));
    assert!(source.load("trade").is_ok());
    assert!(source.recovery_trade_ids().is_ok());
    for path in ["package.json", "fault.json", "continue.json"] {
        assert!(!root.path().join(path).exists());
    }
}

#[test]
fn import_fault_field_is_disabled_by_default_and_cannot_target_existing_operations() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    config["public_regtest_import_fault"] = json!({"phase":"before_prepare",
        "trade_id":"11".repeat(32),"package_sha256":"22".repeat(32)});
    let rejected = run(root.path(), &config);
    assert_eq!(rejected.status.code(), Some(1));
    assert!(rejected.stdout.is_empty());
    let stage = if cfg!(feature = "regtest-fault-injection") {
        "stage=files_and_keys"
    } else {
        "stage=configuration"
    };
    assert!(String::from_utf8_lossy(&rejected.stderr).contains(stage));
    let (revision, state) = source.load("trade").unwrap().unwrap();
    source.commit("trade", revision, &state, &[]).unwrap();
    assert!(!root.path().join("package.json").exists());
}

#[cfg(feature = "regtest-fault-injection")]
fn import_disk(config: &Value) -> Value {
    let read = |field: &str| {
        rusqlite::Connection::open_with_flags(
            Path::new(config[field].as_str().unwrap()),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap()
    };
    let journal = read("journal_path");
    let epoch: i64 = journal
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |r| {
            r.get(0)
        })
        .unwrap();
    // Rows carry their real identifiers, as the checkpoint digest does. Some
    // cases point the configuration at another key, so use the fixture's.
    let key = [42u8; 32];
    let open = |aad: Value, sealed: String| -> Value {
        use chacha20poly1305::{
            aead::{Aead, KeyInit, Payload},
            XChaCha20Poly1305, XNonce,
        };
        let sealed = hex::decode(sealed).unwrap();
        let clear = XChaCha20Poly1305::new_from_slice(&key)
            .unwrap()
            .decrypt(
                XNonce::from_slice(&sealed[..24]),
                Payload {
                    msg: &sealed[24..],
                    aad: aad.to_string().as_bytes(),
                },
            )
            .unwrap();
        serde_json::from_slice(&clear).unwrap()
    };
    let mut trades = journal
        .prepare("SELECT id,revision,state,name FROM trades")
        .unwrap()
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .unwrap()
        .map(|row| {
            let (id, revision, state, name) = row.unwrap();
            json!([open(json!(["trade-name", id]), name), revision, state])
        })
        .collect::<Vec<_>>();
    trades.sort_by_key(|row| row[0].as_str().unwrap().to_owned());
    let mut actions = journal
        .prepare("SELECT trade,id,payload,sent,name FROM outbox")
        .unwrap()
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
            ))
        })
        .unwrap()
        .map(|row| {
            let (trade, id, payload, sent, name) = row.unwrap();
            let real = open(json!(["action-name", trade, id]), name);
            json!([real[0], real[1], payload, sent])
        })
        .collect::<Vec<_>>();
    actions.sort_by_key(|row| {
        (
            row[0].as_str().unwrap().to_owned(),
            row[1].as_str().unwrap().to_owned(),
        )
    });
    let checkpoint = read("checkpoint_path");
    let current: Vec<u8> = checkpoint
        .query_row("SELECT digest FROM checkpoint WHERE id=1", [], |r| r.get(0))
        .unwrap();
    let pending = checkpoint
        .prepare("SELECT previous,next FROM takeover_pending WHERE id=1")
        .unwrap()
        .query_map([], |r| {
            Ok(json!([r.get::<_, Vec<u8>>(0)?, r.get::<_, Vec<u8>>(1)?]))
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    json!({"epoch":epoch,"trades":trades,"outbox":actions,"current":current,"pending":pending})
}

#[cfg(feature = "regtest-fault-injection")]
fn initial_disk(config: &Value) -> Value {
    use rusqlite::OptionalExtension;
    let mut result = json!({});
    for field in ["journal_path", "checkpoint_path"] {
        let path = Path::new(config[field].as_str().unwrap());
        if !path.exists() {
            result[field] = Value::Null;
            continue;
        }
        let metadata = fs::metadata(path).unwrap();
        let mode = metadata.permissions().mode() & 0o777;
        if metadata.len() == 0 {
            result[field] = json!({"kind":"empty_file","mode":mode});
            continue;
        }
        let db =
            rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .unwrap();
        result[field] = if field == "checkpoint_path" {
            let current: Option<Vec<u8>> = db
                .query_row("SELECT digest FROM checkpoint WHERE id=1", [], |r| r.get(0))
                .optional()
                .unwrap();
            let pending: Option<(Vec<u8>, Vec<u8>)> = db
                .query_row(
                    "SELECT previous,next FROM takeover_pending WHERE id=1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .unwrap();
            json!({"kind":"checkpoint","mode":mode,"current":current,"pending":pending})
        } else {
            let epoch: i64 = db
                .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |r| {
                    r.get(0)
                })
                .unwrap();
            let guard: String = db
                .query_row("SELECT mode FROM journal_guard WHERE id=1", [], |r| {
                    r.get(0)
                })
                .unwrap();
            let trades: i64 = db
                .query_row("SELECT count(*) FROM trades", [], |r| r.get(0))
                .unwrap();
            let outbox: i64 = db
                .query_row("SELECT count(*) FROM outbox", [], |r| r.get(0))
                .unwrap();
            json!({"kind":"journal","mode":mode,"epoch":epoch,"guard":guard,"trades":trades,"outbox":outbox})
        };
    }
    result
}

#[test]
fn initialization_fault_is_disabled_by_default_and_cannot_target_export() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    config["public_regtest_initialization_fault"] = json!({"phase":"before_checkpoint_open",
        "trade_id":"11".repeat(32),"package_sha256":"22".repeat(32)});
    let output = run(root.path(), &config);
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    let stage = if cfg!(feature = "regtest-fault-injection") {
        "stage=files_and_keys"
    } else {
        "stage=configuration"
    };
    assert!(String::from_utf8_lossy(&output.stderr).contains(stage));
    let (revision, state) = source.load("trade").unwrap().unwrap();
    source.commit("trade", revision, &state, &[]).unwrap();
    assert!(!root.path().join("package.json").exists());
}

#[test]
fn writer_fault_is_disabled_by_default_and_cannot_target_export() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    config["public_regtest_writer_fault"] = json!({"phase":"before_prepare",
        "trade_id":"11".repeat(32),"checkpoint_digest":"22".repeat(32)});
    let output = run(root.path(), &config);
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    let stage = if cfg!(feature = "regtest-fault-injection") {
        "stage=files_and_keys"
    } else {
        "stage=configuration"
    };
    assert!(String::from_utf8_lossy(&output.stderr).contains(stage));
    let (revision, state) = source.load("trade").unwrap().unwrap();
    source.commit("trade", revision, &state, &[]).unwrap();
    assert!(!root.path().join("package.json").exists());
}

#[test]
fn writer_probe_is_disabled_by_default_and_cannot_target_export() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    config["public_regtest_writer_probe"] = json!({"trade_id":"11".repeat(32),"checkpoint_digest":"22".repeat(32),"pending_checkpoint":null});
    let output = run(root.path(), &config);
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    let stage = if cfg!(feature = "regtest-fault-injection") {
        "stage=files_and_keys"
    } else {
        "stage=configuration"
    };
    assert!(String::from_utf8_lossy(&output.stderr).contains(stage));
    let (rev, state) = source.load("trade").unwrap().unwrap();
    source.commit("trade", rev, &state, &[]).unwrap();
    assert!(!root.path().join("package.json").exists());
}

#[cfg(feature = "regtest-fault-injection")]
struct WriterChild {
    child: std::process::Child,
    lines: std::sync::mpsc::Receiver<Value>,
    reader: Option<std::thread::JoinHandle<()>>,
}
#[cfg(feature = "regtest-fault-injection")]
impl WriterChild {
    fn start(root: &Path, name: &str, config: &Value) -> Self {
        use std::io::BufRead;
        let path = root.join(format!("{name}.json"));
        fs::write(&path, serde_json::to_vec(config).unwrap()).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        let mut child = Command::new(env!("CARGO_BIN_EXE_purity_swap_regtest_recovery"))
            .arg("--config")
            .arg(path)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, lines) = std::sync::mpsc::channel();
        let reader = std::thread::spawn(move || {
            for line in std::io::BufReader::new(stdout).lines() {
                let value = serde_json::from_str(&line.unwrap()).unwrap();
                if tx.send(value).is_err() {
                    break;
                }
            }
        });
        Self {
            child,
            lines,
            reader: Some(reader),
        }
    }
    fn next(&self) -> Value {
        self.lines
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("actual writer CLI marker missing")
    }
    fn finish(&mut self) -> (i32, Vec<Value>, String) {
        use std::io::Read;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        let code = loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                break status.code().unwrap();
            }
            assert!(
                std::time::Instant::now() < deadline,
                "writer child completion timeout"
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        };
        self.reader.take().unwrap().join().unwrap();
        let lines = self.lines.try_iter().collect();
        let mut stderr = String::new();
        self.child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut stderr)
            .unwrap();
        (code, lines, stderr)
    }
}
#[cfg(feature = "regtest-fault-injection")]
impl Drop for WriterChild {
    fn drop(&mut self) {
        if self.child.try_wait().ok().flatten().is_none() {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn concurrent_writer_cli_waits_at_pending_boundaries_and_can_pass_a_finished_writer() {
    for (phase, code) in [
        ("before_prepare", 81),
        ("after_prepare", 83),
        ("after_state_commit", 82),
        ("after_finish", 84),
    ] {
        let root = tempfile::tempdir().unwrap();
        let (mut config, mut old) = fixture(root.path());
        let trade = "11".repeat(32);
        old.commit(
            &trade,
            0,
            &json!({"local_note":"private_marker"}),
            &[purity_swap_runtime::Action {
                id: "notice".into(),
                payload: json!({"type":"NOTICE"}),
            }],
        )
        .unwrap();
        config["command"] = json!({"operation":"inspect","trade_id":trade});
        let before = import_disk(&config);
        let hex = |v: &Value| {
            hex::encode(
                v.as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_u64().unwrap() as u8)
                    .collect::<Vec<_>>(),
            )
        };
        let marker = root.path().join("pause.json");
        let continuation = root.path().join("continue.json");
        let packet = json!({"operation":"writer_takeover","phase":phase,"trade_id":trade,"checkpoint_digest":hex(&before["current"]),"fault_id":"22".repeat(32)});
        let mut first_config = config.clone();
        first_config["public_regtest_writer_fault"] = json!({"phase":phase,"trade_id":trade,"checkpoint_digest":hex(&before["current"]),
            "pause":{"fault_id":"22".repeat(32),"marker_path":marker,"continue_path":continuation}});
        let mut first = WriterChild::start(root.path(), "first", &first_config);
        assert_eq!(first.next(), json!({"fixture_writer_pause":packet}));
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&marker).unwrap()).unwrap(),
            packet
        );
        let paused = import_disk(&config);
        let mut observer_config = config.clone();
        observer_config["public_regtest_writer_probe"] = json!({"trade_id":trade,"checkpoint_digest":hex(&paused["current"]),
            "pending_checkpoint":paused["pending"].as_array().unwrap().first().map(|v|json!([hex(&v[0]),hex(&v[1])]))});
        let mut second = WriterChild::start(root.path(), "second", &observer_config);
        let expected = observer_config["public_regtest_writer_probe"].clone();
        assert_eq!(second.next(), json!({"fixture_writer_open_ready":expected}));
        let early = if phase == "after_finish" {
            Some(second.next())
        } else {
            assert_eq!(
                second
                    .lines
                    .recv_timeout(std::time::Duration::from_millis(150)),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout)
            );
            assert!(second.child.try_wait().unwrap().is_none());
            assert_eq!(import_disk(&config), paused);
            None
        };
        use std::io::Write;
        let mut control = tempfile::NamedTempFile::new_in(root.path()).unwrap();
        control
            .write_all(&serde_json::to_vec(&packet).unwrap())
            .unwrap();
        control.as_file().sync_all().unwrap();
        control.persist_noclobber(&continuation).unwrap();
        let (first_code, first_lines, first_error) = first.finish();
        assert_eq!(first_code, code, "{phase}: {first_error}");
        assert!(first_error.is_empty());
        assert_eq!(
            first_lines,
            vec![json!({"fixture_checkpoint_exit":{"phase":phase,"ordinal":1}})]
        );
        let (second_code, mut second_lines, second_error) = second.finish();
        assert_eq!(second_code, 0);
        assert!(second_error.is_empty());
        if let Some(value) = early {
            second_lines.insert(0, value);
        }
        assert_eq!(second_lines.len(), 1);
        assert_eq!(second_lines[0]["pending_count"], 1);
        let after = import_disk(&config);
        let committed = matches!(phase, "after_state_commit" | "after_finish");
        assert_eq!(
            after["epoch"].as_u64().unwrap(),
            before["epoch"].as_u64().unwrap() + 1 + u64::from(committed)
        );
        assert_eq!(after["pending"], json!([]));
        assert_eq!(after["trades"], before["trades"]);
        assert_eq!(after["outbox"], before["outbox"]);
        assert!(run(root.path(), &config).status.success());
        let (rev, state) = old.load(&trade).unwrap().unwrap();
        assert!(old.commit(&trade, rev, &state, &[]).is_err());
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn writer_pause_and_probe_reject_unbound_controls_without_taking_over() {
    for mode in [
        "fault_id",
        "same",
        "journal",
        "checkpoint",
        "key",
        "config",
        "hardlink",
        "symlink",
        "marker_exists",
        "continue_exists",
        "relative",
        "outside",
        "public_dir",
        "pause_extra",
        "probe_digest",
        "probe_pending",
        "probe_pair",
        "probe_equal",
        "probe_upper",
        "probe_trade",
        "probe_command",
        "probe_extra",
        "both",
    ] {
        let root = tempfile::tempdir().unwrap();
        let (mut config, mut source) = fixture(root.path());
        let trade = "ab".repeat(32);
        source
            .commit(&trade, 0, &json!({"local_note":"private_marker"}), &[])
            .unwrap();
        config["command"] = json!({"operation":"inspect","trade_id":trade});
        let before = import_disk(&config);
        let digest = hex::encode(
            before["current"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u8)
                .collect::<Vec<_>>(),
        );
        let probe = json!({"trade_id":trade,"checkpoint_digest":digest,"pending_checkpoint":null});
        config["public_regtest_writer_fault"] = json!({"phase":"before_prepare","trade_id":trade,"checkpoint_digest":digest,
            "pause":{"fault_id":"22".repeat(32),"marker_path":root.path().join("pause.json"),"continue_path":root.path().join("continue.json")}});
        if mode.starts_with("probe_") {
            config
                .as_object_mut()
                .unwrap()
                .remove("public_regtest_writer_fault");
            config["public_regtest_writer_probe"] = probe.clone();
        }
        match mode {
            "fault_id" => {
                config["public_regtest_writer_fault"]["pause"]["fault_id"] = json!("AB".repeat(32))
            }
            "same" => {
                config["public_regtest_writer_fault"]["pause"]["continue_path"] =
                    config["public_regtest_writer_fault"]["pause"]["marker_path"].clone()
            }
            "journal" | "checkpoint" | "key" => {
                let field = match mode {
                    "journal" => "journal_path",
                    "checkpoint" => "checkpoint_path",
                    _ => "journal_key_path",
                };
                config["public_regtest_writer_fault"]["pause"]["marker_path"] =
                    config[field].clone();
            }
            "config" => {
                config["public_regtest_writer_fault"]["pause"]["marker_path"] =
                    json!(root.path().join("config.json"))
            }
            "hardlink" => fs::hard_link(
                root.path().join("journal.key"),
                root.path().join("pause.json"),
            )
            .unwrap(),
            "symlink" => symlink(
                root.path().join("journal.key"),
                root.path().join("pause.json"),
            )
            .unwrap(),
            "marker_exists" | "continue_exists" => {
                let path = root.path().join(if mode == "marker_exists" {
                    "pause.json"
                } else {
                    "continue.json"
                });
                fs::write(&path, b"{}").unwrap();
                fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
            }
            "relative" => {
                config["public_regtest_writer_fault"]["pause"]["marker_path"] = json!("pause.json")
            }
            "outside" => {
                config["public_regtest_writer_fault"]["pause"]["marker_path"] =
                    json!(root.path().join("outside/pause.json"))
            }
            "public_dir" => {
                fs::set_permissions(root.path(), fs::Permissions::from_mode(0o755)).unwrap()
            }
            "pause_extra" => {
                config["public_regtest_writer_fault"]["pause"]["approve"] = json!(true)
            }
            "probe_digest" => {
                config["public_regtest_writer_probe"]["checkpoint_digest"] = json!("00".repeat(32))
            }
            "probe_pending" => {
                config["public_regtest_writer_probe"]["pending_checkpoint"] =
                    json!([digest, "cc".repeat(32)])
            }
            "probe_pair" => {
                config["public_regtest_writer_probe"]["pending_checkpoint"] =
                    json!(["dd".repeat(32), "cc".repeat(32)])
            }
            "probe_equal" => {
                config["public_regtest_writer_probe"]["pending_checkpoint"] =
                    json!([digest, digest])
            }
            "probe_upper" => {
                config["public_regtest_writer_probe"]["pending_checkpoint"] =
                    json!([digest, "CC".repeat(32)])
            }
            "probe_trade" => {
                config["public_regtest_writer_probe"]["trade_id"] = json!("cc".repeat(32));
                config["command"]["trade_id"] = json!("cc".repeat(32));
            }
            "probe_command" => config["command"]["trade_id"] = json!("cc".repeat(32)),
            "probe_extra" => config["public_regtest_writer_probe"]["approve"] = json!(true),
            "both" => config["public_regtest_writer_probe"] = probe,
            _ => unreachable!(),
        }
        let output = run(root.path(), &config);
        assert_eq!(output.status.code(), Some(1), "{mode}");
        assert!(output.stdout.is_empty(), "{mode}");
        assert_eq!(import_disk(&config), before, "{mode}");
        let (revision, state) = source.load(&trade).unwrap().unwrap();
        source.commit(&trade, revision, &state, &[]).unwrap();
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn invalid_writer_continuation_refuses_without_checkpoint_exit_or_trade_mutation() {
    for phase in [
        "before_prepare",
        "after_prepare",
        "after_state_commit",
        "after_finish",
    ] {
        for mode in ["wrong_packet", "nonprivate", "malformed"] {
            let root = tempfile::tempdir().unwrap();
            let (mut config, mut source) = fixture(root.path());
            let trade = "11".repeat(32);
            source
                .commit(&trade, 0, &json!({"local_note":"private_marker"}), &[])
                .unwrap();
            config["command"] = json!({"operation":"inspect","trade_id":trade});
            let before = import_disk(&config);
            let digest = hex::encode(
                before["current"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_u64().unwrap() as u8)
                    .collect::<Vec<_>>(),
            );
            let continuation = root.path().join("continue.json");
            config["public_regtest_writer_fault"] = json!({"phase":phase,"trade_id":trade,"checkpoint_digest":digest,
                "pause":{"fault_id":"22".repeat(32),"marker_path":root.path().join("pause.json"),"continue_path":continuation}});
            let mut child = WriterChild::start(root.path(), "paused", &config);
            let ready = child.next();
            let paused = import_disk(&config);
            let mut packet = ready["fixture_writer_pause"].clone();
            if mode == "wrong_packet" {
                packet["fault_id"] = json!("33".repeat(32));
            }
            let tmp = root.path().join("private-continue.tmp");
            fs::write(
                &tmp,
                if mode == "malformed" {
                    b"{".to_vec()
                } else {
                    serde_json::to_vec(&packet).unwrap()
                },
            )
            .unwrap();
            fs::set_permissions(
                &tmp,
                fs::Permissions::from_mode(if mode == "nonprivate" { 0o644 } else { 0o600 }),
            )
            .unwrap();
            fs::rename(tmp, continuation).unwrap();
            let (code, lines, error) = child.finish();
            assert_eq!(code, 1, "{phase}/{mode}");
            assert!(lines.is_empty());
            assert!(error.contains("stage=guarded_writer"));
            let after = import_disk(&config);
            assert_eq!(after["trades"], before["trades"]);
            assert_eq!(after["outbox"], before["outbox"]);
            assert_eq!(after["pending"], paused["pending"]);
            assert_eq!(after["current"], paused["current"]);
            let committed = matches!(phase, "after_state_commit" | "after_finish");
            assert_eq!(
                after["epoch"].as_u64().unwrap(),
                before["epoch"].as_u64().unwrap() + u64::from(committed)
            );
        }
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn writer_takeover_exits_recover_exact_epochs_without_changing_trade_or_outbox() {
    use bitcoin::hashes::{sha256, Hash};
    for (phase, code) in [
        ("before_prepare", 81),
        ("after_prepare", 83),
        ("after_state_commit", 82),
        ("after_finish", 84),
    ] {
        let root = tempfile::tempdir().unwrap();
        let (mut config, mut source) = fixture(root.path());
        let trade = "11".repeat(32);
        source
            .commit(
                &trade,
                0,
                &json!({"local_note":"private_marker_do_not_echo"}),
                &[purity_swap_runtime::Action {
                    id: "notice".into(),
                    payload: json!({"type":"NOTICE"}),
                }],
            )
            .unwrap();
        config["command"] = json!({"operation":"inspect","trade_id":trade});
        let before = import_disk(&config);
        let bytes = serde_json::to_vec(&json!([
            before["epoch"],
            before["trades"],
            before["outbox"]
        ]))
        .unwrap();
        let digest = sha256::Hash::hash(&bytes);
        assert_eq!(json!(digest.to_byte_array().to_vec()), before["current"]);
        config["public_regtest_writer_fault"] = json!({"phase":phase,"trade_id":trade,
            "checkpoint_digest":digest.to_string()});
        let output = run(root.path(), &config);
        assert_eq!(
            output.status.code(),
            Some(code),
            "{phase}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.stderr.is_empty());
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stdout).unwrap(),
            json!({"fixture_checkpoint_exit":{"phase":phase,"ordinal":1}})
        );
        let crashed = import_disk(&config);
        let committed = matches!(phase, "after_state_commit" | "after_finish");
        assert_eq!(
            crashed["epoch"].as_u64().unwrap(),
            before["epoch"].as_u64().unwrap() + u64::from(committed)
        );
        assert_eq!(crashed["trades"], before["trades"]);
        assert_eq!(crashed["outbox"], before["outbox"]);
        assert_eq!(
            crashed["pending"].as_array().unwrap().len(),
            usize::from(matches!(phase, "after_prepare" | "after_state_commit"))
        );
        if phase != "after_finish" {
            assert_eq!(crashed["current"], before["current"]);
        }
        config
            .as_object_mut()
            .unwrap()
            .remove("public_regtest_writer_fault");
        for n in 1..=2 {
            let reopened = run(root.path(), &config);
            assert!(
                reopened.status.success(),
                "{phase}: {}",
                String::from_utf8_lossy(&reopened.stderr)
            );
            let summary: Value = serde_json::from_slice(&reopened.stdout).unwrap();
            assert_eq!(summary["recovery_only"], false);
            assert_eq!(summary["pending_count"], 1);
            let after = import_disk(&config);
            assert_eq!(
                after["epoch"].as_u64().unwrap(),
                before["epoch"].as_u64().unwrap() + u64::from(committed) + n
            );
            assert_eq!(after["trades"], before["trades"]);
            assert_eq!(after["outbox"], before["outbox"]);
            assert_eq!(after["pending"], json!([]));
            let raw =
                serde_json::to_vec(&json!([after["epoch"], after["trades"], after["outbox"]]))
                    .unwrap();
            assert_eq!(
                after["current"],
                json!(sha256::Hash::hash(&raw).to_byte_array().to_vec())
            );
            assert!(!String::from_utf8_lossy(&reopened.stdout).contains("private_marker"));
        }
        let (revision, state) = source.load(&trade).unwrap().unwrap();
        assert!(source.commit(&trade, revision, &state, &[]).is_err());
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn writer_fault_rejects_unbound_scopes_without_fencing_the_existing_writer() {
    for mode in [
        "digest",
        "trade",
        "upper",
        "key",
        "decision",
        "extra",
        "command_trade",
        "import_fault",
        "initialization_fault",
    ] {
        let root = tempfile::tempdir().unwrap();
        let (mut config, mut source) = fixture(root.path());
        let trade = "ab".repeat(32);
        source
            .commit(&trade, 0, &json!({"local_note":"private_marker"}), &[])
            .unwrap();
        let before = import_disk(&config);
        let digest = hex::encode(
            before["current"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u8)
                .collect::<Vec<_>>(),
        );
        config["command"] = json!({"operation":"inspect","trade_id":trade});
        config["public_regtest_writer_fault"] =
            json!({"phase":"before_prepare","trade_id":trade,"checkpoint_digest":digest});
        match mode {
            "digest" => {
                config["public_regtest_writer_fault"]["checkpoint_digest"] = json!("00".repeat(32))
            }
            "trade" => {
                config["public_regtest_writer_fault"]["trade_id"] = json!("cc".repeat(32));
                config["command"]["trade_id"] = json!("cc".repeat(32));
            }
            "upper" => {
                config["public_regtest_writer_fault"]["trade_id"] = json!(trade.to_uppercase());
                config["command"]["trade_id"] = json!(trade.to_uppercase());
            }
            "key" => {
                fs::write(root.path().join("other.key"), [43; 32]).unwrap();
                fs::set_permissions(
                    root.path().join("other.key"),
                    fs::Permissions::from_mode(0o600),
                )
                .unwrap();
                config["journal_key_path"] = json!(root.path().join("other.key"));
            }
            "decision" => config["public_regtest_writer_fault"]["phase"] = json!("before_decision"),
            "extra" => config["public_regtest_writer_fault"]["approve"] = json!(true),
            "command_trade" => config["command"]["trade_id"] = json!("cc".repeat(32)),
            "import_fault" => {
                config["public_regtest_import_fault"] =
                    json!({"phase":"before_prepare","trade_id":trade,"package_sha256":digest})
            }
            "initialization_fault" => {
                config["public_regtest_initialization_fault"] =
                    json!({"phase":"before_initial_cas","trade_id":trade,"package_sha256":digest})
            }
            _ => unreachable!(),
        }
        let output = run(root.path(), &config);
        assert_eq!(output.status.code(), Some(1), "{mode}");
        assert!(output.stdout.is_empty());
        assert_eq!(import_disk(&config), before, "{mode}");
        let (revision, state) = source.load(&trade).unwrap().unwrap();
        source.commit(&trade, revision, &state, &[]).unwrap();
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn import_initialization_exits_preserve_private_empty_targets_and_allow_fresh_recovery() {
    use bitcoin::hashes::{sha256, Hash};
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    let trade = "11".repeat(32);
    source
        .commit(
            &trade,
            0,
            &json!({"local_note":"private_marker_do_not_echo"}),
            &[],
        )
        .unwrap();
    config["command"]["trade_id"] = trade.clone().into();
    assert!(run(root.path(), &config).status.success());
    let package = fs::read(root.path().join("package.json")).unwrap();
    let digest = sha256::Hash::hash(&package).to_string();
    let before = import_disk(&config);
    for (phase, code) in [
        ("before_checkpoint_open", 101),
        ("after_checkpoint_file_create", 102),
        ("after_checkpoint_open", 103),
        ("after_journal_file_create", 104),
        ("before_initial_cas", 105),
        ("after_initial_cas", 106),
        ("after_guard_create", 107),
    ] {
        let case = root.path().join(phase);
        fs::create_dir(&case).unwrap();
        fs::set_permissions(&case, fs::Permissions::from_mode(0o700)).unwrap();
        let mut target = target(&case, &config);
        target["command"]["package_path"] = config["command"]["package_path"].clone();
        target["public_regtest_initialization_fault"] =
            json!({"phase":phase,"trade_id":trade,"package_sha256":digest});
        let path = case.join("config.json");
        fs::write(&path, serde_json::to_vec(&target).unwrap()).unwrap();
        let fault = Command::new("/bin/sh")
            .args([
                "-c",
                "umask 022; exec \"$1\" --config \"$2\"",
                "purity-initialization-fault",
            ])
            .arg(env!("CARGO_BIN_EXE_purity_swap_regtest_recovery"))
            .arg(&path)
            .output()
            .unwrap();
        assert_eq!(
            fault.status.code(),
            Some(code),
            "missing actual initialization exit: {phase}"
        );
        assert!(fault.stderr.is_empty());
        assert_eq!(
            serde_json::from_slice::<Value>(&fault.stdout).unwrap(),
            json!({"fixture_initialization_exit":{"phase":phase,"ordinal":1}})
        );
        let initial = initial_disk(&target);
        for field in ["journal_path", "checkpoint_path"] {
            if !initial[field].is_null() {
                assert_eq!(initial[field]["mode"], 0o600);
            }
        }
        assert_eq!(
            initial["journal_path"].is_null(),
            matches!(
                phase,
                "before_checkpoint_open" | "after_checkpoint_file_create" | "after_checkpoint_open"
            )
        );
        assert_eq!(
            initial["checkpoint_path"].is_null(),
            phase == "before_checkpoint_open"
        );
        if phase == "after_checkpoint_file_create" {
            assert_eq!(initial["checkpoint_path"]["kind"], "empty_file");
        }
        if phase == "after_journal_file_create" {
            assert_eq!(initial["journal_path"]["kind"], "empty_file");
        }
        let guarded = matches!(phase, "after_initial_cas" | "after_guard_create");
        if !initial["checkpoint_path"].is_null()
            && initial["checkpoint_path"]["kind"] == "checkpoint"
        {
            assert_eq!(!initial["checkpoint_path"]["current"].is_null(), guarded);
            assert!(initial["checkpoint_path"]["pending"].is_null());
        }
        target
            .as_object_mut()
            .unwrap()
            .remove("public_regtest_initialization_fault");
        if phase == "before_checkpoint_open" {
            let retry = run(&case, &target);
            assert!(retry.status.success());
            let summary: Value = serde_json::from_slice(&retry.stdout).unwrap();
            assert_eq!(summary["recovery_only"], true);
            assert_eq!(summary["pending_count"], 0);
        }
        if phase != "before_checkpoint_open" {
            assert_eq!(run(&case, &target).status.code(), Some(1));
            assert_eq!(initial_disk(&target), initial);
            target["command"] = json!({"operation":"inspect","trade_id":trade});
            for i in 0..2 {
                let output = run(&case, &target);
                assert_eq!(output.status.code(), Some(1));
                assert!(output.stdout.is_empty());
                let after = initial_disk(&target);
                if guarded {
                    assert_eq!(after["journal_path"]["epoch"], 2 + i);
                    assert_eq!(after["journal_path"]["trades"], 0);
                    assert_eq!(after["journal_path"]["outbox"], 0);
                } else {
                    assert_eq!(after, initial);
                }
            }
        }
        let mut fresh = self::target(&root.path().join(format!("fresh-{phase}")), &config);
        fs::create_dir(root.path().join(format!("fresh-{phase}"))).unwrap();
        fs::set_permissions(
            root.path().join(format!("fresh-{phase}")),
            fs::Permissions::from_mode(0o700),
        )
        .unwrap();
        fresh["command"]["package_path"] = config["command"]["package_path"].clone();
        assert!(run(&case, &fresh).status.success());
        let recovered = Journal::open_guarded(
            Path::new(fresh["journal_path"].as_str().unwrap()),
            &[42; 32],
            SqliteCheckpointStore::open(Path::new(fresh["checkpoint_path"].as_str().unwrap()))
                .unwrap(),
        )
        .unwrap();
        let (_, state) = recovered.load(&trade).unwrap().unwrap();
        assert_eq!(state["local_note"], "private_marker_do_not_echo");
        assert_eq!(state["recovery_only"], true);
        assert!(recovered.pending(&trade).unwrap().is_empty());
        assert_eq!(fs::read(root.path().join("package.json")).unwrap(), package);
        assert_eq!(import_disk(&config), before);
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn initialization_fault_rejects_other_scopes_before_creating_files() {
    use bitcoin::hashes::{sha256, Hash};
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    let trade = "11".repeat(32);
    source
        .commit(&trade, 0, &json!({"local_note":"private_marker"}), &[])
        .unwrap();
    config["command"]["trade_id"] = trade.clone().into();
    assert!(run(root.path(), &config).status.success());
    let bytes = fs::read(root.path().join("package.json")).unwrap();
    let hash = sha256::Hash::hash(&bytes).to_string();
    let before = import_disk(&config);
    for mode in [
        "wrong_trade",
        "wrong_hash",
        "uppercase",
        "wrong_journal_key",
        "wrong_backup_key",
        "approve",
        "unknown_phase",
        "import_commit_phase",
        "two_faults",
    ] {
        let case = root.path().join(mode);
        fs::create_dir(&case).unwrap();
        fs::set_permissions(&case, fs::Permissions::from_mode(0o700)).unwrap();
        let mut cfg = target(&case, &config);
        cfg["command"]["package_path"] = config["command"]["package_path"].clone();
        cfg["public_regtest_initialization_fault"] =
            json!({"phase":"before_initial_cas","trade_id":trade,"package_sha256":hash});
        let stage = match mode {
            "wrong_trade" => {
                cfg["public_regtest_initialization_fault"]["trade_id"] = "22".repeat(32).into();
                "stage=import_validation"
            }
            "wrong_hash" => {
                cfg["public_regtest_initialization_fault"]["package_sha256"] =
                    "00".repeat(32).into();
                "stage=import_validation"
            }
            "uppercase" => {
                cfg["public_regtest_initialization_fault"]["trade_id"] = "AB".repeat(32).into();
                "stage=files_and_keys"
            }
            "wrong_journal_key" | "wrong_backup_key" => {
                let key = case.join("wrong.key");
                fs::write(
                    &key,
                    if mode == "wrong_journal_key" {
                        [43; 32]
                    } else {
                        [58; 32]
                    },
                )
                .unwrap();
                fs::set_permissions(&key, fs::Permissions::from_mode(0o600)).unwrap();
                if mode == "wrong_journal_key" {
                    cfg["journal_key_path"] = json!(key);
                } else {
                    cfg["command"]["backup_key_path"] = json!(key);
                }
                "stage=files_and_keys"
            }
            "approve" => {
                cfg["public_regtest_initialization_fault"]["approve"] = true.into();
                "stage=configuration"
            }
            "unknown_phase" | "import_commit_phase" => {
                cfg["public_regtest_initialization_fault"]["phase"] = if mode == "unknown_phase" {
                    "unknown"
                } else {
                    "after_finish"
                }
                .into();
                "stage=configuration"
            }
            "two_faults" => {
                cfg["public_regtest_import_fault"] =
                    json!({"phase":"after_finish","trade_id":trade,"package_sha256":hash});
                "stage=files_and_keys"
            }
            _ => unreachable!(),
        };
        let output = run(&case, &cfg);
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert!(String::from_utf8_lossy(&output.stderr).contains(stage));
        assert!(!Path::new(cfg["journal_path"].as_str().unwrap()).exists());
        assert!(!Path::new(cfg["checkpoint_path"].as_str().unwrap()).exists());
        assert_eq!(import_disk(&config), before);
        assert_eq!(fs::read(root.path().join("package.json")).unwrap(), bytes);
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn import_fault_rejects_unbound_packages_and_nonfixture_keys_before_target_creation() {
    use bitcoin::hashes::{sha256, Hash};
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    let trade = "11".repeat(32);
    source
        .commit(
            &trade,
            0,
            &json!({"local_note":"private_marker_do_not_echo"}),
            &[],
        )
        .unwrap();
    drop(source);
    config["command"]["trade_id"] = json!(trade);
    assert!(run(root.path(), &config).status.success());
    let original = import_disk(&config);
    let mut imported = target(root.path(), &config);
    imported["public_regtest_import_fault"] = json!({"phase":"before_prepare","trade_id":trade,
        "package_sha256":sha256::Hash::hash(&fs::read(root.path().join("package.json")).unwrap()).to_string()});
    for (field, value, stage) in [
        ("trade_id", json!("22".repeat(32)), "import_validation"),
        (
            "package_sha256",
            json!("00".repeat(32)),
            "import_validation",
        ),
        ("phase", json!("before_decision"), "files_and_keys"),
        ("phase", json!("unknown"), "configuration"),
        ("trade_id", json!("AB".repeat(32)), "files_and_keys"),
        ("approve", json!(true), "configuration"),
        ("journal_key", json!(43), "files_and_keys"),
        ("backup_key", json!(58), "files_and_keys"),
    ] {
        let mut bad = imported.clone();
        if field.ends_with("_key") {
            let path = root.path().join(format!("{field}.key"));
            fs::write(&path, [value.as_u64().unwrap() as u8; 32]).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
            if field == "journal_key" {
                bad["journal_key_path"] = json!(path);
            } else {
                bad["command"]["backup_key_path"] = json!(path);
            }
        } else {
            bad["public_regtest_import_fault"][field] = value;
        }
        let output = run(root.path(), &bad);
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(&format!("stage={stage}")),
            "{field}"
        );
        assert!(!root.path().join("restored.sqlite").exists());
        assert!(!root.path().join("restored-checkpoint.sqlite").exists());
        assert_eq!(import_disk(&config), original);
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn import_checkpoint_exits_preserve_quarantine_and_refuse_ambiguous_or_existing_targets() {
    use bitcoin::hashes::{sha256, Hash};
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    let trade = "11".repeat(32);
    source
        .commit(
            &trade,
            0,
            &json!({"local_note":"private_marker_do_not_echo"}),
            &[],
        )
        .unwrap();
    drop(source);
    config["command"]["trade_id"] = json!(trade);
    assert!(run(root.path(), &config).status.success());
    let source_before = import_disk(&config);
    let package = fs::read(root.path().join("package.json")).unwrap();
    let hash = sha256::Hash::hash(&package).to_string();
    for (phase, code, committed) in [
        ("before_prepare", 81, false),
        ("after_prepare", 83, false),
        ("after_state_commit", 82, true),
        ("after_finish", 84, true),
    ] {
        let case = root.path().join(phase);
        fs::create_dir(&case).unwrap();
        fs::set_permissions(&case, fs::Permissions::from_mode(0o700)).unwrap();
        let mut imported = target(root.path(), &config);
        imported["journal_path"] = json!(case.join("journal.sqlite"));
        imported["checkpoint_path"] = json!(case.join("checkpoint.sqlite"));
        imported["public_regtest_import_fault"] =
            json!({"phase":phase,"trade_id":trade,"package_sha256":hash});
        let exited = run(&case, &imported);
        assert_eq!(
            exited.status.code(),
            Some(code),
            "missing actual import checkpoint exit"
        );
        assert!(!String::from_utf8_lossy(&exited.stdout).contains("private_marker"));
        assert!(exited.stderr.is_empty());
        let crashed = import_disk(&imported);
        assert_eq!(
            crashed["trades"].as_array().unwrap().len(),
            usize::from(committed)
        );
        assert!(crashed["outbox"].as_array().unwrap().is_empty());
        assert_eq!(
            crashed["pending"].as_array().unwrap().len(),
            usize::from(phase == "after_prepare" || phase == "after_state_commit")
        );
        let repeated = run(&case, &imported);
        assert_eq!(repeated.status.code(), Some(1));
        assert_eq!(import_disk(&imported), crashed);
        let mut inspect = imported.clone();
        inspect
            .as_object_mut()
            .unwrap()
            .remove("public_regtest_import_fault");
        inspect["command"] = json!({"operation":"inspect","trade_id":trade});
        let reopened = run(&case, &inspect);
        if phase == "after_prepare" {
            assert_eq!(reopened.status.code(), Some(1));
            assert!(String::from_utf8_lossy(&reopened.stderr).contains("stage=guarded_writer"));
            assert_eq!(import_disk(&imported), crashed);
        } else if committed {
            assert!(reopened.status.success());
            let result: Value = serde_json::from_slice(&reopened.stdout).unwrap();
            assert_eq!(result["recovery_only"], true);
            assert_eq!(result["pending_count"], 0);
            let restored = Journal::open_guarded(
                &case.join("journal.sqlite"),
                &[42; 32],
                SqliteCheckpointStore::open(&case.join("checkpoint.sqlite")).unwrap(),
            )
            .unwrap();
            let (_, state) = restored.load(&trade).unwrap().unwrap();
            assert!(state["local_note"] == "private_marker_do_not_echo");
            assert_eq!(state["recovery_only"], true);
            assert_eq!(state["restored_revision"], 1);
            assert!(restored.pending(&trade).unwrap().is_empty());
        } else {
            assert_eq!(reopened.status.code(), Some(1));
            assert!(import_disk(&imported)["trades"]
                .as_array()
                .unwrap()
                .is_empty());
        }
        let mut fresh = inspect;
        fresh["journal_path"] = json!(case.join("fresh.sqlite"));
        fresh["checkpoint_path"] = json!(case.join("fresh-checkpoint.sqlite"));
        fresh["command"] = imported["command"].clone();
        let retry = run(&case, &fresh);
        assert!(retry.status.success());
        assert_eq!(
            serde_json::from_slice::<Value>(&retry.stdout).unwrap()["recovery_only"],
            true
        );
        assert_eq!(import_disk(&config), source_before);
        assert_eq!(fs::read(root.path().join("package.json")).unwrap(), package);
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn recovery_fault_static_scope_rejects_aliases_before_taking_the_writer() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, source) = fixture(root.path());
    for (name, scalar) in [("identity", 1), ("first", 11), ("second", 12)] {
        let path = root.path().join(format!("{name}.key"));
        let mut bytes = [0; 32];
        bytes[31] = scalar;
        fs::write(&path, bytes).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
    }
    config["command"] = json!({"operation":"authorize","trade_id":"11".repeat(32),"role":"Initiator",
        "identity_key_path":root.path().join("identity.key"),"first_key_path":root.path().join("first.key"),
        "second_key_path":root.path().join("second.key"),
        "chains":{"max_blocks":128,"base_asset_profile_path":root.path().join("pur.json"),
            "quote_asset_profile_path":root.path().join("btc.json"),
            "purity":{"electrum_url":"tcp://127.0.0.1:1","profile_path":root.path().join("pur-chain.json")},
            "bitcoin":{"electrum_url":"tcp://127.0.0.1:2","profile_path":root.path().join("btc-chain.json")}}});
    config["public_regtest_recovery_fault"] = json!({"phase":"after_finish",
        "trade_id":"11".repeat(32),"fault_id":"22".repeat(32),
        "marker_path":root.path().join("fault.json"),"continue_path":root.path().join("continue.json")});
    let valid = run(root.path(), &config);
    assert!(String::from_utf8_lossy(&valid.stderr).contains("stage=chain_configuration"));
    for field in ["journal_path", "checkpoint_path", "journal_key_path"] {
        let mut bad = config.clone();
        bad["public_regtest_recovery_fault"]["marker_path"] = config[field].clone();
        let output = run(root.path(), &bad);
        assert!(String::from_utf8_lossy(&output.stderr).contains("stage=files_and_keys"));
        assert!(source.load("trade").is_ok());
    }
    for alias in [
        root.path().join("first.key"),
        root.path().join("config.json"),
        root.path().join("btc-chain.json"),
        root.path().join("pur-chain.json"),
    ] {
        let mut bad = config.clone();
        bad["public_regtest_recovery_fault"]["continue_path"] = json!(alias);
        let output = run(root.path(), &bad);
        assert!(String::from_utf8_lossy(&output.stderr).contains("stage=files_and_keys"));
        assert!(source.load("trade").is_ok());
    }
    let linked = root.path().join("hardlinked.json");
    fs::hard_link(root.path().join("first.key"), &linked).unwrap();
    let mut bad = config.clone();
    bad["public_regtest_recovery_fault"]["marker_path"] = json!(linked);
    assert!(
        String::from_utf8_lossy(&run(root.path(), &bad).stderr).contains("stage=files_and_keys")
    );
    let mut bad = config.clone();
    bad["command"]["trade_id"] = json!("33".repeat(32));
    assert!(
        String::from_utf8_lossy(&run(root.path(), &bad).stderr).contains("stage=files_and_keys")
    );
    fs::write(root.path().join("journal.key"), [43; 32]).unwrap();
    assert!(
        String::from_utf8_lossy(&run(root.path(), &config).stderr).contains("stage=files_and_keys")
    );
    assert!(source.load("trade").is_ok());
    assert!(!root.path().join("fault.json").exists());
    assert!(source.recovery_trade_ids().is_ok());
}

#[test]
fn hardlinked_journal_checkpoint_paths_cannot_mutate_the_active_source() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, source) = fixture(root.path());
    let linked = root.path().join("linked-checkpoint.sqlite");
    fs::hard_link(root.path().join("source.sqlite"), &linked).unwrap();
    config["checkpoint_path"] = json!(linked);
    drop(source);
    assert!(!run(root.path(), &config).status.success());
    let connection = rusqlite::Connection::open_with_flags(
        root.path().join("source.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let count: i64 = connection
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE name IN ('checkpoint','takeover_pending')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        count, 0,
        "checkpoint initialization must not mutate the aliased journal"
    );
}

#[test]
fn import_rejects_orphaned_sqlite_sidecars_instead_of_overwriting_them() {
    let root = tempfile::tempdir().unwrap();
    let (config, source) = fixture(root.path());
    drop(source);
    assert!(run(root.path(), &config).status.success());
    let stale = root.path().join("restored.sqlite-wal");
    fs::write(&stale, b"preserve_orphaned_state").unwrap();
    assert!(!run(root.path(), &target(root.path(), &config))
        .status
        .success());
    assert_eq!(fs::read(&stale).unwrap(), b"preserve_orphaned_state");
    assert!(!root.path().join("restored.sqlite").exists());
    assert!(!root.path().join("restored-checkpoint.sqlite").exists());
}

#[test]
fn recovery_packages_larger_than_wire_events_are_imported_without_relaxing_wire_limits() {
    let root = tempfile::tempdir().unwrap();
    let (config, mut source) = fixture(root.path());
    source
        .commit(
            "trade",
            1,
            &json!({"local_note":"private_marker".repeat(6000)}),
            &[],
        )
        .unwrap();
    drop(source);
    assert!(run(root.path(), &config).status.success());
    assert!(
        fs::metadata(root.path().join("package.json"))
            .unwrap()
            .len()
            > 32768
    );
    let imported = run(root.path(), &target(root.path(), &config));
    assert!(
        imported.status.success(),
        "large local encrypted package was rejected"
    );
    assert!(!String::from_utf8_lossy(&imported.stdout).contains("private_marker"));
}

#[test]
fn connected_recovery_review_accepts_electrum_without_rpc_credentials() {
    use bitcoin::{blockdata::constants::genesis_block, Network};
    use purity_chain_backends::RegtestRuntimeProfile;

    let root = tempfile::tempdir().unwrap();
    let (mut config, source) = fixture(root.path());
    drop(source);
    let chains = [
        ("purity", "BTC1", "11", "base_asset_profile_path", 1),
        ("bitcoin", "BTC", "22", "quote_asset_profile_path", 2),
    ];
    let genesis = genesis_block(Network::Regtest).block_hash().to_string();
    let mut chain_config = json!({"max_blocks":128});
    for (chain, ticker, hash_byte, asset_key, port) in chains {
        let profile_path = root.path().join(format!("{chain}-chain.json"));
        let asset_path = root.path().join(format!("{chain}-asset.json"));
        let profile = serde_json::to_vec(&json!({
            "profile_version":"1", "chain":chain, "network":"regtest", "runtime_enabled":true,
            "decimals":"8", "max_money":"2100000000000000",
            "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
            "identity":{"anchor_height":"1","anchor_hash":hash_byte.repeat(32),
                "genesis_hash":genesis},
        }))
        .unwrap();
        let profile_id = RegtestRuntimeProfile::parse(&profile).unwrap();
        fs::write(&profile_path, profile).unwrap();
        fs::write(
            &asset_path,
            json!({"asset_version":"1", "ticker":ticker,
            "decimals":"8", "chain_profile":profile_id.id()})
            .to_string(),
        )
        .unwrap();
        chain_config[asset_key] = json!(asset_path);
        chain_config[chain] = json!({"electrum_url":format!("tcp://127.0.0.1:{port}"),
            "profile_path":profile_path});
    }
    config["command"] = json!({"operation":"review","trade_id":"44".repeat(32),
        "role":"Initiator","chains":chain_config});
    let missing_trade = run(root.path(), &config);
    let stderr = String::from_utf8_lossy(&missing_trade.stderr);
    assert!(!missing_trade.status.success());
    assert!(stderr.contains("stage=review"), "{stderr}");
    assert!(missing_trade.stdout.is_empty());

    let mut obsolete = config.clone();
    for chain in ["purity", "bitcoin"] {
        let profile = obsolete["command"]["chains"][chain]["profile_path"].clone();
        obsolete["command"]["chains"][chain] = json!({
            "rpc_url":"http://127.0.0.1:1",
            "cookie_path":root.path().join(format!("{chain}.cookie")),
            "profile_path":profile
        });
    }
    let retired = run(root.path(), &obsolete);
    let stderr = String::from_utf8_lossy(&retired.stderr);
    assert!(!retired.status.success());
    assert!(stderr.contains("stage=configuration"), "{stderr}");

    config["command"]["chains"]["bitcoin"]["rpc_url"] = json!("http://127.0.0.1:2");
    let ambiguous = run(root.path(), &config);
    assert!(!ambiguous.status.success());
    assert!(String::from_utf8_lossy(&ambiguous.stderr).contains("stage=configuration"));

    config["command"] = json!({"operation":"emergency_refund_review","trade_id":"44".repeat(32),
        "fee_sat":100,"max_fee_sat":300,"chain":{
            "base_asset_profile_path":root.path().join("purity-asset.json"),
            "quote_asset_profile_path":root.path().join("bitcoin-asset.json"),
            "purity_profile_path":root.path().join("purity-chain.json"),
            "bitcoin_profile_path":root.path().join("bitcoin-chain.json"),
            "electrum_url":"tcp://127.0.0.1:1"}});
    for operation in ["emergency_refund_review", "emergency_first_redeem_review"] {
        config["command"]["operation"] = operation.into();
        let missing = run(root.path(), &config);
        let stderr = String::from_utf8_lossy(&missing.stderr);
        assert!(!missing.status.success());
        assert!(
            stderr.contains("stage=emergency_review"),
            "{operation}: {stderr}"
        );
        assert!(missing.stdout.is_empty());
    }
    config["command"]["chain"]
        .as_object_mut()
        .unwrap()
        .remove("electrum_url");
    config["command"]["chain"]["rpc_url"] = json!("http://127.0.0.1:1");
    config["command"]["chain"]["cookie_path"] = json!(root.path().join("old.cookie"));
    for operation in ["emergency_refund_review", "emergency_first_redeem_review"] {
        config["command"]["operation"] = operation.into();
        let retired = run(root.path(), &config);
        let stderr = String::from_utf8_lossy(&retired.stderr);
        assert!(!retired.status.success());
        assert!(
            stderr.contains("stage=configuration"),
            "{operation}: {stderr}"
        );
    }
}

#[test]
fn local_scan_bounds_accept_integers_without_accepting_protocol_numeric_tokens() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, source) = fixture(root.path());
    config["command"] = json!({"operation":"review","trade_id":"trade","role":"Initiator",
        "chains":{"max_blocks":128,"base_asset_profile_path":root.path().join("pur.json"),
            "quote_asset_profile_path":root.path().join("btc.json"),
            "purity":{"electrum_url":"tcp://127.0.0.1:1","profile_path":root.path().join("pur-chain.json")},
            "bitcoin":{"electrum_url":"tcp://127.0.0.1:2","profile_path":root.path().join("btc-chain.json")}}});
    for (bound, stage) in [
        (json!(128), "chain_configuration"),
        (json!(129), "files_and_keys"),
        (json!(0), "files_and_keys"),
        (json!(1.5), "configuration"),
    ] {
        config["command"]["chains"]["max_blocks"] = bound;
        let rejected = run(root.path(), &config);
        assert!(!rejected.status.success());
        assert!(String::from_utf8_lossy(&rejected.stderr).contains(&format!("stage={stage}")));
        assert!(source.load("trade").is_ok());
    }
}

fn emergency(root: &Path, operation: &str) -> Value {
    let mut command = json!({"operation":operation,"trade_id":"trade","max_fee_sat":1000,
        "chain":{"base_asset_profile_path":root.join("pur.json"),"quote_asset_profile_path":root.join("btc.json"),
        "purity_profile_path":root.join("pur-chain.json"),"bitcoin_profile_path":root.join("btc-chain.json")}});
    command["chain"]["electrum_url"] = json!("tcp://127.0.0.1:1");
    if operation.starts_with("emergency_refund_replacement") {
        command["min_fee_increment_sat"] = json!(100);
    }
    if !operation.ends_with("_dispatch") {
        command["fee_sat"] = json!(300);
    }
    if operation.ends_with("_prepare") {
        let role = if operation.starts_with("emergency_refund") {
            "refund"
        } else {
            "redeem"
        };
        let path = root.join(format!("{role}.key"));
        fs::write(&path, [12; 32]).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        command[format!("{role}_key_path")] = json!(path);
    }
    command
}

#[test]
fn emergency_first_redeem_commands_use_one_node_and_bounded_fees_before_writer_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    for operation in [
        "emergency_first_redeem_review",
        "emergency_first_redeem_prepare",
        "emergency_first_redeem_dispatch",
    ] {
        config["command"] = emergency(root.path(), operation);
        for (cap, stage) in [
            (json!(1000), "chain_configuration"),
            (json!(0), "files_and_keys"),
            (json!(1.5), "configuration"),
        ] {
            config["command"]["max_fee_sat"] = cap;
            let rejected = run(root.path(), &config);
            assert!(!rejected.status.success());
            assert!(
                String::from_utf8_lossy(&rejected.stderr).contains(&format!("stage={stage}")),
                "{operation}: {}",
                String::from_utf8_lossy(&rejected.stderr)
            );
            assert!(rejected.stdout.is_empty());
            let (rev, state) = source.load("trade").unwrap().unwrap();
            source.commit("trade", rev, &state, &[]).unwrap();
        }
    }
    config["command"] = emergency(root.path(), "emergency_first_redeem_prepare");
    config["command"]["secret_path"] = json!(root.path().join("secret.key"));
    let rejected = run(root.path(), &config);
    assert!(!rejected.status.success());
    assert!(String::from_utf8_lossy(&rejected.stderr).contains("stage=configuration"));
    assert!(rejected.stdout.is_empty());
    assert!(source.load("trade").is_ok());
}

#[test]
fn emergency_first_redeem_rejects_key_and_path_aliases_before_writer_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    for mode in [
        "shared_key",
        "public_key_file",
        "key_alias",
        "shared_profile_path",
    ] {
        config["command"] = emergency(root.path(), "emergency_first_redeem_prepare");
        match mode {
            "shared_key" => fs::write(root.path().join("redeem.key"), [42; 32]).unwrap(),
            "public_key_file" => fs::set_permissions(
                root.path().join("redeem.key"),
                fs::Permissions::from_mode(0o644),
            )
            .unwrap(),
            "key_alias" => {
                config["command"]["redeem_key_path"] = config["journal_key_path"].clone()
            }
            "shared_profile_path" => {
                config["command"]["chain"]["bitcoin_profile_path"] =
                    config["command"]["chain"]["purity_profile_path"].clone()
            }
            _ => unreachable!(),
        }
        let rejected = run(root.path(), &config);
        assert!(!rejected.status.success());
        assert!(String::from_utf8_lossy(&rejected.stderr).contains("stage=files_and_keys"));
        assert!(rejected.stdout.is_empty());
        let (rev, state) = source.load("trade").unwrap().unwrap();
        source.commit("trade", rev, &state, &[]).unwrap();
    }
}

#[test]
fn emergency_commands_use_one_node_configuration_and_require_explicit_bounded_fees() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    for operation in [
        "emergency_refund_review",
        "emergency_refund_prepare",
        "emergency_refund_dispatch",
    ] {
        config["command"] = emergency(root.path(), operation);
        for (cap, stage) in [
            (json!(1000), "chain_configuration"),
            (json!(0), "files_and_keys"),
            (json!(1.5), "configuration"),
        ] {
            config["command"]["max_fee_sat"] = cap;
            let rejected = run(root.path(), &config);
            assert!(!rejected.status.success());
            assert!(
                String::from_utf8_lossy(&rejected.stderr).contains(&format!("stage={stage}")),
                "{operation}: {}",
                String::from_utf8_lossy(&rejected.stderr)
            );
            let (rev, state) = source.load("trade").unwrap().unwrap();
            source.commit("trade", rev, &state, &[]).unwrap();
        }
    }
}

#[test]
fn emergency_refund_rejects_private_key_and_path_aliases_before_writer_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    for mode in [
        "shared_key",
        "public_key_file",
        "key_alias",
        "shared_profile_path",
    ] {
        config["command"] = emergency(root.path(), "emergency_refund_prepare");
        match mode {
            "shared_key" => fs::write(root.path().join("refund.key"), [42; 32]).unwrap(),
            "public_key_file" => fs::set_permissions(
                root.path().join("refund.key"),
                fs::Permissions::from_mode(0o644),
            )
            .unwrap(),
            "key_alias" => {
                config["command"]["refund_key_path"] = config["journal_key_path"].clone()
            }
            "shared_profile_path" => {
                config["command"]["chain"]["bitcoin_profile_path"] =
                    config["command"]["chain"]["purity_profile_path"].clone()
            }
            _ => unreachable!(),
        }
        let rejected = run(root.path(), &config);
        assert!(!rejected.status.success());
        assert!(String::from_utf8_lossy(&rejected.stderr).contains("stage=files_and_keys"));
        assert!(rejected.stdout.is_empty());
        let (rev, state) = source.load("trade").unwrap().unwrap();
        source.commit("trade", rev, &state, &[]).unwrap();
    }
}

#[test]
fn emergency_refund_replacement_commands_validate_independent_policy_before_writer_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    for operation in [
        "emergency_refund_replacement_review",
        "emergency_refund_replacement_prepare",
        "emergency_refund_replacement_dispatch",
    ] {
        for (field, value, stage) in [
            ("max_fee_sat", json!(1000), "chain_configuration"),
            ("max_fee_sat", json!(0), "files_and_keys"),
            ("max_fee_sat", json!(1.5), "configuration"),
            ("min_fee_increment_sat", json!(0), "files_and_keys"),
            ("min_fee_increment_sat", json!(1.5), "configuration"),
            ("min_fee_increment_sat", json!(-1), "configuration"),
        ] {
            config["command"] = emergency(root.path(), operation);
            config["command"][field] = value;
            let rejected = run(root.path(), &config);
            assert!(!rejected.status.success());
            assert!(
                String::from_utf8_lossy(&rejected.stderr).contains(&format!("stage={stage}")),
                "{operation}: {}",
                String::from_utf8_lossy(&rejected.stderr)
            );
            assert!(rejected.stdout.is_empty());
            let (rev, state) = source.load("trade").unwrap().unwrap();
            source.commit("trade", rev, &state, &[]).unwrap();
        }
        for mode in ["missing_minimum", "extra_secret", "extra_fee_or_key"] {
            config["command"] = emergency(root.path(), operation);
            match mode {
                "missing_minimum" => {
                    config["command"]
                        .as_object_mut()
                        .unwrap()
                        .remove("min_fee_increment_sat");
                }
                "extra_secret" => {
                    config["command"]["secret_path"] = json!(root.path().join("secret.key"))
                }
                "extra_fee_or_key" => {
                    if operation.ends_with("_dispatch") {
                        config["command"]["fee_sat"] = json!(800);
                    } else {
                        config["command"]["redeem_key_path"] =
                            json!(root.path().join("redeem.key"));
                    }
                }
                _ => unreachable!(),
            }
            let rejected = run(root.path(), &config);
            assert!(!rejected.status.success());
            assert!(String::from_utf8_lossy(&rejected.stderr).contains("stage=configuration"));
            assert!(rejected.stdout.is_empty());
            let (rev, state) = source.load("trade").unwrap().unwrap();
            source.commit("trade", rev, &state, &[]).unwrap();
        }
    }
}

#[test]
fn emergency_refund_replacement_rejects_key_and_path_aliases_before_writer_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    for mode in [
        "shared_key",
        "public_key_file",
        "key_alias",
        "shared_profile_path",
    ] {
        config["command"] = emergency(root.path(), "emergency_refund_replacement_prepare");
        match mode {
            "shared_key" => fs::write(root.path().join("refund.key"), [42; 32]).unwrap(),
            "public_key_file" => fs::set_permissions(
                root.path().join("refund.key"),
                fs::Permissions::from_mode(0o644),
            )
            .unwrap(),
            "key_alias" => {
                config["command"]["refund_key_path"] = config["journal_key_path"].clone()
            }
            "shared_profile_path" => {
                config["command"]["chain"]["bitcoin_profile_path"] =
                    config["command"]["chain"]["purity_profile_path"].clone()
            }
            _ => unreachable!(),
        }
        let rejected = run(root.path(), &config);
        assert!(!rejected.status.success());
        assert!(String::from_utf8_lossy(&rejected.stderr).contains("stage=files_and_keys"));
        assert!(rejected.stdout.is_empty());
        let (rev, state) = source.load("trade").unwrap().unwrap();
        source.commit("trade", rev, &state, &[]).unwrap();
    }
}

fn cancel_command(root: &Path, operation: &str) -> Value {
    let mut command = emergency(root, operation);
    command.as_object_mut().unwrap().remove("redeem_key_path");
    command["min_fee_increment_sat"] = json!(100);
    if !operation.ends_with("dispatch") && !operation.contains("replacement") {
        command["return_script_pubkey"] = json!(format!("0014{}", "11".repeat(20)));
    }
    if operation.ends_with("prepare") {
        command["input_key_paths"] = json!([root.join("redeem.key")]);
    }
    command
}

#[test]
fn emergency_funding_cancel_commands_validate_policy_before_writer_takeover() {
    for operation in [
        "emergency_funding_cancel_review",
        "emergency_funding_cancel_prepare",
        "emergency_funding_cancel_dispatch",
    ] {
        for (field, value, stage) in [
            ("max_fee_sat", json!(1000), "chain_configuration"),
            ("max_fee_sat", json!(0), "files_and_keys"),
            ("min_fee_increment_sat", json!(0), "files_and_keys"),
            ("min_fee_increment_sat", json!(1.5), "configuration"),
        ] {
            let root = tempfile::tempdir().unwrap();
            let (mut config, mut source) = fixture(root.path());
            config["command"] = cancel_command(root.path(), operation);
            config["command"][field] = value;
            let result = run(root.path(), &config);
            assert!(!result.status.success());
            assert!(result.stdout.is_empty());
            assert!(
                String::from_utf8_lossy(&result.stderr).contains(&format!("stage={stage}")),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
            let (revision, state) = source.load("trade").unwrap().unwrap();
            source.commit("trade", revision, &state, &[]).unwrap();
        }
    }
}

#[test]
fn emergency_actions_reject_core_configuration_before_writer_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    let mut protective = emergency(
        root.path(),
        "emergency_first_redeem_refund_replacement_dispatch",
    );
    protective["min_fee_increment_sat"] = json!(100);
    for mut command in [
        cancel_command(root.path(), "emergency_funding_cancel_review"),
        cancel_command(root.path(), "emergency_funding_cancel_replacement_review"),
        emergency(root.path(), "emergency_refund_replacement_review"),
        protective,
    ] {
        let chain = command["chain"].as_object_mut().unwrap();
        chain.remove("electrum_url");
        chain.insert("rpc_url".into(), json!("http://127.0.0.1:1"));
        chain.insert("cookie_path".into(), json!(root.path().join("own.cookie")));
        config["command"] = command;
        let rejected = run(root.path(), &config);
        assert!(!rejected.status.success());
        assert!(rejected.stdout.is_empty());
        assert!(String::from_utf8_lossy(&rejected.stderr).contains("stage=configuration"));
        let (revision, state) = source.load("trade").unwrap().unwrap();
        source.commit("trade", revision, &state, &[]).unwrap();
    }
}

#[test]
fn emergency_funding_cancel_rejects_key_aliases_and_invalid_scripts_before_writer_takeover() {
    for mode in [
        "no_keys",
        "many_keys",
        "shared_key",
        "path_alias",
        "duplicate_material",
        "hardlink",
        "public_key",
        "bad_script",
        "long_script",
        "secret",
        "dispatch_key",
        "dispatch_fee",
        "dispatch_script",
    ] {
        let root = tempfile::tempdir().unwrap();
        let (mut config, mut source) = fixture(root.path());
        let operation = if mode.starts_with("dispatch") {
            "emergency_funding_cancel_dispatch"
        } else {
            "emergency_funding_cancel_prepare"
        };
        config["command"] = cancel_command(root.path(), operation);
        let path = root.path().join("redeem.key");
        match mode {
            "no_keys" => config["command"]["input_key_paths"] = json!([]),
            "many_keys" => config["command"]["input_key_paths"] = json!(vec![path.clone(); 17]),
            "shared_key" => fs::write(&path, [42; 32]).unwrap(),
            "path_alias" => {
                config["command"]["input_key_paths"] = json!([root.path().join("journal.key")])
            }
            "duplicate_material" => {
                let other = root.path().join("other.key");
                fs::write(&other, [12; 32]).unwrap();
                fs::set_permissions(&other, fs::Permissions::from_mode(0o600)).unwrap();
                config["command"]["input_key_paths"] = json!([path, other]);
            }
            "hardlink" => {
                let alias = root.path().join("alias.key");
                fs::hard_link(&path, &alias).unwrap();
                config["command"]["input_key_paths"] = json!([path, alias]);
            }
            "public_key" => fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap(),
            "bad_script" => config["command"]["return_script_pubkey"] = json!("51"),
            "long_script" => config["command"]["return_script_pubkey"] = json!("11".repeat(1000)),
            "secret" => config["command"]["secret_path"] = json!(path),
            "dispatch_key" => config["command"]["input_key_paths"] = json!([path]),
            "dispatch_fee" => config["command"]["fee_sat"] = json!(300),
            "dispatch_script" => config["command"]["return_script_pubkey"] = json!("0014"),
            _ => unreachable!(),
        }
        let result = run(root.path(), &config);
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
        let stage = if mode == "secret" || mode.starts_with("dispatch") {
            "configuration"
        } else {
            "files_and_keys"
        };
        assert!(
            String::from_utf8_lossy(&result.stderr).contains(&format!("stage={stage}")),
            "{mode}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        let (revision, state) = source.load("trade").unwrap().unwrap();
        source.commit("trade", revision, &state, &[]).unwrap();
    }
}

#[test]
fn emergency_cancel_replacement_commands_validate_independent_policy_before_writer_takeover() {
    for operation in [
        "emergency_funding_cancel_replacement_review",
        "emergency_funding_cancel_replacement_prepare",
        "emergency_funding_cancel_replacement_dispatch",
    ] {
        for (field, value, stage) in [
            ("max_fee_sat", json!(1000), "chain_configuration"),
            ("max_fee_sat", json!(0), "files_and_keys"),
            ("min_fee_increment_sat", json!(0), "files_and_keys"),
            ("min_fee_increment_sat", json!(1.5), "configuration"),
            ("return_script_pubkey", json!("0014"), "configuration"),
            ("secret_path", json!("/private/tmp/unused"), "configuration"),
        ] {
            let root = tempfile::tempdir().unwrap();
            let (mut config, mut source) = fixture(root.path());
            config["command"] = cancel_command(root.path(), operation);
            config["command"][field] = value;
            let result = run(root.path(), &config);
            assert!(!result.status.success());
            assert!(result.stdout.is_empty());
            assert!(
                String::from_utf8_lossy(&result.stderr).contains(&format!("stage={stage}")),
                "{operation}: {}",
                String::from_utf8_lossy(&result.stderr)
            );
            let (revision, state) = source.load("trade").unwrap().unwrap();
            source.commit("trade", revision, &state, &[]).unwrap();
        }
    }
}

#[test]
fn emergency_cancel_replacement_rejects_key_aliases_and_dispatch_material_before_takeover() {
    for mode in [
        "no_keys",
        "many_keys",
        "shared_key",
        "path_alias",
        "duplicate_material",
        "hardlink",
        "public_key",
        "dispatch_key",
        "dispatch_fee",
    ] {
        let root = tempfile::tempdir().unwrap();
        let (mut config, mut source) = fixture(root.path());
        let operation = if mode.starts_with("dispatch") {
            "emergency_funding_cancel_replacement_dispatch"
        } else {
            "emergency_funding_cancel_replacement_prepare"
        };
        config["command"] = cancel_command(root.path(), operation);
        let path = root.path().join("redeem.key");
        match mode {
            "no_keys" => config["command"]["input_key_paths"] = json!([]),
            "many_keys" => config["command"]["input_key_paths"] = json!(vec![path.clone(); 17]),
            "shared_key" => fs::write(&path, [42; 32]).unwrap(),
            "path_alias" => {
                config["command"]["input_key_paths"] = json!([root.path().join("journal.key")])
            }
            "duplicate_material" => {
                let other = root.path().join("other.key");
                fs::write(&other, [12; 32]).unwrap();
                fs::set_permissions(&other, fs::Permissions::from_mode(0o600)).unwrap();
                config["command"]["input_key_paths"] = json!([path, other]);
            }
            "hardlink" => {
                let alias = root.path().join("alias.key");
                fs::hard_link(&path, &alias).unwrap();
                config["command"]["input_key_paths"] = json!([path, alias]);
            }
            "public_key" => fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap(),
            "dispatch_key" => config["command"]["input_key_paths"] = json!([path]),
            "dispatch_fee" => config["command"]["fee_sat"] = json!(300),
            _ => unreachable!(),
        }
        let result = run(root.path(), &config);
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
        let stage = if mode.starts_with("dispatch") {
            "configuration"
        } else {
            "files_and_keys"
        };
        assert!(
            String::from_utf8_lossy(&result.stderr).contains(&format!("stage={stage}")),
            "{mode}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        let (revision, state) = source.load("trade").unwrap().unwrap();
        source.commit("trade", revision, &state, &[]).unwrap();
    }
}

#[cfg(not(feature = "regtest-fault-injection"))]
#[test]
fn export_fault_is_disabled_without_taking_over_the_writer() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    config["public_regtest_export_fault"] = json!({"phase":"after_write",
        "trade_id":"11".repeat(32),"checkpoint_digest":"22".repeat(32)});
    let output = run(root.path(), &config);
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).contains("stage=configuration"));
    let (revision, state) = source.load("trade").unwrap().unwrap();
    source.commit("trade", revision, &state, &[]).unwrap();
    assert!(!root.path().join("package.json").exists());
    assert!(!fs::read_dir(root.path()).unwrap().any(|p| p
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".purity-recovery-")));
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn export_publication_exits_leave_complete_ciphertext_and_exact_source_history() {
    use purity_swap_runtime::Action;
    for (phase, code) in [
        ("after_temp_create", 91),
        ("after_write", 92),
        ("after_file_sync", 93),
        ("after_publish", 94),
        ("after_directory_sync", 95),
    ] {
        let root = tempfile::tempdir().unwrap();
        let (mut config, mut source) = fixture(root.path());
        let trade = "11".repeat(32);
        let state = json!({"local_note":"private_marker_do_not_echo",
            "history":["funding", "refund", "cancel", "cpfp"], "local_backup_note":"private_marker_secret"});
        let action = Action {
            id: "notice".into(),
            payload: json!({"type":"NOTICE"}),
        };
        source
            .commit(&trade, 0, &state, std::slice::from_ref(&action))
            .unwrap();
        config["command"]["trade_id"] = json!(trade);
        let before = import_disk(&config);
        config["public_regtest_export_fault"] = json!({"phase":phase, "trade_id":trade,
            "checkpoint_digest":hex::encode(before["current"].as_array().unwrap().iter().map(|v|v.as_u64().unwrap() as u8).collect::<Vec<_>>())});
        let output = run(root.path(), &config);
        assert_eq!(
            output.status.code(),
            Some(code),
            "{phase}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.stderr.is_empty());
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stdout).unwrap(),
            json!({"fixture_export_exit":{"phase":phase}})
        );
        assert!(!String::from_utf8_lossy(&output.stdout).contains("private_marker"));
        let after = import_disk(&config);
        assert_eq!(after["epoch"], before["epoch"].as_u64().unwrap() + 1);
        assert_eq!(after["trades"], before["trades"]);
        assert_eq!(after["outbox"], before["outbox"]);
        assert_eq!(after["pending"], json!([]));
        let package = root.path().join("package.json");
        let published = matches!(phase, "after_publish" | "after_directory_sync");
        assert_eq!(package.exists(), published);
        let files = fs::read_dir(root.path())
            .unwrap()
            .filter_map(|p| {
                let p = p.unwrap().path();
                (p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(".purity-recovery-")
                    || p == package)
                    .then_some(p)
            })
            .collect::<Vec<_>>();
        assert!(!files.is_empty());
        for file in &files {
            assert_eq!(
                fs::metadata(file).unwrap().permissions().mode() & 0o777,
                0o600
            );
            let bytes = fs::read(file).unwrap();
            assert!(!String::from_utf8_lossy(&bytes).contains("private_marker"));
            if phase == "after_temp_create" {
                assert!(bytes.is_empty());
                continue;
            }
            assert_eq!(bytes.last(), Some(&b'\n'));
            let body: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(body["trade_id"], trade);
            assert_eq!(body["version"], "1");
            assert_eq!(body.as_object().unwrap().len(), 3);
            let dir = root.path().join(format!(
                "verify-{}",
                files.iter().position(|v| v == file).unwrap()
            ));
            fs::create_dir(&dir).unwrap();
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
            let mut recovered = Journal::create_guarded(
                &dir.join("journal.sqlite"),
                &[42; 32],
                SqliteCheckpointStore::open(&dir.join("checkpoint.sqlite")).unwrap(),
            )
            .unwrap();
            recovered.import_recovery(&body, &[57; 32]).unwrap();
            let (_, restored) = recovered.load(&trade).unwrap().unwrap();
            let mut expected = state.clone();
            expected["recovery_only"] = json!(true);
            expected["restored_revision"] = json!(1);
            expected["recovery_pending_actions"] = json!([action]);
            assert_eq!(restored, expected);
            assert!(recovered.pending(&trade).unwrap().is_empty());
        }
        let published_bytes = published.then(|| fs::read(&package).unwrap());
        config
            .as_object_mut()
            .unwrap()
            .remove("public_regtest_export_fault");
        let retry = run(root.path(), &config);
        assert_eq!(retry.status.code(), Some(if published { 1 } else { 0 }));
        let retry_disk = import_disk(&config);
        assert_eq!(
            retry_disk["epoch"],
            after["epoch"].as_u64().unwrap() + u64::from(!published)
        );
        assert_eq!(retry_disk["trades"], before["trades"]);
        assert_eq!(retry_disk["outbox"], before["outbox"]);
        if published {
            assert!(String::from_utf8_lossy(&retry.stderr).contains("stage=files_and_keys"));
            assert_eq!(fs::read(&package).unwrap(), published_bytes.unwrap());
        }
        let raw = fs::read(&package).unwrap();
        let fresh = root.path().join("imported");
        fs::create_dir(&fresh).unwrap();
        fs::set_permissions(&fresh, fs::Permissions::from_mode(0o700)).unwrap();
        let mut imported = config.clone();
        imported["journal_path"] = json!(fresh.join("journal.sqlite"));
        imported["checkpoint_path"] = json!(fresh.join("checkpoint.sqlite"));
        imported["command"] = json!({"operation":"import","package_path":package,"backup_key_path":root.path().join("backup.key")});
        let result = run(root.path(), &imported);
        assert!(
            result.status.success(),
            "{phase}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        let view: Value = serde_json::from_slice(&result.stdout).unwrap();
        assert_eq!(view["recovery_only"], true);
        assert_eq!(view["pending_count"], 0);
        assert_eq!(fs::read(&package).unwrap(), raw);
        assert_eq!(import_disk(&config), retry_disk);
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn export_fault_rejects_unbound_or_combined_scopes_before_writer_takeover() {
    for mode in [
        "digest",
        "trade",
        "upper",
        "key",
        "backup",
        "command",
        "command_trade",
        "phase",
        "extra",
        "writer",
        "import",
        "initialization",
        "authorization",
        "probe",
    ] {
        let root = tempfile::tempdir().unwrap();
        let (mut config, mut source) = fixture(root.path());
        let trade = "11".repeat(32);
        source
            .commit(&trade, 0, &json!({"local_note":"private_marker"}), &[])
            .unwrap();
        config["command"]["trade_id"] = json!(trade);
        let before = import_disk(&config);
        let digest = hex::encode(
            before["current"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u8)
                .collect::<Vec<_>>(),
        );
        config["public_regtest_export_fault"] =
            json!({"phase":"after_write","trade_id":trade,"checkpoint_digest":digest});
        match mode {
            "digest" => {
                config["public_regtest_export_fault"]["checkpoint_digest"] = json!("00".repeat(32))
            }
            "trade" => {
                config["public_regtest_export_fault"]["trade_id"] = json!("33".repeat(32));
                config["command"]["trade_id"] = json!("33".repeat(32));
            }
            "upper" => {
                config["public_regtest_export_fault"]["checkpoint_digest"] = json!("AB".repeat(32))
            }
            "key" => fs::write(root.path().join("journal.key"), [43; 32]).unwrap(),
            "backup" => fs::write(root.path().join("backup.key"), [58; 32]).unwrap(),
            "command" => config["command"] = json!({"operation":"inspect","trade_id":trade}),
            "command_trade" => config["command"]["trade_id"] = json!("33".repeat(32)),
            "phase" => config["public_regtest_export_fault"]["phase"] = json!("before_prepare"),
            "extra" => config["public_regtest_export_fault"]["approve"] = json!(true),
            "writer" => {
                config["public_regtest_writer_fault"] =
                    json!({"phase":"before_prepare","trade_id":trade,"checkpoint_digest":digest})
            }
            "probe" => {
                config["public_regtest_writer_probe"] =
                    json!({"trade_id":trade,"checkpoint_digest":digest,"pending_checkpoint":null})
            }
            "import" => {
                config["public_regtest_import_fault"] =
                    json!({"phase":"before_prepare","trade_id":trade,"package_sha256":digest})
            }
            "initialization" => {
                config["public_regtest_initialization_fault"] = json!({"phase":"before_checkpoint_open","trade_id":trade,"package_sha256":digest})
            }
            "authorization" => {
                config["public_regtest_recovery_fault"] = json!({"phase":"before_prepare","trade_id":trade,"checkpoint_digest":digest,"marker_path":root.path().join("marker"),"continue_path":root.path().join("continue")})
            }
            _ => unreachable!(),
        }
        let output = run(root.path(), &config);
        assert_eq!(output.status.code(), Some(1), "{mode}");
        assert!(output.stdout.is_empty(), "{mode}");
        assert_eq!(import_disk(&config), before, "{mode}");
        assert!(!root.path().join("package.json").exists());
        let (revision, state) = source.load(&trade).unwrap().unwrap();
        source.commit(&trade, revision, &state, &[]).unwrap();
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn concurrent_exporters_cannot_overwrite_the_winner_after_both_target_checks() {
    use std::io::Write;
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    let first = "11".repeat(32);
    let winner = "33".repeat(32);
    for (id, note) in [
        (&first, "private_marker_first"),
        (&winner, "private_marker_winner"),
    ] {
        source
            .commit(
                id,
                0,
                &json!({"local_note":note}),
                &[purity_swap_runtime::Action {
                    id: format!("notice-{id}"),
                    payload: json!({"type":"NOTICE"}),
                }],
            )
            .unwrap();
    }
    config["command"]["trade_id"] = json!(first);
    let before = import_disk(&config);
    let digest = hex::encode(
        before["current"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() as u8)
            .collect::<Vec<_>>(),
    );
    let marker = root.path().join("export-pause.json");
    let continuation = root.path().join("export-continue.json");
    config["public_regtest_export_fault"] = json!({"phase":"after_file_sync","trade_id":first,"checkpoint_digest":digest,
        "pause":{"fault_id":"22".repeat(32),"marker_path":marker,"continue_path":continuation}});
    let mut child = WriterChild::start(root.path(), "first-export", &config);
    let ready = child.next();
    let packet = json!({"operation":"recovery_export/v1","phase":"after_file_sync","trade_id":first,"checkpoint_digest":digest,"fault_id":"22".repeat(32)});
    assert_eq!(ready, json!({"fixture_export_pause":packet}));
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&marker).unwrap()).unwrap(),
        packet
    );
    assert_eq!(
        fs::metadata(&marker).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(!root.path().join("package.json").exists());
    assert!(child.child.try_wait().unwrap().is_none());
    let paused = import_disk(&config);
    assert_eq!(paused["epoch"], before["epoch"].as_u64().unwrap() + 1);
    assert_eq!(paused["trades"], before["trades"]);
    assert_eq!(paused["outbox"], before["outbox"]);
    let mut winning = config.clone();
    winning
        .as_object_mut()
        .unwrap()
        .remove("public_regtest_export_fault");
    winning["command"]["trade_id"] = json!(winner);
    let published = run(root.path(), &winning);
    assert!(
        published.status.success(),
        "{}",
        String::from_utf8_lossy(&published.stderr)
    );
    assert!(!String::from_utf8_lossy(&published.stdout).contains("private_marker"));
    let package = root.path().join("package.json");
    let bytes = fs::read(&package).unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["trade_id"], winner);
    assert_eq!(
        fs::metadata(&package).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let won = import_disk(&winning);
    assert_eq!(won["epoch"], paused["epoch"].as_u64().unwrap() + 1);
    assert_eq!(won["trades"], before["trades"]);
    assert_eq!(won["outbox"], before["outbox"]);
    let mut resume = tempfile::NamedTempFile::new_in(root.path()).unwrap();
    resume
        .write_all(&serde_json::to_vec(&packet).unwrap())
        .unwrap();
    resume.as_file().sync_all().unwrap();
    resume.persist_noclobber(&continuation).unwrap();
    let (code, lines, error) = child.finish();
    assert_eq!(code, 1);
    assert!(lines.is_empty());
    assert!(error.contains("stage=export"));
    assert!(!error.contains("private_marker"));
    assert_eq!(fs::read(&package).unwrap(), bytes);
    assert_eq!(import_disk(&winning), won);
    assert!(!fs::read_dir(root.path()).unwrap().any(|p| p
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".purity-recovery-")));
    let mut imported = target(root.path(), &winning);
    let result = run(root.path(), &imported);
    assert!(result.status.success());
    let recovered = Journal::open_guarded(
        &root.path().join("restored.sqlite"),
        &[42; 32],
        SqliteCheckpointStore::open(&root.path().join("restored-checkpoint.sqlite")).unwrap(),
    )
    .unwrap();
    assert!(recovered.load(&first).unwrap().is_none());
    let (_, state) = recovered.load(&winner).unwrap().unwrap();
    assert_eq!(state["local_note"], "private_marker_winner");
    assert_eq!(state["recovery_only"], true);
    assert!(recovered.pending(&winner).unwrap().is_empty());
    imported["command"] = json!({"operation":"inspect","trade_id":winner});
    assert!(run(root.path(), &imported).status.success());
    assert_eq!(fs::read(&package).unwrap(), bytes);
    assert_eq!(import_disk(&winning), won);
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn invalid_export_pause_scopes_do_not_change_writer_or_storage() {
    for mode in [
        "phase",
        "same",
        "journal",
        "checkpoint",
        "key",
        "config",
        "relative",
        "outside",
        "marker_exists",
        "continue_exists",
        "symlink",
        "public_dir",
        "extra",
        "id",
    ] {
        let root = tempfile::tempdir().unwrap();
        let (mut config, mut source) = fixture(root.path());
        let trade = "11".repeat(32);
        source
            .commit(&trade, 0, &json!({"local_note":"private_marker"}), &[])
            .unwrap();
        config["command"]["trade_id"] = json!(trade);
        let before = import_disk(&config);
        let digest = hex::encode(
            before["current"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u8)
                .collect::<Vec<_>>(),
        );
        let marker = root.path().join("marker.json");
        let continuation = root.path().join("continue.json");
        config["public_regtest_export_fault"] = json!({"phase":"after_file_sync","trade_id":trade,"checkpoint_digest":digest,
          "pause":{"fault_id":"22".repeat(32),"marker_path":marker,"continue_path":continuation}});
        match mode {
            "phase" => config["public_regtest_export_fault"]["phase"] = json!("after_write"),
            "same" => {
                config["public_regtest_export_fault"]["pause"]["continue_path"] = json!(marker)
            }
            "journal" => {
                config["public_regtest_export_fault"]["pause"]["marker_path"] =
                    config["journal_path"].clone()
            }
            "checkpoint" => {
                config["public_regtest_export_fault"]["pause"]["marker_path"] =
                    config["checkpoint_path"].clone()
            }
            "key" => {
                config["public_regtest_export_fault"]["pause"]["marker_path"] =
                    config["journal_key_path"].clone()
            }
            "config" => {
                config["public_regtest_export_fault"]["pause"]["marker_path"] =
                    json!(root.path().join("config.json"))
            }
            "relative" => {
                config["public_regtest_export_fault"]["pause"]["marker_path"] = json!("marker.json")
            }
            "outside" => {
                config["public_regtest_export_fault"]["pause"]["marker_path"] =
                    json!(root.path().parent().unwrap().join("outside-marker.json"))
            }
            "marker_exists" => fs::write(&marker, b"{}").unwrap(),
            "continue_exists" => fs::write(&continuation, b"{}").unwrap(),
            "symlink" => symlink(root.path().join("backup.key"), &marker).unwrap(),
            "public_dir" => {
                fs::set_permissions(root.path(), fs::Permissions::from_mode(0o755)).unwrap()
            }
            "extra" => config["public_regtest_export_fault"]["pause"]["approve"] = json!(true),
            "id" => {
                config["public_regtest_export_fault"]["pause"]["fault_id"] = json!("AB".repeat(32))
            }
            _ => unreachable!(),
        }
        let result = run(root.path(), &config);
        assert_eq!(result.status.code(), Some(1), "{mode}");
        assert!(result.stdout.is_empty(), "{mode}");
        assert_eq!(import_disk(&config), before, "{mode}");
        assert!(!root.path().join("package.json").exists());
        let (revision, state) = source.load(&trade).unwrap().unwrap();
        source.commit(&trade, revision, &state, &[]).unwrap();
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn malformed_export_resume_never_publishes_or_changes_source_history() {
    use std::io::Write;
    for mode in ["wrong_packet", "malformed", "nonprivate"] {
        let root = tempfile::tempdir().unwrap();
        let (mut config, mut source) = fixture(root.path());
        let trade = "11".repeat(32);
        source
            .commit(&trade, 0, &json!({"local_note":"private_marker"}), &[])
            .unwrap();
        config["command"]["trade_id"] = json!(trade);
        let before = import_disk(&config);
        let digest = hex::encode(
            before["current"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u8)
                .collect::<Vec<_>>(),
        );
        let continuation = root.path().join("continue.json");
        config["public_regtest_export_fault"] = json!({"phase":"after_file_sync","trade_id":trade,"checkpoint_digest":digest,
          "pause":{"fault_id":"22".repeat(32),"marker_path":root.path().join("marker.json"),"continue_path":continuation}});
        let mut child = WriterChild::start(root.path(), "paused-export", &config);
        let ready = child.next();
        let paused = import_disk(&config);
        let mut packet = ready["fixture_export_pause"].clone();
        if mode == "wrong_packet" {
            packet["fault_id"] = json!("33".repeat(32));
        }
        let mut file = tempfile::NamedTempFile::new_in(root.path()).unwrap();
        file.write_all(&if mode == "malformed" {
            b"{".to_vec()
        } else {
            serde_json::to_vec(&packet).unwrap()
        })
        .unwrap();
        file.as_file().sync_all().unwrap();
        if mode == "nonprivate" {
            fs::set_permissions(file.path(), fs::Permissions::from_mode(0o644)).unwrap();
        }
        file.persist_noclobber(&continuation).unwrap();
        let (code, lines, error) = child.finish();
        assert_eq!(code, 1, "{mode}");
        assert!(lines.is_empty());
        assert!(error.contains("stage=export"));
        assert!(!root.path().join("package.json").exists());
        assert_eq!(import_disk(&config), paused);
        assert_eq!(paused["trades"], before["trades"]);
        assert_eq!(paused["outbox"], before["outbox"]);
    }
}

#[test]
fn protective_redeem_dispatch_checks_policy_and_forbids_overrides_before_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (mut config, mut source) = fixture(root.path());
    let mut command = emergency(
        root.path(),
        "emergency_first_redeem_refund_replacement_dispatch",
    );
    command["min_fee_increment_sat"] = json!(100);
    for (field, value, stage) in [
        ("max_fee_sat", json!(1000), "electrum_conflict_policy"),
        ("max_fee_sat", json!(0), "files_and_keys"),
        ("max_fee_sat", json!(1.5), "configuration"),
        ("min_fee_increment_sat", json!(0), "files_and_keys"),
        ("min_fee_increment_sat", json!(1001), "files_and_keys"),
        ("min_fee_increment_sat", json!("100"), "configuration"),
        ("secret_path", json!("private"), "configuration"),
        ("redeem_key_path", json!("private"), "configuration"),
        ("raw_hex", json!("private"), "configuration"),
        ("role", json!("Initiator"), "configuration"),
        ("outpoint", json!("private"), "configuration"),
        ("destination", json!("private"), "configuration"),
    ] {
        let before = source.load("trade").unwrap();
        config["command"] = command.clone();
        config["command"][field] = value;
        let output = run(root.path(), &config);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(&format!("stage={stage}")),
            "{field}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(source.load("trade").unwrap(), before);
        let (revision, state) = before.clone().unwrap();
        source.commit("trade", revision, &state, &[]).unwrap();
    }
}
