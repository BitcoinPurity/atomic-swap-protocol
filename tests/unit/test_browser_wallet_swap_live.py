import copy
import hashlib
import importlib.util
import io
import json
from types import SimpleNamespace
import subprocess
import sys
import unittest
from pathlib import Path


class SwapLiveContracts(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest' / 'browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('wallet_swap_live', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module, path

    def fixture(self):
        module, _ = self.load()
        secret = '07' * 32
        digest = hashlib.sha256(bytes.fromhex(secret)).hexdigest()
        legs = [{'redeem_pubkey': '02' + n * 32, 'refund_pubkey': '03' + n * 32, 'refund_locktime': str(1700007200 - i * 3600), 'amount': '100000000', 'payout_script': '0014' + n * 20} for i, n in enumerate(['bb', 'cc'])]
        parents = [{'chain': chain, 'txid': n * 32, 'amount_sat': leg['amount'], 'script_pubkey': module.htlc_script_pubkey(digest, leg)} for chain, n, leg in zip(['bitcoin', 'purity'], ['11', '22'], legs)]
        txs, proofs = [], []
        for i, n in [(1, '33'), (0, '44')]:
            leg, parent = legs[i], parents[i]
            txs.append({'txid': n * 32, 'version': 2, 'locktime': 0, 'vin': [{'txid': parent['txid'], 'vout': 0, 'sequence': 4294967293, 'scriptSig': {'hex': ''}, 'txinwitness': ['3001', secret, '01', module.htlc_witness_script(digest, leg)]}], 'vout': [{'n': 0, 'value': '0.99999000', 'scriptPubKey': {'hex': leg['payout_script']}}]})
            proofs.append({'chain': parent['chain'], 'txid': n * 32, 'funding_txid': parent['txid'], 'fee_sat': '1000', 'confirmations': '1', 'secret_size': 32, 'observed_secret_hash': digest})
        return module, txs, proofs, parents, {'first': legs[0], 'second': legs[1], 'secret_hash': digest}

    def test_both_redeems_require_original_cross_chain_funding_and_same_secret(self):
        module, txs, proofs, parents, terms = self.fixture()
        self.assertIsNone(module.verify_both_redeems(txs, proofs, parents, terms))
        # Structural fixtures only; actual Core validates both ECDSA witnesses.

    def test_incomplete_replayed_or_wrong_chain_proofs_do_not_become_completed_swap(self):
        module, txs, proofs, parents, terms = self.fixture()
        for bad in [proofs[:1], proofs[::-1], [proofs[0], proofs[0]], [{**proofs[0], 'chain': 'bitcoin'}, proofs[1]], [proofs[0], {**proofs[1], 'funding_txid': parents[1]['txid']}], [proofs[0], {**proofs[1], 'confirmations': '0'}], [proofs[0], {**proofs[1], 'txid': proofs[0]['txid']}]]:
            with self.assertRaises(ValueError):
                module.verify_both_redeems(txs, bad, parents, terms)
        with self.assertRaises(ValueError):
            module.verify_both_redeems(txs[:1], proofs, parents, terms)

    def test_second_redeem_cannot_change_preimage_or_original_payment(self):
        module, txs, proofs, parents, terms = self.fixture()
        for change in ['secret', 'payout', 'script', 'fee']:
            bad = copy.deepcopy(txs)
            if change == 'secret':
                bad[1]['vin'][0]['txinwitness'][1] = '08' * 32
            elif change == 'payout':
                bad[1]['vout'][0]['scriptPubKey']['hex'] = '0014' + 'dd' * 20
            elif change == 'script':
                bad[1]['vin'][0]['txinwitness'][-1] = '51'
            else:
                bad[1]['vout'][0]['value'] = '1.0'
            with self.assertRaises(ValueError):
                module.verify_both_redeems(bad, proofs, parents, terms)
