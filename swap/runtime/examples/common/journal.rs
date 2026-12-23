use purity_swap_runtime::{CheckpointStore, Journal, PendingCheckpoint, SqliteCheckpointStore};
use serde_json::Value;
use std::path::Path;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

#[derive(Clone, Copy, PartialEq)]
enum ExitPhase {
    BeforePrepare,
    AfterPrepare,
    AfterStateCommit,
    AfterFinish,
}

impl ExitPhase {
    fn name(self) -> &'static str {
        match self {
            Self::BeforePrepare => "before_prepare",
            Self::AfterPrepare => "after_prepare",
            Self::AfterStateCommit => "after_state_commit",
            Self::AfterFinish => "after_finish",
        }
    }
}

struct ExitAtCheckpoint {
    inner: SqliteCheckpointStore,
    armed: Arc<AtomicUsize>,
    phase: ExitPhase,
    ordinal: usize,
    explicit_phase: bool,
}

impl ExitAtCheckpoint {
    fn exit_at(&self, phase: ExitPhase) {
        if self.phase == phase
            && self
                .armed
                .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |remaining| {
                    remaining.checked_sub(1)
                })
                == Ok(1)
        {
            if self.explicit_phase {
                use std::io::Write;
                println!(
                    "{}",
                    serde_json::json!({"fixture_checkpoint_exit":{
                        "phase":phase.name(),"ordinal":self.ordinal}})
                );
                std::io::stdout().flush().expect("fixture marker flush");
            }
            std::process::exit(match phase {
                ExitPhase::BeforePrepare => 81,
                ExitPhase::AfterPrepare => 83,
                ExitPhase::AfterStateCommit => 82,
                ExitPhase::AfterFinish => 84,
            });
        }
    }
}

impl CheckpointStore for ExitAtCheckpoint {
    fn current(&self) -> Result<Option<[u8; 32]>, purity_swap_runtime::Error> {
        self.inner.current()
    }

    fn compare_and_swap(
        &mut self,
        expected: Option<[u8; 32]>,
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.compare_and_swap(expected, next)
    }

    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, purity_swap_runtime::Error> {
        self.inner.pending_checkpoint()
    }

    fn begin_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.exit_at(ExitPhase::BeforePrepare);
        self.inner.begin_checkpoint(expected, next)?;
        self.exit_at(ExitPhase::AfterPrepare);
        Ok(())
    }

    fn finish_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.exit_at(ExitPhase::AfterStateCommit);
        self.inner.finish_checkpoint(expected, next)?;
        self.exit_at(ExitPhase::AfterFinish);
        Ok(())
    }

    fn abort_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.abort_checkpoint(expected, next)
    }
}

pub fn open(
    request: &Value,
    path: &Path,
    create: bool,
) -> Result<Journal, Box<dyn std::error::Error>> {
    let key = match request.get("public_fixture_journal_key_byte") {
        None => [42u8; 32],
        Some(value) => {
            [value
                .as_u64()
                .filter(|byte| matches!(byte, 41 | 42))
                .ok_or("invalid public fixture journal key selector")? as u8; 32]
        }
    };
    open_with_public_key(request, path, create, &key)
}

