"""Resume a persisted READY watch in a new process using two Electrum indexes."""
import argparse
import json
from pathlib import Path
import subprocess

from watch_poll import electrum_watch, fixture, index_contract_output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_watch_poll')
    parser.add_argument('--agreement-helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--report', default='target/recovery-watch-report.json', type=Path)
    args = parser.parse_args()
    with electrum_watch(args.helper) as (btc,pur,env,request):
        def cycle(count=1):
            result = subprocess.run([args.helper,'--public-regtest-fixtures'],
                input=json.dumps({**request,'operation':'run_durable','interval_ms':1,'max_cycles':count}),
                env=env,capture_output=True,text=True,check=True,timeout=30)
            return [json.loads(line) for line in result.stdout.splitlines()]

        first, = cycle()
        assert first['status']=='passed' and first['first_matches']==[], first
        txid = index_contract_output(pur,args.agreement_helper,env,'first')
        observed, = cycle()
        assert observed['status']=='passed' and observed['first_matches']==[txid+':0'], observed
        btc.available = False
        failed = cycle(2)
        assert len(failed)==2 and all(row['status']=='failed' for row in failed), failed
        btc.available = True
        resumed, = cycle()
        assert resumed['status']=='passed' and resumed['second_risk_paused'] is True, resumed
        assert resumed['first_matches']==[], resumed
        state = fixture(args.helper,env=env,operation='inspect',journal_path=request['journal_path'])
        assert len(state['watch_hits'])==1 and state['watch_hits'][0]['outpoint']==txid+':0', state
        assert btc.broadcast_calls == pur.broadcast_calls == 0
        report = {'status':'passed','source':'electrum','funding_txid':txid,'first':first,'observed':observed,
            'backend_failure_cycles':failed,'resumed':resumed,'broadcast_calls':0}
        args.report.parent.mkdir(parents=True,exist_ok=True)
        args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(json.dumps(report))


if __name__ == '__main__':
    main()
