"""Actual isolated dual Core -> replaceable chain-access -> Node and browser proofs."""
import base64
import copy
import hashlib
import json
import re

from browser_inventory_result import validate_core_inventory_result
from browser_receipt_proof import validate_receipt_probe
from browser_receipt_lifecycle import validate_receipt_lifecycle
from browser_tls_result import validate_browser_tls_result
from browser_negotiation import validate_browser_negotiation
from browser_wallet_funding_live import verify_browser_runtime_pair



def validate_reader_runtime_results(results, expected_engine):
    if not isinstance(results, list) or len(results) != 11:
        raise ValueError('reader runtime coverage differs')
    runtimes = []
    for result in results:
        if not isinstance(result, dict) or result.get('status') != 'passed' or not isinstance(result.get('attachments'), list):
            raise ValueError('reader runtime requires a passed test result')
        proofs = [a for a in result['attachments'] if isinstance(a, dict) and a.get('name') == 'verified-reader-runtime']
        if len(proofs) != 1 or proofs[0].get('contentType') != 'application/json' or not isinstance(proofs[0].get('body'), str):
            raise ValueError('reader test requires one runtime attachment')
        try:
            runtime = json.loads(base64.b64decode(proofs[0]['body'], validate=True))
        except ValueError as error:
            raise ValueError('invalid reader runtime attachment') from error
        verify_browser_runtime_pair(runtime, None, expected_engine)
        runtimes.append(runtime)
    if len({r['version'] for r in runtimes}) != 1 or len({r['user_agent'] for r in runtimes}) != 1:
        raise ValueError('reader runtime changed between test cases')
    return runtimes


def validate_fee_tls_recovery(value,*,negotiated=False):
    if negotiated:
        flags={'source_isolated','import_isolated','watch_isolated','source_history_preserved','watch_history_preserved','outbox_preserved','checkpoint_preserved','state_preserved','watch_continued','ordinary_mutation_rejected'}
        if not isinstance(value,dict) or set(value)!={'format','actors'} or value['format']!='purity-browser-refund-tls-import-v1' or set(value['actors'])!={'Initiator','Participant'}:raise ValueError('invalid negotiated fee import')
        for actor in value['actors'].values():
            if set(actor)!=flags|{'raw_uploads'} or any(actor[k] is not True for k in flags) or type(actor['raw_uploads']) is not int or actor['raw_uploads']!=0:raise ValueError('negotiated fee import lost isolation')
        return
    flags={'isolated','history_preserved','outbox_preserved','watch_continued','ordinary_mutation_rejected'}
    if not isinstance(value,dict) or set(value)!=flags|{'format','raw_uploads'} or value['format']!='purity-browser-fee-tls-import-v1' or any(value[k] is not True for k in flags) or type(value['raw_uploads']) is not int or value['raw_uploads']!=0:raise ValueError('invalid isolated fee TLS recovery evidence')


def validate_post_inventory_tls(fixture,values):
    case=fixture['browser_swap_case']
    if case.get('post_inventory_redeem') is not True or case.get('negotiation') is not True or case.get('receipt_lifecycle') is not True:raise ValueError('protective TLS requires original negotiated receipt history')
    if not isinstance(values.get('post_inventory_tls_recovery'),dict):raise ValueError('missing post-protection TLS import evidence')
    if not isinstance(values.get('post_inventory_redeem'),dict) or values['post_inventory_redeem'].get('maker_ledger_observed_separately') is not True:raise ValueError('missing original maker-context ledger observation')
    validate_browser_tls_result(fixture,values['tls_evidence'])
    validate_fee_tls_recovery(values['post_inventory_tls_recovery'],negotiated=True)


def validate_mixed_source_import(context,value):
    flags={'funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'}
    keys={'format','role','local_author_pubkey','trade_id','agreement_id','journal_revision','writer_epoch','state_digest','source_digest','outcome','snapshot_unchanged','history_legs','checkpoint_present','family_keys'}|flags
    try:
        terms=context['accept']['payload'];maker_role='Initiator' if terms['settlement']['initiator_party']=='maker' else 'Participant'
        if set(value)!={'format','actors'} or value['format']!='purity-browser-mixed-source-import-v1' or set(value['actors'])!={'Initiator','Participant'}:raise ValueError('missing imported complete source')
        for role,v in value['actors'].items():
            author=context['order' if role==maker_role else 'take']['author_pubkey']
            if set(v)!=keys or v['format']!='purity-browser-journal-settlement-review-v1' or v['role']!=role or v['local_author_pubkey']!=author or v['trade_id']!=terms['trade_id'] or v['agreement_id']!=terms['agreement_id'] or v['outcome']!='redeemed' or v['snapshot_unchanged'] is not True or v['checkpoint_present'] is not (role==maker_role) or v['history_legs']!=['first','second'] or any(v[k] is not False for k in flags):raise ValueError('mixed source changed role, state or permissions')
            for name in ['state_digest','source_digest']:
                if not isinstance(v[name],str) or not re.fullmatch('[0-9a-f]{64}',v[name]):raise ValueError('invalid source digest')
            for name in ['journal_revision','writer_epoch']:
                if not isinstance(v[name],str) or not re.fullmatch('[1-9][0-9]{0,19}',v[name]) or int(v[name])>0xffffffffffffffff:raise ValueError('invalid source counter')
            family=v['family_keys'];required={'frozen_funding','negotiation_binding','local_public_receipts','private_peer_ready'}|({'first_reveal_exposure','queued_first_redeem'} if role=='Initiator' else {'participant_redeems'})
            if not isinstance(family,list) or family!=sorted(set(family)) or not required<=set(family) or any(not isinstance(k,str) or not re.fullmatch('[a-z][a-z0-9_]{0,127}',k) for k in family):raise ValueError('mixed source omitted required real families')
    except (KeyError,TypeError,AttributeError) as error:raise ValueError('invalid mixed imported source evidence') from error


def validate_fee_cold_first_refund(first,value,core,*,replacement=False):
    flags=['cold_initial','source_history_preserved','outbox_preserved','state_isolated','peer_history_preserved','attempt_bound','delivery_bound','checkpoint_absent']
    expected={'format':'purity-browser-fee-cold-first-refund-v1','role':'Initiator','first_funding_txid':first['core']['txid'],'refund_txid':core['txid'],**{k:True for k in flags},'early':{'denied':True,'approvals':0,'signatures':0,'uploads':0,'candidate_absent':True},'approvals':['STAGE_EMERGENCY_REFUND','BROADCAST_EMERGENCY_REFUND'],'signatures':1,'query_legs':['first'],'uploads':['funding_preflight','broadcast'],'new_candidates':1,'new_attempts':1,'new_deliveries':1,'secret_exposure_possible':False,'settled':False,'outcome':'accepted'}
    if replacement:expected.update(approvals=expected['approvals']+['STAGE_REFUND_REPLACEMENT','BROADCAST_REFUND_REPLACEMENT'],signatures=2,new_candidates=2,new_attempts=2,new_deliveries=2,uploads=expected['uploads']*2)
    if any(type(value.get(k)) is not int for k in ['signatures','new_candidates','new_attempts','new_deliveries']) or any(type(value['early'].get(k)) is not int for k in ['approvals','signatures','uploads']):raise ValueError('refund integer counts required')
    if set(value)!=set(expected)|{'maturity'} or any(value[k]!=v for k,v in expected.items()) or any(value[k] is not True for k in flags) or value['secret_exposure_possible'] is not False or value['settled'] is not False:raise ValueError('invalid fee cold first refund evidence')
    terms=first['context']['accept']['payload']['settlement']['first'];maturity=value['maturity']
    if set(maturity)!={'locktime','tip_mtp'} or maturity['locktime']!=terms['refund_locktime'] or not isinstance(maturity['tip_mtp'],str) or not re.fullmatch('0|[1-9][0-9]{0,19}',maturity['tip_mtp']) or not int(terms['refund_locktime'])<int(maturity['tip_mtp'])<=0xffffffffffffffff:raise ValueError('refund strict chain MTP mismatch')
    if any(core.get(k)!=v for k,v in {'funding_txid':first['core']['txid'],'locktime':terms['refund_locktime'],'fee_sat':'1000','net_amount':str(int(terms['amount'])-1000),'refund_script':terms['refund_script'],'confirmations':'1'}.items()):raise ValueError('actual Core first refund mismatch')


