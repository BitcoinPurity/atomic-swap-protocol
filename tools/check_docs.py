"""Offline repository consistency checks; no wallet/node operations."""
import hashlib
import json
import os
import re
import sys
import tomllib
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
errors = []
files = []
excluded = {'.git', 'node_modules', '.venv', '__pycache__', 'target'}
for directory, directories, names in os.walk(ROOT):
    directories[:] = [name for name in directories if name not in excluded]
    files.extend(Path(directory) / name for name in names)
for path in files:
    if path.suffix == '.json':
        try:
            json.loads(path.read_text())
        except (ValueError, UnicodeError) as exc:
            errors.append(f'{path.relative_to(ROOT)}: {exc}')
    if path.suffix == '.toml':
        try:
            tomllib.loads(path.read_text())
        except ValueError as exc:
            errors.append(f'{path.relative_to(ROOT)}: {exc}')
    if path.suffix != '.md':
        continue
    for target in re.findall(r'\[[^\]]*\]\(([^)]+)\)', path.read_text()):
        target = target.strip('<>').split('#')[0]
        if not target or re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*:', target):
            continue
        if not (path.parent / unquote(target)).exists():
            errors.append(f'{path.relative_to(ROOT)}: missing link {target}')

status = json.loads((ROOT / 'specs/status.json').read_text())
if status['mainnet_enabled']:
    errors.append('Mainnet remains disabled')
if status['frozen'] and not status.get('freeze_baseline_commit'):
    errors.append('Freeze requires a recorded review baseline')
requirements = (ROOT / 'input/requirements.md').read_text()
product = (ROOT / 'docs/requirements/product-spec.md').read_text()
for n in range(1, 11):
    rid = f'REQ-{n:03}'
    if rid not in requirements or rid not in product:
        errors.append(f'missing requirement trace {rid}')
for n in range(2, 12):
    p = ROOT / f'docs/tasks/TASK-{n:03}.md'
    if not p.exists():
        errors.append(f'missing phase task {p.name}')

sources = json.loads((ROOT / 'test-vectors/upstream/sources.json').read_text())
if hashlib.sha256((ROOT / 'test-vectors/upstream/bip340.csv').read_bytes()).hexdigest() != sources['bip340']['sha256']:
    errors.append('upstream BIP340 vector digest mismatch')
if hashlib.sha256((ROOT / 'test-vectors/upstream/jcs-appendix-b.json').read_bytes()).hexdigest() != sources['jcs_appendix_b']['extracted_vector_sha256']:
    errors.append('RFC8785 Appendix B extracted vector digest mismatch')
lock = json.loads((ROOT / 'specs/chain-profiles/implementations.lock.json').read_text())
if hashlib.sha256((ROOT / 'specs/chain-profiles/bitcoin-31.1-SHA256SUMS.txt').read_bytes()).hexdigest() != lock['bitcoin']['checksum_manifest_sha256']:
    errors.append('Bitcoin checksum manifest digest mismatch')
if errors:
    print('\n'.join(errors), file=sys.stderr)
    sys.exit(1)
print('Local document links, JSON/TOML, requirements, tasks, source digests and approval status: OK')
