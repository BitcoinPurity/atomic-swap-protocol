import argparse
from collections import Counter, defaultdict
import hashlib
import json
import os
from pathlib import Path
import subprocess


ENGINES = ("chromium", "firefox", "webkit")
SHARED_RESOURCES = {"tcp:18080", "tcp:18877", "tcp:18878"}


def build_plan(catalog, budgets, groups):
    identities = set()
    pairs = {engine: set() for engine in ENGINES}
    files = []
    for row in catalog:
        if (not all(isinstance(row.get(k), str) and row[k] for k in ("id", "project", "file", "title"))
                or row["project"] not in ENGINES or Path(row["file"]).name != row["file"]
                or not row["file"].endswith(".spec.mjs") or row["id"] in identities
                or row.get("results", []) != []):
            raise ValueError("invalid discovery identity")
        pair = (row["file"], row["title"])
        if pair in pairs[row["project"]]:
            raise ValueError("ambiguous case identity")
        budget = budgets.get("|".join(pair))
        if type(budget) is not int or budget <= 0 or type(row.get("timeout")) is not int or row["timeout"] <= 0:
            raise ValueError("missing runtime budget")
        identities.add(row["id"])
        pairs[row["project"]].add(pair)
        if row["file"] not in files:
            files.append(row["file"])
    if not identities or any(pairs[e] != pairs["chromium"] for e in ENGINES):
        raise ValueError("incomplete engine coverage")
    names = set()
    tags = defaultdict(list)
    for group in groups:
        name, selected = group.get("name"), group.get("files")
        resources = group.get("resources", [])
        if (not isinstance(name, str) or not name or name in names or not isinstance(selected, list)
                or not selected or any(not isinstance(f, str) or f not in files for f in selected)
                or len(selected) != len(set(selected)) or not isinstance(resources, list)
                or any(not isinstance(r, str) or not r for r in resources)):
            raise ValueError("invalid validation group")
        names.add(name)
        for row in catalog:
            if row["file"] in selected:
                tags[row["id"]].append(name)
    if not names:
        raise ValueError("empty validation selection")
    jobs, seen = [], set()
    for group in groups:
        for engine in ENGINES:
            rows = [r for r in catalog if r["project"] == engine and r["file"] in group["files"] and r["id"] not in seen]
            if not rows:
                continue
            ids = [r["id"] for r in rows]
            seen.update(ids)
            jobs.append({
                "group": group["name"], "engine": engine, "case_ids": ids,
                "runtime_budgets_ms": {r["id"]: budgets[r["file"] + "|" + r["title"]] for r in rows},
                "resources": sorted(SHARED_RESOURCES | {"browser_application:" + engine} | set(group.get("resources", []))),
                "workers": 1, "retries": 0, "global_timeout_ms": 0,
                "requires_cli_list_identity_check": True,
            })
    return {"schema_version": 1, "jobs": jobs, "selected_cases": len(seen), "catalog_cases": len(catalog),
            "full_file_arguments": files, "coverage_tags": dict(tags), "waves": schedule_waves(jobs, 2),
            "parallel_execution_enabled": False, "new_execution_claimed": False, "full_matrix_passed": False}


def schedule_waves(jobs, limit):
    if type(limit) is not int or limit < 1:
        raise ValueError("invalid concurrency limit")
    waves = []
    for index, job in enumerate(jobs):
        resources = set(job["resources"])
        for wave in waves:
            occupied = {resource for prior in wave for resource in jobs[prior]["resources"]}
            if len(wave) < limit and resources.isdisjoint(occupied):
                wave.append(index)
                break
        else:
            waves.append([index])
    return waves


