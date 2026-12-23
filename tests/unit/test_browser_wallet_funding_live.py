import importlib.util
import unittest
import ast
import hashlib
from pathlib import Path


class FundingLiveContracts(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest' / 'browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('wallet_funding_live', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_controller_rejects_private_or_ambiguous_funding_requests(self):
        validate = self.load().funding_addresses
        good = {'op': 'fund', 'addresses': {'bitcoin': 'bcrt1q' + 'a' * 38, 'purity': 'bcrt1q' + 'b' * 38}}
        self.assertEqual(validate(good), good['addresses'])
        for bad in [{**good, 'private_key': 'x'}, {**good, 'op': 'broadcast'},
                    {'op': 'fund', 'addresses': {**good['addresses'], 'seed': 'x'}},
                    {'op': 'fund', 'addresses': {'bitcoin': 'x', 'purity': good['addresses']['purity']}}]:
            with self.assertRaises(ValueError):
                validate(bad)

    def test_public_transcript_uses_actual_profiles_and_preserves_role_and_context_shape(self):
        module = self.load()
        events = [{'message_type': t, 'payload': {'context': {'base_asset_profile': 'a', 'quote_asset_profile': 'b', 'base_chain_profile': 'c', 'quote_chain_profile': 'd'}}} for t in ['ORDER', 'TAKE', 'ACCEPT']]
        result = module.public_context(events, '1700000000')
        self.assertEqual(set(result), {'order', 'take', 'accept', 'asset_limits', 'now_utc'})
        self.assertEqual(result['now_utc'], '1700000000')
        self.assertEqual(result['asset_limits']['base_chain_profile'], 'c')
        self.assertNotIn('private_material', result)

    def test_independent_htlc_script_commits_secret_keys_and_canonical_timestamp(self):
        oracle = self.load().htlc_script_pubkey
        leg = {'redeem_pubkey': '02' + 'bb' * 32, 'refund_pubkey': '03' + 'cc' * 32, 'refund_locktime': '500000000'}
        script = '6382012088a820' + 'aa' * 32 + '8821' + leg['redeem_pubkey'] + 'ac67040065cd1db17521' + leg['refund_pubkey'] + 'ac68'
        self.assertEqual(oracle('aa' * 32, leg), '0020' + hashlib.sha256(bytes.fromhex(script)).hexdigest())
        self.assertNotEqual(oracle('ab' * 32, leg), oracle('aa' * 32, leg))
        for value in ['499999999', '4294967296', '-1']:
            with self.assertRaises(ValueError):
                oracle('aa' * 32, {**leg, 'refund_locktime': value})

    def test_market_ui_is_explicit_and_composes_with_swap_or_refund(self):
        parse = self.load().parse_args
        base = ['--bitcoin', '/unused/bitcoin', '--purity', '/unused/purity',
                '--directory', '/unused/output', '--side', 'BUY', '--initiator', 'taker']
        self.assertTrue(parse(base + ['--market-ui', '--swap']).market_ui)
        self.assertTrue(parse(base + ['--market-ui', '--refund']).market_ui)
        self.assertFalse(parse(base + ['--swap']).market_ui)
        for mode in [[], ['--first-redeem'], ['--installed-redeem'],
                     ['--installed-refund']]:
            with self.assertRaises(SystemExit) as caught:
                parse(base + ['--market-ui'] + mode)
            self.assertEqual(caught.exception.code, 2)

    def test_inventory_ui_requires_the_actual_market_and_supported_terminal(self):
        parse = self.load().parse_args
        base = ['--bitcoin', '/unused/bitcoin', '--purity', '/unused/purity',
                '--directory', '/unused/output', '--side', 'SELL', '--initiator', 'maker']
        self.assertTrue(parse(base + ['--market-ui', '--swap', '--inventory-ui']).inventory_ui)
        self.assertTrue(parse(base + ['--market-ui', '--refund', '--inventory-ui']).inventory_ui)
        for mode in [[], ['--swap'], ['--refund']]:
            with self.assertRaises(SystemExit) as caught:
                parse(base + mode + ['--inventory-ui'])
            self.assertEqual(caught.exception.code, 2)

    def inventory_fixture(self):
        body = {'resolution': 'Settled', 'order_id': 'o', 'trade_id': 't', 'agreement_id': 'a'}
        return {'before': {'remaining_amount': '100000000', 'reserved_amount': '100000000'},
                'after': {'remaining_amount': '0', 'reserved_amount': '0'},
                'history': [{'status': 'completed', 'order_id': 'o', 'trade_id': 't', 'agreement_id': 'a',
                             'body': body, 'checkpoint_revision': '9', 'checkpoint_epoch': '1'}],
                'signatures': [{'status': 'signed', 'body': body}],
                'accept_id_before': 'accept', 'accept_id_after': 'accept', 'cold_equal': True,
                'watch_continued_in_isolation': True,
                'cold_ui_reads': {'history': 1, 'signatures': 1, 'maker_state': 1, 'accept': 1}}

    def test_partial_settlement_decrements_only_the_actual_fill(self):
        proof = self.inventory_fixture()
        proof['before']['remaining_amount'] = '200000000'
        proof['after']['remaining_amount'] = '100000000'
        self.load().verify_inventory_ui(proof, {'order_id': 'o', 'trade_id': 't'},
                                        'a', 'accept', expected_order_amount='200000000')

    def test_partial_refund_preserves_the_order_amount(self):
        proof = self.inventory_fixture()
        proof['before']['remaining_amount'] = proof['after']['remaining_amount'] = '200000000'
        proof['history'][0]['body']['resolution'] = 'RefundConfirmed'
        self.load().verify_inventory_ui(proof, {'order_id': 'o', 'trade_id': 't'},
                                        'a', 'accept', resolution='RefundConfirmed',
                                        expected_order_amount='200000000')

    def test_partial_inventory_rejects_a_full_fill_or_extra_reservation(self):
        for field, value in [('after', '0'), ('before', '100000000')]:
            proof = self.inventory_fixture()
            proof['before']['remaining_amount'] = '200000000'
            proof['after']['remaining_amount'] = '100000000'
            proof[field]['remaining_amount'] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.load().verify_inventory_ui(proof, {'order_id': 'o', 'trade_id': 't'},
                                                'a', 'accept', expected_order_amount='200000000')
        proof = self.inventory_fixture()
        proof['before'].update(remaining_amount='200000000', reserved_amount='200000000')
        proof['after']['remaining_amount'] = '100000000'
        with self.assertRaises(ValueError):
            self.load().verify_inventory_ui(proof, {'order_id': 'o', 'trade_id': 't'},
                                            'a', 'accept', expected_order_amount='200000000')

    def test_partial_fill_cli_requires_a_complete_market_inventory_terminal(self):
        parse = self.load().parse_args
        base = ['--bitcoin', '/unused/bitcoin', '--purity', '/unused/purity',
                '--directory', '/unused/output', '--side', 'SELL', '--initiator', 'maker']
        for terminal in ['--swap', '--refund']:
            self.assertTrue(parse(base + ['--market-ui', '--inventory-ui', terminal,
                                          '--partial-fill']).partial_fill)
        self.assertFalse(parse(base + ['--market-ui', '--inventory-ui', '--swap']).partial_fill)
        for flags in [[], ['--swap'], ['--market-ui', '--swap'],
                      ['--market-ui', '--fee-kind', 'CPFP']]:
            with self.subTest(flags=flags), self.assertRaises(SystemExit) as caught:
                parse(base + flags + ['--partial-fill'])
            self.assertEqual(caught.exception.code, 2)

    def test_inventory_oracle_accepts_exact_settlement_accounting(self):
        terms = {'order_id': 'o', 'trade_id': 't'}
        self.load().verify_inventory_ui(self.inventory_fixture(), terms, 'a', 'accept')

    def test_refunded_inventory_releases_only_reservation_and_requires_refund_body(self):
        terms = {'order_id': 'o', 'trade_id': 't'}
        proof = self.inventory_fixture()
        proof['after']['remaining_amount'] = proof['before']['remaining_amount']
        proof['history'][0]['body']['resolution'] = 'RefundConfirmed'
        self.load().verify_inventory_ui(proof, terms, 'a', 'accept', resolution='RefundConfirmed')
        for mutate in [lambda p: p['after'].update(remaining_amount='0'),
                       lambda p: p['after'].update(reserved_amount='1'),
                       lambda p: p['history'][0]['body'].update(resolution='Settled')]:
            bad = self.inventory_fixture()
            bad['after']['remaining_amount'] = '100000000'
            bad['history'][0]['body']['resolution'] = 'RefundConfirmed'
            mutate(bad)
            with self.assertRaises(ValueError):
                self.load().verify_inventory_ui(bad, terms, 'a', 'accept', resolution='RefundConfirmed')
        with self.assertRaises(ValueError):
            self.load().verify_inventory_ui(proof, terms, 'a', 'accept', resolution='unknown')

    def test_inventory_oracle_requires_continued_isolated_watch(self):
        for value in [None, False, 'true']:
            proof = self.inventory_fixture()
            if value is None:
                del proof['watch_continued_in_isolation']
            else:
                proof['watch_continued_in_isolation'] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.load().verify_inventory_ui(proof, {'order_id': 'o', 'trade_id': 't'}, 'a', 'accept')

    def test_inventory_oracle_requires_exact_fresh_ui_read_counts(self):
        for value in [None, {}, {'history': 1, 'signatures': 1, 'maker_state': 1},
                      {'history': True, 'signatures': 1, 'maker_state': 1, 'accept': 1},
                      {'history': 1, 'signatures': 2, 'maker_state': 1, 'accept': 1},
                      {'history': 1, 'signatures': 1, 'maker_state': 1, 'accept': 1, 'extra': 1}]:
            proof = self.inventory_fixture()
            if value is None:
                del proof['cold_ui_reads']
            else:
                proof['cold_ui_reads'] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.load().verify_inventory_ui(proof, {'order_id': 'o', 'trade_id': 't'}, 'a', 'accept')

    def test_inventory_oracle_rejects_wrong_trade_remaining_or_unsigned_history(self):
        for mutate in [lambda p: p['after'].update(remaining_amount='1'),
                       lambda p: p['after'].update(reserved_amount='1'),
                       lambda p: p['history'][0].update(trade_id='other'),
                       lambda p: p['signatures'][0].update(status='intent')]:
            proof = self.inventory_fixture()
            mutate(proof)
            with self.assertRaises(ValueError):
                self.load().verify_inventory_ui(proof, {'order_id': 'o', 'trade_id': 't'}, 'a', 'accept')

    def test_inventory_oracle_requires_original_accept_and_identical_cold_history(self):
        for mutate in [lambda p: p.update(accept_id_after='other'),
                       lambda p: p.update(cold_equal=False),
                       lambda p: p['history'][0].update(checkpoint_revision=None)]:
            proof = self.inventory_fixture()
            mutate(proof)
            with self.assertRaises(ValueError):
                self.load().verify_inventory_ui(proof, {'order_id': 'o', 'trade_id': 't'}, 'a', 'accept')

    def test_receipt_ui_is_optional_and_requires_the_full_inventory_ui_flow(self):
        parse = self.load().parse_args
        base = ['--bitcoin', '/unused/bitcoin', '--purity', '/unused/purity',
                '--directory', '/unused/output', '--side', 'SELL', '--initiator', 'maker']
        self.assertTrue(parse(base + ['--market-ui', '--swap', '--inventory-ui', '--receipt-ui']).receipt_ui)
        self.assertFalse(parse(base + ['--market-ui', '--swap', '--inventory-ui']).receipt_ui)
        for mode in [[], ['--swap'], ['--market-ui', '--swap']]:
            with self.assertRaises(SystemExit) as caught:
                parse(base + mode + ['--receipt-ui'])
            self.assertEqual(caught.exception.code, 2)

    def test_browser_selection_is_explicit_and_defaults_to_chromium(self):
        parse = self.load().parse_args
        base = ['--bitcoin', '/unused/bitcoin', '--purity', '/unused/purity',
                '--directory', '/unused/output', '--side', 'SELL', '--initiator', 'maker']
        self.assertEqual(parse(base).browser, 'chromium')
        for browser in ['chromium', 'firefox', 'webkit']:
            self.assertEqual(parse(base + ['--browser', browser]).browser, browser)
        with self.assertRaises(SystemExit) as caught:
            parse(base + ['--browser', 'unknown'])
        self.assertEqual(caught.exception.code, 2)
