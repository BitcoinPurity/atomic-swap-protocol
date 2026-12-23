import json
import re


def validate_core_inventory_result(candidates, result, spends, resolution):
    try:
        context = candidates[0]['context']; terms = context['accept']['payload']['settlement']
        role = 'Initiator' if terms['initiator_party'] == 'maker' else 'Participant'
        if result['format'] != ('purity-browser-core-redeem-inventory-v1' if resolution == 'Settled' else 'purity-browser-core-refund-inventory-v1') or result['role'] != role:
            raise ValueError('inventory must belong to original maker')
        flags = ['ordinary_funds_rejected', 'private_sender_rejected', 'order_recovery_only', 'swap_recovery_only',
            'source_private_history_preserved', 'source_outbox_preserved', 'cold_ledger_preserved', 'cold_checkpoint_preserved']
        if any(result.get(k) is not True for k in flags) or any(type(result.get(k)) is not int or result[k] != 1 for k in ['proof_requests', 'approval_requests']) or type(result.get('network_sends')) is not int or result['network_sends'] != 0:
            raise ValueError('inventory restore lost isolation or independent approval')
        counters = ['source_order_revision', 'result_order_revision', 'source_swap_revision', 'result_swap_revision']
        if any(not re.fullmatch('0|[1-9][0-9]{0,6}', result[k]) or int(result[k]) > 1048575 for k in counters) or any(int(result['result_' + name + '_revision']) != int(result['source_' + name + '_revision']) + 1 for name in ['order', 'swap']):
            raise ValueError('inventory must commit both exact predecessors once')
        before = json.loads(result['before_ledger_json']); after = json.loads(result['ledger_json'])
        if result['ledger_json'] != result['checkpoint_ledger_json'] or before['order_id'] != context['order']['event_id'] or before['maker_pubkey'] != context['order']['author_pubkey'] or json.loads(before['order_json']) != context['order'] or json.loads(before['asset_limits_json']) != context['asset_limits']:
            raise ValueError('inventory changed original order or checkpoint')
        accept = before['entries'][0]
        if len(before['entries']) != 1 or accept['kind'] != 'Accept' or json.loads(accept['take_json']) != context['take'] or json.loads(accept['accept_json']) != context['accept'] or before['reserved_amount'] != context['accept']['payload']['fill_amount'] or before['remaining_amount'] != context['order']['payload']['amount']:
            raise ValueError('missing original signed reservation')
        remaining = str(int(before['remaining_amount']) - (int(context['accept']['payload']['fill_amount']) if resolution == 'Settled' else 0))
        expected = {**before, 'remaining_amount': remaining, 'reserved_amount': '0', 'available_amount': remaining, 'entries': after['entries']}
        if after != expected or len(after['entries']) != 2 or after['entries'][0] != accept or after['entries'][-1]['kind'] != 'Resolution':
            raise ValueError('inventory release changed signed fill or history')
        record = json.loads(after['entries'][-1]['record_json']); body = record['body']
        ids = {'order_id': context['order']['event_id'], 'trade_id': terms['trade_id'], 'agreement_id': context['accept']['payload']['agreement_id'],
            'take_id': context['take']['event_id'], 'accept_event_id': context['accept']['event_id']}
        if body['resolution'] != resolution or any(body.get(k) != v for k, v in ids.items()) or json.loads(body['context_json']) != context or body['keys']['identity_pubkey'] != context['order']['author_pubkey'] or body['binding']['order_revision'] != result['source_order_revision'] or body['binding']['swap_revision'] != result['source_swap_revision']:
            raise ValueError('inventory resolution changed agreement or source binding')
        review = body['review']
        if review.get('format') != 'purity-browser-settlement-review-v1' or review.get('outcome') != ('redeemed' if resolution == 'Settled' else 'refunded') or review.get('reorg_history') != 'verified_supplied_recorded_paths' or review.get('history_scope') != 'supplied_records_only' or not re.fullmatch('[0-9a-f]{64}', review.get('recorded_history_digest', '')):
            raise ValueError('inventory requires verified dual-chain history')
        if any(review.get(k) != '0' for k in ['first_verified_reorg_floor', 'second_verified_reorg_floor', 'first_unanchored_spend_count', 'second_unanchored_spend_count']) or any(review.get(k) is not False for k in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']):
            raise ValueError('inventory review changed stable-chain scope or permissions')
        for index, leg in enumerate(['first', 'second']):
            observed = review[leg]; spend = observed['spend']; confirmed = spends[leg]
            if observed.get('status') != 'confirmed_spent' or observed.get('outpoint_txid') != candidates[index]['core']['txid'] or observed.get('outpoint_vout') != '0' or any(spend.get(k) != confirmed[k] for k in ['txid', 'wtxid', 'block_hash', 'confirmations']) or spend.get('chainwork_delta') != '0' * 63 + '2' or spend.get('branch') != ('redeem' if resolution == 'Settled' else 'refund') or spend.get('agreed_payment') is not True or confirmed['confirmations'] != '1':
                raise ValueError('inventory does not bind both exact confirmed Core spends')
            if resolution == 'Settled' and spend.get('secret_publicly_observed') is not True:
                raise ValueError('settled inventory requires the observed redeem secret')
        for name, duplicate in [('decision', False), ('duplicate', True)]:
            decision = result[name]
            expected_decision = {'format': 'purity-browser-inventory-commit-v1', 'context': record['context'], 'trade_id': terms['trade_id'],
                'order_revision': result['result_order_revision'], 'swap_revision': result['result_swap_revision'],
                'duplicate': duplicate, 'inventory_release_authorized': not duplicate,
                **{k: False for k in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'receipt_authorized']}}
            if decision != expected_decision or any(type(decision[k]) is not bool for k in ['duplicate', 'inventory_release_authorized', 'funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'receipt_authorized']):
                raise ValueError('inventory retry granted new permission')
    except (KeyError, TypeError, IndexError, json.JSONDecodeError) as error:
        raise ValueError('incomplete inventory evidence') from error
