import copy
import importlib.util
import subprocess
import sys
import unittest
from pathlib import Path
import test_browser_wallet_archive_refund_live as archive


class InstalledRefundLiveContracts(unittest.TestCase):
    def load(self):
        path = Path(__file__).parents[1] / 'regtest' / 'browser_wallet_funding_live.py'
        spec = importlib.util.spec_from_file_location('wallet_installed_refund_live', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module, path

    def fixture(self):
        rows, refunds = archive.ArchiveRefundLiveContracts().fixture()
        for index, row in enumerate(rows):
            row['fresh_signature_records'] = row.pop('fresh_signatures')
            row['boundary_signature_records'] = row.pop('boundary_signatures')
            row.update(source_id=f'{index+10:x}'*64, installation_id=f'{index+12:x}'*64,
                       wallet_id=f'{index+14:x}'*64, workspace_restored=True,
                       installation_completed=True, explicit_candidate_selected=True,
                       approvals=['STAGE_EMERGENCY_REFUND', 'SIGN_RECOVERY_REFUND',
                                  'DISCLOSE_RECOVERY_REFUND', 'BROADCAST_EMERGENCY_REFUND'])
        return rows, refunds

    def test_installed_roles_bind_real_refunds_and_independent_installation_metadata(self):
        module, _ = self.load()
        rows, refunds = self.fixture()
        module.verify_installed_refund_evidence(rows, refunds)
        module.verify_installed_refund_evidence(list(reversed(rows)), refunds)

    def test_installation_metadata_and_explicit_four_approvals_cannot_be_omitted(self):
        module, _ = self.load()
        rows, refunds = self.fixture()
        for field, value in [('source_id', None), ('installation_id', ''), ('wallet_id', 1),
                             ('workspace_restored', False), ('installation_completed', False),
                             ('explicit_candidate_selected', False), ('approvals', []),
                             ('approvals', list(reversed(rows[0]['approvals']))),
                             ('boundary_signature_records', 1), ('fresh_signature_records', 0),
                             ('private_key', 'forbidden')]:
            bad = copy.deepcopy(rows)
            bad[0][field] = value
            with self.assertRaises(ValueError, msg=field):
                module.verify_installed_refund_evidence(bad, refunds)
        for field in ['source_id', 'installation_id', 'wallet_id']:
            bad = copy.deepcopy(rows)
            bad[1][field] = bad[0][field]
            with self.assertRaises(ValueError, msg=field):
                module.verify_installed_refund_evidence(bad, refunds)
