"""Run the regtest SDK against isolated Bitcoin Core and Bitcoin Purity Electrum fixtures."""
import argparse
import json
from pathlib import Path
import subprocess


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--report', default='target/backend-probe-report.json')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    subprocess.run(
        ['cargo', 'test', '--locked', '-p', 'purity-chain-backends', '--test', 'electrum_regtest'],
        cwd=root, check=True,
    )
    report = {
        'status': 'passed',
        'source': 'electrum',
        'mode': 'local protocol fixtures',
        'chains': ['bitcoin-regtest', 'purity-regtest'],
        'scope': ['tip window and indexed positions', 'isolated inputs and fee quotes',
                  'confirmed outputs and spends', 'reorg and refreshed observation',
                  'transaction reconciliation and broadcast outcomes'],
    }
    destination = Path(args.report)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
