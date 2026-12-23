"""Isolated Core/Chrome control transport and post-ABORT refunds, public test keys only."""
import json
import re

from browser_inventory_result import validate_core_inventory_result
from browser_tls_result import validate_browser_tls_result
from browser_negotiation import validate_browser_negotiation


def validate_control_tls(fixture,result):
    if not isinstance(result.get('tls_evidence'),dict) or not isinstance(result.get('tls_recovery'),dict):raise ValueError('missing TLS refund evidence')
    validate_browser_tls_result(fixture,result['tls_evidence'])
    recovery=result['tls_recovery'];flags={'source_isolated','import_isolated','watch_isolated','source_history_preserved','watch_history_preserved','outbox_preserved','checkpoint_preserved','state_preserved','watch_continued','ordinary_mutation_rejected'}
    if set(recovery)!={'format','actors'} or recovery['format']!='purity-browser-refund-tls-import-v1' or set(recovery['actors'])!={'Initiator','Participant'}:raise ValueError('incomplete TLS refund import')
    for actor in recovery['actors'].values():
        if set(actor)!=flags|{'raw_uploads'} or any(actor[k] is not True for k in flags) or type(actor['raw_uploads']) is not int or actor['raw_uploads']!=0:raise ValueError('TLS refund import lost isolation or original obligations')

def validate_result(fixture, result, core):
    bindings = {'firstFunding': 'confirm_first_funding', 'secondFunding': 'confirm_second_funding',
        'InitiatorRefund': 'confirm_first_refund', 'ParticipantRefund': 'confirm_second_refund', 'maturity': 'mature_refunds'}
    allowed = {*bindings, 'actors', 'limits'}
    if type(fixture.get('negotiation',False)) is not bool:raise ValueError('invalid negotiation mode')
    if fixture.get('negotiation',False):
        if not isinstance(result.get('negotiation'),dict):raise ValueError('missing live negotiation evidence')
        allowed.add('negotiation')
        validate_browser_negotiation(fixture['candidates'][0]['context'],result['negotiation'],{'firstFunding':core['confirm_first_funding'],'secondFunding':core['confirm_second_funding']})
    if 'tls' in fixture:
        allowed.update({'tls_evidence','tls_recovery'})
        validate_control_tls(fixture,result)
    if 'settlement_reviews' in result:
        allowed.add('settlement_reviews')
        validate_settlement_reviews(fixture, result['settlement_reviews'], core)
    if fixture.get('post_refund_reorg',False):
        allowed.add('post_refund_reorg')
    if 'inventory_result' in result:
        allowed.add('inventory_result')
        inventory_fixture={**fixture,'candidates':[{**candidate,'context':json.loads(result['negotiation']['actors']['maker']['context_json'])} for candidate in fixture['candidates']]} if fixture.get('negotiation',False) else fixture
        validate_inventory_result(inventory_fixture, result['inventory_result'], core)
    if set(result) != allowed or any(result.get(name) != core.get(action) for name, action in bindings.items()):
        raise ValueError('browser/Core control evidence mismatch')
    for index, leg in enumerate(['first', 'second']):
        candidate = fixture['candidates'][index]
        if result[leg + 'Funding']['txid'] != candidate['core']['txid']:
            raise ValueError('wrong funding transaction')
        lock = candidate['context']['accept']['payload']['settlement'][leg]['refund_locktime']
        maturity = result['maturity'][leg]
        if maturity['locktime'] != lock or int(maturity['tip_mtp']) <= int(lock):
            raise ValueError('refund MTP has not strictly matured')
    for name in ['firstFunding', 'secondFunding', 'InitiatorRefund', 'ParticipantRefund']:
        if result[name]['confirmations'] != '1':
            raise ValueError('missing current Core confirmation')
    if set(result['actors']) != {'Initiator', 'Participant'}:
        raise ValueError('missing party control evidence')
    for role, actor in result['actors'].items():
        state = {'role': role, 'ready_sent': True, 'peer_ready': True, 'watch_installed': True, 'funding_released': True, 'secret_exposure_possible': False, 'settled': False, 'recovery_only': True}
        if actor['role'] != role or actor['state'] != state or any(actor.get(k) is not True for k in ['paused', 'receipt_retained', 'outbox_retained']) or actor.get('public_secret') is not False:
            raise ValueError('abort receipt changed observation or funds isolation')
        if any(type(actor.get(k)) is not int or actor[k] != 1 for k in ['refund_count', 'attempt_count']):
            raise ValueError('incomplete protected refund attempt')
        if actor['approvals'] != ['QUEUE_FUNDING', 'BROADCAST_FUNDING', 'STAGE_EMERGENCY_REFUND', 'BROADCAST_EMERGENCY_REFUND']:
            raise ValueError('missing separate funds approvals')


