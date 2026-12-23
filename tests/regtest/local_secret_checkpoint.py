"""Local library process exits around secret commits; no node or relay access."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile
import sys

from checkpoint_matrix import PHASES, snapshot
from funding_notice_checkpoint import public_report


def exercise(root, helper):
    groups = []
    for reverse in (False, True):
        vectors = root / ('taker-vectors' if reverse else 'maker-vectors')
        vectors.mkdir()
        import os
        env = {**os.environ, 'PURITY_VECTOR_OUTPUT_DIR': str(vectors),
               'PURITY_REGTEST_REVERSE_LEGS': '1' if reverse else '0'}
        for name in ('PURITY_REGTEST_ANCHOR_UTC', 'PURITY_REGTEST_PROFILE_DIR',
                     'PURITY_REGTEST_BUY_ORDER', 'PURITY_REGTEST_READY_TTL_SECONDS'):
            env.pop(name, None)
        subprocess.run(['node', 'tools/generate_vectors.mjs'], env=env,
                       check=True, capture_output=True, timeout=30)
        negotiation_events = vectors/'negotiation-events.json'
        negotiation_events.write_text(json.dumps(json.loads((vectors/'events.json').read_text())[:3]))
        for operation in ('prepare', 'bind'):
            source = root / f'{"taker" if reverse else "maker"}-{operation}'
            source.mkdir()
            packet = {'events_path': str(negotiation_events),
                      'public_fixture_journal_key_byte': 42 if reverse else 41,
                      'journal_path': str(source/'journal.sqlite'),
                      'checkpoint_path': str(source/'checkpoint.sqlite'), 'mode': operation}

            def invoke(request, success=True):
                process = subprocess.run([helper, '--public-regtest-fixtures'],
                    input=json.dumps(request), capture_output=True, text=True, timeout=30)
                if not success:
                    return process
                if process.returncode != 0:
                    raise RuntimeError('secret helper rejected')
                return json.loads(process.stdout)

            initial = invoke({**packet, 'operation': 'initialize'})
            packet.update({'reference_id': initial['reference_id'], 'trade_id': initial['trade_id']})
            source_before = snapshot(packet['journal_path'], packet['checkpoint_path'])
            rows = []
            for phase, code in PHASES.items():
                case = source / phase
                case.mkdir()
                for field in ('journal_path', 'checkpoint_path'):
                    with sqlite3.connect(packet[field]) as src, sqlite3.connect(case/Path(packet[field]).name) as dst:
                        src.backup(dst)
                request = {**packet, 'journal_path': str(case/'journal.sqlite'),
                           'checkpoint_path': str(case/'checkpoint.sqlite')}
                before = invoke({**request, 'operation': 'inspect'})
                before_disk = snapshot(request['journal_path'], request['checkpoint_path'])
                fault = invoke({**request, 'operation': operation,
                                'checkpoint_exit_phase': phase, 'crash_after_state_commit_count': 1}, False)
                if fault.returncode != code:
                    raise RuntimeError('secret checkpoint exit mismatch')
                marker = json.loads(fault.stdout)
                if marker != {'fixture_checkpoint_exit': {'phase': phase, 'ordinal': 1}}:
                    raise RuntimeError('secret checkpoint marker mismatch')
                crashed_disk = snapshot(request['journal_path'], request['checkpoint_path'])
                recovered = recovered_disk = retry = retry_disk = repeat = None
                if phase == 'after_prepare':
                    refused = invoke({**request, 'operation': 'inspect'}, False)
                    if refused.returncode != 1 or refused.stdout or refused.stderr.strip() != 'local secret fixture rejected':
                        raise RuntimeError('ambiguous secret reopen accepted')
                    final_disk = snapshot(request['journal_path'], request['checkpoint_path'])
                    if final_disk != crashed_disk:
                        raise RuntimeError('refused secret reopen changed disk')
                    refusal = {'exit_code': 1, 'disk_unchanged': True}
                else:
                    refusal = None
                    recovered = invoke({**request, 'operation': 'inspect'})
                    recovered_disk = snapshot(request['journal_path'], request['checkpoint_path'])
                    retry = invoke({**request, 'operation': operation})
                    retry_disk = snapshot(request['journal_path'], request['checkpoint_path'])
                    repeat = invoke({**request, 'operation': operation})
                    final_disk = snapshot(request['journal_path'], request['checkpoint_path'])
                rows.append({'phase': phase, 'exit_code': code, 'marker': marker,
                    'before': before, 'before_disk': before_disk, 'crashed_disk': crashed_disk,
                    'recovered': recovered, 'recovered_disk': recovered_disk,
                    'retry': retry, 'retry_disk': retry_disk, 'repeat': repeat,
                    'refusal': refusal, 'final_disk': final_disk})
            source_after = snapshot(packet['journal_path'], packet['checkpoint_path'])
            groups.append({'creator_party': 'taker' if reverse else 'maker', 'operation': operation,
                'key_byte': packet['public_fixture_journal_key_byte'], 'initial': initial,
                'source_before': source_before, 'source_after': source_after, 'rows': rows})
    return {'scope': 'local-secret-library-checkpoint-v1', 'groups': groups}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--helper', required=True)
    parser.add_argument('--report', required=True, type=Path)
    parser.add_argument('--keep-failure', action='store_true')
    args = parser.parse_args()
    report_path = args.report.resolve()
    if report_path.exists():
        parser.error('report must be new')
    root = Path(tempfile.mkdtemp(prefix='purity-local-secret-', dir=report_path.parent))
    try:
        if not Path(args.helper).is_file():
            raise RuntimeError('missing helper')
        report = exercise(root, str(Path(args.helper).resolve()))
        verifier = Path(__file__).with_name('verify_local_secret_checkpoint.mjs')
        audited = subprocess.run(['node', str(verifier), '--local-input'],
            input=json.dumps(report, separators=(',', ':')), capture_output=True, text=True, timeout=60)
        if audited.returncode != 0:
            print(audited.stderr.strip(), file=sys.stderr)
            raise RuntimeError('private independent verification rejected')
        result = json.loads(audited.stdout)
        if result['report'] != public_report(report):
            raise RuntimeError('public projection mismatch')
        with report_path.open('x') as output:
            output.write(json.dumps(result, indent=2)+'\n')
        print(json.dumps({'report': str(report_path), 'groups': 4, 'checkpoint_exits': 16,
                          'ambiguous_reopens_rejected': 4,
                          'public_sha256': hashlib.sha256(report_path.read_bytes()).hexdigest()}))
    except Exception:
        if args.keep_failure:
            print(f'failed fixture retained at {root}', file=sys.stderr)
        else:
            shutil.rmtree(root)
        print('local secret checkpoint fixture rejected', file=sys.stderr)
        return 1
    shutil.rmtree(root)
    return 0


if __name__ == '__main__':
    sys.exit(main())
