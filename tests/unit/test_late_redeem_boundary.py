import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from native_late_redeem import exercise_electrum


class LateRedeemBoundaryTests(unittest.TestCase):
    def test_refuses_missing_funding_before_advancing_the_lock_or_dispatching(self):
        for mode in ('equal','mature'):
            with self.subTest(mode=mode):
                chain = mock.Mock()
                chain.pending_txids = []
                chain.query.return_value = []
                funding = SimpleNamespace(txid='11'*32,height=10,outputs=(('51',1000),))
                terms = {'first':{'refund_locktime':'500000100'}}
                args = SimpleNamespace(late_first_redeem=mode)
                with mock.patch('native_late_redeem.adversarial_refund_candidate'), \
                        mock.patch('native_late_redeem.advance_mtp') as advance, \
                        mock.patch('native_late_redeem.run_public_fixture') as dispatch:
                    with self.assertRaises(AssertionError):
                        exercise_electrum(args,{},terms,chain,funding,{},None,{}, {})
                self.assertEqual(chain.query.call_args.args[0],'blockchain.scripthash.listunspent')
                advance.assert_not_called()
                dispatch.assert_not_called()

    def test_rechecks_refund_input_and_exact_confirmed_spender_after_lock_maturity(self):
        for mode in ('equal','mature'):
            with self.subTest(mode=mode):
                funding = SimpleNamespace(txid='11'*32,height=10,outputs=(('51',1000),))
                redeem = SimpleNamespace(txid='22'*32)
                refund = SimpleNamespace(txid='33'*32,height=None,raw='00')
                lock = 500000100
                terms = {'first':{'refund_locktime':str(lock)},'trade_id':'44'*32}
                position = {'txid':redeem.txid,'height':12,'block_hash':'55'*32}
                chain = mock.Mock()
                chain.transactions = {redeem.txid:redeem}
                chain.connection = {}
                chain.pending_txids = []
                chain.broadcast_calls = 1
                chain.query.side_effect = [[{'tx_hash':funding.txid,'tx_pos':0,'height':10,'value':1000}],
                    [{'tx_hash':funding.txid,'tx_pos':0,'height':10,'value':1000}],[],
                    [{'tx_hash':redeem.txid,'height':12}]]

                def dispatch(binary, *, env, operation, approved_wtxid, **_):
                    self.assertEqual(operation,'dispatch_first_redeem')
                    if approved_wtxid=='00'*32:
                        return {'status':'rejected'}
                    if chain.pending_txids:
                        chain.pending_txids = []
                        return {'status':'confirmed','historical_block_hash':position['block_hash']}
                    chain.pending_txids = [redeem.txid]
                    chain.broadcast_calls += 1
                    return {'status':'broadcast_accepted'}

                args = SimpleNamespace(late_first_redeem=mode,reverse=False,spend_helper='fixture')
                with mock.patch('native_late_redeem.adversarial_refund_candidate',return_value=refund), \
                        mock.patch('native_late_redeem.advance_mtp',side_effect=lambda c, t: {'mtp':t}) as advance, \
                        mock.patch('native_late_redeem.observe_confirmation',return_value=position), \
                        mock.patch('native_late_redeem.run_public_fixture',side_effect=dispatch):
                    result = exercise_electrum(args,{},terms,chain,funding,{},None,{'txid':redeem.txid},
                                                {'approved_wtxid':'99'*32})
                self.assertEqual([call.args[1] for call in advance.call_args_list],
                                 [lock]+([lock+1] if mode=='mature' else [])+[lock+1])
                self.assertEqual(result['boundary']['mtp'],lock+int(mode=='mature'))
                self.assertEqual(result['first_redeem'],position)
                self.assertEqual(chain.broadcast_calls,2)
                self.assertEqual([call.args[0] for call in chain.query.call_args_list],
                                 ['blockchain.scripthash.listunspent']*3+['blockchain.scripthash.get_history'])
