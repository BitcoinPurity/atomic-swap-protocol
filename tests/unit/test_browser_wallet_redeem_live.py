import copy
import hashlib
import importlib.util
import unittest
from pathlib import Path


class RedeemLiveContracts(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest' / 'browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('wallet_redeem_live', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def fixture(self):
        module = self.load()
        secret = '07' * 32
        digest = hashlib.sha256(bytes.fromhex(secret)).hexdigest()
        leg = {'redeem_pubkey': '02' + 'bb' * 32, 'refund_pubkey': '03' + 'cc' * 32, 'refund_locktime': '1700007200', 'amount': '100000000', 'payout_script': '0014' + 'dd' * 20}
        parent = {'txid': '11' * 32, 'amount_sat': leg['amount'], 'script_pubkey': module.htlc_script_pubkey(digest, leg)}
        tx = {'version': 2, 'locktime': 0, 'vin': [{'txid': parent['txid'], 'vout': 0, 'sequence': 4294967293, 'scriptSig': {'hex': ''}, 'txinwitness': ['3001', secret, '01', module.htlc_witness_script(digest, leg)]}], 'vout': [{'n': 0, 'value': '0.99999000', 'scriptPubKey': {'hex': leg['payout_script']}}]}
        return module, tx, parent, leg, digest

    def test_redeem_oracle_commits_original_htlc_preimage_branch_and_payment(self):
        module, tx, parent, leg, digest = self.fixture()
        self.assertIsNone(module.verify_redeem_transaction(tx, '1000', parent, leg, digest))
        # This fixture checks structure only; actual Core validates the signature.

    def test_redeem_oracle_rejects_wrong_secret_selector_lock_parent_or_fee(self):
        module, tx, parent, leg, digest = self.fixture()
        for field, value in [('version', 1), ('locktime', 1)]:
            with self.assertRaises(ValueError):
                module.verify_redeem_transaction({**tx, field: value}, '1000', parent, leg, digest)
        for change in [{'txid': '22' * 32}, {'vout': 1}, {'sequence': 4294967295}, {'scriptSig': {'hex': '01'}}, {'txinwitness': ['3001', '07' * 31, '01', tx['vin'][0]['txinwitness'][-1]]}, {'txinwitness': ['3001', '08' * 32, '01', tx['vin'][0]['txinwitness'][-1]]}, {'txinwitness': ['3001', '07' * 32, '', tx['vin'][0]['txinwitness'][-1]]}, {'txinwitness': ['3001', '07' * 32, '01', '51']}]:
            bad = copy.deepcopy(tx)
            bad['vin'][0].update(change)
            with self.assertRaises(ValueError):
                module.verify_redeem_transaction(bad, '1000', parent, leg, digest)
        bad = copy.deepcopy(tx)
        bad['vout'][0]['value'] = '1.0'
        for candidate, fee in [(bad, '1000'), (tx, '999')]:
            with self.assertRaises(ValueError):
                module.verify_redeem_transaction(candidate, fee, parent, leg, digest)
