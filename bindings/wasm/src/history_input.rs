use serde_json::Value;
use std::borrow::Cow;
use wasm_bindgen::JsValue;

pub(super) enum HistoryInput<'a> {
    Raw(&'a str),
    Parsed(&'a Value),
}
impl<'a> HistoryInput<'a> {
    pub(super) fn read(
        self,
        parse: impl FnOnce(&str) -> Result<Value, JsValue>,
    ) -> Result<Cow<'a, Value>, JsValue> {
        match self {
            Self::Raw(raw) => parse(raw).map(Cow::Owned),
            Self::Parsed(value) => Ok(Cow::Borrowed(value)),
        }
    }
}

pub(super) struct VerifiedBaseHistory<'a> {
    agreements: Option<&'a crate::transactions::AgreementScope>,
    snapshot: &'a Value,
    revision: String,
    epoch: String,
}
impl<'a> VerifiedBaseHistory<'a> {
    pub(super) fn new_with_agreements(
        snapshot: &'a Value,
        revision: &str,
        epoch: &str,
        agreements: Option<&'a crate::transactions::AgreementScope>,
    ) -> Result<Self, JsValue> {
        crate::control_history::validate_with_agreements(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
            agreements,
        )?;
        crate::private_history::validate_with_agreements(
            HistoryInput::Parsed(snapshot),
            revision,
            epoch,
            agreements,
        )?;
        Ok(Self {
            agreements,
            snapshot,
            revision: revision.into(),
            epoch: epoch.into(),
        })
    }
    pub(super) fn agreements(&self) -> Option<&crate::transactions::AgreementScope> {
        self.agreements
    }
    pub(super) fn matches(&self, snapshot: &Value, revision: &str, epoch: &str) -> bool {
        std::ptr::eq(self.snapshot, snapshot) && self.revision == revision && self.epoch == epoch
    }
}

pub(super) struct HistorySummary<'a> {
    snapshot: Cow<'a, Value>,
    summary: Value,
    domain: &'static str,
    field: &'static str,
    bindings: Value,
}
impl<'a> HistorySummary<'a> {
    pub(super) fn new(
        snapshot: Cow<'a, Value>,
        summary: Value,
        domain: &'static str,
        field: &'static str,
        bindings: Value,
    ) -> Self {
        Self {
            snapshot,
            summary,
            domain,
            field,
            bindings,
        }
    }
    // Input checks have already completed; this only constructs the public output digest.
    pub(super) fn finish(mut self, invalid: impl FnOnce() -> JsValue) -> Result<String, JsValue> {
        #[cfg(test)]
        note_summary();
        self.bindings["snapshot"] = self.snapshot.into_owned();
        let digest = purity_wire::digest(self.domain, &self.bindings).map_err(|_| invalid())?;
        self.summary[self.field] = Value::String(digest);
        Ok(self.summary.to_string())
    }
}

#[cfg(test)]
pub(super) use tests::{note_base_validation, note_parse, note_summary};

#[cfg(test)]
mod tests {
    use serde_json::Value;

    std::thread_local! {
        static WATCHED: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
        static PARSES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
        static SUMMARIES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
        static BASE_CHECKS: std::cell::Cell<(usize, usize)> = const { std::cell::Cell::new((0, 0)) };
    }

    pub(crate) fn note_parse(raw: &str) {
        if WATCHED.with_borrow(|watched| watched.as_deref() == Some(raw)) {
            PARSES.set(PARSES.get() + 1);
        }
    }

    pub(crate) fn note_summary() {
        SUMMARIES.set(SUMMARIES.get() + 1);
    }

    pub(crate) fn note_base_validation(control: bool) {
        let (c, p) = BASE_CHECKS.get();
        BASE_CHECKS.set((c + usize::from(control), p + usize::from(!control)));
    }

