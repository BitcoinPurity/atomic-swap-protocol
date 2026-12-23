import ast
import copy
import importlib.util
from pathlib import Path
import unittest


class MarketFeeUI(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest/browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('market_fee_ui', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_explicit_market_fee_modes_preserve_inventory_and_receipt_boundaries(self):
        parse = self.load().parse_args
        base = ['--bitcoin', '/unused/bitcoin', '--purity', '/unused/purity',
                '--directory', '/unused/output', '--side', 'SELL', '--initiator', 'maker']
        for kind in ['CPFP', 'CANCEL']:
            for leg in ['first', 'second']:
                args = parse(base + ['--market-ui', '--fee-kind', kind, '--fee-leg', leg])
                self.assertTrue(args.market_ui)
                self.assertEqual((args.fee_kind, args.fee_leg), (kind, leg))
                for extra in ['--inventory-ui', '--receipt-ui']:
                    with self.assertRaises(SystemExit):
                        parse(base + ['--market-ui', '--fee-kind', kind, '--fee-leg', leg, extra])

    def test_market_fee_proof_requires_ui_approvals_exact_candidate_and_cold_history(self):
        verify = self.load().verify_fee_ui
        candidate = {'txid': 'tx', 'context': 'context', 'kind': 'CPFP', 'leg': 'first'}
        proof = {'txid': 'tx', 'candidate_context': 'context', 'kind': 'CPFP', 'leg': 'first',
                 'approval_buttons': ['Save your fee candidate', 'Sign your fee transaction', 'Broadcast your fee transaction', 'Disclose your signed fee transaction'],
                 'cold_equal': True, 'cold_sdk_unchanged': True, 'cold_io': {'queries': [], 'publishes': 0},
                 'cold_controls_disabled': True, 'signature_records': 1, 'disclosure_records': 1}
        verify(proof, candidate, 'CPFP', 'first')
        for change in [lambda p: p.update(txid='other'), lambda p: p.update(candidate_context='other'),
                       lambda p: p.update(kind='CANCEL'), lambda p: p.update(leg='second'),
                       lambda p: p.update(approval_buttons=p['approval_buttons'][:3]),
                       lambda p: p.update(cold_equal=False), lambda p: p.update(cold_sdk_unchanged=False), lambda p: p.update(cold_controls_disabled=False),
                       lambda p: p.update(signature_records=True), lambda p: p.update(disclosure_records=0),
                       lambda p: p.update(cold_io={'queries': ['broadcast'], 'publishes': 0}),
                       lambda p: p.update(unexpected=True)]:
            bad = copy.deepcopy(proof)
            change(bad)
            with self.subTest(proof=bad), self.assertRaises(ValueError):
                verify(bad, candidate, 'CPFP', 'first')
        for bad in [None, {}, {'approvals': [1, 1, 1, 1]}]:
            with self.assertRaises(ValueError):
                verify(bad, candidate, 'CPFP', 'first')
