"""Run the browser fee contract against an Electrum-backed gateway."""
import argparse
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = ROOT / 'tests/regtest/browser-electrum-fee-contract.mjs'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', required=True)
    parser.add_argument('--chain-access', type=Path, required=True)
    parser.add_argument('--test', help='Node test-name pattern')
    args = parser.parse_args()
    env = {**os.environ, 'PURITY_CHAIN_ACCESS_BINARY': str(args.chain_access.resolve(strict=True))}
    command = [args.node, '--test']
    if args.test:
        command.extend(['--test-name-pattern', args.test])
    result = subprocess.run([*command, str(CONTRACT)], env=env, cwd=ROOT, check=False)
    raise SystemExit(result.returncode)