    fn dependency_cases() -> Vec<Value> {
        serde_json::from_str::<Value>(include_str!(
            "../../../test-vectors/history-dependencies.json"
        ))
        .unwrap()["cases"]
            .as_array()
            .unwrap()
            .clone()
    }

    fn dependency_snapshot(case: &Value) -> Value {
        let mut snapshot = case["snapshot_without_demo_hpke_key"].clone();
        let number = case["local_demo_hpke_key_number"].as_u64().unwrap();
        snapshot["private_material"]["negotiation_keys"] =
            serde_json::json!({"encryption_key_hex":format!("{number:064x}")});
        snapshot
    }

    #[test]
    fn verified_base_history_binds_the_exact_borrowed_object_and_counters() {
        for case in dependency_cases() {
            let snapshot = dependency_snapshot(&case);
            let revision = case["revision"].as_str().unwrap();
            let epoch = case["epoch"].as_str().unwrap();
            let base =
                super::VerifiedBaseHistory::new_with_agreements(&snapshot, revision, epoch, None)
                    .unwrap();
            assert!(base.matches(&snapshot, revision, epoch));
            assert!(!base.matches(&snapshot.clone(), revision, epoch));
            let next_revision = (revision.parse::<u64>().unwrap() + 1).to_string();
            let next_epoch = (epoch.parse::<u64>().unwrap() + 1).to_string();
            assert!(!base.matches(&snapshot, &next_revision, epoch));
            assert!(!base.matches(&snapshot, revision, &next_epoch));
            let mut different_context = snapshot.clone();
            different_context["private_material"]["signed_context_json"] = "{}".into();
            assert!(!base.matches(&different_context, revision, epoch));
        }
    }

    #[test]
    fn composite_receipt_history_checks_each_base_dependency_once_per_call() {
        for case in dependency_cases() {
            let snapshot = dependency_snapshot(&case);
            BASE_CHECKS.set((0, 0));
            for count in 1..=2 {
                crate::cancellation_source::validate_histories(
                    &snapshot,
                    case["revision"].as_str().unwrap(),
                    case["epoch"].as_str().unwrap(),
                    true,
                )
                .unwrap();
                assert_eq!(BASE_CHECKS.get(), (count, count), "{}", case["id"]);
            }
        }
    }

    #[test]
    fn independent_populated_receipt_calls_revalidate_and_keep_original_results() {
        type Validator = fn(&str, &str, &str) -> Result<String, wasm_bindgen::JsValue>;
        let validators: [(&str, Validator); 2] = [
            (
                "validate_browser_peer_receipt_history",
                crate::receipt_intake::validate_browser_peer_receipt_history,
            ),
            (
                "validate_browser_public_receipt_signature_history",
                crate::public_receipt_signature::validate_browser_public_receipt_signature_history,
            ),
        ];
        for case in dependency_cases() {
            let raw = dependency_snapshot(&case).to_string();
            for (name, validate) in validators {
                BASE_CHECKS.set((0, 0));
                for count in 1..=2 {
                    assert_eq!(
                        validate(
                            &raw,
                            case["revision"].as_str().unwrap(),
                            case["epoch"].as_str().unwrap()
                        )
                        .unwrap(),
                        case["summaries"][name].as_str().unwrap()
                    );
                    assert_eq!(BASE_CHECKS.get(), (count, count));
                }
            }
        }
    }

    fn cases() -> Vec<Value> {
        serde_json::from_str::<Value>(include_str!(
            "../../../test-vectors/historical-exposures.json"
        ))
        .unwrap()["cases"]
            .as_array()
            .unwrap()
            .clone()
    }
    fn watch(raw: &str) {
        WATCHED.with_borrow_mut(|value| *value = Some(raw.into()));
        PARSES.set(0);
        SUMMARIES.set(0);
    }

