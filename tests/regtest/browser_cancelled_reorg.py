"""Public transcript checks for post-inventory original-HTLC recovery."""
import re


def validate_reorg_result(fixture, baseline, result, core):
    try:
        terms = fixture['candidates'][0]['context']['accept']['payload']['settlement']; leg = baseline['leg']; contract = terms[leg]; original = fixture['candidates'][0 if leg == 'first' else 1]['core']['txid']
        if result['format'] != 'purity-browser-post-inventory-refund-v1' or result['leg'] != leg or result['cold_initial'] is not True:
            raise ValueError('refund must restore the original cold cancelled swap')
        checkpoint = {'format': 'purity-browser-inventory-checkpoint-v1', 'ledger_json': baseline['ledger_json']}
        if any(type(result['state'][k]) is not bool for k in baseline['state'] if k != 'role') or result['checkpoint'] != checkpoint or result['ledger_json'] != baseline['ledger_json'] or result['state'] != baseline['state'] or any(result[k] is not True for k in ['old_material_preserved', 'outbox_preserved']):
            raise ValueError('protective refund changed accounting or quarantine')
        if core['late']['funding_txid'] != original or core['late']['cancel_block'] != core['cancel']['block_hash'] or core['late']['removed_depth'] != '2':
            raise ValueError('late funding must replace the released cancellation branch')
        lock = int(contract['refund_locktime']); mature = core['mature']; refund = core['refund']
        if mature['locktime'] != contract['refund_locktime'] or int(mature['tip_mtp']) <= lock or int(mature['confirmations']) < 1:
            raise ValueError('refund not strictly MTP mature and funded')
        if any(refund[k] != v for k, v in {'input_txid': original, 'input_vout': '0', 'output_script': contract['refund_script'], 'output_amount': str(int(contract['amount']) - 1000), 'locktime': contract['refund_locktime'], 'sequence': '4294967293', 'confirmations': '1'}.items()):
            raise ValueError('actual refund detached from agreed old HTLC')
        candidate = result['candidate']; record = candidate['body']['record']; review = candidate['body']['review']; plan = review['plan']
        if candidate['txid'] != refund['txid'] or candidate['raw_hex'] != refund['raw_hex'] or not re.fullmatch('[0-9a-f]{64}', candidate['context']) or any(record[k] != v for k, v in {'txid': refund['txid'], 'wtxid': refund['wtxid'], 'fee_sat': '1000'}.items()) or review['leg'] != leg or plan['frozen_funding_txid'] != original or plan['tip_mtp'] != mature['tip_mtp'] or plan['refund_locktime'] != contract['refund_locktime']:
            raise ValueError('browser candidate does not bind actual refund evidence')
        if result['attempt_context'] != candidate['context'] or result['dispatch'] != {'state': 'accepted', 'txid': refund['txid']} or result['raw_uploads'] != ['funding_preflight', 'broadcast'] or result['observation'] != {'state': 'observed_spend', 'txid': refund['txid'], 'source': 'confirmed_proof', 'funds_authorized': False, 'broadcast_authorized': False}:
            raise ValueError('refund lacks exact durable dispatch and observation')
        for k, expected in [('approvals', 2), ('signing_requests', 1), ('attempts', 1), ('deliveries', 1)]:
            if type(result[k]) is not int or result[k] != expected: raise ValueError('refund approval or persisted attempt missing')
        if not result['refund_query_legs'] or any(n != leg for n in result['refund_query_legs']) or not {'FUNDING_TERMINATED', 'CHAIN_REORG'}.issubset(result['pause_reasons']):
            raise ValueError('refund erased reorg history or requires other chain')
        for watch, previous in [(result['watch'], baseline['observations']), (result['peer_watch'], baseline['peer_observations'])]:
            if not isinstance(watch['round'], str) or not re.fullmatch('(0|[1-9][0-9]{0,19})', watch['round']) or int(watch['round']) > 0xffffffffffffffff or int(watch['round']) <= int(previous['after']['round']): raise ValueError('watch stopped before recovery')
            for n in ['first', 'second']:
                v = watch['legs'][n]
                if any(v[k] != x for k, x in {**core['final'][n], **fixture['contracts'][n]}.items()) or v['error'] is not None or any(type(v[k]) is not int or v[k] < 0 for k in ['known_output_count', 'known_spend_count', 'match_count']): raise ValueError('watch not at actual final tips')
                if n == leg and (v['reorg_seen'] is not True or v['known_output_count'] < 1 or v['known_spend_count'] < 1): raise ValueError('old funding/refund or reorg disappeared')
    except (KeyError, IndexError, TypeError) as error:
        raise ValueError('malformed post-inventory refund transcript') from error
