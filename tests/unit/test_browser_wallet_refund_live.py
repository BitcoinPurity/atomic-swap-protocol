import importlib.util
import copy
import unittest
from pathlib import Path


class OwnedRefundOracle(unittest.TestCase):
    def module(self):
        p = Path(__file__).parents[1] / 'regtest' / 'browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('owned_refund_oracle', p)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def sample(self):
        module = self.module()
        leg = {'amount': '100000', 'refund_locktime': '500000000', 'refund_script': '0014' + 'dd' * 20,
               'redeem_pubkey': '02' + 'bb' * 32, 'refund_pubkey': '03' + 'cc' * 32}
        secret_hash = 'aa' * 32
        script = '6382012088a820' + secret_hash + '8821' + leg['redeem_pubkey'] + 'ac67040065cd1db17521' + leg['refund_pubkey'] + 'ac68'
        parent = {'txid': '77' * 32, 'amount_sat': '100000', 'script_pubkey': module.htlc_script_pubkey(secret_hash, leg)}
        tx = {'version': 2, 'locktime': 500000000, 'vin': [{'txid': parent['txid'], 'vout': 0, 'sequence': 4294967293,
              'scriptSig': {'hex': ''}, 'txinwitness': ['30060101010101', '', script]}],
              'vout': [{'n': 0, 'value': 0.00099, 'scriptPubKey': {'hex': leg['refund_script']}}]}
        return module, leg, secret_hash, parent, tx

    def test_refund_oracle_binds_own_parent_exact_contract_and_refund_payment(self):
        module, leg, secret_hash, parent, tx = self.sample()
        module.verify_refund_transaction(tx, '1000', parent, leg, secret_hash, '500000001')

    def test_equal_mtp_wrong_branch_or_contract_cannot_prove_a_refund(self):
        module, leg, secret_hash, parent, tx = self.sample()
        with self.assertRaises(ValueError):
            module.verify_refund_transaction(tx, '1000', parent, leg, secret_hash, '500000000')
        for change in [lambda t: t['vin'][0].update(txinwitness=['30060101010101', 'ff' * 32, '01', t['vin'][0]['txinwitness'][-1]]),
                       lambda t: t['vin'][0]['txinwitness'].__setitem__(-1, '00'),
                       lambda t: t.update(locktime=500000001), lambda t: t['vin'][0].update(txid='88' * 32),
                       lambda t: t['vin'][0].update(sequence=4294967295),
                       lambda t: t['vout'][0]['scriptPubKey'].update(hex='0014' + 'ee' * 20),
                       lambda t: t['vout'][0].update(value=0.00098)]:
            bad = copy.deepcopy(tx)
            change(bad)
            with self.assertRaises(ValueError):
                module.verify_refund_transaction(bad, '1000', parent, leg, secret_hash, '500000001')
