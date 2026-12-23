"""Exercise the durable script watcher against two local Electrum indexes."""
import argparse
from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

from electrum_fixture import ElectrumFixture, GENESIS, run_public_fixture, wire_hash


def fixture(binary, *, env=None, **request):
    try:
        return run_public_fixture(binary, env=env, **request)
    except subprocess.CalledProcessError as error:
        raise RuntimeError(f'watch fixture {request["operation"]} failed: {error.stderr.strip()}') from error


def poll(binary, journal, node, genesis, leg, revision, checkpoint_path=None, *, env=None):
    assert genesis == wire_hash(GENESIS)
    return fixture(binary, env=env, operation='poll', journal_path=str(journal),
                   **({'checkpoint_path':checkpoint_path} if checkpoint_path else {}),
                   backend=node.connection, leg=leg, expected_revision=revision)


@contextmanager
def electrum_watch(helper):
    with tempfile.TemporaryDirectory(prefix='purity-watch-electrum-') as temp, ExitStack() as stack:
        root = Path(temp)
        now = int(time.time())
        btc = stack.enter_context(ElectrumFixture('bitcoin',root,now,71))
        pur = stack.enter_context(ElectrumFixture('purity',root,now,72))
        vectors = root / 'vectors'
        vectors.mkdir()
        env = {**os.environ,'PURITY_VECTOR_OUTPUT_DIR':str(vectors),'PURITY_REGTEST_PROFILE_DIR':str(root),
            'PURITY_REGTEST_ANCHOR_UTC':str(now-1),'PURITY_REGTEST_READY_TTL_SECONDS':'3600'}
        for name in ('PURITY_REGTEST_REVERSE_LEGS','PURITY_REGTEST_BUY_ORDER'):
            env.pop(name,None)
        subprocess.run(['node','tools/generate_vectors.mjs'], env=env, check=True, capture_output=True, timeout=30)
        env['PURITY_REGTEST_EVENTS_PATH'] = str(vectors / 'events.json')
        journal = str(root / 'watch.sqlite')
        genesis = wire_hash(GENESIS)
        initial = fixture(helper,env=env,operation='init',journal_path=journal,
                          bitcoin_genesis=genesis,purity_genesis=genesis)
        assert initial['journal_revision'] == 1
        yield btc,pur,env,{'journal_path':journal,'backends':{'bitcoin':btc.connection,'purity':pur.connection}}


def index_contract_output(chain, helper, env, leg):
    contract = run_public_fixture(helper,env=env,operation='describe',leg=leg)
    height = len(chain.headers)
    chain.append_position()
    return chain.index_coinbase(height,contract['script_pubkey'],contract['amount_sat'])


