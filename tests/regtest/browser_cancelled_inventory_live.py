"""Isolated Core/Chrome confirmed cancellation, local inventory and continued watch."""
import json
import re

from browser_control_live import validate_control_tls


def validate_result(fixture, result, core):
    try:
        if fixture.get('tls'):validate_control_tls(fixture,result)
        context = fixture['candidates'][0]['context']; order, take, accept = [context[k] for k in ['order', 'take', 'accept']]
        terms = accept['payload']['settlement']; leg = 'first' if terms['initiator_party'] == 'maker' else 'second'
        role = 'Initiator' if leg == 'first' else 'Participant'; candidate = fixture['candidates'][0 if leg == 'first' else 1]
        if result['format'] != 'purity-browser-core-cancelled-inventory-v1' or result['role'] != role or result['leg'] != leg or result['confirmed'] != core['cancel']:
            raise ValueError('cancellation detached from maker or actual Core')
        if core['cancel']['confirmations'] != '1' or core['cancel']['not_global_finality'] is not True:
            raise ValueError('cancellation must be a bounded confirmed input conflict')
        for k in ['proof_requests', 'approval_requests']:
            if type(result[k]) is not int or result[k] != 1: raise ValueError('missing independent inventory approval')
        for k in ['source_history_preserved', 'source_watch_preserved', 'cold_history_preserved']:
            if result[k] is not True: raise ValueError('cancellation dropped source obligations')
        uploads = result['uploads']
        if not isinstance(uploads, list) or not 4 <= len(uploads) <= 64 or uploads[-3:] != ['broadcast', 'funding_preflight', 'broadcast'] or any(v != 'funding_preflight' for v in uploads[:-3]):
            raise ValueError('unexpected or missing owned funding/cancel uploads')
        state = {'role': role, **{k: True for k in ['ready_sent', 'peer_ready', 'watch_installed', 'funding_released', 'recovery_only']}, 'secret_exposure_possible': False, 'settled': False}
        if result['state'] != state or any(type(result['state'][k]) is not bool for k in state if k != 'role'): raise ValueError('inventory changed funds permissions')
        for scope in ['order', 'swap']:
            old, new = [result[s + '_' + scope + '_revision'] for s in ['source', 'result']]
            if any(not isinstance(v, str) or not re.fullmatch('(0|[1-9][0-9]{0,6})', v) or int(v) > 1048575 for v in [old, new]) or int(new) != int(old) + 1:
                raise ValueError('inventory is not one paired revision')
        before, after = [json.loads(result[k]) for k in ['before_ledger_json', 'ledger_json']]
        if before['format'] != 'purity-browser-maker-ledger-v1' or before['order_id'] != order['event_id'] or before['maker_pubkey'] != order['author_pubkey'] or json.loads(before['order_json']) != order or json.loads(before['asset_limits_json']) != context['asset_limits']:
            raise ValueError('wrong original maker ledger')
        if len(before['entries']) != 1 or before['entries'][0]['kind'] != 'Accept' or json.loads(before['entries'][0]['take_json']) != take or json.loads(before['entries'][0]['accept_json']) != accept or before['remaining_amount'] != order['payload']['amount'] or before['reserved_amount'] != accept['payload']['fill_amount'] or before['available_amount'] != str(int(before['remaining_amount']) - int(before['reserved_amount'])):
            raise ValueError('missing original signed reservation')
        if result['checkpoint_ledger_json'] != result['ledger_json'] or after != {**before, 'reserved_amount': '0', 'available_amount': before['remaining_amount'], 'entries': after['entries']} or len(after['entries']) != 2 or after['entries'][0] != before['entries'][0] or after['entries'][-1]['kind'] != 'Resolution':
            raise ValueError('cancellation changed amounts or historical prefix')
        record = json.loads(after['entries'][-1]['record_json']); body = record['body']; review = body['review']
        ids = {'kind': 'browser-maker-inventory-resolution-v1', 'resolution': 'CancelConfirmed', 'order_id': order['event_id'], 'take_id': take['event_id'], 'accept_event_id': accept['event_id'], 'trade_id': terms['trade_id'], 'agreement_id': accept['payload']['agreement_id']}
        if record['format'] != 'purity-browser-inventory-resolution-v1' or any(body[k] != v for k, v in ids.items()) or json.loads(body['context_json']) != context or body['keys']['identity_pubkey'] != order['author_pubkey'] or body['binding']['order_revision'] != result['source_order_revision'] or body['binding']['swap_revision'] != result['source_swap_revision']:
            raise ValueError('resolution changed source or agreement')
        values = {'format': 'purity-browser-cancellation-review-v1', 'decision': 'passes_declared_cancellation_assumptions', 'leg': leg, 'profile': terms[leg]['chain_profile'],
            'policy': {'chain': {'min_confirmations': '1', 'min_chainwork_delta': '2', 'max_recent_reorg_depth': '0', 'max_age': '30'}, 'max_clock_uncertainty': '0', 'clock_uncertainty_seconds': '0', 'recent_reorg_depth': '0'},
            'original_txid': candidate['core']['txid'], 'cancel_txid': core['cancel']['txid'], 'cancel_wtxid': core['cancel']['wtxid'], 'cancel_block': core['cancel']['block_hash'], 'cancel_height': core['cancel']['height'], 'confirmations': '1', 'chainwork_delta': '0' * 63 + '2',
            'reorg_history': 'verified_supplied_recorded_paths', 'history_scope': 'supplied_records_only', 'verified_reorg_floor': '0', 'unanchored_spend_count': '0'}
        false_flags = ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']
        if any(review.get(k) != v for k, v in values.items()) or not re.fullmatch('[0-9a-f]{64}', review.get('recorded_history_digest', '')) or any(review.get(k) is not False for k in false_flags):
            raise ValueError('cancellation requires exact positive Core/history evidence')
        cold_revision = result['cold_swap_revision']
        if not isinstance(cold_revision, str) or not re.fullmatch('(0|[1-9][0-9]{0,6})', cold_revision) or not int(result['result_swap_revision']) < int(cold_revision) <= 1048575:
            raise ValueError('cold duplicate detached from continued watch')
        for name, duplicate in [('decision', False), ('duplicate', True)]:
            d = result[name]; expected = {'format': 'purity-browser-inventory-commit-v1', 'context': record['context'], 'trade_id': terms['trade_id'], 'order_revision': result['result_order_revision'], 'swap_revision': cold_revision if duplicate else result['result_swap_revision'], 'duplicate': duplicate, **{k: False for k in false_flags}, 'inventory_release_authorized': not duplicate}
            if d != expected or any(type(d[k]) is not bool for k in ['duplicate', *false_flags]): raise ValueError('duplicate acquired new permission')
        for observations in [result['observations'], result['peer_observations']]:
            for stage in ['before', 'after']:
                observed = observations[stage]
                if set(observed['legs']) != {'first', 'second'} or not re.fullmatch('(0|[1-9][0-9]*)', observed['round']): raise ValueError('missing paired observation')
                for n in ['first', 'second']:
                    v = observed['legs'][n]
                    if any(v[k] != expected for k, expected in {**fixture['contracts'][n], **core[stage][n]}.items()) or v['error'] is not None or v['reorg_seen'] is not False or any(type(v[k]) is not int or v[k] < 0 for k in ['known_output_count', 'known_spend_count', 'match_count']): raise ValueError('watch is not at actual Core tips')
                    if n == leg and any(v[k] != 0 for k in ['known_output_count', 'known_spend_count', 'match_count']): raise ValueError('own funding unexpectedly confirmed')
                    if stage == 'after' and int(core[stage][n]['tip_height']) <= int(core['before'][n]['tip_height']): raise ValueError('Core did not advance after release')
            if int(observations['after']['round']) <= int(observations['before']['round']): raise ValueError('watch stopped after release')
    except (KeyError, TypeError, IndexError, json.JSONDecodeError) as error:
        raise ValueError('malformed cancellation transcript') from error


if __name__ == '__main__':
    raise SystemExit('Core RPC fixture retired. Run the Electrum scenarios listed in tests/regtest/README.md.')