def profile_progress(events):
    beginnings = [e for e in events if e.get("kind") == "begin"]
    if len(beginnings) != 1 or type(beginnings[0].get("total")) is not int or beginnings[0]["total"] < 1:
        raise ValueError("missing discovery total")
    statuses, files, seen = Counter(), {}, set()
    passed_ms = ended_ms = 0
    for event in events:
        if event.get("kind") != "test_end":
            continue
        key = tuple(event.get(k) for k in ("project", "file", "title"))
        duration, status = event.get("duration_ms"), event.get("status")
        if (any(not isinstance(k, str) or not k for k in key) or key in seen or event.get("retry") != 0
                or status not in ("passed", "failed", "timedOut", "interrupted", "skipped")
                or type(duration) is not int or duration < 0):
            raise ValueError("invalid result event")
        seen.add(key)
        statuses[status] += 1
        ended_ms += duration
        passed_ms += duration if status == "passed" else 0
        value = files.setdefault(key[1], {"cases": 0, "ended_ms": 0, "passed_ms": 0, "statuses": Counter()})
        value["cases"] += 1
        value["ended_ms"] += duration
        value["passed_ms"] += duration if status == "passed" else 0
        value["statuses"][status] += 1
    total = beginnings[0]["total"]
    if len(seen) > total:
        raise ValueError("results exceed discovery")
    return {"schema_version": 1, "registered": total, "ended": len(seen), "no_result": total - len(seen),
            "statuses": dict(statuses), "passed_ms": passed_ms, "ended_ms": ended_ms,
            "files": [{"file": name, **value, "statuses": dict(value["statuses"])}
                      for name, value in sorted(files.items(), key=lambda item: (-item[1]["ended_ms"], item[0]))],
            "stream_ended": bool(events and events[-1].get("kind") == "end"), "full_matrix_passed": False}


def compare_inputs(baseline, root, current_paths):
    stored = dict(baseline["source_sha256"])
    for name, digest in baseline["artifact_sha256"].items():
        if name in stored and stored[name] != digest:
            raise ValueError("conflicting input digests")
        stored[name] = digest
    changed, missing = [], []
    for name, digest in stored.items():
        if (not isinstance(name, str) or Path(name).is_absolute() or ".." in Path(name).parts
                or not isinstance(digest, str) or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest)):
            raise ValueError("invalid stored input")
        path = Path(root) / name
        if not path.is_file():
            missing.append(name)
        elif hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            changed.append(name)
    return {"schema_version": 1, "stored_inputs": len(stored), "stored_inputs_unchanged": not changed and not missing,
            "changed": sorted(changed), "missing": sorted(missing),
            "new_paths_require_impact_review": sorted(set(current_paths) - set(stored)),
            "runtime_and_dynamic_dependencies_require_review": True,
            "new_execution_claimed": False, "current_full_gate_proven": False}


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description="Plan validation from real metadata; never launches tests or grants coverage.")
    commands = parser.add_subparsers(dest="command", required=True)
    plan = commands.add_parser("plan")
    plan.add_argument("--catalog", required=True)
    plan.add_argument("--budgets", required=True)
    plan.add_argument("--groups", required=True)
    profile = commands.add_parser("profile")
    profile.add_argument("--progress", required=True)
    reuse = commands.add_parser("compare-inputs")
    reuse.add_argument("--baseline-plan", required=True)
    reuse.add_argument("--root", default=".")
    for command in (plan, profile, reuse):
        command.add_argument("--output")
    args = parser.parse_args()
    try:
        if args.command == "plan":
            result = build_plan(json.loads(Path(args.catalog).read_text()), json.loads(Path(args.budgets).read_text()),
                                json.loads(Path(args.groups).read_text()))
        elif args.command == "profile":
            result = profile_progress([json.loads(line) for line in Path(args.progress).read_text().splitlines()])
        else:
            paths = subprocess.check_output(["git", "-C", str(args.root), "ls-files", "-c", "-o", "--exclude-standard"], text=True).splitlines()
            paths = [p for p in paths if not p.startswith(("docs/", "input/")) and p != "AGENTS.md"]
            result = compare_inputs(json.loads(Path(args.baseline_plan).read_text()), Path(args.root), paths)
        if args.output:
            with Path(args.output).open("x") as handle:
                json.dump(result, handle, indent=2)
                handle.write("\n")
        else:
            print(json.dumps(result))
    except (ValueError, KeyError, TypeError, OSError, subprocess.CalledProcessError):
        parser.exit(2, "validation inputs rejected\n")


if __name__ == "__main__":
    main()
