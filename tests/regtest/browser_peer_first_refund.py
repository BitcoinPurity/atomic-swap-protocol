"""Public transcript checks for the still-funded peer-first HTLC."""
import re


def validate_peer_refund_result(fixture, baseline, result, core):
    try:
        terms = fixture['candidates'][0]['context']['accept']['payload']['settlement']; contract = terms['first']; original = fixture['candidates'][0]['core']['txid']
        if terms['initiator_party'] != 'taker' or baseline['leg'] != 'second' or core['first']['txid'] != original or core['first']['confirmations'] != '1' or result['format'] != 'purity-browser-peer-first-refund-v1' or result['leg'] != 'first' or result['cold_initial'] is not True or result['inventory_checkpoint_present'] is not False:
            raise ValueError('refund must restore the still-funded cold taker first leg')
        if result['state'] != result['source_state'] or result['state']['role'] != 'Initiator' or result['state']['recovery_only'] is not True or result['state']['secret_exposure_possible'] is not False or result['state']['settled'] is not False or any(type(v) is not bool for k, v in result['state'].items() if k != 'role') or any(result[k] is not True for k in ['old_material_preserved', 'outbox_preserved', 'pause_history_preserved', 'maker_checkpoint_unchanged', 'maker_ledger_unchanged']):
            raise ValueError('refund changed maker accounting, old history or quarantine')
        lock = int(contract['refund_locktime']); mature = core['peer_mature']; refund = core['peer_refund']
        if mature['locktime'] != contract['refund_locktime'] or int(mature['tip_mtp']) <= lock or int(mature['confirmations']) < 1:
            raise ValueError('first refund not strictly MTP mature and funded')
        if any(refund[k] != v for k, v in {'input_txid': original, 'input_vout': '0', 'output_script': contract['refund_script'], 'output_amount': str(int(contract['amount']) - 1000), 'locktime': contract['refund_locktime'], 'sequence': '4294967293', 'confirmations': '1'}.items()):
            raise ValueError('actual first refund detached from agreed original HTLC')
        candidate = result['candidate']; record = candidate['body']['record']; review = candidate['body']['review']; plan = review['plan']
        if candidate['txid'] != refund['txid'] or candidate['raw_hex'] != refund['raw_hex'] or not re.fullmatch('[0-9a-f]{64}', candidate['context']) or any(record[k] != v for k, v in {'txid': refund['txid'], 'wtxid': refund['wtxid'], 'fee_sat': '1000'}.items()) or review['leg'] != 'first' or plan['frozen_funding_txid'] != original or plan['tip_mtp'] != mature['tip_mtp'] or plan['refund_locktime'] != contract['refund_locktime']:
            raise ValueError('browser first candidate does not bind actual refund')
        if result['attempt_context'] != candidate['context'] or result['dispatch'] != {'state': 'accepted', 'txid': refund['txid']} or result['raw_uploads'] != ['funding_preflight', 'broadcast'] or result['observation'] != {'state': 'observed_spend', 'txid': refund['txid'], 'source': 'confirmed_proof', 'funds_authorized': False, 'broadcast_authorized': False}:
            raise ValueError('first refund lacks exact durable dispatch and observation')
        for k, expected in [('approvals', 2), ('signing_requests', 1), ('attempts', 1), ('deliveries', 1)]:
            if type(result[k]) is not int or result[k] != expected: raise ValueError('first refund approval or persisted attempt missing')
        if not result['refund_query_legs'] or any(n != 'first' for n in result['refund_query_legs']): raise ValueError('first refund requires the other chain')
        for watch, previous in [(result['watch'], result['source_watch']), (result['peer_watch'], result['source_maker_watch'])]:
            if not isinstance(watch['round'], str) or not re.fullmatch('(0|[1-9][0-9]{0,19})', watch['round']) or int(watch['round']) > 0xffffffffffffffff or int(watch['round']) <= int(previous['round']): raise ValueError('watch stopped before first refund')
            for n in ['first', 'second']:
                v = watch['legs'][n]
                if any(v[k] != x for k, x in {**core['peer_final'][n], **fixture['contracts'][n]}.items()) or v['error'] is not None or any(type(v[k]) is not int or v[k] < 0 for k in ['known_output_count', 'known_spend_count', 'match_count']): raise ValueError('first refund watch not at actual final tips')
                if n == 'first' and (v['known_output_count'] < 1 or v['known_spend_count'] < 1): raise ValueError('first funding or refund disappeared')
    except (KeyError, IndexError, TypeError) as error:
        raise ValueError('malformed peer-first refund transcript') from error
