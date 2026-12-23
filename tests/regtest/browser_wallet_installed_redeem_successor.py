import re


def verify_installed_redeem_successors(evidence, originals):
    references = {'source_id', 'archive_id', 'wallet_id', 'installation_id', 'session_id',
                  'candidate_context', 'txid', 'wtxid', 'known_secret_hash',
                  'knowledge_source_txid', 'knowledge_source_wtxid',
                  'knowledge_source_block_hash'}
    binding = references | {'role', 'leg', 'chain', 'fee_sat'}
    checks = {'source_packet_exact', 'recovery_rows_exact', 'sdk_rows_exact',
              'prior_packet_exact', 'fresh_context', 'sdk_target_empty',
              'successor_packet_exact', 'migration_completed', 'installation_completed',
              'original_history_exact', 'cold_history_exact', 'migrated_sdk_unchanged',
              'cold_sdk_unchanged', 'ordinary_wallet_blocked', 'recovery_only'}
    forbidden = {'funds_authorized', 'signing_authorized', 'broadcast_authorized',
                 'secret_exposure_authorized', 'inventory_release_authorized',
                 'receipt_authorized', 'source_latestness_verified', 'recovery_reactivated'}
    counters = {'network_calls': 0, 'exposed_funds_sign_calls': 0,
                'migration_approvals': 1, 'installation_approvals': 1}
    fields = binding | checks | forbidden | set(counters) | {
        'format', 'successor_id', 'recovery_rows', 'sdk_rows'}
    if not isinstance(evidence, list) or len(evidence) != 2 or not isinstance(originals, list) or len(originals) != 2 or any(not isinstance(row, dict) for row in originals):
        raise ValueError('incomplete installed redemption successors')
    seen = {k: set() for k in ['source_id', 'wallet_id', 'installation_id', 'session_id', 'successor_id']}
    for row in evidence:
        if not isinstance(row, dict) or set(row) != fields:
            raise ValueError('invalid redemption successor evidence fields')
        if row['format'] != 'purity-installed-redeem-successor-evidence-v1':
            raise ValueError('unknown redemption successor evidence version')
        if any(not isinstance(row[k], str) or not re.fullmatch(r'[0-9a-f]{64}', row[k]) for k in references | {'successor_id'}):
            raise ValueError('invalid redemption successor public reference')
        if row['role'] not in ['Initiator', 'Participant'] or row['leg'] != ('second' if row['role'] == 'Initiator' else 'first') or row['chain'] not in ['bitcoin', 'purity']:
            raise ValueError('incorrect redemption role or chain')
        if not isinstance(row['fee_sat'], str) or not re.fullmatch(r'0|[1-9][0-9]{0,19}', row['fee_sat']) or int(row['fee_sat']) > 2**64 - 1:
            raise ValueError('invalid redemption fee')
        if len([source for source in originals if all(row[k] == source.get(k) for k in binding)]) != 1:
            raise ValueError('successor differs from original installed redemption')
        if any(row[k] in seen[k] for k in seen) or row['successor_id'] in {source.get('source_id') for source in originals}:
            raise ValueError('reused redemption successor identity')
        for k in seen:
            seen[k].add(row[k])
        if any(row[k] is not True for k in checks) or any(row[k] is not False for k in forbidden):
            raise ValueError('redemption successor preservation or isolation incomplete')
        if any(type(row[k]) is not int or row[k] != value for k, value in counters.items()):
            raise ValueError('unexpected redemption successor recovery actions')
        if any(type(row[k]) is not int or not 1 <= row[k] <= 9007199254740991 for k in ['recovery_rows', 'sdk_rows']):
            raise ValueError('invalid redemption successor preserved row counts')
    if {row['role'] for row in evidence} != {'Initiator', 'Participant'} or {row['chain'] for row in evidence} != {'bitcoin', 'purity'} or len({row['known_secret_hash'] for row in evidence}) != 1:
        raise ValueError('incomplete redemption successor pair')