def validate_fee_restore_checkpoint(value):
    flags=['checkpoints_distinct','stale_rejected','latest_imported','latest_history_preserved','latest_outbox_preserved','latest_counter_bound','latest_isolated','unknown_old_imported','unknown_old_history_preserved','unknown_old_isolated','ordinary_activation_rejected','read_only_watch','old_missing_latest_refunds']
    expected={'format':'purity-browser-restore-checkpoint-evidence-v1',**{k:True for k in flags},'stale_before_commit':0,'latest_candidate_count':'2','raw_uploads':0}
    if set(value)!=set(expected) or any(value[k]!=v for k,v in expected.items()) or any(value[k] is not True for k in flags) or any(type(value[k]) is not int for k in ['stale_before_commit','raw_uploads']):raise ValueError('restore checkpoint freshness/isolation/history mismatch')


def validate_fee_tab_takeover(value):
    flags=['held_pending_before_close','owner_closed','source_history_preserved','outbox_preserved','funding_retained','origin_bound','recovery_only','ordinary_mutation_rejected','refusal_unchanged']
    expected={'format':'purity-browser-live-tab-takeover-v1',**{k:True for k in flags},'entered_before_close':False,'raw_uploads':0}
    counters=['old_epoch','old_revision','new_epoch','new_revision']
    if set(value)!=set(expected)|set(counters) or any(value[k]!=v for k,v in expected.items()) or any(value[k] is not True for k in flags) or value['entered_before_close'] is not False or type(value['raw_uploads']) is not int:raise ValueError('funded tab takeover permissions/history mismatch')
    for k in counters:
        if not isinstance(value[k],str) or not re.fullmatch('[1-9][0-9]*',value[k]) or int(value[k])>1048575:raise ValueError('tab takeover counter mismatch')
    if int(value['new_epoch'])!=int(value['old_epoch'])+1 or int(value['new_revision'])!=int(value['old_revision'])+1:raise ValueError('tab takeover did not increment exact predecessor')


def validate_fee_refund_replacement(first,value,core):
    flags=['prior_preserved','predecessor_bound','distinct_context','new_attempt_bound','new_delivery_bound']
    expected={'format':'purity-browser-fee-refund-replacement-v1','leg':'first','prior_txid':core['prior_txid'],'replacement_txid':core['txid'],'prior_fee_sat':'500','fee_sat':'1000','fee_cap':first['context']['accept']['payload']['settlement']['first']['fee_cap'],'min_fee_increment_sat':'500',**{k:True for k in flags},'rbf':'always','package_fee_sat':'500','package_count':'1'}
    if set(value)!=set(expected) or any(value[k]!=v for k,v in expected.items()) or any(value[k] is not True for k in flags) or expected['fee_cap']!='1000' or value['prior_txid']==value['replacement_txid'] or core.get('parent_removed') is not True or core.get('prior_fee_sat')!='500' or core.get('fee_sat')!='1000':raise ValueError('refund replacement predecessor/Core/budget mismatch')


def validate_funding_fee_history_evidence(candidate, result):
    identity = {key: candidate['core'][key] for key in ['trade_id', 'agreement_id']}
    terms=candidate['context']['accept']['payload']['settlement']
    leg=candidate.get('leg','first');role='Initiator' if leg=='first' else 'Participant'
    identity['local_author_pubkey'] = terms['maker_pubkey'] if (leg=='first')==(terms.get('initiator_party','maker')=='maker') else terms['taker_pubkey']
    flags = ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized',
             'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']
    expected = {'format': 'purity-browser-native-funding-fee-history-v1', 'role': role,
                'leg': leg, **identity, 'candidate_count': '2', 'attempt_count': '2',
                'delivery_count': '2', **{k: False for k in flags}}
    values = []
    for item in [result, result.get('cold', {})]:
        summary = item.get('native_history', {})
        reference = item.get('native_reference', {})
        if set(summary) != set(expected) | {'journal_revision', 'writer_epoch', 'history_digest'} or set(reference) != {'journal_revision', 'writer_epoch'}:
            raise ValueError('Native funding fee history exact public schema mismatch')
        if any(summary.get(k) != v or k in flags and summary.get(k) is not False for k, v in expected.items()):
            raise ValueError('Native funding fee history identity, counts or permissions mismatch')
        for key in ['journal_revision', 'writer_epoch']:
            value = summary.get(key)
            if not isinstance(value, str) or not re.fullmatch(r'[1-9][0-9]*', value) or int(value) > 1048575 or value != reference.get(key):
                raise ValueError('Native funding fee history current counter mismatch')
        if not isinstance(summary.get('history_digest'), str) or not re.fullmatch(r'[0-9a-f]{64}', summary['history_digest']):
            raise ValueError('Native funding fee history digest mismatch')
        if item.get('native_history_rejected_mutation') is not True or item.get('native_history_snapshot_unchanged') is not True:
            raise ValueError('Native funding fee history negative check or source mutation mismatch')
        values.append(summary)
    if int(values[1]['journal_revision']) < int(values[0]['journal_revision']) or int(values[1]['writer_epoch']) <= int(values[0]['writer_epoch']) or values[1]['history_digest'] == values[0]['history_digest']:
        raise ValueError('Native funding fee history cold writer counter or commitment mismatch')


def validate_funding_history_evidence(candidate, result):
    identity = {key: candidate['core'][key] for key in ['trade_id', 'agreement_id']}
    terms=candidate['context']['accept']['payload']['settlement']
    leg=candidate.get('leg','first');role='Initiator' if leg=='first' else 'Participant'
    identity['local_author_pubkey'] = terms['maker_pubkey'] if (leg=='first')==(terms.get('initiator_party','maker')=='maker') else terms['taker_pubkey']
    flags = ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized',
             'recovery_reactivated', 'inventory_release_authorized', 'receipt_authorized']
    expected = {'format': 'purity-browser-native-funding-history-v1', 'role': role,
                'leg': leg, **identity, 'frozen_count': '1', 'queue_count': '1', 'attempt_count': '1',
                'delivery_count': '1', **{k: False for k in flags}}
    values = []
    for item in [result, result.get('cold', {})]:
        summary = item.get('ordinary_native_history', {})
        reference = item.get('native_reference', {})
        if set(summary) != set(expected) | {'journal_revision', 'writer_epoch', 'history_digest'} or set(reference) != {'journal_revision', 'writer_epoch'}:
            raise ValueError('Native ordinary funding history exact public schema mismatch')
        if any(summary.get(k) != v or k in flags and summary.get(k) is not False for k, v in expected.items()):
            raise ValueError('Native ordinary funding history identity, counts or permissions mismatch')
        for key in ['journal_revision', 'writer_epoch']:
            value = summary.get(key)
            if not isinstance(value, str) or not re.fullmatch(r'[1-9][0-9]*', value) or int(value) > 1048575 or value != reference.get(key):
                raise ValueError('Native ordinary funding history current counter mismatch')
        if not isinstance(summary.get('history_digest'), str) or not re.fullmatch(r'[0-9a-f]{64}', summary['history_digest']):
            raise ValueError('Native ordinary funding history digest mismatch')
        if item.get('ordinary_native_history_rejected_mutation') is not True or item.get('ordinary_native_history_snapshot_unchanged') is not True:
            raise ValueError('Native ordinary funding history negative check or source mutation mismatch')
        values.append(summary)
    if int(values[1]['journal_revision']) < int(values[0]['journal_revision']) or int(values[1]['writer_epoch']) <= int(values[0]['writer_epoch']) or values[1]['history_digest'] == values[0]['history_digest']:
        raise ValueError('Native ordinary funding history cold writer counter or commitment mismatch')