    #[test]
    fn complete_history_dispatch_reuses_its_already_parsed_snapshot() {
        for case in cases() {
            let raw = case["marker_snapshot_json"].as_str().unwrap();
            let snapshot = purity_wire::parse_archive_strict(raw.as_bytes()).unwrap();
            watch(raw);
            crate::cancellation_source::validate_histories(
                &snapshot,
                case["revision"].as_str().unwrap(),
                case["epoch"].as_str().unwrap(),
                true,
            )
            .unwrap();
            assert_eq!(PARSES.get(), 0, "{}", case["id"]);
            assert_eq!(SUMMARIES.get(), 0, "{}", case["id"]);
        }
    }

    #[test]
    fn receipt_history_validation_defers_only_its_unused_output_digests() {
        let reference: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/history-snapshot-parsing.json"
        ))
        .unwrap();
        for case in cases() {
            let raw = case["marker_snapshot_json"].as_str().unwrap();
            let snapshot = purity_wire::parse_archive_strict(raw.as_bytes()).unwrap();
            let revision = case["revision"].as_str().unwrap();
            let epoch = case["epoch"].as_str().unwrap();
            let original = reference["cases"]
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["id"] == case["id"])
                .unwrap();
            watch(raw);
            let input = || super::HistoryInput::Parsed(&snapshot);
            let results = [
                (
                    "validate_browser_local_receipt_history",
                    crate::local_receipt::validate_history(input(), revision, epoch),
                ),
                (
                    "validate_browser_peer_receipt_history",
                    crate::receipt_intake::validate_history(input(), revision, epoch),
                ),
                (
                    "validate_browser_public_receipt_signature_history",
                    crate::public_receipt_signature::validate_history(input(), revision, epoch),
                ),
                (
                    "validate_browser_public_receipt_publication_history",
                    crate::public_receipt_publication::validate_history(input(), revision, epoch),
                ),
                (
                    "validate_browser_peer_public_receipt_history",
                    crate::peer_public_receipt::validate_history(input(), revision, epoch),
                ),
            ];
            assert_eq!(PARSES.get(), 0);
            assert_eq!(SUMMARIES.get(), 0);
            for (index, (name, result)) in results.into_iter().enumerate() {
                let summary = result
                    .unwrap()
                    .finish(|| panic!("valid original summary required"))
                    .unwrap();
                assert_eq!(
                    summary,
                    original["receipt_summaries"][name].as_str().unwrap()
                );
                assert_eq!(SUMMARIES.get(), index + 1);
            }
        }
    }

    #[test]
    fn independent_public_history_entries_parse_each_call_and_keep_original_bytes() {
        type Validator = fn(&str, &str, &str) -> Result<String, wasm_bindgen::JsValue>;
        let functions: [(&str, Validator); 4] = [
            (
                "validate_browser_control_history",
                crate::control_history::validate_browser_control_history,
            ),
            (
                "validate_browser_private_history",
                crate::private_history::validate_browser_private_history,
            ),
            (
                "validate_browser_funding_history",
                crate::funding_history::validate_browser_funding_history,
            ),
            (
                "validate_browser_first_reveal_history",
                crate::reveal_history::validate_browser_first_reveal_history,
            ),
        ];
        let reference: Value = serde_json::from_str(include_str!(
            "../../../test-vectors/history-snapshot-parsing.json"
        ))
        .unwrap();
        for case in cases() {
            let original = reference["cases"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["id"] == case["id"])
                .unwrap();
            let raw = case["marker_snapshot_json"].as_str().unwrap();
            for (name, validate) in functions {
                watch(raw);
                for expected in 1..=2 {
                    let result = validate(
                        raw,
                        case["revision"].as_str().unwrap(),
                        case["epoch"].as_str().unwrap(),
                    )
                    .unwrap();
                    assert_eq!(result, original["summaries"][name].as_str().unwrap());
                    assert_eq!(PARSES.get(), expected, "{} {name}", case["id"]);
                    assert_eq!(SUMMARIES.get(), expected, "{} {name}", case["id"]);
                }
            }
        }
    }
}
