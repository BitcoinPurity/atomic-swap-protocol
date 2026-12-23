import importlib.util
import unittest
from pathlib import Path
from decimal import Decimal


class OwnedCoreFeeOracle(unittest.TestCase):
    def load(self):
        p = Path(__file__).parents[1] / 'regtest' / 'browser_wallet_fee_oracle.py'
        spec = importlib.util.spec_from_file_location('owned_fee_oracle', p)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def fixture(self, kind):
        pub = '02' + 'ab' * 32
        import hashlib
        script = '0014' + hashlib.new('ripemd160', hashlib.sha256(bytes.fromhex(pub)).digest()).hexdigest()
        vin = {'txid': '11' * 32, 'vout': 0, 'sequence': 4294967293, 'scriptSig': {'hex': ''}, 'txinwitness': ['30060101010101', pub]}
        parent = {'tx': {'txid': '22' * 32, 'vin': [vin], 'vout': [{'n': 0, 'value': Decimal('1'), 'scriptPubKey': {'hex': '0020' + '33' * 32}}, {'n': 1, 'value': Decimal('0.99999'), 'scriptPubKey': {'hex': script}}]}, 'input_amounts': ['200000000'], 'input_scripts': [script]}
        spend = {**vin, 'txid': parent['tx']['txid'], 'vout': 1} if kind == 'CPFP' else vin
        amount = '0.99998' if kind == 'CPFP' else '1.99999'
        tx = {'txid': '44' * 32, 'version': 2, 'locktime': 0, 'vin': [spend], 'vout': [{'n': 0, 'value': Decimal(amount), 'scriptPubKey': {'hex': script}}]}
        return tx, parent

    def test_fee_oracle_binds_original_inputs_change_owner_and_exact_output(self):
        oracle = self.load().verify_fee_transaction
        for kind in ['CPFP', 'CANCEL']:
            tx, parent = self.fixture(kind)
            oracle(tx, '1000', parent, kind)
            for bad in [{**tx, 'locktime': 1}, {**tx, 'vin': [{**tx['vin'][0], 'vout': 9}]}, {**tx, 'vout': [{**tx['vout'][0], 'value': Decimal('1.5')}]}, {**tx, 'vout': [{**tx['vout'][0], 'scriptPubKey': {'hex': '0014' + 'ff' * 20}}]}]:
                with self.assertRaises(ValueError):
                    oracle(bad, '1000', parent, kind)

    def test_fee_controller_requests_reject_private_fields_and_unknown_modes(self):
        validate = self.load().fee_request
        good = {'op': 'confirm_fee', 'chain': 'purity', 'txid': '44' * 32, 'kind': 'CANCEL'}
        self.assertEqual(validate(good, {'purity'}, 'CANCEL'), good)
        for bad in [{**good, 'seed': 'x'}, {**good, 'kind': 'OTHER'}, {**good, 'chain': 'bitcoin'}, {**good, 'txid': 'x'}, {**good, 'op': 'broadcast'}]:
            with self.assertRaises(ValueError):
                validate(bad, {'purity'}, 'CANCEL')
