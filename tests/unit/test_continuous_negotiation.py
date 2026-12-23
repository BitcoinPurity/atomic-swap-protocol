import os
from contextlib import closing, nullcontext
import http.server
import json
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import threading
import urllib.request
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / 'regtest' / 'continuous_negotiation.py'
sys.path.insert(0, str(SCRIPT.parent))


class NativeBuyFixtureTests(unittest.TestCase):
    def test_stalled_reveal_requires_native_settlement_and_independent_mode_before_nodes(self):
        base=[sys.executable,str(SCRIPT),'--bitcoin','/missing-btc','--purity','/missing-pur',
              '--report','/private/tmp/unused-stall.json','--stall-before-reveal','first']
        for flags,message in [([], 'requires --native-secret --prepare-funding --settle'),
                (['--native-secret','--prepare-funding','--settle','--refund-first','always'],
                 'runs separately from other financial/recovery modes')]:
            result=subprocess.run(base+flags,text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--stall-before-reveal '+message,result.stderr)
            self.assertEqual(result.stdout,'')

    def test_funded_abort_requires_refund_inventory_before_nodes(self):
        command = [sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                   '--purity', '/missing-purity', '--report', '/tmp/unused-funded-abort.json',
                   '--funded-abort']
        for flags in [[], ['--native-secret', '--prepare-funding'], ['--cancel-inventory']]:
            with self.subTest(flags=flags):
                result = subprocess.run(command + flags, text=True, capture_output=True, timeout=30)
                self.assertEqual(result.returncode, 2)
                self.assertIn('--funded-abort requires --refund-inventory', result.stderr)
                self.assertEqual(result.stdout, '')

    def test_buy_fixture_keeps_receipt_dependency_validation_before_nodes(self):
        command=[sys.executable,str(SCRIPT.parent/'multi_taker.py')]
        for name in ['bitcoin','purity','agent','negotiator','funding-probe','report']:
            command+=['--'+name,'/private/tmp/buy-unused-'+name]
        command+=['--buy','--public-receipt-inbox-agent']
        result=subprocess.run(command,capture_output=True,text=True,timeout=20)
        self.assertEqual(result.returncode,2)
        self.assertIn('public receipts require private proposals',result.stderr)


class NativePublicationFixtureTests(unittest.TestCase):
    def test_native_public_inbox_requires_private_proposals_before_starting_nodes(self):
        command = [sys.executable, str(SCRIPT.parent / 'multi_taker.py')]
        for name in ['bitcoin', 'purity', 'agent', 'negotiator', 'funding-probe', 'report']:
            command += ['--' + name, '/private/tmp/public-inbox-unused-' + name]
        command += ['--public-receipt-inbox-agent']
        result = subprocess.run(command, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 2)
        self.assertIn('public receipts require private proposals', result.stderr)

    def test_native_publication_requires_approved_private_proposals_before_starting_nodes(self):
        command = [sys.executable, str(SCRIPT.parent / 'multi_taker.py')]
        for name in ['bitcoin', 'purity', 'agent', 'negotiator', 'funding-probe', 'report']:
            command += ['--' + name, '/private/tmp/public-unused-' + name]
        command += ['--public-receipt-publication-agent']
        result = subprocess.run(command, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 2)
        self.assertIn('public receipts require private proposals', result.stderr)


class FeeProxyCountingTests(unittest.TestCase):
    def test_cancel_quote_snapshot_authenticates_all_outbox_entries(self):
        import sqlite3
        from cancel_quote_freshness import snapshot
        script = """
import {createCipheriv} from 'node:crypto';
import {hchacha20} from './tests/regtest/checkpoint_crypto.mjs';
function seal(label,body,n) {
 const key=Buffer.alloc(32,42),nonce=Buffer.alloc(24,n);
 const cipher=createCipheriv('chacha20-poly1305',hchacha20(key,nonce.subarray(0,16)),Buffer.concat([Buffer.alloc(4),nonce.subarray(16)]),{authTagLength:16});
 cipher.setAAD(Buffer.from(JSON.stringify(label)));
 return Buffer.concat([nonce,cipher.update(JSON.stringify(body)),cipher.final(),cipher.getAuthTag()]).toString('hex');
}
console.log(JSON.stringify([seal(['state','public-trade',9],{funding_cancel_requested:true},1),seal(['action','public-trade','cancel:public'],{type:'BROADCAST_CANCEL',txid:'public'},2)]));
"""
        sealed = json.loads(subprocess.run(['node','--input-type=module','-e',script],
            capture_output=True,text=True,check=True,timeout=10).stdout)
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/'journal.sqlite'
            with closing(sqlite3.connect(path)) as db, db:
                db.execute('CREATE TABLE trades(id TEXT,revision INTEGER,state TEXT)')
                db.execute('CREATE TABLE outbox(trade TEXT,id TEXT,payload TEXT,sent INTEGER)')
                db.execute('INSERT INTO trades VALUES(?,?,?)',('public-trade',9,sealed[0]))
                db.execute('INSERT INTO outbox VALUES(?,?,?,?)',('public-trade','cancel:public',sealed[1],0))
            self.assertEqual(snapshot(path),{'trades':[['public-trade',9,{'funding_cancel_requested':True}]],
                'outbox':[['public-trade','cancel:public',{'type':'BROADCAST_CANCEL','txid':'public'},0]]})


class FailedFixtureTests(unittest.TestCase):
    def test_participant_writer_selector_requires_exclusive_existing_probe_and_new_report(self):
        script=SCRIPT.with_name('durable_first_redeem_preparation.py')
        base=[sys.executable,str(script),'--bitcoin','missing','--purity','missing','--report','unused.json']
        mode=['--first-redeem-writer-race','before_request','--recovery-probe-cli',sys.executable]
        extras=[['--first-redeem-live-writer'],['--recovery-probe-cli',sys.executable],['--keep-failure'],
                ['--first-redeem-writer-race','before_request','--recovery-probe-cli','missing-cli']]
        extras += [mode+[flag] for flag in ['--supervised-broadcast-crash','--replacement-library','--replacement-agent',
                  '--replacement-eviction','--replacement-optin','--replacement-sign-confirm','--replacement-sign-expiry',
                  '--replacement-package','--replacement-package-growth','--replacement-dispatch-package','--replacement-clock-boundary',
                  '--replacement-crash','--initiator-quote','--initiator-agent','--bound-secret-missing','--initiator-exposure-crash',
                  '--source-outage','--post-sign-reorg','--crash-after-queue']]
        for extra in extras:
            r=subprocess.run(base+extra,capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('participant writer race',r.stderr);self.assertEqual(r.stdout,'')
        with tempfile.TemporaryDirectory() as folder:
            report=Path(folder)/'report.json';report.write_text('unchanged')
            r=subprocess.run(base+mode+['--report',str(report)],capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('participant writer race report must be new',r.stderr)
            self.assertEqual(report.read_text(),'unchanged')

    def test_reveal_writer_selector_requires_exclusive_existing_probe_and_new_report(self):
        script=SCRIPT.with_name('durable_second_redeem_dispatch.py')
        base=[sys.executable,str(script),'--report','unused.json']
        mode=['--reveal-writer-race','before_request','--recovery-probe-cli',sys.executable]
        extras=[['--reveal-live-writer'],['--recovery-probe-cli',sys.executable],['--keep-failure'],
                ['--reveal-writer-race','before_request','--recovery-probe-cli','missing-cli']]
        extras += [mode+[flag] for flag in ['--checkpoint-first-reveal','--broadcast-crash','--review-preflight-crash','--supervised-broadcast-crash','--mempool-eviction','--eviction-expiry-only','--second-redeem-replacement-agent']]
        extras.append(mode+['--second-redeem-replacement','normal'])
        for extra in extras:
            r=subprocess.run(base+extra,capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('reveal writer race',r.stderr);self.assertEqual(r.stdout,'')
        with tempfile.TemporaryDirectory() as folder:
            report=Path(folder)/'report.json';report.write_text('unchanged')
            r=subprocess.run(base+mode+['--report',str(report)],capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('reveal writer race report must be new',r.stderr)
            self.assertEqual(report.read_text(),'unchanged')

    def test_cancel_writer_selector_requires_normal_agent_mode_and_exclusive_existing_probe(self):
        script=SCRIPT.with_name('durable_cancel_attention.py')
        base=[sys.executable,str(script),'--bitcoin','missing','--purity','missing','--report','unused.json']
        mode=['--cancel-agent-preparation','--cancel-agent-request','--cancel-writer-race','before_request','--recovery-probe-cli',sys.executable]
        extras=[['--cancel-live-writer'],['--recovery-probe-cli',sys.executable],['--keep-failure'],
            ['--cancel-writer-race','before_request','--recovery-probe-cli',sys.executable],
            ['--cancel-agent-preparation','--cancel-writer-race','before_request','--recovery-probe-cli',sys.executable],
            mode+['--recovery-probe-cli','missing-cli']]
        extras += [mode+[fault] for fault in ['--supervised-broadcast-crash','--peer-abort','--cancel-agent-replacement','--late-confirm','--cancel-preparation-crash']]
        for extra in extras:
            r=subprocess.run(base+extra,capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('cancel writer race',r.stderr);self.assertEqual(r.stdout,'')
        with tempfile.TemporaryDirectory() as folder:
            report=Path(folder)/'report.json';report.write_text('unchanged')
            r=subprocess.run(base+mode+['--report',str(report)],capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('cancel writer race report must be new',r.stderr);self.assertEqual(report.read_text(),'unchanged')

    def test_refund_writer_selector_requires_preparation_and_exclusive_existing_probe(self):
        script=SCRIPT.with_name('durable_refund_preparation.py')
        base=[sys.executable,str(script),'--report','unused.json']
        for extra in [['--refund-live-writer'],['--recovery-probe-cli',sys.executable],['--keep-failure'],
                      ['--refund-writer-race','before_request','--recovery-probe-cli',sys.executable],
                      ['--refund-writer-race','before_request','--agent-preparation','--recovery-probe-cli','missing-cli'],
                      ['--refund-writer-race','accepted_response','--agent-preparation','--recovery-probe-cli',sys.executable,'--supervised-broadcast-crash'],
                      ['--refund-writer-race','accepted_response','--agent-preparation','--recovery-probe-cli',sys.executable,'--agent-replacement'],
                      ['--refund-writer-race','accepted_response','--agent-preparation','--recovery-probe-cli',sys.executable,'--crash-after-queue']]:
            r=subprocess.run(base+extra,capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('refund writer race',r.stderr)
            self.assertEqual(r.stdout,'')
        with tempfile.TemporaryDirectory() as folder:
            report=Path(folder)/'report.json';report.write_text('unchanged')
            r=subprocess.run(base+['--refund-writer-race','before_request','--agent-preparation','--recovery-probe-cli',sys.executable,'--report',str(report)],capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('refund writer race report must be new',r.stderr)
            self.assertEqual(report.read_text(),'unchanged')

    def test_cpfp_writer_selector_requires_exclusive_existing_probe_cli(self):
        script=SCRIPT.with_name('durable_cpfp_dispatch.py')
        base=[sys.executable,str(script),'--report','unused.json']
        for extra in [['--cpfp-live-writer'],['--recovery-probe-cli',sys.executable],['--keep-failure'],
                      ['--cpfp-writer-race','before_request','--recovery-probe-cli','missing-cli'],
                      ['--cpfp-writer-race','accepted_response','--recovery-probe-cli',sys.executable,'--broadcast-crash'],
                      ['--cpfp-writer-race','accepted_response','--recovery-probe-cli',sys.executable,'--supervised-broadcast-crash']]:
            r=subprocess.run(base+extra,capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('CPFP writer race',r.stderr)
            self.assertEqual(r.stdout,'')

    def test_live_funding_selector_requires_the_exclusive_fence_mode(self):
        script=SCRIPT.with_name('durable_funding_dispatch.py')
        base=[sys.executable,str(script),'--report','unused.json','--funding-live-writer']
        for extra in [[],['--funding-writer-race','before_request','--recovery-probe-cli',sys.executable,'--abort'],
                      ['--funding-writer-race','accepted_response','--recovery-probe-cli',sys.executable,'--supervised-broadcast-crash']]:
            r=subprocess.run(base+extra,capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('funding writer race',r.stderr)
            self.assertEqual(r.stdout,'')

    def test_funding_writer_race_selector_requires_exclusive_existing_probe_cli(self):
        script=SCRIPT.with_name('durable_funding_dispatch.py')
        for extra in [[],['--abort'],['--broadcast-crash'],['--supervised-broadcast-crash']]:
            r=subprocess.run([sys.executable,str(script),'--report','unused.json','--funding-writer-race','before_request','--recovery-probe-cli','missing-cli',*extra],capture_output=True,text=True,timeout=10)
            self.assertEqual(r.returncode,2);self.assertIn('funding writer race',r.stderr)
            self.assertEqual(r.stdout,'')

    def test_recovery_command_keeps_native_paths_and_explicit_argv_literal(self):
        from unittest.mock import patch
        import recovery_authorization_checkpoint as fixture
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'config with spaces.json';path.write_text('{}')
            for command,expected in [('native path',['native path']), (Path('native path'),['native path']), ([sys.executable,'script path','literal $(argument)'],[sys.executable,'script path','literal $(argument)'])]:
                with patch.object(fixture.subprocess,'Popen',side_effect=RuntimeError('captured command')) as launch:
                    with self.assertRaisesRegex(RuntimeError,'captured command'):
                        fixture.episode(command,path,{'journal_path':'unused','checkpoint_path':'unused'})
                    self.assertEqual(launch.call_args.args[0],[*expected,'--config',str(path)])
                    self.assertNotIn('shell',launch.call_args.kwargs)

    def test_recovery_review_callback_runs_before_stdin_approval(self):
        from unittest.mock import patch
        import recovery_authorization_checkpoint as fixture
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);binary=root/'cli';path=root/'config.json';marker=root/'observed'
            binary.write_text('#!'+sys.executable+'\nimport json,sys\nfrom pathlib import Path\n'
                +"print(json.dumps({'status':'awaiting_approval','context':'context'}),flush=True)\n"
                +"reply=json.loads(sys.stdin.readline())\n"
                +f"assert Path({str(marker)!r}).exists()\n"
                +"assert reply=={'approve':True,'context':'context'}\n"
                +"print(json.dumps({'status':'authorized'}),flush=True)\n")
            binary.chmod(0o700);path.write_text('{}');seen=[]
            def during(record):
                seen.append(record);marker.write_text('observed')
            with patch.object(fixture,'snapshot',return_value={'observed':True}):
                result=fixture.episode([sys.executable,binary],path,{'journal_path':'unused','checkpoint_path':'unused'},True,during_review=during)
            self.assertEqual(result['exit_code'],0)
            self.assertEqual(len(seen),1)
            self.assertEqual(result['reviewed_disk'],{'observed':True})
            self.assertTrue(result['children_reaped'])

    def test_recovery_authorization_checkpoints_require_mixed_cpfp_history(self):
        script = SCRIPT.with_name('emergency_refund.py')
        for flags, message in [
            ([], 'requires --mixed-cancel-history --cpfp-before-cancel'),
            (['--cancel-reactivate', '--mixed-cancel-history'], 'requires --mixed-cancel-history --cpfp-before-cancel'),
            (['--cancel-reactivate', '--mixed-cancel-history', '--cpfp-before-cancel'], 'fault CLI must exist'),
        ]:
            result = subprocess.run([sys.executable, str(script), '--leg', 'first', '--report', '/tmp/unused-recovery-checkpoints.json',
                '--recovery-authorization-checkpoints', '/missing-recovery', *flags], text=True, capture_output=True, timeout=30)
            self.assertEqual(result.returncode, 2)
            self.assertIn(message, result.stderr)
            self.assertEqual(result.stdout, '')

    def test_native_unspent_recovery_requires_stale_native_settlement_matrix(self):
        for flags in [[], ['--native-secret', '--prepare-funding', '--settle']]:
            result=subprocess.run([sys.executable,str(SCRIPT),'--bitcoin','/missing-bitcoin',
                '--purity','/missing-purity','--report','/missing-report','--native-unspent-recovery',*flags],
                text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--native-unspent-recovery requires --native-stale-recovery',result.stderr)
            self.assertEqual(result.stdout,'')

    def test_native_stale_recovery_requires_settled_native_sources_and_new_report(self):
        mode='--native-stale-recovery'
        required=['--native-secret','--prepare-funding','--settle']
        for flags,message in [([], 'requires --native-secret --prepare-funding --settle'),
                              (required+['--restore-review'], 'runs separately'),
                              (required+['--native-funding-sign-checkpoint'], 'runs separately')]:
            result=subprocess.run([sys.executable,str(SCRIPT),'--bitcoin','/missing-bitcoin',
                '--purity','/missing-purity','--report','/tmp/unused-native-stale-recovery.json',mode,*flags],
                text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2);self.assertIn(message,result.stderr);self.assertEqual(result.stdout,'')
        with tempfile.TemporaryDirectory() as directory:
            report=Path(directory)/'existing.json';report.write_text('existing')
            result=subprocess.run([sys.executable,str(SCRIPT),'--bitcoin','/missing-bitcoin',
                '--purity','/missing-purity','--report',str(report),mode,*required],
                text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2);self.assertIn('report must be new',result.stderr)
            self.assertEqual(report.read_text(),'existing')

    def test_native_funding_sign_checkpoint_requires_fresh_isolated_preparation(self):
        for flags,message in [
            ([], '--native-funding-sign-checkpoint requires --native-secret --prepare-funding'),
            (['--native-secret','--prepare-funding','--native-funding-checkpoint'], '--native-funding-sign-checkpoint runs separately'),
            (['--native-secret','--prepare-funding','--settle'], '--native-funding-sign-checkpoint runs separately'),
        ]:
            result=subprocess.run([sys.executable,str(SCRIPT),'--bitcoin','/missing-bitcoin',
                '--purity','/missing-purity','--report','/tmp/unused-native-funding-sign.json',
                '--native-funding-sign-checkpoint',*flags],text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2);self.assertIn(message,result.stderr);self.assertEqual(result.stdout,'')
        with tempfile.TemporaryDirectory() as directory:
            report=Path(directory)/'existing.json';report.write_text('existing')
            result=subprocess.run([sys.executable,str(SCRIPT),'--bitcoin','/missing-bitcoin',
                '--purity','/missing-purity','--native-funding-sign-checkpoint','--native-secret','--prepare-funding',
                '--report',str(report)],text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2);self.assertIn('native funding signing report must be new',result.stderr)
            self.assertEqual(report.read_text(),'existing');self.assertEqual(result.stdout,'')

    def test_native_funding_checkpoint_requires_isolated_funding_and_new_report(self):
        for flags,message in [
            ([], '--native-funding-checkpoint requires --native-secret --prepare-funding'),
            (['--native-secret','--prepare-funding','--settle'], '--native-funding-checkpoint runs separately'),
            (['--native-secret','--prepare-funding','--native-secret-checkpoint'], '--native-funding-checkpoint runs separately'),
            (['--native-secret','--prepare-funding','--native-funding-notice-dispatch'], '--native-funding-checkpoint runs separately'),
        ]:
            with self.subTest(flags=flags):
                result=subprocess.run([sys.executable,str(SCRIPT),'--bitcoin','/missing-bitcoin',
                    '--purity','/missing-purity','--report','/tmp/unused-native-funding.json',
                    '--native-funding-checkpoint',*flags],text=True,capture_output=True,timeout=30)
                self.assertEqual(result.returncode,2);self.assertIn(message,result.stderr);self.assertEqual(result.stdout,'')
        with tempfile.TemporaryDirectory() as directory:
            report=Path(directory)/'existing.json';report.write_text('public-existing-report')
            result=subprocess.run([sys.executable,str(SCRIPT),'--bitcoin','/missing-bitcoin',
                '--purity','/missing-purity','--native-funding-checkpoint','--native-secret','--prepare-funding',
                '--report',str(report)],text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2);self.assertIn('native funding report must be new',result.stderr)
            self.assertEqual(report.read_text(),'public-existing-report');self.assertEqual(result.stdout,'')

    def test_native_reveal_checkpoint_requires_native_funding_and_isolated_settlement(self):
        for flags,message in [
            ([], '--native-reveal-checkpoint requires'),
            (['--native-secret','--prepare-funding','--settle','--restore-review'], '--native-reveal-checkpoint runs separately'),
            (['--native-secret','--prepare-funding','--settle','--native-secret-checkpoint'], '--native-reveal-checkpoint runs separately'),
        ]:
            with self.subTest(flags=flags):
                p=subprocess.run([sys.executable,str(SCRIPT),'--bitcoin','/missing-bitcoin',
                    '--purity','/missing-purity','--report','/tmp/unused-native-reveal.json',
                    '--native-reveal-checkpoint',*flags],text=True,capture_output=True,timeout=30)
                self.assertEqual(p.returncode,2);self.assertIn(message,p.stderr);self.assertEqual(p.stdout,'')

    def test_native_secret_checkpoint_requires_native_secret_and_isolated_mode(self):
        for flags, message in [
            ([], '--native-secret-checkpoint requires --native-secret'),
            (['--native-secret','--prepare-funding'], '--native-secret-checkpoint runs separately'),
            (['--native-secret','--unreleased-inventory'], '--native-secret-checkpoint runs separately'),
            (['--native-secret','--native-inventory-checkpoint'], '--native-secret-checkpoint runs separately'),
        ]:
            with self.subTest(flags=flags):
                p = subprocess.run([sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                    '--purity', '/missing-purity', '--report', '/tmp/unused-native-secret.json',
                    '--native-secret-checkpoint', *flags], text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn(message,p.stderr)
                self.assertEqual(p.stdout,'')

    def test_native_inventory_checkpoint_requires_captured_inventory_source(self):
        for flags in ([], ['--inventory-resolution'], ['--refund-inventory'],
                      ['--cancel-inventory']):
            with self.subTest(flags=flags):
                p = subprocess.run([sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                    '--purity', '/missing-purity', '--report', '/tmp/unused-native-inventory.json',
                    '--native-inventory-checkpoint', *flags], text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--native-inventory-checkpoint requires an inventory checkpoint source', p.stderr)
                self.assertEqual(p.stdout, '')

    def test_native_inventory_checkpoint_accepts_unreleased_and_cancel_sources(self):
        for flag, message in [
            ('--unreleased-inventory-checkpoint', '--unreleased-inventory-checkpoint requires --unreleased-inventory'),
            ('--cancel-inventory-checkpoint', '--cancel-inventory-checkpoint requires --cancel-inventory'),
        ]:
            with self.subTest(flag=flag):
                p = subprocess.run([sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                    '--purity', '/missing-purity', '--report', '/tmp/unused-native-abort.json',
                    '--native-inventory-checkpoint', flag], text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn(message, p.stderr)
                self.assertEqual(p.stdout, '')

    def test_settled_checkpoint_requires_native_settled_inventory(self):
        for flags in ([], ['--native-secret', '--prepare-funding'],
                      ['--refund-inventory'], ['--cancel-inventory']):
            with self.subTest(flags=flags):
                p = subprocess.run([sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                    '--purity', '/missing-purity', '--report', '/tmp/unused-settled-checkpoint.json',
                    '--settled-inventory-checkpoint', *flags], text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--settled-inventory-checkpoint requires --inventory-resolution', p.stderr)
                self.assertEqual(p.stdout, '')

    def test_refund_checkpoint_requires_native_refund_mode(self):
        for flags in ([], ['--native-secret', '--prepare-funding'],
                      ['--cancel-inventory'], ['--inventory-resolution']):
            with self.subTest(flags=flags):
                p = subprocess.run([sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                    '--purity', '/missing-purity', '--report', '/tmp/unused-refund-checkpoint.json',
                    '--refund-inventory-checkpoint', *flags], text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--refund-inventory-checkpoint requires --refund-inventory', p.stderr)
                self.assertEqual(p.stdout, '')

    def test_cancel_checkpoint_requires_native_cancel_mode(self):
        for flags in ([], ['--native-secret', '--prepare-funding'],
                      ['--unreleased-inventory'], ['--refund-inventory']):
            with self.subTest(flags=flags):
                p = subprocess.run([sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                    '--purity', '/missing-purity', '--report', '/tmp/unused-cancel-checkpoint.json',
                    '--cancel-inventory-checkpoint', *flags], text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--cancel-inventory-checkpoint requires --cancel-inventory', p.stderr)
                self.assertEqual(p.stdout, '')

    def test_unreleased_checkpoint_requires_native_unreleased_mode(self):
        for flags in ([], ['--native-secret'], ['--cancel-inventory'], ['--refund-inventory']):
            with self.subTest(flags=flags):
                p = subprocess.run([sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                    '--purity', '/missing-purity', '--report', '/tmp/unused-inventory-checkpoint.json',
                    '--unreleased-inventory-checkpoint', *flags], text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--unreleased-inventory-checkpoint requires --unreleased-inventory', p.stderr)
                self.assertEqual(p.stdout, '')

    def test_counterparty_cancel_refund_requires_reverse_late_funding(self):
        for flags in ([], ['--reverse'], ['--cancel-late-refund'],
                      ['--cancel-inventory', '--native-secret', '--prepare-funding', '--cancel-late-refund']):
            with self.subTest(flags=flags):
                p = subprocess.run([sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                    '--purity', '/missing-purity', '--report', '/tmp/unused-counterparty-cancel.json',
                    '--cancel-counterparty-refund', *flags], text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--cancel-counterparty-refund requires --reverse --cancel-late-refund', p.stderr)
                self.assertEqual(p.stdout, '')

    def test_late_cancel_refund_requires_cancel_inventory(self):
        for flags in ([], ['--native-secret', '--prepare-funding'], ['--refund-inventory']):
            with self.subTest(flags=flags):
                p = subprocess.run([sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                    '--purity', '/missing-purity', '--report', '/tmp/unused-late-cancel.json',
                    '--cancel-late-refund', *flags], text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--cancel-late-refund requires --cancel-inventory', p.stderr)
                self.assertEqual(p.stdout, '')

    def test_native_cancel_inventory_requires_funding_and_isolated_buy_mode(self):
        base = [sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                '--purity', '/missing-purity', '--report', '/tmp/unused-native-cancel.json',
                '--cancel-inventory']
        for flags in ([], ['--native-secret'], ['--prepare-funding']):
            with self.subTest(flags=flags):
                p = subprocess.run(base + flags, text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--cancel-inventory requires --native-secret --prepare-funding', p.stderr)
        for flags in (['--settle'], ['--inventory-resolution'], ['--restore-review'],
                      ['--unreleased-inventory'], ['--refund-inventory'],
                      ['--checkpoint-funding-notice'], ['--native-funding-notice-dispatch'],
                      ['--checkpoint-funding-notice-intake', 'first'], ['--inventory-reorg-leg', 'first']):
            with self.subTest(flags=flags):
                p = subprocess.run(base + ['--native-secret', '--prepare-funding', *flags],
                                   text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--cancel-inventory runs separately from other funds and recovery modes', p.stderr)
                self.assertEqual(p.stdout, '')
        p = subprocess.run([sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                            '--purity', '/missing-purity', '--report', '/tmp/unused-native-buy.json',
                            '--buy'], text=True, capture_output=True, timeout=30)
        self.assertEqual(p.returncode, 2)
        self.assertIn('--buy requires --cancel-inventory', p.stderr)

    def test_native_refund_inventory_requires_native_funding_and_isolated_mode(self):
        base = [sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                '--purity', '/missing-purity', '--report', '/tmp/unused-native-refund.json',
                '--refund-inventory']
        for flags in ([], ['--native-secret'], ['--prepare-funding']):
            with self.subTest(flags=flags):
                p = subprocess.run(base + flags, text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--refund-inventory requires --native-secret --prepare-funding', p.stderr)
        for flags in (['--settle'], ['--inventory-resolution'], ['--restore-review'],
                      ['--unreleased-inventory'], ['--checkpoint-funding-notice'],
                      ['--native-funding-notice-dispatch'], ['--checkpoint-funding-notice-intake', 'first']):
            with self.subTest(flags=flags):
                p = subprocess.run(base + ['--native-secret', '--prepare-funding', *flags],
                                   text=True, capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--refund-inventory runs separately from other funds and recovery modes', p.stderr)
                self.assertEqual(p.stdout, '')

    def test_native_unreleased_inventory_requires_native_secret_and_no_funds_modes(self):
        base = [sys.executable, str(SCRIPT), '--bitcoin', '/missing-bitcoin',
                '--purity', '/missing-purity', '--report', '/tmp/unused-native-inventory.json',
                '--unreleased-inventory']
        p = subprocess.run(base, text=True, capture_output=True, timeout=30)
        self.assertEqual(p.returncode, 2)
        self.assertIn('--unreleased-inventory requires --native-secret', p.stderr)
        for flags in (['--prepare-funding'], ['--settle'], ['--restore-review'],
                      ['--inventory-resolution'], ['--checkpoint-funding-notice'],
                      ['--native-funding-notice-dispatch'], ['--checkpoint-funding-notice-intake', 'first']):
            with self.subTest(flags=flags):
                p = subprocess.run(base + ['--native-secret', *flags], text=True,
                                   capture_output=True, timeout=30)
                self.assertEqual(p.returncode, 2)
                self.assertIn('--unreleased-inventory runs separately from funds and recovery modes', p.stderr)
                self.assertEqual(p.stdout, '')

    def test_retired_fixture_rejects_node_options_without_creating_state(self):
        with tempfile.TemporaryDirectory(prefix='purity-retention-unit-') as tmp:
            root = Path(tmp)
            result = subprocess.run(
                [sys.executable, str(SCRIPT), '--bitcoin', str(root/'missing-bitcoind'),
                 '--purity', str(root/'missing-purity'), '--report', str(root/'report.json'),
                 '--keep-failure'],
                env={**os.environ, 'TMPDIR': str(root)}, text=True, capture_output=True,
                timeout=30)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(list(root.glob('purity-native-negotiation-*')), [])
            self.assertIn('Core RPC fixture retired', result.stderr)
            self.assertEqual(result.stdout, '')
            self.assertFalse((root/'report.json').exists())

    def test_default_failure_cleans_fixture(self):
        with tempfile.TemporaryDirectory(prefix='purity-retention-unit-') as tmp:
            root = Path(tmp)
            result = subprocess.run(
                [sys.executable, str(SCRIPT), '--bitcoin', str(root/'missing-bitcoind'),
                 '--purity', str(root/'missing-purity'), '--report', str(root/'report.json')],
                env={**os.environ, 'TMPDIR': str(root)}, text=True, capture_output=True,
                timeout=30)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(list(root.glob('purity-native-negotiation-*')), [])
            self.assertNotIn('failed fixture retained', result.stderr)
            self.assertEqual(result.stdout, '')


    def test_import_checkpoint_selector_requires_mixed_cpfp_history_and_existing_binary(self):
        script=SCRIPT.with_name('emergency_refund.py')
        for extra in [[],['--cancel-reactivate','--mixed-cancel-history'],
                      ['--cancel-reactivate','--mixed-cancel-history','--cpfp-before-cancel']]:
            result=subprocess.run([sys.executable,str(script),'--leg','first','--report','unused.json',
                '--recovery-import-checkpoints','missing-fault-cli',*extra],
                text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--recovery-import-checkpoints requires',result.stderr)
            self.assertEqual(result.stdout,'')

    def test_initialization_checkpoint_selector_requires_mixed_cpfp_history_and_existing_binary(self):
        script=SCRIPT.with_name('emergency_refund.py')
        for extra in [[],['--cancel-reactivate','--mixed-cancel-history'],
                      ['--cancel-reactivate','--mixed-cancel-history','--cpfp-before-cancel']]:
            result=subprocess.run([sys.executable,str(script),'--leg','first','--report','unused.json',
                '--recovery-initialization-checkpoints','missing-fault-cli',*extra],
                text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--recovery-initialization-checkpoints requires',result.stderr)
            self.assertEqual(result.stdout,'')

    def test_export_copies_keep_same_basename_journals_separate(self):
        import hashlib
        import sqlite3
        from unittest.mock import patch
        from checkpoint_matrix import snapshot
        from recovery_export_boundaries import exercise
        class FirstCommandReached(Exception):
            pass
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);root.chmod(0o700)
            source=root/'source';source.mkdir(mode=0o700)
            check=source/'checkpoint';check.mkdir(mode=0o700)
            journal=source/'same.sqlite';checkpoint=check/'same.sqlite'
            with sqlite3.connect(journal) as db:
                db.executescript('CREATE TABLE writer_fence(id,epoch); INSERT INTO writer_fence VALUES(1,1); CREATE TABLE trades(id,revision,state); CREATE TABLE outbox(trade,id,payload,sent);')
            digest=hashlib.sha256(json.dumps([1,[],[]],separators=(',',':')).encode()).digest()
            with sqlite3.connect(checkpoint) as db:
                db.executescript('CREATE TABLE checkpoint(id,digest); CREATE TABLE takeover_pending(id,previous,next);')
                db.execute('INSERT INTO checkpoint VALUES(1,?)',(digest,))
            config={'journal_path':str(journal),'checkpoint_path':str(checkpoint),'journal_key_path':str(root/'fixture.key')}
            before=snapshot(journal,checkpoint)
            def stop(command,**kwargs):
                copied=json.loads(Path(command[-1]).read_text())
                self.assertNotEqual(copied['journal_path'],copied['checkpoint_path'])
                self.assertEqual(snapshot(copied['journal_path'],copied['checkpoint_path']),before)
                self.assertEqual(snapshot(journal,checkpoint),before)
                raise FirstCommandReached()
            with patch('recovery_export_boundaries.subprocess.run',side_effect=stop):
                with self.assertRaises(FirstCommandReached):
                    exercise(root,config,'11'*32,'same-name','fixture','default')

    def test_export_boundary_selector_requires_mixed_cpfp_history_and_existing_binary(self):
        script=SCRIPT.with_name('emergency_refund.py')
        for extra in [[],['--cancel-reactivate','--mixed-cancel-history'],
                      ['--cancel-reactivate','--mixed-cancel-history','--cpfp-before-cancel']]:
            result=subprocess.run([sys.executable,str(script),'--leg','first','--report','unused.json',
                '--recovery-export-boundaries','missing-fault-cli',*extra],
                text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--recovery-export-boundaries requires',result.stderr)
            self.assertEqual(result.stdout,'')

    def test_writer_checkpoint_selector_requires_mixed_cpfp_history_and_existing_binary(self):
        script=SCRIPT.with_name('emergency_refund.py')
        for extra in [[],['--cancel-reactivate','--mixed-cancel-history'],
                      ['--cancel-reactivate','--mixed-cancel-history','--cpfp-before-cancel']]:
            result=subprocess.run([sys.executable,str(script),'--leg','first','--report','unused.json',
                '--recovery-writer-checkpoints','missing-fault-cli',*extra],
                text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--recovery-writer-checkpoints requires',result.stderr)
            self.assertEqual(result.stdout,'')

    def test_writer_race_selector_requires_mixed_cpfp_history_and_existing_binary(self):
        script=SCRIPT.with_name('emergency_refund.py')
        for extra in [[],['--cancel-reactivate','--mixed-cancel-history'],
                      ['--cancel-reactivate','--mixed-cancel-history','--cpfp-before-cancel']]:
            result=subprocess.run([sys.executable,str(script),'--leg','first','--report','unused.json',
                '--recovery-writer-races','missing-fault-cli',*extra],
                text=True,capture_output=True,timeout=30)
            self.assertEqual(result.returncode,2)
            self.assertIn('--recovery-writer-races requires',result.stderr)
            self.assertEqual(result.stdout,'')


class FundingNoticeReportPrivacy(unittest.TestCase):
    def test_native_funding_notice_mode_requires_funding_and_isolates_other_matrices(self):
        base=[sys.executable,str(SCRIPT),'--bitcoin','missing-bitcoin','--purity','missing-purity',
            '--report','unused.json','--native-funding-notice-dispatch']
        result=subprocess.run(base,text=True,capture_output=True,timeout=30)
        self.assertEqual(result.returncode,2)
        self.assertIn('--native-funding-notice-dispatch requires --prepare-funding',result.stderr)
        for extra in [['--settle'],['--checkpoint-funding-notice'],['--checkpoint-funding-notice-intake','first'],
            ['--checkpoint-funding-notice-intake','second'],['--inventory-resolution'],['--restore-review']]:
            with self.subTest(extra=extra):
                result=subprocess.run([*base,'--native-secret','--prepare-funding',*extra],
                    text=True,capture_output=True,timeout=30)
                self.assertEqual(result.returncode,2)
                self.assertIn('--native-funding-notice-dispatch must run separately',result.stderr)
                self.assertEqual(result.stdout,'')

    def test_network_report_removes_every_nested_recoverable_snapshot(self):
        from funding_notice_checkpoint import public_report
        private={'native_funding_notice_dispatch':[{'source_before':{'sealed_rows':[1,[],[]],
            'actual_digest':'public-digest'},'rows':[{'invocations':[{'after_disk':{'sealed_rows':[2,[],[]],
            'current_digest':'public-digest'}}]}]}]}
        saved=public_report(private)
        self.assertNotIn('sealed_rows',json.dumps(saved))
        self.assertEqual(saved['native_funding_notice_dispatch'][0]['source_before'],{'actual_digest':'public-digest'})
        self.assertIn('sealed_rows',private['native_funding_notice_dispatch'][0]['source_before'])
        private['native_funding_notice_dispatch'][0]['rows'][0]['secret_hex']='ab'*32
        with self.assertRaises(ValueError):public_report(private)

    def test_native_dispatch_modes_do_not_mix_checkpoint_matrices(self):
        native=SCRIPT.with_name('native_negotiation.py')
        modes=[[flag] for flag in ['--checkpoint-controls','--checkpoint-creation','--checkpoint-intake',
                     '--checkpoint-inbox','--checkpoint-empty-inbox','--relay-pagination','--checkpoint-peer-ready']]
        modes.extend([['--checkpoint-peer-termination','ABORT'],['--checkpoint-termination-controls','ABORT_ACK']])
        for flags in modes:
            with self.subTest(flags=flags):
                result=subprocess.run([sys.executable,str(native),
                    '--report','unused.json','--native-dispatch',*flags],
                    text=True,capture_output=True,timeout=30)
                self.assertEqual(result.returncode,2)
                self.assertIn('--native-dispatch must run separately',result.stderr)
                self.assertEqual(result.stdout,'')

    def test_native_dispatch_failure_retention_is_explicit_and_private(self):
        for retain in [False,True]:
            with self.subTest(retain=retain),tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp)
                result=subprocess.run([sys.executable,str(SCRIPT.with_name('native_negotiation.py')),
                    '--negotiator',str(root/'missing-negotiator'),
                    '--report',str(root/'report.json'),'--native-dispatch',
                    *(['--keep-failure'] if retain else [])],
                    env={**os.environ,'TMPDIR':str(root)},text=True,capture_output=True,timeout=30)
                self.assertNotEqual(result.returncode,0)
                fixtures=list(root.glob('purity-native-negotiation-*'))
                self.assertEqual(len(fixtures),int(retain))
                if retain:
                    self.assertEqual(fixtures[0].stat().st_mode&0o777,0o700)
                    self.assertTrue((fixtures[0]/'bitcoin.json').exists())
                    self.assertIn(f'failed fixture retained at {fixtures[0]}',result.stderr)
                self.assertFalse((root/'report.json').exists())
                self.assertEqual(result.stdout,'')

    def test_notice_intake_isolated_from_creation_and_settlement(self):
        for extra in ['--settle','--checkpoint-funding-notice']:
            with self.subTest(extra=extra):
                result=subprocess.run([sys.executable,str(SCRIPT),'--bitcoin','missing-bitcoin',
                    '--purity','missing-purity','--report','unused.json','--native-secret',
                    '--prepare-funding','--checkpoint-funding-notice-intake','second',extra],
                    text=True,capture_output=True,timeout=30)
                self.assertEqual(result.returncode,2)
                self.assertIn('--checkpoint-funding-notice-intake must run separately',result.stderr)
                self.assertEqual(result.stdout,'')

    def test_notice_checkpoint_mode_cannot_publish_settlement_secret(self):
        result=subprocess.run([sys.executable,str(SCRIPT),'--bitcoin','missing-bitcoin',
            '--purity','missing-purity','--report','unused.json','--native-secret',
            '--prepare-funding','--checkpoint-funding-notice','--settle'],
            text=True,capture_output=True,timeout=30)
        self.assertEqual(result.returncode,2)
        self.assertIn('--checkpoint-funding-notice must run separately from settlement',result.stderr)
        self.assertEqual(result.stdout,'')

    def test_nested_ciphertexts_cannot_expose_fixture_secrets_in_public_report(self):
        from funding_notice_checkpoint import public_report
        private={'group':{'before_disk':{'sealed_rows':[1,[["trade",1,"secret ciphertext"]],[]],
            'actual_digest':'ab'*32,'trades':[{'sealed_digest':'cd'*32}]}},'event':{'nonce':'ef'*32}}
        saved=public_report(private)
        self.assertNotIn('sealed_rows',json.dumps(saved))
        self.assertNotIn('secret ciphertext',json.dumps(saved))
        self.assertEqual(saved['group']['before_disk']['actual_digest'],'ab'*32)
        self.assertEqual(saved['event'],private['event'])
        self.assertIn('sealed_rows',private['group']['before_disk'])

    def test_accidental_plaintext_secret_is_rejected_before_report_write(self):
        from funding_notice_checkpoint import public_report
        with self.assertRaises(ValueError):
            public_report({'nested':[{'secret_hex':'07'*32}]})


if __name__ == '__main__':
    unittest.main()


class FundedRefundNegotiationWindowTests(unittest.TestCase):
    def test_refund_and_late_redeem_scenarios_negotiate_complete_window_before_signing(self):
        import continuous_negotiation as driver
        import guarded_secret_reveal as guarded
        class Prepared(Exception):
            pass
        for mode in ['equal', 'mature', 'always']:
            for reverse in [False, True]:
                observed = {}
                def index_profile(chain, root, clock, marker):
                    profile = json.loads(Path(f'specs/chain-profiles/{chain}-vector.json').read_text())
                    (root/f'{chain}.json').write_text(json.dumps({**profile, 'network':'regtest', 'runtime_enabled':True}))
                    return nullcontext()
                def inspect_electrum_agreement(binary, *, env, operation, leg):
                    self.assertEqual((operation, leg), ('describe', 'first'))
                    events = [item['event'] for item in json.loads(Path(env['PURITY_REGTEST_EVENTS_PATH']).read_text())]
                    observed.update(order=events[0], proposal=events[1]['payload'], terms=events[2]['payload']['settlement'])
                    raise Prepared()
                scenario = ['--settle','--refund-first',mode] if mode=='always' else ['--settle','--late-first-redeem',mode]
                argv = ['continuous_negotiation', '--native-secret','--prepare-funding',*scenario]
                if reverse:
                    argv.append('--reverse')
                with tempfile.TemporaryDirectory() as reports, mock.patch.object(sys, 'argv', argv), self.assertRaises(Prepared):
                    argv.extend(['--report', str(Path(reports)/'report.json')])
                    with mock.patch.object(guarded,'ElectrumFixture',side_effect=index_profile), mock.patch.object(guarded,'run_public_fixture',side_effect=inspect_electrum_agreement):
                        driver.main()
                anchor = int(observed['order']['created_at'])
                expected = (1200,1600,1800)
                deadlines = observed['terms']['deadlines']
                for name, offset in zip(['first_funding_utc','second_funding_utc','latest_reveal_utc'], expected):
                    value = str(anchor+offset)
                    self.assertEqual(deadlines[name],value)
                    self.assertEqual(observed['proposal']['constraints'][name if name == 'latest_reveal_utc' else 'latest_'+name],value)
                self.assertEqual(int(observed['order']['expires_at'])-anchor,900)
                self.assertEqual(int(observed['terms']['first']['refund_locktime'])-anchor,7200)
                self.assertEqual(int(observed['terms']['second']['refund_locktime'])-anchor,3600)
