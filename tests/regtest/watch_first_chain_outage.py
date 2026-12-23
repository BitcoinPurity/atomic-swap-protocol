"""A failed first-chain watch must not starve the live second Electrum index."""
import argparse
import json
from pathlib import Path

from watch_poll import electrum_watch, fixture, index_contract_output, watch_cycle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_watch_poll')
    parser.add_argument('--agreement-helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--report', default='target/watch-first-chain-outage-report.json', type=Path)
    args = parser.parse_args()
    with electrum_watch(args.helper) as (btc,pur,env,request):
        def inspect():
            return fixture(args.helper,env=env,operation='inspect',journal_path=request['journal_path'])

        pur.available = False
        txid = index_contract_output(btc,args.agreement_helper,env,'second')
        first_offline = watch_cycle(args.helper,env,request)
        assert first_offline['status'] == 'failed', first_offline
        state = inspect()
        assert state['watch_reorg_pending']['first'] is True, state
        assert any(hit['leg']=='second' and hit['outpoint']==txid+':0' for hit in state['watch_hits']), state
        assert state['watch_cursors']['second']['next_height'] == str(len(btc.headers))
        btc.available = False
        both_offline = watch_cycle(args.helper,env,request)
        assert both_offline['status'] == 'failed', both_offline
        assert inspect()['watch_reorg_pending'] == {'first':True,'second':True}
        btc.available = pur.available = True
        restored = watch_cycle(args.helper,env,request)
        assert restored['status'] == 'passed', restored
        final = inspect()
        assert final['watch_reorg_pending'] == {'first':True,'second':True}
        assert final['watch_hits'] == state['watch_hits'], final
        assert btc.broadcast_calls == pur.broadcast_calls == 0
        report = {'status':'passed','source':'electrum','bitcoin_txid':txid,'first_outage':first_offline,
            'both_outage':both_offline,'restored':restored,'journal_revision':final['journal_revision'],
            'both_outage_flags_persisted':True,'second_funding_observed_during_first_outage':True,
            'restart_watch_resumed_with_sticky_flags':True,'broadcast_calls':0}
        args.report.parent.mkdir(parents=True,exist_ok=True)
        args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(json.dumps(report))


if __name__ == '__main__':
    main()
