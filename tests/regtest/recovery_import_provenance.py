"""Reject plaintext restoration claims while preserving a real encrypted import."""
import json
import subprocess


def probe(root, config, trade_id, label):
    key = root/'provenance-journal.key'
    if not key.exists():
        key.write_bytes(bytes([42])*32)
        key.chmod(0o600)
    request = {
        'operation': 'provenance_probe', 'trade_id': trade_id,
        'config': {**{name: config[name] for name in ['journal_path', 'checkpoint_path']},
                   'journal_key_path': str(key)},
        'target_journal_path': str(root/f'provenance-{label}.sqlite'),
        'target_checkpoint_path': str(root/f'provenance-{label}-checkpoint.sqlite'),
    }
    result = subprocess.run(
        ['target/debug/examples/regtest_recovery_authorization', '--public-regtest-fixtures'],
        input=json.dumps(request), text=True, capture_output=True, timeout=60,
    )
    assert result.returncode == 0, result.stderr
    report = json.loads(result.stdout)
    assert report['wrong_key_rejected'] and report['wrong_key_empty'], report
    assert report['authenticated_import_exact'] and report['authenticated_pending'] == 0, report
    assert report['source_preserved'], report
    assert len(report['claims']) == 6
    for claim in report['claims']:
        assert claim['rejected'] and claim['target_empty'] and claim['pending'] == 0, report
    return report
