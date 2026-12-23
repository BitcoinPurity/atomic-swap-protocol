import copy
import importlib.util
import subprocess
import sys
import unittest
from pathlib import Path
import test_browser_wallet_archive_redeem_live as archive


class InstalledRedeemLiveContracts(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest' / 'browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('wallet_installed_redeem_live', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module, path

    def fixture(self):
        rows, *args = archive.ArchiveRedeemLiveContracts().fixture()
        for i, row in enumerate(rows):
            row['fresh_signature_records'] = row.pop('fresh_signatures')
            row['cold_no_signature_records'] = row.pop('cold_no_signing')
            row.update(source_id=f'{30+i:02x}'*32, installation_id=f'{32+i:02x}'*32,
                       wallet_id=f'{34+i:02x}'*32, workspace_restored=True,
                       installation_completed=True, explicit_candidate_selected=True,
                       cold_no_stage_or_send=True,
                       approvals=['STAGE_'+row['role'].upper()+'_REDEEM',
                                  'SIGN_RECOVERY_PUBLIC_REDEEM',
                                  'DISCLOSE_RECOVERY_PUBLIC_REDEEM',
                                  'BROADCAST_'+row['role'].upper()+'_REDEEM'])
        return rows, *args

    def test_installed_roles_bind_original_public_knowledge_reorg_and_confirmed_owned_redeems(self):
        module, _ = self.load()
        module.verify_installed_redeem_evidence(*self.fixture())

    def test_installed_public_redeem_requires_exact_metadata_four_approvals_and_record_counts(self):
        module, _ = self.load()
        rows, *args = self.fixture()
        mutations = [('source_id', None), ('installation_id', ''), ('wallet_id', 1),
                     ('workspace_restored', False), ('installation_completed', False),
                     ('explicit_candidate_selected', False), ('cold_no_stage_or_send', False),
                     ('cold_no_signature_records', False), ('fresh_signature_records', 0),
                     ('fresh_signature_records', True), ('fresh_signatures', 1),
                     ('cold_no_signing', True), ('approvals', []),
                     ('approvals', list(reversed(rows[0]['approvals']))),
                     ('known_secret_hash', 'ff'*32), ('knowledge_source_txid', 'ff'*32),
                     ('source_read_error_retained', False), ('secret_hex', 'ff'*32)]
        for field, value in mutations:
            bad = copy.deepcopy(rows)
            bad[0][field] = value
            with self.assertRaises(ValueError, msg=field):
                module.verify_installed_redeem_evidence(bad, *args)
        for field in ['source_id', 'installation_id', 'wallet_id']:
            bad = copy.deepcopy(rows)
            bad[1][field] = bad[0][field]
            with self.assertRaises(ValueError, msg=field):
                module.verify_installed_redeem_evidence(bad, *args)