def watch_cycle(helper, env, request):
    result = subprocess.run([helper,'--public-regtest-fixtures'],
        input=json.dumps({**request,'operation':'run','interval_ms':1,'max_cycles':1}),
        env=env,text=True,capture_output=True,timeout=20)
    cycle = json.loads(result.stdout)
    assert (cycle['status'], result.returncode) in (('passed',0),('failed',1)), result.stderr
    return cycle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_watch_poll')
    parser.add_argument('--agreement-helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--report', default='target/watch-poll-report.json', type=Path)
    parser.add_argument('--service-outage', action='store_true', help='exercise temporary Electrum unavailability')
    args = parser.parse_args()
    with electrum_watch(args.helper) as (btc,pur,env,request):
        journal = request['journal_path']
        genesis = wire_hash(GENESIS)

        def scan(chain, leg, revision):
            return poll(args.helper,journal,chain,genesis,leg,revision,env=env)

        first = scan(pur,'first',1)
        assert first['journal_revision'] == 2 and first['caught_up'], first
        second = scan(btc,'second',2)
        assert second['journal_revision'] == 3 and second['caught_up'], second
        funding_txid = index_contract_output(pur,args.agreement_helper,env,'first')
        observed = scan(pur,'first',3)
        assert observed['journal_revision'] == 4 and observed['caught_up'], observed
        assert observed['matched_outputs'] == [funding_txid+':0'] and observed['watch_hit_count']==1, observed
        restarted = scan(pur,'first',4)
        assert restarted['journal_revision'] == 5 and restarted['matched_outputs']==[], restarted
        assert restarted['watch_hit_count'] == observed['watch_hit_count'], restarted
        loop_request = {**request,'operation':'run','interval_ms':1500,'max_cycles':3}
        with subprocess.Popen([args.helper,'--public-regtest-fixtures'],stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env) as runner:
            try:
                runner.stdin.write(json.dumps(loop_request))
                runner.stdin.close()
                first_cycle = json.loads(runner.stdout.readline())
                assert first_cycle['cycle'] == 1 and first_cycle['status']=='passed', first_cycle
                if args.service_outage:
                    btc.available = False
                    outage = json.loads(runner.stdout.readline())
                    assert outage['cycle'] == 2 and outage['status']=='failed', outage
                    btc.available = True
                live_txid = index_contract_output(pur,args.agreement_helper,env,'first')
                remaining = [json.loads(runner.stdout.readline()) for _ in range(1 if args.service_outage else 2)]
                assert runner.wait(timeout=20) == 0, runner.stderr.read()
            finally:
                btc.available = True
                if runner.poll() is None:
                    runner.kill()
                    runner.wait(timeout=10)
        cycles = [first_cycle] + ([outage] if args.service_outage else []) + remaining
        assert any(live_txid+':0' in (cycle['first_matches'] or []) for cycle in remaining), cycles
        assert remaining[-1]['status'] == 'passed', cycles
        revision = remaining[-1]['journal_revision']
        restart_fault_poll = None
        if args.service_outage:
            restart_fault_poll = scan(btc,'second',revision)
            assert restart_fault_poll['reorg_pending'] is True, restart_fault_poll
            revision = restart_fault_poll['journal_revision']

        btc.available = False
        try:
            assert watch_cycle(args.helper,env,request)['status'] == 'failed'
        finally:
            btc.available = True
        after_failure = fixture(args.helper,env=env,operation='inspect',journal_path=str(journal))
        assert after_failure['journal_revision'] > revision, after_failure
        faulted = scan(btc,'second',after_failure['journal_revision'])
        assert faulted['reorg_pending'] is True, faulted

        height = pur.transactions[funding_txid].height
        previous = pur.headers[height:]
        pur.headers = pur.headers[:height]
        replacement_time = int.from_bytes(bytes.fromhex(previous[0])[68:72],'little')+1
        for offset in range(len(previous)):
            pur.append_position(timestamp=replacement_time+offset)
        assert pur.headers[height] != previous[0]
        pur.transactions[funding_txid].height = None
        del pur.coinbases[height]
        revision = faulted['journal_revision']
        reorged = scan(pur,'first',revision)
        assert reorged['journal_revision'] == revision+1 and reorged['caught_up'], reorged
        assert reorged['reorg_detected'] and reorged['reorg_pending'], reorged
        assert reorged['matched_outputs'] == [live_txid+':0'] and reorged['watch_hit_count'] >= observed['watch_hit_count']
        after_reorg = scan(pur,'first',reorged['journal_revision'])
        assert after_reorg['reorg_detected'] is False and after_reorg['reorg_pending'] is True, after_reorg
        assert pur.broadcast_calls == btc.broadcast_calls == 0
        report = {'status':'passed','source':'electrum','funding_txid':funding_txid,'first_scan':first,
            'second_scan':second,'funding_observed':observed,'restart_poll':restarted,'continuous_cycles':cycles,
            'live_funding_txid':live_txid,'service_outage_recovered':args.service_outage,
            'restart_fault_poll':restart_fault_poll,'backend_fault_poll':faulted,
            'reorg_poll':reorged,'after_reorg_poll':after_reorg,'broadcast_calls':0,
            'electrum_methods':{chain.chain:sorted(set(chain.calls)) for chain in (btc,pur)}}
        args.report.parent.mkdir(parents=True,exist_ok=True)
        args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(json.dumps({'status':'passed','source':'electrum','observed':2,'outage_recovery':args.service_outage}))


if __name__ == '__main__':
    main()