def validate_fee_policy_results(fixture, results):
    expected = fixture['fee_policy_expected']
    if len(results) != 2 or {r.get('chain') for r in results} != {'bitcoin', 'purity'}:
        raise ValueError('fee policy coverage mismatch')
    for result in results:
        hint = result.get('hint', {})
        if result.get('frozen') is not True or any(hint.get(k) is not False for k in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized']):
            raise ValueError('fee policy immutable or authority mismatch')
        if hint != expected[result['chain']]:
            raise ValueError('fee policy exact Core binding mismatch')
        for key in ['requested_blocks', 'tip_height', 'tip_mtp', 'mempool_min_sat_per_kvb', 'relay_min_sat_per_kvb']:
            value = hint[key]
            if not isinstance(value, str) or not re.fullmatch(r'0|[1-9][0-9]*', value) or int(value) > 2_100_000_000_000_000:
                raise ValueError('fee policy integer mismatch')
        requests = result.get('requests', [])
        if not requests or [r for r in requests if r.get('op') == 'fee_policy'] != [{'op': 'fee_policy', 'blocks': '6'}]:
            raise ValueError('fee policy request target mismatch')
        for request in requests:
            if request != {'op': 'tip'} and not (set(request) == {'op', 'hash'} and request['op'] == 'header') and request != {'op': 'fee_policy', 'blocks': '6'}:
                raise ValueError('fee policy request leaked extra data')


def validate_results(fixture, results):
    expected = {(chain['chain'], kind): chain for chain in fixture['chains'] for kind in ['root', 'descendant']}
    if len(results) != len(expected) or {(r.get('chain'), r.get('kind')) for r in results} != set(expected):
        raise ValueError('incomplete or duplicate coverage')
    for result in results:
        chain = expected[(result['chain'], result['kind'])]
        opposite = next(c for c in fixture['chains'] if c['chain'] != chain['chain'])
        ancestry, consumption = result['ancestry'], result['consumption']
        target = chain[result['kind']]
        if any(record.get('funds_authorized') is not False for record in [result, ancestry, consumption]):
            raise ValueError('unexpected funds authority')
        if result.get('frozen') is not True:
            raise ValueError('immutable result required')
        if ancestry.get('utxo_status') != 'unknown' or any(record.get('mempool_status') != 'unknown' for record in [result, consumption]):
            raise ValueError('unspent and mempool must remain unknown')
        bindings = {'intended_profile': chain['config']['expected_profile_id'],
            'opposite_profile': opposite['config']['expected_profile_id'], 'root_txid': chain['root']['txid'],
            'outpoint_txid': target['txid'], 'amount_sat': target['amount_sat'], 'script_pubkey': target['script_pubkey']}
        if any(ancestry.get(key) != value for key, value in bindings.items()) or any(consumption.get(key) != target[key] for key in ['txid', 'amount_sat', 'script_pubkey']):
            raise ValueError('actual Core output binding mismatch')
        if result['kind'] == 'root':
            spend = consumption.get('spend')
            if consumption.get('chain_status') != 'spent' or not isinstance(spend, dict) or any(spend.get(key) != chain['descendant'][key] for key in ['txid', 'height', 'block_hash']):
                raise ValueError('actual confirmed spend mismatch')
        elif consumption.get('chain_status') != 'no_confirmed_spend' or consumption.get('spend') is not None:
            raise ValueError('unexpected descendant spend')
        discovery = result.get('discovery')
        required = {'profile': chain['config']['expected_profile_id'], 'tip_hash': chain['tip_hash'],
            'start_height': '1', 'network': 'regtest', 'source': 'browser_header_proof',
            'utxo_status': 'unknown', 'mempool_status': 'unknown'}
        if not isinstance(discovery, dict) or discovery.get('funds_authorized') is not False or any(discovery.get(key) != value for key, value in required.items()) or not isinstance(discovery.get('matches'), list):
            raise ValueError('missing or unbound script discovery')
        matches = [output for output in discovery['matches'] if isinstance(output, dict) and output.get('txid') == target['txid'] and output.get('vout') == '0']
        if len(matches) != 1:
            raise ValueError('ambiguous script discovery target')
        match = matches[0]
        expected_output = {'amount_sat': target['amount_sat'], 'script_pubkey': target['script_pubkey'],
            'creation_height': target['height'], 'creation_block_hash': target['block_hash'],
            'chain_status': consumption['chain_status'], 'spend': consumption['spend']}
        if any(match.get(key) != value for key, value in expected_output.items()) or match.get('is_coinbase') is not (result['kind'] == 'root'):
            raise ValueError('script discovery output or spender mismatch')


def validate_watcher_result(fixture, result):
    if not isinstance(result, dict) or not all(isinstance(result.get(key), dict) for key in ['before', 'after', 'own', 'peer', 'settlement']):
        raise ValueError('missing watcher coverage')
    before, after, own, settlement = (result[key] for key in ['before', 'after', 'own', 'settlement'])
    if before.get('rounds') != 3 or after.get('rounds') != 2 or before.get('installedBeforeReady') is not True or after.get('readyDenied') is not True:
        raise ValueError('incomplete watcher READY and reload coverage')
    profiles = {chain['config']['expected_profile_id']: chain for chain in fixture['chains']}
    if {settlement.get(name, {}).get('chain_profile') for name in ['first', 'second']} != set(profiles):
        raise ValueError('watcher settlement profile mismatch')
    trade_id = own.get('payload', {}).get('trade_id')
    agreement_id = own.get('payload', {}).get('agreement_id')
    if not trade_id or not agreement_id or trade_id != settlement.get('trade_id'):
        raise ValueError('watcher agreement mismatch')
    peer = result['peer']
    if peer.get('author_pubkey') == own.get('author_pubkey') or peer.get('payload', {}).get('trade_id') != trade_id or peer.get('payload', {}).get('agreement_id') != agreement_id or peer.get('payload', {}).get('sender_role') != 'Participant':
        raise ValueError('watcher peer READY binding mismatch')
    for observed, recovered, expected_round in [(before, False, '3'), (after, True, '5')]:
        if observed.get('active') is not False or observed.get('trade_id') != trade_id or observed.get('agreement_id') != agreement_id:
            raise ValueError('watcher journal binding mismatch')
        state = observed.get('state', {})
        expected = {'role': 'Initiator', 'ready_sent': True, 'peer_ready': True, 'watch_installed': True,
            'funding_released': False, 'secret_exposure_possible': False, 'settled': False, 'recovery_only': recovered}
        if state.get('role') != expected['role'] or any(state.get(key) is not value for key, value in expected.items() if key != 'role'):
            raise ValueError('watcher funds or recovery control mismatch')
        runtime = observed.get('runtime', {})
        try:
            if json.loads(runtime.get('peer_ready_json')) != peer: raise ValueError('watcher peer READY mismatch')
        except (TypeError, json.JSONDecodeError) as error:
            raise ValueError('watcher peer READY missing') from error
        control = runtime.get('control', {})
        if control.get('funds_authorized') is not False or control.get('secret_exposure_authorized') is not False:
            raise ValueError('unexpected watcher authority')
        watch = runtime.get('watch', {})
        if watch.get('format') != 'purity-browser-watch-v1' or watch.get('local_author_pubkey') != own.get('author_pubkey') or watch.get('round') != expected_round or watch.get('paused') is not recovered:
            raise ValueError('watcher persistent obligation mismatch')
        for name in ['first', 'second']:
            profile = settlement[name]['chain_profile']; chain = profiles[profile]
            leg = watch.get('legs', {}).get(name, {})
            if leg.get('chain_profile') != profile or leg.get('birthday_height') != '1' or leg.get('birthday_block_hash') != chain['root']['block_hash'] or leg.get('error') is not None or leg.get('reorg_seen') is not False or leg.get('known_outputs') != [] or leg.get('known_spends') != []:
                raise ValueError('watcher chain binding mismatch')
            latest = leg.get('last', {})
            expected_latest = {'profile': profile, 'start_height': '1', 'tip_hash': chain['tip_hash'], 'tip_height': chain['tip_height'],
                'matches': [], 'utxo_status': 'unknown', 'mempool_status': 'unknown', 'network': 'regtest', 'source': 'browser_header_proof'}
            if latest.get('funds_authorized') is not False or any(latest.get(key) != value for key, value in expected_latest.items()):
                raise ValueError('watcher actual Core observation mismatch')
        outbox = observed.get('outbox')
        if not isinstance(outbox, list) or len(outbox) != 1:
            raise ValueError('watcher READY outbox mismatch')
        action = outbox[0]
        if action.get('action_id') != own.get('event_id', '') + ':READY' or action.get('kind') != 'READY' or action.get('acknowledged') is not False:
            raise ValueError('watcher READY action mismatch')
        try:
            if json.loads(action['payload']['inner_event_json']) != own: raise ValueError('watcher READY bytes mismatch')
        except (KeyError, TypeError, json.JSONDecodeError) as error:
            raise ValueError('watcher READY bytes missing') from error
    if before['outbox'] != after['outbox']:
        raise ValueError('watcher recovery rewrote pending READY')
    if before['runtime']['peer_ready_json'] != after['runtime']['peer_ready_json']:
        raise ValueError('watcher recovery rewrote peer READY')


def validate_funding_results(fixture, results):
    coverage = {(side, party, leg) for side in ['SELL', 'BUY'] for party in ['maker', 'taker'] for leg in ['first', 'second']}
    candidates = fixture.get('funding_candidates', [])
    key = lambda record: (record.get('side'), record.get('initiator'), record.get('leg'))
    if len(candidates) != 8 or len(results) != 8 or {key(c) for c in candidates} != coverage or {key(r) for r in results} != coverage:
        raise ValueError('incomplete funding candidate coverage')
    expected = {key(c): c for c in candidates}
    fields = ['signed_tx_hex', 'unsigned_tx_hex', 'txid', 'wtxid', 'vsize', 'htlc_vout', 'change_amount',
        'fee_sat', 'trade_id', 'agreement_id', 'chain_profile', 'asset_profile', 'leg']
    for result in results:
        candidate, final = expected[key(result)], result.get('final', {})
        if candidate.get('mempool_allowed') is not True or candidate.get('broadcast') is not False:
            raise ValueError('funding preflight coverage or unexpected broadcast')
        if final.get('funds_authorized') is not False or final.get('broadcast_authorized') is not False:
            raise ValueError('unexpected funding candidate authority')
        if any(final.get(field) != candidate['core'].get(field) or not isinstance(final.get(field), str) for field in fields):
            raise ValueError('funding Core bytes or metadata mismatch')


def validate_native_preflights(fixture, records):
    key = lambda value: (value.get('side'), value.get('initiator'), value.get('leg'))
    expected = {key(c): c for c in fixture['funding_candidates']}
    if len(records) != 8 or len(expected) != 8 or {key(r) for r in records} != set(expected):
        raise ValueError('native HTTP preflight coverage missing')
    chains = {chain['config']['expected_profile_id']: chain for chain in fixture['chains']}
    for record in records:
        candidate = expected[key(record)]; core = candidate['core']; hint = record['hint']
        if record.get('profile') != core['chain_profile']:
            raise ValueError('native HTTP preflight profile mismatch')
        chain = chains[record['profile']]
        fields = {**{name: core[name] for name in ['txid', 'wtxid', 'vsize', 'fee_sat']},
            'source': 'core_policy_hint', 'requested_blocks': '6', 'tip_hash': chain['tip_hash'],
            'tip_height': chain['tip_height'], 'mempool_acceptance': 'allowed'}
        if any(hint.get(name) != value for name, value in fields.items()) or not hint.get('tip_chainwork'):
            raise ValueError('native HTTP preflight exact transaction or tip mismatch')
        if hint.get('funds_authorized') is not False or hint.get('broadcast_authorized') is not False:
            raise ValueError('native HTTP preflight cannot grant authority')
        if hint['estimate'] is not None:
            assert 1 <= int(hint['estimate']['blocks']) <= 1008
            assert 1 <= int(hint['estimate']['sat_per_kvb']) <= 2100000000000000


def validate_funding_review(fixture, result):
    case = fixture['funding_review_case']
    accepted = case['context']['accept']['payload']; terms = accepted['settlement']
    if not isinstance(result, dict) or result.get('funds_authorized') is not False or result.get('broadcast_authorized') is not False or result.get('utxo_status') != 'unknown' or result.get('mempool_status') != 'unknown':
        raise ValueError('unexpected funding review authority')
    bindings = {'decision': 'passes_declared_fixed_path_funding_assumptions', 'trade_id': terms['trade_id'],
        'agreement_id': accepted['agreement_id'], 'leg': 'second', 'chain_profile': terms['second']['chain_profile'],
        'txid': case['expected_second']['txid'], 'wtxid': case['expected_second']['wtxid']}
    if any(result.get(field) != value for field, value in bindings.items()) or result.get('policy') != case['request']['policy']:
        raise ValueError('funding review candidate or policy mismatch')
    chains = {chain['config']['expected_profile_id']: chain for chain in fixture['chains']}
    for name in ['first', 'second']:
        chain = chains[terms[name]['chain_profile']]; tip = result.get(name, {})
        if tip.get('chain_profile') != terms[name]['chain_profile'] or tip.get('tip_hash') != chain['tip_hash'] or tip.get('height') != chain['tip_height']:
            raise ValueError('funding review actual tip mismatch')
    first = {**case['first_funding'], 'notice_id': case['request']['first_notice']['event_id']}
    if result.get('first_funding') != first:
        raise ValueError('funding review actual first HTLC mismatch')
    inputs = result.get('inputs', [])
    if len(inputs) != len(case['request']['funding']['inputs']):
        raise ValueError('funding review input coverage missing')
    own, other = chains[terms['second']['chain_profile']], chains[terms['first']['chain_profile']]
    for actual, expected in zip(inputs, case['request']['funding']['inputs']):
        fields = {'outpoint_txid': expected['txid'], 'outpoint_vout': expected['vout'], 'amount_sat': expected['amount'],
            'script_pubkey': expected['script_pubkey'], 'intended_profile': terms['second']['chain_profile'], 'opposite_profile': terms['first']['chain_profile'],
            'intended_tip': own['tip_hash'], 'opposite_tip': other['tip_hash'], 'root_height': '2',
            'root_txid': own['review_input']['txid'], 'intended_root_block': own['review_input']['block_hash'], 'opposite_root_block': other['review_input']['block_hash'],
            'intended_root_depth': str(int(own['tip_height']) - 1), 'opposite_root_depth': str(int(other['tip_height']) - 1), 'utxo_status': 'unknown'}
        if actual.get('funds_authorized') is not False or any(actual.get(field) != value for field, value in fields.items()):
            raise ValueError('funding review actual input isolation mismatch')


def validate_funding_policy(fixture, result):
    value = result['success']
    validate_funding_review(fixture, value['review'])
    expected = fixture['funding_review_case']['expected_second']
    hint = value['node_hint']
    assert result['rejected_fee'] is True and type(result['consumed']) is int and result['consumed'] == 1 and result['broadcast'] is False
    assert hint['source'] == 'core_policy_hint' and hint['mempool_acceptance'] == 'allowed'
    for key in ['txid', 'wtxid', 'vsize']:
        assert hint[key] == str(expected[key]) == value['review'][key]
    assert hint['fee_sat'] == value['review']['fee_sat'] == fixture['funding_review_case']['request']['funding']['fee_sat']
    second = value['review']['second']
    assert hint['tip_hash'] == second['tip_hash'] and hint['tip_height'] == second['height'] and hint['tip_chainwork'] == second['chainwork']
    assert value['fee_policy'] == {'target_blocks': '6', 'min_sat_per_kvb': '1000', 'max_sat_per_kvb': '1000000', 'require_estimate': False}
    assert hint['requested_blocks'] == '6'
    if hint['estimate'] is not None:
        assert 1 <= int(hint['estimate']['blocks']) <= 6
        assert 1 <= int(hint['estimate']['sat_per_kvb']) <= 1000000
    rate = max(1000, int(hint['estimate']['sat_per_kvb']) if hint['estimate'] else 0)
    assert value['effective_sat_per_kvb'] == str(rate)
    assert value['required_fee_sat'] == str((rate * int(expected['vsize']) + 999) // 1000)
    assert int(value['required_fee_sat']) <= int(hint['fee_sat'])
    assert int(value['review']['checked_at_utc']) <= int(value['checked_at_utc']) <= int(value['expires_at_utc'])
    assert value['funds_authorized'] is False and value['broadcast_authorized'] is False
    assert hint['funds_authorized'] is False and hint['broadcast_authorized'] is False


def validate_funding_freeze(fixture, result):
    case=fixture['funding_review_case'];accepted=case['context']['accept'];terms=accepted['payload']['settlement']
    if not isinstance(result, dict) or result.get('retry_unchanged') is not True or result.get('restore_denied') is not True:
        raise ValueError('funding freeze retry or recovery missing')
    before,after=result.get('before',{}),result.get('after',{})
    state={'role':'Participant','ready_sent':True,'peer_ready':True,'watch_installed':True,'funding_released':True,'secret_exposure_possible':False,'settled':False,'recovery_only':False}
    for snapshot,expected in [(before,state),(after,{**state,'recovery_only':True})]:
        if snapshot.get('state') != expected or snapshot.get('runtime',{}).get('control',{}).get('state') != expected or snapshot.get('trade_id') != terms['trade_id'] or snapshot.get('agreement_id') != accepted['payload']['agreement_id']:
            raise ValueError('funding freeze state or recovery mismatch')
    frozen=before.get('private_material',{}).get('frozen_funding',{})
    expected={'format':'purity-browser-frozen-funding-v1','trade_id':terms['trade_id'],'agreement_id':accepted['payload']['agreement_id'],
        'accept_event_id':accepted['event_id'],'local_author_pubkey':case['actor'],'leg':'second','chain_profile':terms['second']['chain_profile'],
        'request_json':case['request_json'],'signed_tx_hex':case['request']['candidate']['signed_tx_hex'],
        'txid':case['expected_second']['txid'],'wtxid':case['expected_second']['wtxid'],'funds_authorized':False,'broadcast_authorized':False}
    if any(frozen.get(key) != value for key,value in expected.items()) or frozen.get('funds_authorized') is not False or frozen.get('broadcast_authorized') is not False:
        raise ValueError('funding freeze exact candidate mismatch')
    validate_funding_review(fixture,frozen.get('review',{}))
    if frozen.get('frozen_at_utc') != frozen['review'].get('checked_at_utc') or after.get('private_material',{}).get('frozen_funding') != frozen or before.get('outbox') != after.get('outbox'):
        raise ValueError('funding freeze history changed')
    outbox=before.get('outbox',[])
    if len(outbox) != 1 or outbox[0].get('kind') != 'READY' or outbox[0].get('acknowledged') is not False or json.loads(outbox[0].get('payload',{}).get('inner_event_json','null')) != case['request']['funding']['participant_ready']:
        raise ValueError('funding freeze unexpectedly queued a money action')


def validate_funding_dispatch(fixture, result):
    case = fixture['funding_review_case']; txid = case['expected_second']['txid']
    before, after = result['before'], result['after']
    if result.get('approved_operations') != ['QUEUE_FUNDING', 'BROADCAST_FUNDING'] or result.get('restore_denied') is not True or type(result.get('restore_approvals')) is not int or result['restore_approvals'] != 0:
        raise ValueError('missing distinct grants or recovery isolation')
    if result.get('broadcast_requests') != [{'op': 'broadcast', 'raw': case['request']['candidate']['signed_tx_hex']}] or result.get('forwarded_txid') != txid:
        raise ValueError('missing exact real Core broadcast')
    outcome = {'state': 'unknown', 'txid': txid}
    revision, epoch = result.get('revision'), result.get('epoch')
    if any(not isinstance(v, str) or re.fullmatch(r'[1-9][0-9]{0,6}', v) is None or int(v) > 1048575 for v in [revision, epoch]) or 'recovery_origin' in before['private_material']:
        raise ValueError('missing authentic local isolation source')
    tag = hashlib.sha256(b'Purity/LocalRecoveryState/v1').digest()
    # Fixture object keys are ASCII and numeric fields are integral.
    digest = hashlib.sha256(tag + tag + json.dumps(before, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
    origin = {'format': 'purity-browser-recovery-origin-v1', 'source_revision': revision, 'source_epoch': epoch, 'state_digest': digest}
    if result.get('outcome') != outcome or len(before['outbox']) != 2 or before['outbox'] != after['outbox'] or {**before['private_material'], 'recovery_origin': origin} != after['private_material']:
        raise ValueError('changed uncertain funding history')
    action = {'action_id': 'funding:' + txid, 'kind': 'BROADCAST_FUNDING', 'payload': {'type': 'BROADCAST_FUNDING', 'txid': txid, 'raw_hex': case['request']['candidate']['signed_tx_hex']}, 'acknowledged': False}
    if before['outbox'][1] != action:
        raise ValueError('invalid exact pending funding action')
    at_network = result['at_network']
    if at_network['private_material'] != before['private_material'] or at_network['outbox'] != before['outbox'] or at_network['state'] != before['state'] or at_network['runtime'].get('funding_deliveries') is not None:
        raise ValueError('missing durable attempt before network send')
    validate_funding_freeze(fixture, {'before': {**before, 'outbox': before['outbox'][:1]}, 'after': {**after, 'outbox': after['outbox'][:1]}, 'retry_unchanged': True, 'restore_denied': True})
    queue, attempt = before['private_material']['queued_funding'], before['private_material']['funding_attempt_1']
    if set(queue) != {'format', 'action_id', 'writer_epoch', 'queued_at_utc', 'assessment'} or set(attempt) != {'format', 'index', 'action_id', 'writer_epoch', 'attempted_at_utc', 'assessment'} or queue['format'] != 'purity-browser-funding-queue-v1' or attempt['format'] != 'purity-browser-funding-attempt-v1' or attempt['index'] != '1':
        raise ValueError('invalid funding WAL')
    if [k for k in before['private_material'] if k.startswith('funding_attempt_')] != ['funding_attempt_1'] or queue['action_id'] != action['action_id'] or attempt['action_id'] != action['action_id'] or queue['writer_epoch'] != attempt['writer_epoch'] or int(queue['writer_epoch']) < 1 or int(attempt['attempted_at_utc']) < int(queue['queued_at_utc']):
        raise ValueError('invalid funding attempt lineage')
    for record, time_key in [(queue, 'queued_at_utc'), (attempt, 'attempted_at_utc')]:
        validate_funding_policy(fixture, {'success': record['assessment'], 'consumed': 1, 'rejected_fee': True, 'broadcast': False})
        if not int(record['assessment']['checked_at_utc']) <= int(record[time_key]) <= int(record['assessment']['expires_at_utc']):
            raise ValueError('stale funding action evidence')
    deliveries = before['runtime']['funding_deliveries']
    if len(deliveries) != 1 or set(deliveries[0]) != {'index', 'observed_at_utc', 'result'} or deliveries[0]['index'] != '1' or deliveries[0]['result'] != outcome or int(deliveries[0]['observed_at_utc']) < int(attempt['attempted_at_utc']) or after['runtime']['funding_deliveries'] != deliveries:
        raise ValueError('invalid uncertain funding delivery')


def validate_funding_observation(fixture, core, dispatch, result):
    case = fixture['funding_review_case']; accepted = case['context']['accept']; terms = accepted['payload']['settlement']; leg = terms['second']
    if result.get('before') != dispatch['after'] or result.get('broadcast_requests') != dispatch['broadcast_requests'] or [r.get('stage') for r in result.get('stages', [])] != ['confirmed', 'removed', 'reincluded', 'reopened']:
        raise ValueError('missing exact observation stages or unchanged broadcast history')
    immutable = copy.deepcopy(dispatch['after']['private_material']); histories = {}
    common = {'format': 'purity-browser-funding-observation-v1', 'trade_id': terms['trade_id'], 'agreement_id': accepted['payload']['agreement_id'],
        'accept_event_id': accepted['event_id'], 'local_author_pubkey': case['actor'], 'leg': 'second', 'txid': case['expected_second']['txid'],
        'wtxid': case['expected_second']['wtxid'], 'vout': '0', 'amount_sat': leg['amount'], 'script_pubkey': core['script_pubkey'],
        'profile': leg['chain_profile'], 'network': 'regtest', 'source': 'browser_header_proof', 'start_height': '1',
        'mempool_status': 'unknown', 'utxo_status': 'unknown', 'funds_authorized': False, 'broadcast_authorized': False, 'secret_exposure_authorized': False}
    for entry in result['stages']:
        stage = entry['stage']; snapshot = entry['snapshot']; runtime = snapshot['runtime']; observation = runtime.get('funding_observation', {})
        if entry.get('paused') is not True or entry.get('recovery_only') is not True or type(entry.get('approvals')) is not int or entry['approvals'] != 0 or entry.get('denied') != 2:
            raise ValueError('observation reactivated money operations')
        if snapshot['state'] != dispatch['after']['state'] or runtime['control']['state'] != snapshot['state'] or snapshot['outbox'] != dispatch['after']['outbox'] or runtime.get('funding_deliveries') != dispatch['after']['runtime']['funding_deliveries'] or snapshot['trade_id'] != terms['trade_id'] or snapshot['agreement_id'] != accepted['payload']['agreement_id']:
            raise ValueError('observation changed action or control authority')
        if any(observation.get(key) != value or type(observation.get(key)) is not type(value) for key, value in common.items()) or set(observation) != set(common) | {'status', 'funding', 'tip_hash', 'tip_height', 'tip_chainwork', 'observed_at_utc', 'checked_at_utc', 'expires_at_utc'}:
            raise ValueError('funding observation binding mismatch')
        if not int(immutable['frozen_funding']['frozen_at_utc']) <= int(observation['observed_at_utc']) <= int(observation['checked_at_utc']) <= int(observation['expires_at_utc']):
            raise ValueError('funding observation time mismatch')
        prefix = 'original_' if stage == 'confirmed' else ''
        block = core[prefix + 'confirmed_block'] if stage != 'removed' else core['removed_tip_hash']
        height = core[prefix + 'confirmed_height'] if stage != 'removed' else core['removed_tip_height']
        work = core[prefix + 'tip_chainwork'] if stage != 'removed' else core['removed_tip_chainwork']
        if observation['tip_hash'] != block or observation['tip_height'] != height or observation['tip_chainwork'] != work or runtime.get('funding_observation_error') is not None or runtime.get('funding_confirmation_lost') is not (stage != 'confirmed'):
            raise ValueError('funding observation actual tip or risk pause mismatch')
        if stage == 'removed':
            if observation['status'] != 'not_observed' or observation['funding'] is not None:
                raise ValueError('removed funding must remain unobserved, not impossible to confirm')
        else:
            expected = {'txid': common['txid'], 'vout': '0', 'amount_sat': leg['amount'], 'script_pubkey': common['script_pubkey'],
                'creation_height': height, 'creation_block_hash': block, 'is_coinbase': False, 'confirmations': '1', 'chain_status': 'no_confirmed_spend', 'spend': None,
                'confirmed_wtxid': core['received_wtxid']}
            if observation['status'] != 'confirmed_no_confirmed_spend' or observation['funding'] != expected or observation['funding']['is_coinbase'] is not False:
                raise ValueError('funding exact Core confirmation mismatch')
        if stage in ['confirmed', 'reincluded']:
            histories['funding_confirmation_' + str(len(histories) + 1)] = {'format': 'purity-browser-funding-confirmation-v1', 'observation': copy.deepcopy(observation)}
        if snapshot['private_material'] != {**immutable, **histories}:
            raise ValueError('funding immutable confirmation or frozen history changed')


def validate_public_secret(case, core, result):
    if result.get('broadcast_count') != 1 or [s.get('stage') for s in result.get('stages', [])] != ['observed', 'removed', 'reincluded', 'reopened']:
        raise ValueError('missing public secret stages or extra browser send')
    original_secret = result['stages'][0].get('first_secret_digest'); original_spend = result['stages'][0].get('first_spend_digest')
    if not all(isinstance(h, str) and re.fullmatch('[0-9a-f]{64}', h) for h in [original_secret, original_spend]):
        raise ValueError('missing immutable secret provenance digests')
    if core['secret_hash'] != case['context']['accept']['payload']['settlement']['secret_hash']:
        raise ValueError('Core public preimage hash mismatch')
    for stage in result['stages']:
        expected_flags = {'public_secret_observed': True, 'secret_matches': True, 'source_binding': True, 'raw_binding': True,
            'paused': True, 'recovery_only': True, 'settled': False, 'secret_exposure_possible': False, 'old_material_unchanged': True, 'outbox_unchanged': True}
        if any(stage.get(k) is not v for k, v in expected_flags.items()) or type(stage.get('approvals')) is not int or stage['approvals'] != 0 or stage.get('denied') != 2:
            raise ValueError('public secret authority or provenance mismatch')
        removed = stage['stage'] == 'removed'; first = stage['stage'] in ['observed', 'removed']
        if stage.get('funding_status') != ('confirmed_no_confirmed_spend' if removed else 'confirmed_spent') or stage.get('spend_history_count') != (1 if first else 2) or stage.get('first_secret_digest') != original_secret or stage.get('first_spend_digest') != original_spend:
            raise ValueError('public secret historical retention mismatch')
        expected = {'spending_txid': core['txid'], 'spending_wtxid': core['wtxid'], 'raw_sha256': core['raw_sha256'],
            'funding_txid': case['expected_second']['txid'], 'funding_wtxid': case['expected_second']['wtxid'],
            'source_block': core['original_block'] if first else core['reincluded_block'], 'source_height': core['original_height'] if first else core['reincluded_height'],
            'spend_parent_mtp': core['parent_mtp'], 'branch': 'unknown', 'agreed_payment': False, 'secret_hash': core['secret_hash']}
        if stage.get('last_record') != expected or stage['last_record']['agreed_payment'] is not False:
            raise ValueError('public secret exact Core source mismatch')


def validate_browser_settled_inventory(candidates, result, core):
    validate_core_inventory_result(candidates, result,
        {'first': core['firstRedeem'], 'second': core['secondRedeem']}, 'Settled')


def validate_browser_financial_result(fixture, result, core):
    try:
        if set(result) != {'results', 'phase7_complete', 'mainnet_enabled', 'limits'} or result['phase7_complete'] is not False or result['mainnet_enabled'] is not False or not isinstance(result['limits'], list) or not result['limits']:
            raise ValueError('invalid browser financial scope')
        values = result['results']
        pairs = {'firstFunding': 'firstConfirmed', 'secondFunding': 'secondConfirmed', 'firstRedeem': 'firstRedeemConfirmed', 'secondRedeem': 'secondRedeemConfirmed'}
        if set(values) != set(pairs) | set(pairs.values()) | {'actors'} | ({'tls_evidence'} if 'tls' in fixture['browser_swap_case'] else set()) | ({'negotiation'} if fixture['browser_swap_case'].get('negotiation',False) is True else set()) | ({'receipt_lifecycle'} if fixture['browser_swap_case'].get('receipt_lifecycle',False) is True else set()) | ({'inventory_result'} if 'inventory_result' in values else set()) | ({'post_inventory_redeem'} if fixture['browser_swap_case'].get('post_inventory_redeem',False) else set()) | ({'post_inventory_tls_recovery'} if 'tls' in fixture['browser_swap_case'] and fixture['browser_swap_case'].get('post_inventory_redeem',False) else set()) | ({'mixed_source_imports'} if fixture['browser_swap_case'].get('mixed_source_audit',False) else set()) or set(core) != set(pairs):
            raise ValueError('incomplete browser financial cycle')
        if 'tls' in fixture['browser_swap_case']:validate_browser_tls_result(fixture,values['tls_evidence'])
        if 'tls' in fixture['browser_swap_case'] and fixture['browser_swap_case'].get('post_inventory_redeem',False):validate_post_inventory_tls(fixture,values)
        if fixture['browser_swap_case'].get('mixed_source_audit',False):validate_mixed_source_import(fixture['browser_swap_case']['candidates'][0]['context'],values['mixed_source_imports'])
        case=fixture['browser_swap_case'];unfunded=case.get('unfunded_recovery',False);watch_resume=case.get('watch_resume',False)
        if type(watch_resume) is not bool or watch_resume and unfunded:raise ValueError('invalid watch recovery scope')
        if type(unfunded) is not bool:raise ValueError('invalid unfunded recovery scope')
        if type(case.get('receipt_lifecycle',False)) is not bool:raise ValueError('invalid receipt lifecycle scope')
        if type(case.get('negotiation',False)) is not bool:raise ValueError('invalid negotiation scope')
        first, second = case['candidates']
        if case.get('negotiation') is True:validate_browser_negotiation(case['candidates'][0]['context'],values['negotiation'],core)
        if 'inventory_result' in values:
            inventory_candidates=[{**candidate,'context':json.loads(values['negotiation']['actors']['maker']['context_json'])} for candidate in case['candidates']] if case.get('negotiation') is True else case['candidates']
            validate_browser_settled_inventory(inventory_candidates, values['inventory_result'], core)
            if case.get('receipt_proof') is True: validate_receipt_probe(case['candidates'],values['inventory_result']['current_receipt_proof'],core)
        if case.get('receipt_lifecycle') is True:validate_receipt_lifecycle(case['candidates'],values['receipt_lifecycle'],core)
        for name, confirmation in pairs.items():
            outcome, seen = values[name], values[confirmation]
            if set(outcome) != {'state', 'txid'} or outcome['state'] != 'accepted' or seen != core[name] or seen.get('confirmations') != '1' or outcome['txid'] != seen.get('txid'):
                raise ValueError('browser outcome does not bind actual Core confirmation')
        if values['firstFunding']['txid'] != first['core']['txid'] or values['secondFunding']['txid'] != second['core']['txid'] or set(values['actors']) != {'Initiator', 'Participant'}:
            raise ValueError('browser funding or actor mismatch')
        for role, candidate, grants in [('Initiator', first, ['QUEUE_FUNDING', 'BROADCAST_FUNDING', 'REVEAL_SECRET', 'BROADCAST_REDEEM']), ('Participant', second, ['QUEUE_FUNDING', 'BROADCAST_FUNDING', 'STAGE_PARTICIPANT_REDEEM', 'BROADCAST_PARTICIPANT_REDEEM'])]:
            a = values['actors'][role]
            if set(a) != {'state', 'approvals', 'uploads', 'frozen_txid', 'funding_attempt', 'confirmation', 'spend', 'public_secret', 'private_digest', 'outbox_digest', 'unacknowledged', 'cold', 'imported', 'contracts', 'pool_contracts', 'joint_review', 'recovery_approval', 'recovery_authorization'} | ({'unfunded_recovery'} if unfunded else set()) | ({'watch_resume'} if watch_resume else set()):
                raise ValueError('unknown browser actor history')
            approval = a['recovery_approval']
            if set(approval) != {'format', 'context', 'keys_verified', 'chain_count', 'journal_unchanged', 'new_trades_allowed', 'funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated'} or approval['format'] != 'purity-browser-recovery-approval-v1' or type(approval['chain_count']) is not int or approval['chain_count'] != 2 or any(approval[k] is not True for k in ['keys_verified', 'journal_unchanged']) or any(approval[k] is not False for k in ['new_trades_allowed', 'funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'recovery_reactivated']) or not isinstance(approval['context'], str) or re.fullmatch('[0-9a-f]{64}', approval['context']) is None:
                raise ValueError('invalid or authorized browser recovery approval evidence')
            authorization = a['recovery_authorization']
            if set(authorization) != {'format','context','revision','history_count','origin_preserved','outbox_preserved','other_history_preserved','control_restored','cold_isolated','new_trades_allowed','funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'} or authorization['format'] != 'purity-browser-recovery-authorization-result-v1' or any(authorization[k] is not True for k in ['origin_preserved','outbox_preserved','other_history_preserved','control_restored','cold_isolated','recovery_reactivated']) or any(authorization[k] is not False for k in ['new_trades_allowed','funds_authorized','broadcast_authorized','secret_exposure_authorized']) or type(authorization['history_count']) is not int or authorization['history_count'] != (2 if unfunded or watch_resume else 1) or not isinstance(authorization['context'],str) or re.fullmatch('[0-9a-f]{64}',authorization['context']) is None or authorization['context'] == approval['context'] or not isinstance(authorization['revision'],str) or re.fullmatch('[1-9][0-9]{0,6}',authorization['revision']) is None or int(authorization['revision']) > 1048575:
                raise ValueError('invalid protected browser recovery checkpoint')
            if unfunded:
                u=a['unfunded_recovery'];origin=u['origin']
                true_fields=['source_isolated','origin_preserved','history_preserved','ordinary_activation_rejected','recovery_reactivated']
                false_fields=['source_funding_released','source_ready_sent','new_trades_allowed','funds_authorized','broadcast_authorized','secret_exposure_authorized']
                counts=['proof_requests','approval_requests','history_count']
                if set(u) != {'format','review_format','authorization_context','origin','observations'} | set(true_fields+false_fields+counts) or u['format']!='purity-browser-unfunded-continuation-evidence-v1' or u['review_format']!='purity-browser-unfunded-recovery-review-v1' or any(u[k] is not True for k in true_fields) or any(u[k] is not False for k in false_fields) or any(type(u[k]) is not int or u[k]!=1 for k in counts):
                    raise ValueError('incomplete or authorized unfunded continuation evidence')
                if set(origin)!={'format','source_revision','source_epoch','state_digest'} or origin['format']!='purity-browser-recovery-origin-v1' or origin['source_revision']!='0' or not isinstance(origin['source_epoch'],str) or re.fullmatch('[1-9][0-9]{0,6}',origin['source_epoch']) is None or not isinstance(origin['state_digest'],str) or re.fullmatch('[0-9a-f]{64}',origin['state_digest']) is None or not isinstance(u['authorization_context'],str) or re.fullmatch('[0-9a-f]{64}',u['authorization_context']) is None or u['authorization_context']==authorization['context']:
                    raise ValueError('invalid unfunded original draft or fresh authorization')
                observations=u['observations']
                if set(observations)!={'first','second'} or observations!=case['unfunded_tips']:
                    raise ValueError('unfunded observations do not bind both actual Core tips')
                for observed in observations.values():
                    if any(type(observed[k]) is not int or observed[k]!=0 for k in ['matches','candidates','pool_transactions']) or observed['start_height']!='1':
                        raise ValueError('unfunded evidence requires full empty scripts and pool')
            if watch_resume:
                u=a['watch_resume'];origin=u['origin']
                true_fields=['source_isolated','source_paused','source_ready_sent','source_peer_ready','source_funding_released','watch_reactivated','origin_preserved','source_watch_preserved','causes_preserved','history_preserved','ordinary_activation_rejected','no_raw_upload','resumed_active']
                false_fields=['new_trades_allowed','funds_authorized','broadcast_authorized','secret_exposure_authorized']
                counts=['proof_requests','approval_requests','history_count']
                if set(u)!={'format','scope','authorization_context','origin','source_revision','result_revision','source_epoch','observations'} | set(true_fields+false_fields+counts) or u['format']!='purity-browser-watch-continuation-evidence-v1' or u['scope']!='funded' or any(u[k] is not True for k in true_fields) or any(u[k] is not False for k in false_fields) or any(type(u[k]) is not int or u[k]!=1 for k in counts):
                    raise ValueError('incomplete or authorized watch continuation evidence')
                if any(not isinstance(u[k],str) or re.fullmatch('[1-9][0-9]{0,6}',u[k]) is None or int(u[k])>1048575 for k in ['source_revision','result_revision','source_epoch']) or int(u['result_revision'])!=int(u['source_revision'])+1:
                    raise ValueError('invalid protected watch source counters')
                if set(origin)!={'format','source_revision','source_epoch','state_digest'} or origin['format']!='purity-browser-recovery-origin-v1' or any(not isinstance(origin[k],str) or re.fullmatch('[1-9][0-9]{0,6}',origin[k]) is None or int(origin[k])>int(u['source_revision' if k=='source_revision' else 'source_epoch']) for k in ['source_revision','source_epoch']) or any(not isinstance(v,str) or re.fullmatch('[0-9a-f]{64}',v) is None for v in [origin['state_digest'],u['authorization_context']]) or u['authorization_context'] in [authorization['context'],approval['context']]:
                    raise ValueError('invalid watch original provenance or fresh context')
                if set(u['observations'])!={'first','second'} or u['observations']!=case['watch_tips']:
                    raise ValueError('watch observations do not bind both actual Core tips')
                for leg,observed in u['observations'].items():
                    funding=core['firstFunding' if leg=='first' else 'secondFunding']
                    if observed['start_height']!='1' or type(observed['matches']) is not int or observed['matches']!=1 or type(observed['pool_transactions']) is not int or observed['pool_transactions']!=0 or observed['funding_txid']!=funding['txid'] or observed['creation_height']!=funding['height'] or observed['creation_block_hash']!=funding['block_hash'] or observed['confirmations']!='1' or int(observed['tip_height'])-int(observed['creation_height'])+1!=int(observed['confirmations']):
                        raise ValueError('watch evidence requires current full confirmed funding and empty pool')
            joint = a['joint_review']
            if set(joint) != {'format', 'journal_revision', 'writer_epoch', 'state_digest', 'chain_count', 'new_trades_allowed', 'recovery_reactivated'} or joint['format'] != 'purity-browser-recovery-review-v1' or joint['chain_count'] != 2 or type(joint['chain_count']) is not int or joint['new_trades_allowed'] is not False or joint['recovery_reactivated'] is not False:
                raise ValueError('incomplete or authorized joint browser recovery review')
            if any(not isinstance(joint[k], str) or re.fullmatch('[1-9][0-9]{0,6}', joint[k]) is None or int(joint[k]) > 1048575 for k in ['journal_revision', 'writer_epoch']) or not isinstance(joint['state_digest'], str) or re.fullmatch('[0-9a-f]{64}', joint['state_digest']) is None:
                raise ValueError('invalid joint recovery journal binding')
            if not isinstance(a['contracts'], list) or len(a['contracts']) != 2:
                raise ValueError('incomplete browser recovery contract evidence')
            for leg, bound, proof in zip(['first', 'second'], [first, second], a['contracts']):
                spender = core['firstRedeem' if leg == 'first' else 'secondRedeem']
                if set(proof) != {'leg', 'binding_type', 'outpoint_txid', 'spending_txid', 'spending_wtxid', 'status', 'branch', 'agreed_payment', 'candidates', 'recovery_reactivated'} or proof != {'leg': leg, 'binding_type': 'frozen' if (role == 'Initiator') == (leg == 'first') else 'notice', 'outpoint_txid': bound['core']['txid'], 'spending_txid': spender['txid'], 'spending_wtxid': spender['wtxid'], 'status': 'confirmed_spent', 'branch': 'redeem', 'agreed_payment': True, 'candidates': 1, 'recovery_reactivated': False} or proof['agreed_payment'] is not True or proof['recovery_reactivated'] is not False or type(proof['candidates']) is not int:
                    raise ValueError('browser recovery contract does not bind actual Core funding and spend')
            if not isinstance(a['pool_contracts'], list) or len(a['pool_contracts']) != 2:
                raise ValueError('incomplete browser local pool contract evidence')
            for leg, bound, proof in zip(['first', 'second'], [first, second], a['pool_contracts']):
                spender = core['firstRedeem' if leg == 'first' else 'secondRedeem']
                expected_pool = {'leg': leg, 'binding_type': 'frozen' if (role == 'Initiator') == (leg == 'first') else 'notice', 'outpoint_txid': bound['core']['txid'], 'spending_txid': spender['txid'], 'spending_wtxid': spender['wtxid'], 'branch': 'redeem', 'agreed_payment': True, 'secret_publicly_observed': True, 'mempool_admission': 'unverified_node_hint', 'recovery_reactivated': False}
                if set(proof) != set(expected_pool) or proof != expected_pool or proof['agreed_payment'] is not True or proof['secret_publicly_observed'] is not True or proof['recovery_reactivated'] is not False:
                    raise ValueError('browser local pool contract does not bind actual Core spend')
            expected = {'role': role, 'ready_sent': True, 'peer_ready': True, 'watch_installed': True, 'funding_released': True, 'secret_exposure_possible': role == 'Initiator', 'settled': False, 'recovery_only': False}
            if a['state'] != expected or any(type(a['state'][k]) is not type(v) for k, v in expected.items()) or a['frozen_txid'] != candidate['core']['txid'] or a['approvals'] != grants:
                raise ValueError('missing actual runtime funding or explicit action sequence')
            if any(a[k] is not True for k in ['funding_attempt', 'confirmation', 'spend', 'public_secret', 'unacknowledged']) or not isinstance(a['uploads'], list) or a['uploads'].count('broadcast') != 2 or any(v not in ['funding_preflight', 'broadcast'] for v in a['uploads']):
                raise ValueError('missing durable browser evidence or unexpected broadcasts')
            if any(not isinstance(a[k], str) or re.fullmatch('[0-9a-f]{64}', a[k]) is None for k in ['private_digest', 'outbox_digest']):
                raise ValueError('invalid browser history digest')
            if a['cold'] != {'recovery': True, 'settled': False, 'private_digest': a['private_digest'], 'outbox_digest': a['outbox_digest']} or a['cold']['recovery'] is not True or a['cold']['settled'] is not False:
                raise ValueError('cold browser restore changed history or granted authority')
            if a['imported'] != {'recovery': True, 'settled': False, 'private_digest': a['private_digest'], 'outbox_digest': a['outbox_digest'], 'activation_rejected': True, 'network_sends': 0} or a['imported']['recovery'] is not True or a['imported']['settled'] is not False or a['imported']['activation_rejected'] is not True or type(a['imported']['network_sends']) is not int:
                raise ValueError('external browser recovery lost history or granted authority')
    except (KeyError, TypeError, AttributeError) as error:
        raise ValueError('malformed browser financial result') from error


if __name__ == '__main__':
    raise SystemExit('Core RPC fixture retired. Run the Electrum scenarios listed in tests/regtest/README.md.')
