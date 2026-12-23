import copy
from decimal import Decimal
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'regtest'))
from mempool_fee_semantics import collect_chain, coins_to_sats, economic_fee_sat, summarize_package
from electrum_fixture import IndexedTransaction


class MempoolFeeSemanticsTests(unittest.TestCase):
    def setUp(self):
        self.parent_id = '11' * 32
        self.child_id = '22' * 32
        self.parent = {'fees': {'base': Decimal('0.00002000'),
                                'modified': Decimal('0.00002000'),
                                'descendant': Decimal('0.00003000')},
                       'descendantcount': 2}
        self.children = {self.child_id: {
            'fees': {'base': Decimal('0.00001000'), 'modified': Decimal('0.00001000')}}}
        self.fees = {self.parent_id: 2000, self.child_id: 1000}

    def test_economic_fee_comes_from_confirmed_input_values_and_outputs(self):
        tx = {'vin': [{'txid': self.parent_id, 'vout': 0}],
              'vout': [{'value': Decimal('0.99998000')}]}
        prevouts = {(self.parent_id, 0): {'value': Decimal('1.00000000'),
                    'scriptPubKey': {'type': 'witness_v0_keyhash'}}}
        self.assertEqual(economic_fee_sat(tx, prevouts), 2000)
        tx['vin'].append(copy.deepcopy(tx['vin'][0]))
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            economic_fee_sat(tx, prevouts)

    def test_missing_or_non_segwit_inputs_do_not_create_fee_evidence(self):
        tx = {'vin': [{'txid': self.parent_id, 'vout': 0}],
              'vout': [{'value': Decimal('0.99998000')}]}
        with self.assertRaisesRegex(ValueError, 'prevout'):
            economic_fee_sat(tx, {})
        prevouts = {(self.parent_id, 0): {'value': Decimal('1.00000000'),
                    'scriptPubKey': {'type': 'pubkeyhash'}}}
        with self.assertRaisesRegex(ValueError, 'SegWit'):
            economic_fee_sat(tx, prevouts)

    def test_invalid_money_and_negative_economic_fees_are_rejected(self):
        for value in [True, None, Decimal('NaN'), Decimal('Infinity'),
                      Decimal('-0.00000001'), Decimal('0.000000001'),
                      Decimal('21000000.00000001')]:
            with self.subTest(value=str(value)), self.assertRaises(ValueError):
                coins_to_sats(value)
        self.assertEqual(coins_to_sats(Decimal('0.00000001')), 1)
        self.assertEqual(coins_to_sats(Decimal('21000000')), 2100000000000000)
        tx = {'vin': [{'txid': self.parent_id, 'vout': 0}],
              'vout': [{'value': Decimal('2')}]}
        prevouts = {(self.parent_id, 0): {'value': Decimal('1'),
                    'scriptPubKey': {'type': 'witness_v0_keyhash'}}}
        with self.assertRaisesRegex(ValueError, 'fee'):
            economic_fee_sat(tx, prevouts)

    def test_priority_deltas_are_not_paid_fees(self):
        for delta, legacy in [(0, 3000), (2000, 5000), (-100, 2900),
                              (-1500, None), (-10000, None)]:
            for target in ['parent', 'child']:
                with self.subTest(delta=delta, target=target):
                    parent, children = copy.deepcopy((self.parent, self.children))
                    entry = parent if target == 'parent' else children[self.child_id]
                    entry['fees']['modified'] += Decimal(delta) / 100000000
                    parent['fees']['descendant'] += Decimal(delta) / 100000000
                    actual = summarize_package(self.parent_id, parent, children, self.fees)
                    self.assertEqual(actual['economic_package_fee_sat'], 3000)
                    self.assertEqual(actual['modified_package_fee_sat'], 3000 + delta)
                    self.assertEqual(actual['legacy_parser_prediction_sat'], legacy)
                    self.assertFalse(actual['native_observation_ran'])

    def test_rpc_base_fees_must_match_transaction_economics(self):
        for txid in self.fees:
            fees = dict(self.fees)
            fees[txid] += 1
            with self.assertRaisesRegex(ValueError, 'economic'):
                summarize_package(self.parent_id, self.parent, self.children, fees)

    def test_modified_aggregate_and_descendant_coverage_are_checked(self):
        parent = copy.deepcopy(self.parent)
        parent['fees']['descendant'] += Decimal('0.00000001')
        with self.assertRaisesRegex(ValueError, 'modified'):
            summarize_package(self.parent_id, parent, self.children, self.fees)
        for count in [True, 0, 1, 3, 257]:
            parent = {**self.parent, 'descendantcount': count}
            with self.subTest(count=count), self.assertRaisesRegex(ValueError, 'coverage'):
                summarize_package(self.parent_id, parent, self.children, self.fees)
        for children in [{self.parent_id: self.children[self.child_id]},
                         {'AA' * 32: self.children[self.child_id]}]:
            with self.assertRaisesRegex(ValueError, 'identity'):
                summarize_package(self.parent_id, self.parent, children, self.fees)

    def test_collect_chain_uses_signed_cpfp_amounts_and_labels_priority_as_modeled(self):
        source_id = '33' * 32
        source_script = '0014' + '11' * 20
        transactions = {
            source_id: IndexedTransaction(source_id, '', ((source_script, 300000),)),
            self.parent_id: IndexedTransaction(self.parent_id, '', (('0020' + '22' * 32, 100000),
                                                                    (source_script, 199000)), ((source_id, 0),)),
            self.child_id: IndexedTransaction(self.child_id, '', ((source_script, 196000),), ((self.parent_id, 1),)),
        }
        chain = SimpleNamespace(chain='bitcoin', calls=['blockchain.transaction.get'], transactions=transactions)
        observation = {'funding_txid': self.parent_id, 'child_txid': self.child_id}
        with patch('mempool_fee_semantics.fund_with_cpfp', return_value=observation) as publish:
            result = collect_chain(chain, 'helper', 'probe', 'gateway', 5000)
        publish.assert_called_once_with(chain, 'helper', 'probe', 'gateway', 5000)
        self.assertEqual(result['source'], 'electrum')
        self.assertEqual(result['cpfp'], observation)
        self.assertEqual(len(result['rows']), 10)
        for row in result['rows']:
            self.assertEqual(row['package']['economic_package_fee_sat'], 4000)
            self.assertEqual(row['package']['modified_package_fee_sat'], 4000 + row['modeled_delta_sat'])

    def test_failed_electrum_cpfp_does_not_report_a_package(self):
        with patch('mempool_fee_semantics.fund_with_cpfp', side_effect=RuntimeError('index unavailable')):
            with self.assertRaisesRegex(RuntimeError, 'index unavailable'):
                collect_chain(None, 'helper', 'probe', 'gateway', 5000)

    def test_fixture_unit_gate_is_in_default_checks_without_launching_nodes(self):
        package = json.loads((Path(__file__).resolve().parents[2] / 'package.json').read_text())
        self.assertEqual(package['scripts'].get('test:fee-semantics-fixture'),
                         'python3 -m unittest discover -s tests/unit -p test_mempool_fee_semantics.py')
        self.assertIn('npm run test:fee-semantics-fixture', package['scripts']['check'].split(' && '))


if __name__ == '__main__':
    unittest.main()
