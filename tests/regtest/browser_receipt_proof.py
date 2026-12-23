import re


def validate_receipt_probe(candidates, probe, core):
    try:
        context = candidates[0]['context']; terms = context['accept']['payload']['settlement']
        proof, pair = probe['proof'], probe['pair']
        if probe['format'] != 'purity-browser-core-current-receipt-v1' or probe['unchanged'] is not True or probe['network_uploads'] != 0 or type(probe['network_uploads']) is not int:
            raise ValueError('receipt proof changed journal or sent funds')
        if proof['format'] != 'purity-browser-current-receipt-proof-v1' or pair['format'] != 'purity-browser-current-receipt-pair-v1':
            raise ValueError('missing Native current receipt proof')
        def leg(name):
            funding, spend = core[name+'Funding'], core[name+'Redeem']
            return {'funding_txid': funding['txid'], 'funding_vout': '0', 'redeem_txid': spend['txid'], 'block_hash': spend['block_hash'], 'block_height': spend['height'], 'block_mtp': spend['block_mtp']}
        first, second = leg('first'), leg('second'); base = terms['first']['chain_profile'] == terms['context']['base_chain_profile']
        expected = {'receipt_version': '1', 'trade_id': terms['trade_id'], 'order_id': terms['order_id'], 'agreement_id': context['accept']['payload']['agreement_id'], 'maker_pubkey': terms['maker_pubkey'], 'taker_pubkey': terms['taker_pubkey'], 'context': terms['context'], 'base_amount': terms['first' if base else 'second']['amount'], 'quote_amount': terms['second' if base else 'first']['amount'], 'price': context['order']['payload']['price'], 'first': first, 'second': second, 'settled_time_mtp': str(max(int(first['block_mtp']), int(second['block_mtp'])))}
        if proof['receipt_body'] != expected or pair != {**proof, 'format': 'purity-browser-current-receipt-pair-v1', 'maker_event_id': pair['maker_event_id'], 'taker_event_id': pair['taker_event_id'], 'checked_at_utc': pair['checked_at_utc']}:
            raise ValueError('receipt body or pair differs from signed terms and actual Core')
        if proof['local_author_pubkey'] != terms['maker_pubkey'] or proof['network_context'] != context['order']['network_context']:
            raise ValueError('receipt proof detached from maker and network')
        for key in ['receipt_id', 'state_digest', 'source_digest', 'first_tip', 'second_tip']:
            if not re.fullmatch('[0-9a-f]{64}', proof[key]): raise ValueError('invalid receipt commitment')
        for key in ['journal_revision', 'writer_epoch']:
            if not re.fullmatch('[1-9][0-9]{0,6}', proof[key]) or int(proof[key]) > 1048575: raise ValueError('invalid source counter')
        for value in [proof['checked_at_utc'], proof['expires_at_utc'], pair['checked_at_utc']]:
            if not isinstance(value, str) or not re.fullmatch('0|[1-9][0-9]{0,19}', value) or int(value) > 0xffffffffffffffff: raise ValueError('invalid proof UTC')
        if not int(proof['checked_at_utc']) <= int(pair['checked_at_utc']) <= int(proof['expires_at_utc']): raise ValueError('invalid pair UTC')
        if int(proof['expires_at_utc']) - int(proof['checked_at_utc']) not in range(31): raise ValueError('invalid proof deadline')
        for key in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']:
            if proof[key] is not False: raise ValueError('receipt proof granted action permission')
        events = probe['signed_events']
        if len(events) != 2 or events[0]['author_pubkey'] != terms['maker_pubkey'] or events[1]['author_pubkey'] != terms['taker_pubkey'] or pair['maker_event_id'] != events[0]['event_id'] or pair['taker_event_id'] != events[1]['event_id'] or events[0]['event_id'] == events[1]['event_id']:
            raise ValueError('pair detached from distinct signed parties')
        for event in events:
            if event['payload'] != {'receipt_id': proof['receipt_id'], 'receipt_body': expected} or event['protocol'] != 'purity-order' or event['message_type'] != 'TRADE_RECEIPT' or event['network_context'] != proof['network_context']:
                raise ValueError('signed receipt changed exact proof')
    except (KeyError, TypeError, IndexError, ValueError) as error:
        raise ValueError('invalid actual receipt proof evidence') from error
