"""Only an approved, empty and current Electrum watch can leave risk pause."""
import argparse
import json
from pathlib import Path

from watch_poll import electrum_watch, fixture, index_contract_output, watch_cycle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helper', default='target/debug/examples/regtest_watch_poll')
    parser.add_argument('--agreement-helper', default='target/debug/examples/regtest_agreement_fixture')
    parser.add_argument('--report', default='target/watch-unfunded-review-report.json', type=Path)
    args = parser.parse_args()
    with electrum_watch(args.helper) as (btc,pur,env,request):
        def inspect():
            return fixture(args.helper,env=env,operation='inspect',journal_path=request['journal_path'])

        def review(approve):
            return fixture(args.helper,env=env,operation='review',approve=approve,**request)

        pur.available = False
        assert watch_cycle(args.helper,env,request)['status'] == 'failed'
        state = inspect()
        assert state['watch_reorg_pending']['first'] is True, state
        try:
            review(True)
        except RuntimeError as error:
            assert str(error).endswith('Error: Backend'), error
        else:
            raise AssertionError('offline Electrum review was accepted')
        offline = inspect()
        assert offline['watch_reorg_pending'] == state['watch_reorg_pending']
        assert offline['watch_risk_reviews'] == state['watch_risk_reviews']
        pur.available = True
        assert watch_cycle(args.helper,env,request)['status'] == 'passed'
        ready = inspect()
        assert ready['watch_reorg_pending']['first'] is True
        assert review(False)['status'] == 'not_approved'
        unapproved = inspect()
        assert unapproved['watch_reorg_pending'] == ready['watch_reorg_pending']
        assert unapproved['watch_risk_reviews'] == ready['watch_risk_reviews']
        assert review(True)['status'] == 'cleared'
        approved = inspect()
        assert approved['watch_reorg_pending'] == {'first':False,'second':False}
        assert len(approved['watch_risk_reviews']) == 1
        pur.available = False
        assert watch_cycle(args.helper,env,request)['status'] == 'failed'
        state = inspect()
        assert state['watch_reorg_pending']['first'] is True
        assert state['watch_risk_reviews'] == approved['watch_risk_reviews']
        txid = index_contract_output(btc,args.agreement_helper,env,'second')
        pur.available = True
        assert watch_cycle(args.helper,env,request)['status'] == 'passed'
        funded = inspect()
        assert any(hit['leg']=='second' and hit['outpoint']==txid+':0' for hit in funded['watch_hits']), funded
        try:
            review(True)
        except RuntimeError as error:
            assert str(error).endswith('Error: State'), error
        else:
            raise AssertionError('unfunded review cleared a funded trade')
        assert inspect() == funded and funded['watch_reorg_pending']['first'] is True
        assert funded['watch_risk_reviews'] == approved['watch_risk_reviews']
        assert btc.broadcast_calls == pur.broadcast_calls == 0
        report = {'status':'passed','source':'electrum','offline_review_rejected':True,
            'unapproved_review_rejected':True,'unfunded_pause_cleared':True,'later_fault_paused_again':True,
            'observed_funding_blocks_clearance':True,'review_count':len(funded['watch_risk_reviews']),
            'bitcoin_txid':txid,'broadcast_calls':0}
        args.report.parent.mkdir(parents=True,exist_ok=True)
        args.report.write_text(json.dumps(report,indent=2)+'\n')
        print(json.dumps(report))


if __name__ == '__main__':
    main()
