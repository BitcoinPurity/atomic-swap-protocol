import re


def verify_installed_refund_successors(evidence, originals):
    references = {'source_id', 'archive_id', 'wallet_id', 'session_id',
                  'candidate_context', 'txid', 'wtxid'}
    binding = references | {'role', 'chain', 'fee_sat'}
    checks = {'source_packet_exact', 'recovery_rows_exact', 'sdk_rows_exact',
              'prior_packet_exact', 'fresh_context', 'sdk_target_empty',
              'successor_packet_exact', 'migration_completed', 'installation_completed',
              'original_history_exact', 'cold_history_exact', 'migrated_sdk_unchanged',
              'cold_sdk_unchanged', 'ordinary_wallet_blocked', 'recovery_only'}
    forbidden = {'funds_authorized', 'signing_authorized', 'broadcast_authorized',
                 'recovery_reactivated'}
    counters = {'network_calls': 0, 'exposed_funds_sign_calls': 0,
                'migration_approvals': 1, 'installation_approvals': 1}
    fields = binding | checks | forbidden | set(counters) | {
        'format', 'successor_id', 'recovery_rows', 'sdk_rows'}
    if not isinstance(evidence, list) or len(evidence) != 2 or not isinstance(originals, list) or len(originals) != 2:
        raise ValueError('incomplete installed refund successors')
    seen_sources = set()
    original_source_ids = [source.get('source_id') for source in originals]
    seen_successors = set()
    for row in evidence:
        if not isinstance(row, dict) or set(row) != fields:
            raise ValueError('invalid successor evidence fields')
        if row['format'] != 'purity-installed-refund-successor-evidence-v1':
            raise ValueError('unknown successor evidence version')
        if any(not isinstance(row[k], str) or not re.fullmatch(r'[0-9a-f]{64}', row[k]) for k in references | {'successor_id'}):
            raise ValueError('invalid successor public reference')
        matches = [source for source in originals if all(row[k] == source.get(k) for k in binding)]
        if len(matches) != 1 or row['source_id'] in seen_sources:
            raise ValueError('successor differs from original installed refund')
        if row['successor_id'] in original_source_ids or row['successor_id'] in seen_successors:
            raise ValueError('reused refund successor identity')
        seen_sources.add(row['source_id'])
        seen_successors.add(row['successor_id'])
        if any(row[k] is not True for k in checks) or any(row[k] is not False for k in forbidden):
            raise ValueError('successor preservation or isolation incomplete')
        if any(type(row[k]) is not int or row[k] != value for k, value in counters.items()):
            raise ValueError('unexpected successor recovery actions')
        if any(type(row[k]) is not int or not 1 <= row[k] <= 9007199254740991 for k in ['recovery_rows', 'sdk_rows']):
            raise ValueError('invalid successor preserved row counts')
    if {row['role'] for row in evidence} != {'Initiator', 'Participant'}:
        raise ValueError('missing installed refund successor role')
