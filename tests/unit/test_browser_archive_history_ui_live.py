import copy
import importlib.util
import unittest
from pathlib import Path


class ArchiveHistoryUiEvidence(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest' / 'browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('archive_history_ui_driver', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def fixture(self):
        flags = {k: False for k in ['records_validated', 'runtime_restored', 'source_latestness_verified', 'funds_authorized', 'signing_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'inventory_release_authorized', 'receipt_authorized', 'recovery_reactivated']}
        rows, refunds, histories = [], [], []
        for i, role in enumerate(['Initiator', 'Participant']):
            value = lambda n: f'{n:064x}'
            chain, archive, session, wallet, namespace = ['bitcoin', 'purity'][i], value(10+i), value(20+i), value(30+i), value(40+i)
            row = dict(role=role, leg=['first', 'second'][i], chain=chain, archive_id=archive, session_id=session, candidate_context=value(50+i), txid=value(60+i), wtxid=value(70+i), fee_sat='1000', fresh_signatures=1, boundary_signatures=0, raw_operations=['funding_preflight', 'broadcast'], recovery_reactivated=False)
            row.update({k: True for k in ['source_locked', 'wallet_locked', 'cold_same', 'cold_no_signing', 'cold_no_raw', 'cold_no_epoch', 'counterparty_offline']})
            rows.append(row)
            refunds.append({k: row[k] for k in ['chain', 'txid', 'wtxid', 'fee_sat']} | {'confirmations': '1'})
            report = dict(format='purity-local-wallet-recovery-archive-history-v1', archive_id=archive, wallet_id=wallet, evaluated_at_utc='100', archive_authenticated=True, root_authenticated=True, recovery_only=True, **flags)
            report.update(sessions=[dict(session_id=session, role=role, sdk_status='verified', sdk_namespace=namespace, sdk_outbox_total=2, sdk_outbox_pending=1, market_pending=1, funds_pending=2, terminal_pending=3)], session_rows=[dict(key=wallet+'/'+session, kind='session', session_id=session, status='verified', reason=None, record_status=None, unresolved=None)], sdk_rows=[dict(key=namespace, kind='swap', session_id=session, status='verified', reason=None, outbox_total=2, outbox_pending=1, funding_released=True, secret_exposure_possible=False)], orders=[], unreviewed_session_rows=[], orphan_session_rows=[], unreviewed_sdk_rows=[])
            warm = dict(report=report, summary='Original archive review', probe=dict(calls=1, effects=0, done=True))
            cold = copy.deepcopy(warm)
            cold['report']['evaluated_at_utc'] = '101'
            histories.append(dict(format='purity-owned-core-archive-history-ui-v1', role=role, archive_id=archive, session_id=session, warm=warm, cold=cold))
        return rows, refunds, histories

    def test_separate_metadata_preserves_the_original_strict_funds_contract(self):
        module = self.load()
        rows, refunds, histories = self.fixture()
        module.verify_archive_refund_evidence(rows, refunds)
        with self.assertRaises(ValueError):
            module.verify_archive_refund_evidence([{**rows[0], 'whole_archive_history': histories[0]}, rows[1]], refunds)
        module.verify_archive_history_ui(histories, rows)

    def test_missing_duplicate_foreign_and_unversioned_history_are_rejected(self):
        verify = self.load().verify_archive_history_ui
        rows, _, histories = self.fixture()
        for bad in [[], histories[:1], [histories[0], histories[0]]]:
            with self.assertRaises(ValueError):
                verify(bad, rows)
        for field, value in [('format', 'v0'), ('archive_id', 'f'*64), ('session_id', 'e'*64), ('role', 'maker')]:
            changed = copy.deepcopy(histories)
            changed[0][field] = value
            with self.assertRaises(ValueError):
                verify(changed, rows)

    def test_io_authority_time_rewind_and_cold_divergence_are_rejected(self):
        verify = self.load().verify_archive_history_ui
        rows, _, histories = self.fixture()
        for side, section, key, value in [('warm', 'probe', 'effects', 1), ('cold', 'probe', 'calls', 0), ('warm', 'report', 'funds_authorized', True), ('cold', 'report', 'records_validated', True), ('cold', 'report', 'evaluated_at_utc', '99'), ('cold', 'report', 'wallet_id', 'f'*64)]:
            changed = copy.deepcopy(histories)
            changed[0][side][section][key] = value
            with self.assertRaises(ValueError):
                verify(changed, rows)

    def test_owned_sdk_funding_and_pre_public_knowledge_are_required(self):
        verify = self.load().verify_archive_history_ui
        rows, _, histories = self.fixture()
        for field, value in [('status', 'missing'), ('kind', 'order-projection'), ('funding_released', False), ('secret_exposure_possible', True), ('key', 'f'*64)]:
            changed = copy.deepcopy(histories)
            for side in ['warm', 'cold']:
                changed[0][side]['report']['sdk_rows'][0][field] = value
            with self.assertRaises(ValueError):
                verify(changed, rows)

    def test_duplicate_rows_and_incorrect_unreviewed_partition_are_rejected(self):
        verify = self.load().verify_archive_history_ui
        rows, _, histories = self.fixture()
        for mode in ['duplicate', 'unreviewed', 'orphan']:
            changed = copy.deepcopy(histories)
            for side in ['warm', 'cold']:
                report = changed[0][side]['report']
                if mode == 'duplicate':
                    report['session_rows'].append(copy.deepcopy(report['session_rows'][0]))
                elif mode == 'unreviewed':
                    report['unreviewed_sdk_rows'] = [report['sdk_rows'][0]['key']]
                else:
                    report['orphan_session_rows'] = [report['session_rows'][0]['key']]
            with self.assertRaises(ValueError):
                verify(changed, rows)

    def test_counts_are_exact_and_private_material_cannot_enter_public_metadata(self):
        verify = self.load().verify_archive_history_ui
        rows, _, histories = self.fixture()
        for mode in ['private', 'boolean-count', 'overflow-count', 'pending-over-total', 'boolean-probe', 'boolean-sdk']:
            changed = copy.deepcopy(histories)
            for side in ['warm', 'cold']:
                report = changed[0][side]['report']
                if mode == 'private':
                    report['sessions'][0]['seed_hex'] = 'f'*64
                elif mode == 'boolean-probe':
                    changed[0][side]['probe']['calls'] = True
                elif mode == 'boolean-sdk':
                    report['sessions'][0]['sdk_outbox_total'] = 1
                    report['sdk_rows'][0]['outbox_total'] = True
                else:
                    session = report['sessions'][0]
                    if mode == 'boolean-count':
                        session['funds_pending'] = True
                    elif mode == 'overflow-count':
                        session['sdk_outbox_total'] = 1025
                    else:
                        session['sdk_outbox_pending'] = 3
            with self.assertRaises(ValueError):
                verify(changed, rows)