pub fn open_with_public_key(
    request: &Value,
    path: &Path,
    create: bool,
    key: &[u8; 32],
) -> Result<Journal, Box<dyn std::error::Error>> {
    if ![41, 42, 43].iter().any(|byte| key == &[*byte; 32]) {
        return Err("public fixture key required".into());
    }
    let phase = match request.get("checkpoint_exit_phase") {
        None => ExitPhase::AfterStateCommit,
        Some(Value::String(name)) => match name.as_str() {
            "before_prepare" => ExitPhase::BeforePrepare,
            "after_prepare" => ExitPhase::AfterPrepare,
            "after_state_commit" => ExitPhase::AfterStateCommit,
            "after_finish" => ExitPhase::AfterFinish,
            _ => return Err("invalid fixture checkpoint exit phase".into()),
        },
        Some(_) => return Err("invalid fixture checkpoint exit phase".into()),
    };
    if request.get("checkpoint_exit_phase").is_some()
        && (request.get("checkpoint_path").is_none()
            || (request.get("crash_after_state_commit_count").is_none()
                && request["crash_after_state_commit_once"] != true))
    {
        return Err("fixture checkpoint exit phase requires a guarded crash request".into());
    }
    match request.get("checkpoint_path") {
        None => Ok(Journal::open(path, key)?),
        Some(value) => {
            let checkpoint = Path::new(value.as_str().ok_or("invalid checkpoint path")?);
            let crash_count = if let Some(value) = request.get("crash_after_state_commit_count") {
                Some(
                    value
                        .as_u64()
                        .filter(|count| (1..=3).contains(count))
                        .ok_or("fixture commit crash count must be 1..3")?
                        as usize,
                )
            } else if request["crash_after_state_commit_once"] == true {
                Some(1)
            } else {
                None
            };
            if let Some(crash_count) = crash_count {
                if create || !path.exists() || !checkpoint.is_file() {
                    return Err("checkpoint crash requires an existing guarded journal".into());
                }
                let armed = Arc::new(AtomicUsize::new(0));
                let journal = Journal::open_guarded(
                    path,
                    key,
                    ExitAtCheckpoint {
                        inner: SqliteCheckpointStore::open(checkpoint)?,
                        armed: armed.clone(),
                        phase,
                        ordinal: crash_count,
                        explicit_phase: request.get("checkpoint_exit_phase").is_some(),
                    },
                )?;
                armed.store(crash_count, Ordering::SeqCst);
                return Ok(journal);
            }
            if create && !path.exists() {
                return Ok(Journal::create_guarded(
                    path,
                    key,
                    SqliteCheckpointStore::open(checkpoint)?,
                )?);
            }
            if !checkpoint.is_file() {
                return Err("checkpoint missing".into());
            }
            Ok(Journal::open_guarded(
                path,
                key,
                SqliteCheckpointStore::open(checkpoint)?,
            )?)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use purity_swap_runtime::Action;
    use rusqlite::{Connection, OpenFlags};
    use serde_json::json;
    use std::process::Command;

    #[test]
    fn checkpoint_child() {
        let Ok(root) = std::env::var("PURITY_RECEIPT_CHECKPOINT_CHILD_ROOT") else {
            return;
        };
        let phase = std::env::var("PURITY_RECEIPT_CHECKPOINT_CHILD_PHASE").unwrap();
        let byte: u8 = std::env::var("PURITY_RECEIPT_CHECKPOINT_CHILD_KEY")
            .unwrap()
            .parse()
            .unwrap();
        let operation = std::env::var("PURITY_RECEIPT_CHECKPOINT_CHILD_OPERATION").unwrap();
        let root = Path::new(&root);
        let request = json!({"checkpoint_path":root.join("checkpoint"),
            "checkpoint_exit_phase":phase,
            "crash_after_state_commit_once":true});
        let mut journal = if byte == 43 {
            open_with_public_key(&request, &root.join("journal"), false, &[byte; 32]).unwrap()
        } else {
            let mut request = request;
            request["public_fixture_journal_key_byte"] = json!(byte);
            open(&request, &root.join("journal"), false).unwrap()
        };
        if operation == "ack" {
            journal.ack("fixture", "action").unwrap();
        } else {
            journal
                .commit("fixture", 1, &json!({"fixture":1}), &[])
                .unwrap();
        }
        panic!("checkpoint exit not reached");
    }

    #[test]
    fn guarded_fixture_exits_preserve_exact_commit_and_ack_edges() {
        for key in [41, 42, 43] {
            for operation in ["commit", "ack"] {
                for (phase, code) in [
                    ("before_prepare", 81),
                    ("after_prepare", 83),
                    ("after_state_commit", 82),
                    ("after_finish", 84),
                ] {
                    let dir = tempfile::tempdir().unwrap();
                    let path = dir.path().join("journal");
                    let checkpoint = dir.path().join("checkpoint");
                    let mut journal = Journal::create_guarded(
                        &path,
                        &[key; 32],
                        SqliteCheckpointStore::open(&checkpoint).unwrap(),
                    )
                    .unwrap();
                    journal
                        .commit(
                            "fixture",
                            0,
                            &json!({"fixture":0}),
                            &[Action {
                                id: "action".into(),
                                payload: json!({"type":"FIXTURE"}),
                            }],
                        )
                        .unwrap();
                    drop(journal);
                    let output = Command::new(std::env::current_exe().unwrap())
                        .args([
                            "--exact",
                            "fixture_journal::tests::checkpoint_child",
                            "--nocapture",
                        ])
                        .env("PURITY_RECEIPT_CHECKPOINT_CHILD_ROOT", dir.path())
                        .env("PURITY_RECEIPT_CHECKPOINT_CHILD_PHASE", phase)
                        .env("PURITY_RECEIPT_CHECKPOINT_CHILD_KEY", key.to_string())
                        .env("PURITY_RECEIPT_CHECKPOINT_CHILD_OPERATION", operation)
                        .output()
                        .unwrap();
                    assert_eq!(
                        output.status.code(),
                        Some(code),
                        "{key} {operation} {phase}"
                    );
                    let stdout = String::from_utf8(output.stdout).unwrap();
                    let marker: Value = serde_json::from_str(
                        stdout.lines().find(|line| line.starts_with("{")).unwrap(),
                    )
                    .unwrap();
                    assert_eq!(
                        marker,
                        json!({"fixture_checkpoint_exit":{"phase":phase,"ordinal":1}})
                    );
                    let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                        .unwrap();
                    let epoch: i64 = db
                        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |r| {
                            r.get(0)
                        })
                        .unwrap();
                    let revision: u64 = db
                        .query_row("SELECT revision FROM trades WHERE id='fixture'", [], |r| {
                            r.get(0)
                        })
                        .unwrap();
                    let sent: bool = db
                        .query_row(
                            "SELECT sent FROM outbox WHERE trade='fixture' AND id='action'",
                            [],
                            |r| r.get(0),
                        )
                        .unwrap();
                    drop(db);
                    assert_eq!(epoch, 2, "injection must not interrupt writer takeover");
                    let committed = matches!(phase, "after_state_commit" | "after_finish");
                    assert_eq!(revision, 1 + u64::from(committed && operation == "commit"));
                    assert_eq!(sent, committed && operation == "ack");
                    let store = SqliteCheckpointStore::open(&checkpoint).unwrap();
                    let pending = store.pending_checkpoint().unwrap();
                    assert_eq!(
                        pending.is_some(),
                        matches!(phase, "after_prepare" | "after_state_commit")
                    );
                    if let Some((previous, next)) = pending {
                        assert_eq!(store.current().unwrap(), Some(previous));
                        assert_ne!(previous, next);
                    }
                    drop(store);
                    let rows = || {
                        let db =
                            Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                                .unwrap();
                        db.query_row(
                            "SELECT w.epoch,t.revision,t.state,o.sent,o.payload,g.mode
                             FROM writer_fence w,trades t,outbox o,journal_guard g
                             WHERE w.id=1 AND t.id='fixture' AND o.trade='fixture' AND o.id='action' AND g.id=1",
                            [], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,u64>(1)?,
                                r.get::<_,String>(2)?,r.get::<_,bool>(3)?,
                                r.get::<_,String>(4)?,r.get::<_,String>(5)?))).unwrap()
                    };
                    let before = rows();
                    let checkpoint_bytes = std::fs::read(&checkpoint).unwrap();
                    let result = Journal::open_guarded(
                        &path,
                        &[key; 32],
                        SqliteCheckpointStore::open(&checkpoint).unwrap(),
                    );
                    if phase == "after_prepare" {
                        assert!(result.is_err());
                        assert!(before == rows(), "ambiguous reopen changed persisted rows");
                        assert!(
                            checkpoint_bytes == std::fs::read(&checkpoint).unwrap(),
                            "ambiguous reopen changed checkpoint"
                        );
                    } else {
                        let journal = result.unwrap();
                        assert_eq!(
                            journal.load("fixture").unwrap().unwrap(),
                            (
                                revision,
                                json!({"fixture":u64::from(committed&&operation=="commit")})
                            )
                        );
                        assert_eq!(
                            journal.has_unacked_action("fixture", "action").unwrap(),
                            !sent
                        );
                        assert_eq!(
                            SqliteCheckpointStore::open(&checkpoint)
                                .unwrap()
                                .pending_checkpoint()
                                .unwrap(),
                            None
                        );
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod key_tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn legacy_selector_remains_restricted_and_direct_key_rejects_unknown_keys() {
        let dir = tempfile::tempdir().unwrap();
        for selector in [json!(40), json!(43), json!("42"), json!(null)] {
            assert!(open(
                &json!({"public_fixture_journal_key_byte":selector}),
                &dir.path().join("journal"),
                false
            )
            .is_err());
        }
        for key in [40, 44] {
            assert!(open_with_public_key(
                &json!({}),
                &dir.path().join("journal"),
                false,
                &[key; 32]
            )
            .is_err());
        }
        assert!(!dir.path().join("journal").exists());
    }
}
