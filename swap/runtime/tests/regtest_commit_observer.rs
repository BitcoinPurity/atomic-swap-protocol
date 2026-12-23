#![cfg(feature = "regtest-fault-injection")]
use purity_swap_runtime::{
    CheckpointStore, Error, Journal, PendingCheckpoint, SqliteCheckpointStore,
};
use serde_json::json;
use std::sync::{Arc, Mutex};

type CommitObservation = (String, u64, Vec<String>, Vec<String>);

struct Observer {
    inner: SqliteCheckpointStore,
    seen: Arc<Mutex<Vec<CommitObservation>>>,
}
impl CheckpointStore for Observer {
    fn current(&self) -> Result<Option<[u8; 32]>, Error> {
        self.inner.current()
    }
    fn compare_and_swap(&mut self, e: Option<[u8; 32]>, n: [u8; 32]) -> Result<(), Error> {
        self.inner.compare_and_swap(e, n)
    }
    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, Error> {
        self.inner.pending_checkpoint()
    }
    fn begin_checkpoint(&mut self, e: [u8; 32], n: [u8; 32]) -> Result<(), Error> {
        self.inner.begin_checkpoint(e, n)
    }
    fn finish_checkpoint(&mut self, e: [u8; 32], n: [u8; 32]) -> Result<(), Error> {
        self.inner.finish_checkpoint(e, n)
    }
    fn abort_checkpoint(&mut self, e: [u8; 32], n: [u8; 32]) -> Result<(), Error> {
        self.inner.abort_checkpoint(e, n)
    }
    fn before_regtest_commit(
        &mut self,
        id: &str,
        revision: u64,
        fields: &[String],
        actions: &[&str],
    ) -> Result<(), Error> {
        self.seen.lock().unwrap().push((
            id.into(),
            revision,
            fields.to_vec(),
            actions.iter().map(|v| (*v).into()).collect(),
        ));
        if fields.iter().any(|v| v == "refused") {
            Err(Error::Conflict)
        } else {
            Ok(())
        }
    }
}
#[test]
fn observer_has_only_changed_field_names_after_validation_and_can_refuse_before_checkpoint() {
    let root = tempfile::tempdir().unwrap();
    let seen: Arc<Mutex<Vec<CommitObservation>>> = Arc::new(Mutex::new(Vec::new()));
    let store = Observer {
        inner: SqliteCheckpointStore::open(&root.path().join("pin.sqlite")).unwrap(),
        seen: seen.clone(),
    };
    let mut journal =
        Journal::create_guarded(&root.path().join("journal.sqlite"), &[41; 32], store).unwrap();
    journal
        .commit("draft", 0, &json!({"counter":1}), &[])
        .unwrap();
    journal
        .commit("draft", 1, &json!({"counter":2,"flag":true}), &[])
        .unwrap();
    assert_eq!(
        *seen.lock().unwrap(),
        vec![
            ("draft".into(), 0, vec!["counter".into()], vec![]),
            (
                "draft".into(),
                1,
                vec!["counter".into(), "flag".into()],
                vec![]
            )
        ]
    );
    let before = journal.load("draft").unwrap();
    assert!(journal
        .commit("draft", 1, &json!({"counter":3}), &[])
        .is_err());
    assert!(journal
        .commit("draft", 2, &json!({"secret_exposure_possible":true}), &[])
        .is_err());
    assert_eq!(seen.lock().unwrap().len(), 2);
    assert!(journal
        .commit(
            "draft",
            2,
            &json!({"counter":2,"flag":true,"refused":true}),
            &[]
        )
        .is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
    journal
        .commit("draft", 2, &json!({"counter":3,"flag":true}), &[])
        .unwrap();
    assert_eq!(seen.lock().unwrap().len(), 4);
}
