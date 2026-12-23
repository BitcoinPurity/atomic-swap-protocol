"""Exercise the guarded local recovery process against isolated BTC1/BTC Electrum indexes."""

import argparse
from contextlib import ExitStack
import json
import os
import plistlib
import re
import subprocess
import tempfile
import time
from pathlib import Path

from electrum_fixture import ElectrumFixture, GENESIS, wire_hash
from watch_poll import index_contract_output


def call(binary, config, *, env=None, fixture=False):
    command = [binary]
    if fixture:
        command.append('--public-regtest-fixtures')
        payload = json.dumps(config)
    else:
        command.extend(['--config', str(config), '--once'])
        payload = None
    result = subprocess.run(command, input=payload, text=True, capture_output=True,
                            env=env, timeout=180)
    if result.returncode:
        raise RuntimeError(f'{Path(binary).name} failed: {result.stderr.strip()}')
    return json.loads(result.stdout)


def continuous_cycle(binary, config, output_path):
    with output_path.open('w') as output:
        process = subprocess.Popen([binary, '--config', str(config)],
                                   stdout=output, stderr=subprocess.PIPE, text=True)
        try:
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                lines = output_path.read_text().splitlines()
                if lines:
                    return json.loads(lines[0])
                if process.poll() is not None:
                    raise RuntimeError(f'continuous agent exited: {process.stderr.read().strip()}')
                time.sleep(0.1)
            raise RuntimeError('continuous agent emitted no cycle')
        finally:
            process.terminate()
            process.wait(timeout=15)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--helper', default='target/debug/examples/regtest_watch_poll')
    parser.add_argument('--agreement-helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--agent', default='target/debug/purity_swap_regtest_agent')
    parser.add_argument('--report', required=True)
    parser.add_argument('--legacy-trade', action='store_true')
    parser.add_argument('--launchd-restart', action='store_true')
    args = parser.parse_args()
    if args.launchd_restart and os.uname().sysname != 'Darwin':
        parser.error('--launchd-restart requires macOS')
    with tempfile.TemporaryDirectory(prefix='purity-durable-agent-') as temporary:
        root = Path(temporary)
        with ExitStack() as stack:
            now = int(time.time())
            bitcoin = stack.enter_context(ElectrumFixture('bitcoin',root,now,81))
            purity = stack.enter_context(ElectrumFixture('purity',root,now,82))
            genesis = wire_hash(GENESIS)
            env = {**os.environ, 'PURITY_REGTEST_PROFILE_DIR':str(root), 'PURITY_REGTEST_READY_TTL_SECONDS':'3600'}
            for flag in ('PURITY_REGTEST_REVERSE_LEGS','PURITY_REGTEST_BUY_ORDER'):
                env.pop(flag,None)
            vectors = root / 'vectors'
            vectors.mkdir()
            anchor = now - 10
            generated = subprocess.run(
                ['node', 'tools/generate_vectors.mjs'],
                env={**env, 'PURITY_REGTEST_ANCHOR_UTC': str(anchor),
                     'PURITY_VECTOR_OUTPUT_DIR': str(vectors)},
                capture_output=True, text=True, timeout=30,
            )
            if generated.returncode:
                raise RuntimeError(f'event generation failed: {generated.stderr.strip()}')
            second_vectors = root / 'second-vectors'
            second_vectors.mkdir()
            second_generated = subprocess.run(
                ['node', 'tools/generate_vectors.mjs'],
                env={**env, 'PURITY_REGTEST_ANCHOR_UTC': str(anchor + 1),
                     'PURITY_VECTOR_OUTPUT_DIR': str(second_vectors)},
                capture_output=True, text=True, timeout=30,
            )
            if second_generated.returncode:
                raise RuntimeError(f'second event generation failed: {second_generated.stderr.strip()}')
            if args.legacy_trade:
                legacy_vectors = root / 'legacy-vectors'
                legacy_vectors.mkdir()
                legacy_generated = subprocess.run(
                    ['node', 'tools/generate_vectors.mjs'],
                    env={**env, 'PURITY_REGTEST_ANCHOR_UTC': str(anchor + 2),
                         'PURITY_VECTOR_OUTPUT_DIR': str(legacy_vectors)},
                    capture_output=True, text=True, timeout=30,
                )
                if legacy_generated.returncode:
                    raise RuntimeError(f'legacy event generation failed: {legacy_generated.stderr.strip()}')
            signed_trade_ids = {
                json.loads((path / 'events.json').read_text())[6]['event']['payload']['trade_id']
                for path in (vectors, second_vectors)
            }
            legacy_trade_id = (json.loads((legacy_vectors / 'events.json').read_text())[6]
                               ['event']['payload']['trade_id'] if args.legacy_trade else None)
            context = json.loads((vectors / 'context.json').read_text())
            asset_paths = {}
            for chain, asset in context['assets'].items():
                path = root / f'{chain}-asset.json'
                path.write_text(json.dumps(asset['asset']))
                asset_paths[chain] = path
            journal = root / 'journal.sqlite'
            checkpoint = root / 'checkpoint.sqlite'
            key = root / 'journal.key'
            key.write_bytes(bytes([42]) * 32)
            key.chmod(0o600)
            fixture_env = {**os.environ, 'PURITY_REGTEST_EVENTS_PATH': str(vectors / 'events.json')}
            initialized = call(args.helper, {
                'operation': 'init',
                'journal_path': str(journal),
                'checkpoint_path': str(checkpoint),
                'purity_genesis': genesis,
                'bitcoin_genesis': genesis,
            }, env=fixture_env, fixture=True)
            second_env = {**os.environ,
                          'PURITY_REGTEST_EVENTS_PATH': str(second_vectors / 'events.json')}
            added = call(args.helper, {
                'operation': 'add',
                'journal_path': str(journal),
                'checkpoint_path': str(checkpoint),
                'purity_genesis': genesis,
                'bitcoin_genesis': genesis,
            }, env=second_env, fixture=True)
            assert added['first_address'] != initialized['first_address']
            legacy_env = None
            if args.legacy_trade:
                legacy_env = {**os.environ,
                              'PURITY_REGTEST_EVENTS_PATH': str(legacy_vectors / 'events.json')}
                call(args.helper, {
                    'operation': 'add_legacy',
                    'journal_path': str(journal),
                    'checkpoint_path': str(checkpoint),
                    'purity_genesis': genesis,
                    'bitcoin_genesis': genesis,
                }, env=legacy_env, fixture=True)
            expected_trades = 3 if args.legacy_trade else 2
            baseline_paused = 1 if args.legacy_trade else 0
            funding_txid = index_contract_output(purity,args.agreement_helper,fixture_env,'first')
            config = {
                'config_version': '1',
                'journal_path': str(journal),
                'checkpoint_path': str(checkpoint),
                'journal_key_path': str(key),
                'base_asset_profile_path': str(asset_paths['purity']),
                'quote_asset_profile_path': str(asset_paths['bitcoin']),
                'base_dust_sat': 546,
                'quote_dust_sat': 546,
                'max_blocks': 128,
                'interval_ms': 1000,
                'bitcoin': bitcoin.connection,
                'purity': purity.connection,
            }
            config_path = root / 'agent.json'
            config_path.write_text(json.dumps(config))
            first = call(args.agent, config_path)
            inspected = call(args.helper, {
                'operation': 'inspect', 'journal_path': str(journal),
                'checkpoint_path': str(checkpoint),
            }, env=fixture_env, fixture=True)
            hits = inspected['watch_hits'] or []
            inspected_second = call(args.helper, {
                'operation': 'inspect', 'journal_path': str(journal),
                'checkpoint_path': str(checkpoint),
            }, env=second_env, fixture=True)
            second_hits = inspected_second['watch_hits'] or []
            assert first['trades'] == expected_trades
            assert first['safety_paused_trades'] == baseline_paused
            assert len(first['safety_pauses']) == baseline_paused
            assert {item['trade_id'] for item in first['safety_pauses']} == (
                {legacy_trade_id} if args.legacy_trade else set())
            assert any(hit['outpoint'].startswith(funding_txid + ':') for hit in hits), hits
            assert not second_hits
            legacy_risk_paused = None
            if legacy_env is not None:
                legacy_inspected = call(args.helper, {
                    'operation': 'inspect', 'journal_path': str(journal),
                    'checkpoint_path': str(checkpoint),
                }, env=legacy_env, fixture=True)
                legacy_risk_paused = legacy_inspected['watch_reorg_pending']
                assert not (legacy_inspected['watch_hits'] or [])
                assert legacy_risk_paused == {'first': True, 'second': True}
            continuous_first = continuous_cycle(args.agent, config_path, root / 'loop-first.log')
            continuous_restarted = continuous_cycle(args.agent, config_path, root / 'loop-restarted.log')
            assert continuous_first['trades'] == continuous_restarted['trades'] == expected_trades
            assert continuous_first['backend_errors'] == continuous_restarted['backend_errors'] == 0
            assert continuous_first['safety_paused_trades'] == baseline_paused
            assert continuous_restarted['safety_paused_trades'] == baseline_paused
            launchd_supervision = None
            if args.launchd_restart:
                with Path('examples/launchd/org.purity.swap.regtest-agent.plist').open('rb') as source:
                    job = plistlib.load(source)
                label = f'org.purity.swap.regtest-agent-test.{os.getpid()}'
                domain = f'gui/{os.getuid()}'
                service = f'{domain}/{label}'
                output_path = root / 'launchd-agent.log'
                error_path = root / 'launchd-agent.err'
                job['Label'] = label
                job['ProgramArguments'] = [str(Path(args.agent).resolve()), '--config', str(config_path)]
                job['StandardOutPath'] = str(output_path)
                job['StandardErrorPath'] = str(error_path)
                plist_path = root / 'agent.plist'
                with plist_path.open('wb') as destination:
                    plistlib.dump(job, destination)
                bootstrap = subprocess.run(['launchctl', 'bootstrap', domain, str(plist_path)],
                                           capture_output=True, text=True, timeout=30)
                if bootstrap.returncode:
                    raise RuntimeError(f'launchd bootstrap failed: {bootstrap.stderr.strip()}')
                try:
                    first_pid = None
                    first_launchd_cycle = None
                    deadline = time.monotonic() + 90
                    while time.monotonic() < deadline:
                        status = subprocess.run(['launchctl', 'print', service],
                                                capture_output=True, text=True, timeout=10)
                        pid = re.search(r'^\s*pid = (\d+)\s*$', status.stdout, re.MULTILINE)
                        lines = output_path.read_text().splitlines() if output_path.exists() else []
                        if status.returncode == 0 and pid and lines:
                            first_pid = int(pid.group(1))
                            first_launchd_cycle = json.loads(lines[0])
                            break
                        time.sleep(0.2)
                    if first_pid is None:
                        raise RuntimeError('launchd agent did not start and emit a recovery cycle')
                    assert first_launchd_cycle['trades'] == expected_trades
                    assert first_launchd_cycle['backend_errors'] == 0
                    killed = subprocess.run(['launchctl', 'kill', 'SIGKILL', service],
                                            capture_output=True, text=True, timeout=10)
                    if killed.returncode:
                        raise RuntimeError(f'launchd kill failed: {killed.stderr.strip()}')
                    restarted_pid = None
                    restarted_launchd_cycle = None
                    deadline = time.monotonic() + 90
                    while time.monotonic() < deadline:
                        status = subprocess.run(['launchctl', 'print', service],
                                                capture_output=True, text=True, timeout=10)
                        pid = re.search(r'^\s*pid = (\d+)\s*$', status.stdout, re.MULTILINE)
                        lines = output_path.read_text().splitlines() if output_path.exists() else []
                        if status.returncode == 0 and pid and int(pid.group(1)) != first_pid and len(lines) >= 2:
                            restarted_pid = int(pid.group(1))
                            restarted_launchd_cycle = json.loads(lines[-1])
                            break
                        time.sleep(0.2)
                    if restarted_pid is None:
                        raise RuntimeError('launchd did not restart the agent after SIGKILL')
                    assert restarted_launchd_cycle['trades'] == expected_trades
                    assert restarted_launchd_cycle['backend_errors'] == 0
                    assert restarted_launchd_cycle['safety_pauses'] == first_launchd_cycle['safety_pauses']
                    launchd_supervision = {
                        'first_pid': first_pid,
                        'restarted_pid': restarted_pid,
                        'first_cycle': first_launchd_cycle,
                        'restarted_cycle': restarted_launchd_cycle,
                    }
                finally:
                    removed = subprocess.run(['launchctl', 'bootout', service],
                                             capture_output=True, text=True, timeout=30)
                    if removed.returncode:
                        raise RuntimeError(f'launchd bootout failed: {removed.stderr.strip()}')
                    deadline = time.monotonic() + 10
                    while time.monotonic() < deadline:
                        status = subprocess.run(['launchctl', 'print', service],
                                                capture_output=True, text=True, timeout=10)
                        if status.returncode:
                            break
                        time.sleep(0.2)
                    else:
                        raise RuntimeError('launchd test service remained loaded after bootout')
            second_funding_txid = index_contract_output(purity,args.agreement_helper,second_env,'first')
            after_second_funding = call(args.agent, config_path)
            assert after_second_funding['trades'] == expected_trades
            assert after_second_funding['safety_paused_trades'] == baseline_paused
            funded_second = call(args.helper, {
                'operation': 'inspect', 'journal_path': str(journal),
                'checkpoint_path': str(checkpoint),
            }, env=second_env, fixture=True)
            second_hits = funded_second['watch_hits'] or []
            assert any(hit['outpoint'].startswith(second_funding_txid + ':') for hit in second_hits), second_hits
            bitcoin.available = False
            outage = call(args.agent, config_path)
            assert outage['backend_errors'] >= 1
            assert outage['safety_paused_trades'] == expected_trades
            assert len(outage['safety_pauses']) == expected_trades
            assert {item['trade_id'] for item in outage['safety_pauses']} == (
                signed_trade_ids | ({legacy_trade_id} if args.legacy_trade else set()))
            assert all('second_watch_risk' in item['reasons'] for item in outage['safety_pauses'])
            bitcoin.available = True
            second = call(args.agent, config_path)
            assert second['safety_paused_trades'] == expected_trades
            assert second['safety_pauses'] == outage['safety_pauses']
            reinspected = call(args.helper, {
                'operation': 'inspect', 'journal_path': str(journal),
                'checkpoint_path': str(checkpoint),
            }, env=fixture_env, fixture=True)
            reinspected_second = call(args.helper, {
                'operation': 'inspect', 'journal_path': str(journal),
                'checkpoint_path': str(checkpoint),
            }, env=second_env, fixture=True)
            assert second['trades'] == expected_trades
            assert reinspected['watch_hits'] == hits
            assert reinspected_second['watch_hits'] == second_hits
            assert reinspected['watch_reorg_pending']['second'] is True
            assert reinspected_second['watch_reorg_pending']['second'] is True
            assert bitcoin.broadcast_calls == purity.broadcast_calls == 0
            report = {
                'scenario': 'guarded agent process restart with two Electrum indexes',
                'source': 'electrum',
                'broadcast_calls': 0,
                'first_cycle': first,
                'continuous_first_cycle': continuous_first,
                'continuous_restarted_cycle': continuous_restarted,
                'launchd_supervision': launchd_supervision,
                'after_second_funding_cycle': after_second_funding,
                'bitcoin_outage_cycle': outage,
                'second_cycle': second,
                'observed_funding_txids': [funding_txid, second_funding_txid],
                'legacy_trade_without_transcript': args.legacy_trade,
                'legacy_watch_reorg_pending': legacy_risk_paused,
                'initial_watch_hit_counts': [len(hits), 0],
                'after_second_funding_watch_hit_counts': [len(hits), len(second_hits)],
                'restarted_watch_hit_counts': [len(reinspected['watch_hits'] or []),
                                                len(reinspected_second['watch_hits'] or [])],
                'watch_hit_count': len(hits) + len(second_hits),
                'limits': 'two funded public-key regtest trades, optional unfunded legacy READY; observation only, no unattended production supervision or full Phase 5 gate',
            }
            path = Path(args.report)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(report, indent=2) + '\n')
            print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
