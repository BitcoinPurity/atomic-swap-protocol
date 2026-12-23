import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest


spec = importlib.util.spec_from_file_location(
    "browser_validation_plan", Path(__file__).resolve().parents[2] / "tools/browser_validation_plan.py"
)
planner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(planner)
ENGINES = ["chromium", "firefox", "webkit"]


def fixture():
    rows = [
        {"id": f"{engine}-{name}", "project": engine, "file": f"{name}.spec.mjs",
         "title": name, "timeout": 30000, "results": []}
        for engine in ENGINES for name in ["b", "a", "c"]
    ]
    return rows, {f"{name}.spec.mjs|{name}": 420000 for name in ["b", "a", "c"]}


class ValidationPlanTests(unittest.TestCase):
    def test_three_engines_precede_next_module_and_preserve_native_order(self):
        rows, budgets = fixture()
        plan = planner.build_plan(rows, budgets, [
            {"name": "affected", "files": ["a.spec.mjs", "b.spec.mjs"]},
            {"name": "critical", "files": ["c.spec.mjs"]},
        ])
        self.assertEqual([(j["group"], j["engine"]) for j in plan["jobs"]],
                         [(g, e) for g in ["affected", "critical"] for e in ENGINES])
        self.assertEqual(plan["jobs"][0]["case_ids"], ["chromium-b", "chromium-a"])
        self.assertEqual(plan["selected_cases"], 9)
        self.assertFalse(plan["full_matrix_passed"])

    def test_overlap_keeps_coverage_tags_without_repeating_cases(self):
        rows, budgets = fixture()
        p = planner.build_plan(rows, budgets, [
            {"name": "affected", "files": ["a.spec.mjs"]},
            {"name": "critical", "files": ["a.spec.mjs", "c.spec.mjs"]},
        ])
        self.assertEqual(p["coverage_tags"]["chromium-a"], ["affected", "critical"])
        ids = [i for j in p["jobs"] for i in j["case_ids"]]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(len(ids), 6)

    def test_unknown_group_file_is_not_silently_dropped(self):
        rows, budgets = fixture()
        with self.assertRaises(ValueError):
            planner.build_plan(rows, budgets, [{"name": "bad", "files": ["missing.spec.mjs"]}])

    def test_duplicate_case_identity_is_rejected(self):
        rows, budgets = fixture()
        with self.assertRaises(ValueError):
            planner.build_plan(rows + [rows[0]], budgets, [{"name": "g", "files": ["a.spec.mjs"]}])

    def test_missing_runtime_budget_is_rejected(self):
        rows, budgets = fixture()
        del budgets["c.spec.mjs|c"]
        with self.assertRaises(ValueError):
            planner.build_plan(rows, budgets, [{"name": "g", "files": ["a.spec.mjs"]}])

    def test_missing_engine_case_is_rejected(self):
        rows, budgets = fixture()
        with self.assertRaises(ValueError):
            planner.build_plan(rows[:-1], budgets, [{"name": "g", "files": ["a.spec.mjs"]}])

    def test_shared_ports_remain_serial_even_if_group_claims_no_resources(self):
        rows, budgets = fixture()
        p = planner.build_plan(rows, budgets, [{"name": "g", "files": ["a.spec.mjs"], "resources": []}])
        self.assertEqual(p["waves"], [[0], [1], [2]])
        self.assertFalse(p["parallel_execution_enabled"])
        self.assertTrue(all("tcp:18877" in j["resources"] for j in p["jobs"]))

    def test_wave_analysis_allows_only_disjoint_resources_and_honors_limit(self):
        jobs = [{"resources": [r]} for r in ["a", "a", "b", "c"]]
        self.assertEqual(planner.schedule_waves(jobs, 2), [[0, 2], [1, 3]])
        self.assertEqual(planner.schedule_waves(jobs, 1), [[0], [1], [2], [3]])

    def test_job_preserves_budgets_and_does_not_request_timeout_or_retry_changes(self):
        rows, budgets = fixture()
        p = planner.build_plan(rows, budgets, [{"name": "g", "files": ["a.spec.mjs"]}])
        j = p["jobs"][0]
        self.assertEqual(j["runtime_budgets_ms"], {"chromium-a": 420000})
        self.assertEqual((j["workers"], j["retries"], j["global_timeout_ms"]), (1, 0, 0))
        self.assertTrue(j["requires_cli_list_identity_check"])
        self.assertEqual(p["full_file_arguments"], ["b.spec.mjs", "a.spec.mjs", "c.spec.mjs"])

    def test_profile_separates_passed_interrupted_and_no_result_without_private_data(self):
        events = [{"kind": "begin", "total": 6},
                  {"kind": "test_end", "project": "chromium", "file": "a.spec.mjs", "title": "one",
                   "status": "passed", "duration_ms": 120, "retry": 0, "secret": "private-sentinel"},
                  {"kind": "test_end", "project": "chromium", "file": "a.spec.mjs", "title": "two",
                   "status": "interrupted", "duration_ms": 30, "retry": 0, "error": "private-sentinel"}]
        p = planner.profile_progress(events)
        self.assertEqual(p["statuses"], {"passed": 1, "interrupted": 1})
        self.assertEqual((p["no_result"], p["passed_ms"], p["ended_ms"]), (4, 120, 150))
        self.assertNotIn("private-sentinel", str(p))
        self.assertFalse(p["full_matrix_passed"])

    def test_profile_rejects_duplicate_results_and_retries(self):
        event = {"kind": "test_end", "project": "chromium", "file": "a.spec.mjs", "title": "one",
                 "status": "passed", "duration_ms": 1, "retry": 0}
        with self.assertRaises(ValueError):
            planner.profile_progress([{"kind": "begin", "total": 2}, event, event])
        with self.assertRaises(ValueError):
            planner.profile_progress([{"kind": "begin", "total": 1}, {**event, "retry": 1}])

    def test_profile_rejects_unknown_status_and_invalid_duration(self):
        event = {"kind": "test_end", "project": "chromium", "file": "a.spec.mjs", "title": "one",
                 "status": "passed", "duration_ms": 1, "retry": 0}
        for change in [{"status": "private-sentinel"}, {"duration_ms": -1}, {"duration_ms": True}]:
            with self.assertRaises(ValueError):
                planner.profile_progress([{"kind": "begin", "total": 1}, {**event, **change}])

    def test_runtime_budget_rejects_boolean(self):
        rows, budgets = fixture()
        budgets["a.spec.mjs|a"] = True
        with self.assertRaises(ValueError):
            planner.build_plan(rows, budgets, [{"name": "g", "files": ["a.spec.mjs"]}])

    def test_stored_digest_match_does_not_claim_new_full_execution(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "original").write_bytes(b"fixed")
            (root / "new-tool").write_bytes(b"extra")
            baseline = {"source_sha256": {"original": hashlib.sha256(b"fixed").hexdigest()}, "artifact_sha256": {}}
            p = planner.compare_inputs(baseline, root, ["original", "new-tool"])
            self.assertTrue(p["stored_inputs_unchanged"])
            self.assertEqual(p["new_paths_require_impact_review"], ["new-tool"])
            self.assertFalse(p["new_execution_claimed"])
            self.assertFalse(p["current_full_gate_proven"])

    def test_changed_or_missing_input_prevents_unaffected_claim(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "changed").write_bytes(b"now")
            baseline = {"source_sha256": {"changed": hashlib.sha256(b"old").hexdigest(), "missing": "0" * 64}, "artifact_sha256": {}}
            p = planner.compare_inputs(baseline, root, ["changed"])
            self.assertFalse(p["stored_inputs_unchanged"])
            self.assertEqual(p["changed"], ["changed"])
            self.assertEqual(p["missing"], ["missing"])


if __name__ == "__main__":
    unittest.main()