def validate_inventory_result(fixture, result, core):
    validate_core_inventory_result(fixture['candidates'], result,
        {'first': core['confirm_first_refund'], 'second': core['confirm_second_refund']}, 'RefundConfirmed')


def validate_mixed_result(fixture, result, core):
    try:
        redeem = fixture['mixed_redeem_leg']; candidates = fixture['candidates']; context = candidates[0]['context']
        terms = context['accept']['payload']['settlement']
        if redeem not in ['first', 'second'] or candidates[1]['context'] != context:
            raise ValueError('wrong mixed source context')
        extra=set()
        if fixture.get('negotiation',False):
            extra.add('negotiation')
            if not isinstance(result.get('negotiation'),dict):raise ValueError('missing mixed negotiation evidence')
            validate_browser_negotiation(context,result['negotiation'],{'firstFunding':core['confirm_first_funding'],'secondFunding':core['confirm_second_funding']})
        if 'tls' in fixture:
            extra.update({'tls_evidence','tls_recovery'});validate_control_tls(fixture,result)
        if set(result) != {'firstFunding', 'secondFunding', 'maturity', 'spends', 'actors', 'inventory_result', 'limits'}|extra:
            raise ValueError('incomplete mixed transcript')
        if result['maturity'] != core['mature_refunds'] or set(result['spends']) != {'first', 'second'} or set(result['actors']) != {'Initiator', 'Participant'}:
            raise ValueError('incomplete mixed chain coverage')
        for i, leg in enumerate(['first', 'second']):
            funding = core[f'confirm_{leg}_funding']; branch = 'redeem' if leg == redeem else 'refund'
            spend = core[f'confirm_{leg}_{branch}']; maturity = core['mature_refunds'][leg]
            if result[leg+'Funding'] != funding or funding['txid'] != candidates[i]['core']['txid'] or funding['confirmations'] != '1' or result['spends'][leg] != spend or spend['confirmations'] != '1':
                raise ValueError('wrong mixed exact Core transaction')
            if maturity['locktime'] != terms[leg]['refund_locktime'] or int(maturity['tip_mtp']) <= int(maturity['locktime']):
                raise ValueError('mixed refund not strictly mature')
            for role, actor in result['actors'].items():
                observed = actor['legs'][leg]
                maker = (role == 'Initiator') == (terms['initiator_party'] == 'maker')
                expected = {'trade_id': terms['trade_id'], 'agreement_id': context['accept']['payload']['agreement_id'],
                    'accept_event_id': context['accept']['event_id'], 'profile': terms[leg]['chain_profile'], 'leg': leg,
                    'outpoint_txid': funding['txid'], 'outpoint_vout': '0', 'status': 'confirmed_spent',
                    'local_author_pubkey': context['order' if maker else 'take']['author_pubkey']}
                if any(observed.get(k) != v for k, v in expected.items()) or any(observed.get(k) is not False for k in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated']):
                    raise ValueError('mixed browser proof identity or authority mismatch')
                public_spend = observed['spend']
                if any(public_spend.get(k) != spend[k] for k in ['txid', 'wtxid', 'block_hash', 'height', 'confirmations']) or public_spend.get('branch') != branch or public_spend.get('agreed_payment') is not True or public_spend.get('secret_publicly_observed') is not (branch == 'redeem'):
                    raise ValueError('mixed browser proof did not verify exact branch')
        for actor in result['actors'].values():
            if any(actor.get(k) is not True for k in ['settlement_rejected', 'journal_review_rejected', 'journal_unchanged', 'cold_history_preserved', 'recovery_only', 'paused']) or type(actor.get('settlement_callback_count')) is not int or actor['settlement_callback_count'] != 0:
                raise ValueError('mixed outcome reached terminal callback or lost isolation')
        inventory = result['inventory_result']; before = json.loads(inventory['before_ledger_json'])
        if inventory['format'] != 'purity-browser-core-mixed-inventory-v1' or inventory['role'] != ('Initiator' if terms['initiator_party'] == 'maker' else 'Participant'):
            raise ValueError('wrong mixed maker owner')
        if inventory['ledger_json'] != inventory['before_ledger_json'] or inventory['result_order_revision'] != inventory['source_order_revision'] or not re.fullmatch('[1-9][0-9]{0,6}', inventory['source_order_revision']) or int(inventory['source_order_revision']) > 1048575:
            raise ValueError('mixed outcome changed inventory predecessor')
        if before['order_id'] != context['order']['event_id'] or before['maker_pubkey'] != context['order']['author_pubkey'] or json.loads(before['order_json']) != context['order'] or json.loads(before['asset_limits_json']) != context['asset_limits'] or before['remaining_amount'] != context['order']['payload']['amount'] or before['reserved_amount'] != context['accept']['payload']['fill_amount'] or before['available_amount'] != str(int(before['remaining_amount'])-int(before['reserved_amount'])):
            raise ValueError('mixed reservation detached from original order')
        if len(before['entries']) != 1 or before['entries'][0]['kind'] != 'Accept' or json.loads(before['entries'][0]['take_json']) != context['take'] or json.loads(before['entries'][0]['accept_json']) != context['accept']:
            raise ValueError('mixed reservation lost original signed acceptance')
        if any(type(inventory.get(k)) is not int or inventory[k] != v for k, v in {'proof_requests': 0, 'approval_requests': 0, 'network_sends': 0, 'rejected_attempts': 2}.items()) or any(inventory.get(k) is not True for k in ['order_recovery_only', 'swap_recovery_only', 'swap_unchanged', 'checkpoint_absent', 'cold_ledger_preserved', 'cold_history_preserved', 'private_sender_rejected']):
            raise ValueError('mixed inventory approved, uploaded or mutated')
    except (KeyError, TypeError, IndexError, json.JSONDecodeError) as error:
        raise ValueError('malformed mixed inventory transcript') from error


def validate_settlement_reviews(fixture, reviews, core):
    if set(reviews) != {'Initiator', 'Participant'}:
        raise ValueError('missing paired settlement reviews')
    for role, entry in reviews.items():
        if 'journal_reviewed' in entry:
            journal = entry['journal_reviewed']; context = fixture['candidates'][0]['context']
            terms = context['accept']['payload']['settlement']
            party = terms['initiator_party'] if role == 'Initiator' else ('taker' if terms['initiator_party'] == 'maker' else 'maker')
            binding = entry.get('journal_source_binding', {})
            if journal.get('format') != 'purity-browser-journal-settlement-review-v1' or journal.get('trade_id') != terms['trade_id'] or journal.get('agreement_id') != context['accept']['payload']['agreement_id'] or journal.get('local_author_pubkey') != context['order' if party == 'maker' else 'take']['author_pubkey']:
                raise ValueError('wrong complete journal source identity')
            if set(binding) != {'journal_revision', 'writer_epoch', 'state_digest'} or any(journal.get(k) != v for k, v in binding.items()) or any(not re.fullmatch('[0-9a-f]{64}', journal.get(k, '')) for k in ['state_digest', 'source_digest']):
                raise ValueError('journal source revision or digest mismatch')
            if any(not re.fullmatch('0|[1-9][0-9]{0,19}', journal.get(k, '')) for k in ['journal_revision', 'writer_epoch', 'checked_at_utc', 'expires_at_utc']) or not 0 < int(journal['expires_at_utc']) - int(journal['checked_at_utc']) <= 30:
                raise ValueError('unbounded journal review window')
            if any(journal.get(k) is not False for k in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']):
                raise ValueError('journal review claimed action permission')
            assessment = journal['assessment']
            validate_settlement_reviews(fixture, {r: {'reviewed': {**assessment, 'reorg_history': 'caller_must_verify'}, 'history_reviewed': assessment, 'history_record_count': 2,
                'rejected_policy_cases': entry['rejected_policy_cases'], 'journal_unchanged': entry['journal_unchanged']} for r in ['Initiator', 'Participant']}, core)
            if set(journal['history']) != {'first', 'second'}:
                raise ValueError('missing complete journal history pair')
            for leg in ['first', 'second']:
                observed = assessment[leg]; previous = entry['reviewed'][leg]
                own = leg == ('first' if role == 'Initiator' else 'second')
                if observed.get('binding_type') != ('frozen' if own else 'notice') or observed.get('notice_event_id') != (None if own else previous.get('notice_event_id')):
                    raise ValueError('journal review did not derive own frozen and peer notice bindings')
                timing = ['observed_at_utc', 'checked_at_utc', 'expires_at_utc']
                if any(not re.fullmatch('0|[1-9][0-9]{0,19}', observed.get(k, '')) for k in timing) or not int(observed['observed_at_utc']) <= int(observed['checked_at_utc']) <= int(observed['expires_at_utc']) or int(observed['expires_at_utc']) - int(observed['observed_at_utc']) > 120:
                    raise ValueError('journal leg review freshness mismatch')
                variable = {*timing, 'binding_type', 'notice_event_id'}
                if {k: v for k, v in observed.items() if k not in variable} != {k: v for k, v in previous.items() if k not in variable}:
                    raise ValueError('journal review changed current exact chain evidence')
                history = journal['history'][leg]
                if history.get('observation_fault') is not False or history.get('unanchored_spend_count') != '0' or not history.get('anchors') or not history.get('prior_tips'):
                    raise ValueError('missing stable-chain complete source history')
                for anchor in history['anchors']:
                    spend = assessment[leg]['spend']
                    if anchor['spending_txid'] != spend['txid'] or anchor['spending_block'] != spend['block_hash']:
                        raise ValueError('journal history changed exact Core refund')
        if 'history_reviewed' in entry:
            history = entry['history_reviewed']
            if type(entry.get('history_record_count')) is not int or entry['history_record_count'] != 2 or history.get('reorg_history') != 'verified_supplied_recorded_paths' or history.get('history_scope') != 'supplied_records_only' or not re.fullmatch('[0-9a-f]{64}', history.get('recorded_history_digest', '')):
                raise ValueError('missing exact recorded settlement history')
            if any(history.get(k) != '0' for k in ['first_verified_reorg_floor', 'second_verified_reorg_floor', 'first_unanchored_spend_count', 'second_unanchored_spend_count']):
                raise ValueError('unexpected actual stable-chain history floor')
            copy_review = {**history, 'reorg_history': 'caller_must_verify'}
            validate_settlement_reviews(fixture, {role: {'reviewed': copy_review, 'rejected_policy_cases': entry['rejected_policy_cases'], 'journal_unchanged': entry['journal_unchanged']} for role in ['Initiator', 'Participant']}, core)
            if any({k: v for k, v in history[leg].items() if k != 'checked_at_utc'} != {k: v for k, v in entry['reviewed'][leg].items() if k != 'checked_at_utc'} for leg in ['first', 'second']):
                raise ValueError('history review changed current exact spends')
        review = entry['reviewed']
        if entry.get('journal_unchanged') is not True or type(entry.get('rejected_policy_cases')) is not int or entry['rejected_policy_cases'] != 2:
            raise ValueError('settlement review mutated journal or weakened policy')
        if review.get('format') != 'purity-browser-settlement-review-v1' or review.get('outcome') != 'refunded' or review.get('reorg_history') != 'caller_must_verify':
            raise ValueError('wrong read-only settlement review')
        if any(review.get(k) is not False for k in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']):
            raise ValueError('read-only review claimed action permission')
        for index, leg, action in [(0, 'first', 'confirm_first_refund'), (1, 'second', 'confirm_second_refund')]:
            observed = review[leg]; spend = observed['spend']; confirmed = core[action]
            if observed.get('status') != 'confirmed_spent' or observed.get('outpoint_txid') != fixture['candidates'][index]['core']['txid'] or observed.get('outpoint_vout') != '0':
                raise ValueError('wrong confirmed funding binding')
            if any(spend.get(k) != confirmed[k] for k in ['txid', 'wtxid', 'block_hash', 'confirmations']) or spend.get('branch') != 'refund' or spend.get('agreed_payment') is not True or spend.get('chainwork_delta') != '0' * 63 + '2':
                raise ValueError('wrong exact Core refund or verified work')


if __name__ == '__main__':
    raise SystemExit('Core RPC fixture retired. Run the Electrum scenarios listed in tests/regtest/README.md.')
