"""Actual isolated Core wallets and browser-owned refund flows, public regtest signers only."""
import copy
import hashlib
import json
import re



def validate_coverage(results):
    keys = {(x.get('side'), x.get('initiator'), x.get('leg')) for x in results}
    expected = {(s, p, leg) for s in ['BUY', 'SELL'] for p in ['maker', 'taker'] for leg in ['first', 'second']}
    if len(results) != 8 or keys != expected:
        raise ValueError('incomplete or duplicate refund coverage')


def validate_refund_result(case, core, result, emergency_dispatch=False):
    try:
        validate_managed_raw_uploads(result['initial_refund_raw_uploads'])
        terms = case['context']['accept']['payload']['settlement']; leg = terms[case['leg']]
        snapshots = [result[name] for name in ['before', 'confirmed', 'removed', 'reincluded', 'reopened']]
        before, confirmed, removed, reincluded, reopened = snapshots
        record = result['emergency_staging']['candidate']['body']['record'] if emergency_dispatch else before['private_material']['queued_refund']['record']; fund = case['expected_funding']; expected = case['refund']['expected']
        if any(record[k] is not False for k in ['funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized']):
            raise ValueError('unexpected authority')
        if any(record[k] != v for k,v in {'frozen_funding_txid': fund['txid'], 'frozen_funding_wtxid': fund['wtxid'],
                'signed_tx_hex': expected['raw'], 'txid': expected['txid'], 'wtxid': core['refund_wtxid']}.items()) or int(record['tip_mtp']) <= int(leg['refund_locktime']) or json.loads(record['request_json']) != case['refund']['request']:
            raise ValueError('inexact refund or maturity')
        obs = record['funding_observation']
        plan=result['unsigned_plan'];params={k:v for k,v in case['refund']['request'].items() if k!='signature_hex'}
        if set(plan)!={'format','frozen_funding_txid','frozen_funding_wtxid','frozen_at_utc','parameters_json','funding_observation','tip_mtp','refund_locktime','spend_request_json','template','prepared_at_utc','expires_at_utc','funds_authorized','broadcast_authorized','secret_exposure_authorized'} or any(plan[k] is not False for k in ['funds_authorized','broadcast_authorized','secret_exposure_authorized']):
            raise ValueError('unsigned refund plan schema or authority mismatch')
        if plan['format']!='purity-browser-refund-plan-v1' or plan['frozen_funding_txid']!=fund['txid'] or plan['frozen_funding_wtxid']!=fund['wtxid'] or plan['frozen_at_utc']!=record['frozen_at_utc'] or plan['funding_observation']!=obs or plan['tip_mtp']!=record['tip_mtp'] or plan['refund_locktime']!=leg['refund_locktime'] or json.loads(plan['parameters_json'])!=params or json.loads(plan['spend_request_json'])!={'leg':case['leg'],'branch':'refund','funding_txid':fund['txid'],'funding_vout':'0',**params}:
            raise ValueError('unsigned refund plan funding/parameters mismatch')
        template=plan['template']
        if template['unsigned_tx_hex']!=record['unsigned_tx_hex'] or template['branch']!='refund' or template['signing_pubkey']!=leg['refund_pubkey'] or template['txid']!=expected['txid'] or core['unsigned_refund_txid']!=expected['txid'] or not int(plan['prepared_at_utc'])<=int(plan['expires_at_utc'])<=int(plan['prepared_at_utc'])+30:
            raise ValueError('unsigned refund template or lifetime mismatch')
        if any(obs[k] != v for k,v in {'trade_id': terms['trade_id'], 'agreement_id': case['context']['accept']['payload']['agreement_id'],
                'accept_event_id': case['context']['accept']['event_id'], 'local_author_pubkey': case['actor'], 'leg': case['leg'],
                'profile': leg['chain_profile'], 'txid': fund['txid'], 'wtxid': fund['wtxid']}.items()):
            raise ValueError('refund identity mismatch')
        action = {'action_id': 'refund:'+expected['txid'], 'kind': 'BROADCAST_REFUND', 'payload': {'type': 'BROADCAST_REFUND', 'txid': expected['txid'], 'raw_hex': expected['raw']}, 'acknowledged': False}
        if emergency_dispatch:
            validate_emergency_dispatch(case,result['emergency_dispatch'])
            if any(a['kind']=='BROADCAST_REFUND' for a in before['outbox']) or any(k in before['private_material'] for k in ['queued_refund','refund_attempt_1','emergency_refund_attempts']) or 'refund_deliveries' in before['runtime']:
                raise ValueError('emergency dispatch used ordinary source permissions')
        else:
            if [a for a in before['outbox'] if a['kind']=='BROADCAST_REFUND'] != [action] or before['private_material']['refund_attempt_1']['action_id'] != action['action_id'] or before['private_material']['refund_attempt_1']['assessment']['record']['signed_tx_hex'] != expected['raw']:
                raise ValueError('refund durable action mismatch')
            if before['runtime']['refund_deliveries'][0]['result'] != {'state': 'accepted', 'txid': expected['txid']}:
                raise ValueError('refund node outcome mismatch')
        if any(core[k] != v for k,v in {'funding_txid': fund['txid'], 'funding_wtxid': fund['wtxid'], 'refund_txid': expected['txid'], 'refund_raw': expected['raw']}.items()) or int(core['refund_parent_mtp']) <= int(leg['refund_locktime']) or core['utxo_spent'] is not True or core['original_block'] == core['reincluded_block']:
            raise ValueError('actual Core refund mismatch')
        for index,s in enumerate(snapshots):
            state=s['state']
            if s['trade_id'] != terms['trade_id'] or s['agreement_id'] != case['context']['accept']['payload']['agreement_id'] or state['role'] != ('Initiator' if case['leg']=='first' else 'Participant') or any(state[k] is not True for k in ['ready_sent','peer_ready','watch_installed','funding_released']) or state['settled'] is not False or state['secret_exposure_possible'] is not False or state['recovery_only'] is not (index>=2) or 'observed_secret' in s['private_material']:
                raise ValueError('refund state or secret mismatch')
            if s['outbox'] != before['outbox'] or any(s['private_material'].get(k)!=before['private_material'].get(k) for k in ['queued_refund','refund_attempt_1']) or s['runtime'].get('refund_deliveries') != before['runtime'].get('refund_deliveries'):
                raise ValueError('changed refund durable history')
        for s,block,key in [(confirmed,core['original_block'],'funding_spend_1'),(reincluded,core['reincluded_block'],'funding_spend_2')]:
            spend=s['private_material'][key];current=s['runtime']['funding_observation']
            if spend['branch']!='refund' or spend['agreed_payment'] is not True or spend['secret_hex'] is not None or spend['spending_txid']!=expected['txid'] or spend['spending_wtxid']!=core['refund_wtxid'] or spend['spending_tx_hex']!=expected['raw'] or spend['funding_observation']['funding']['spend']['block_hash']!=block or current['status']!='confirmed_spent' or current['funding']['spend']['txid']!=expected['txid'] or current['funding']['spend']['block_hash']!=block:
                raise ValueError('confirmed refund observation mismatch')
        for s in [removed,reincluded,reopened]:
            if s['private_material']['funding_spend_1']!=confirmed['private_material']['funding_spend_1']:
                raise ValueError('lost refund reorg history')
        expected_grants=['QUEUE_FUNDING','BROADCAST_FUNDING'] if emergency_dispatch else ['QUEUE_FUNDING','BROADCAST_FUNDING','QUEUE_REFUND','BROADCAST_REFUND']
        if removed['runtime']['funding_observation']['status']!='confirmed_no_confirmed_spend' or removed['runtime']['watch']['paused'] is not True or reopened['private_material']!=reincluded['private_material'] or result['reopen_denied'] is not True or result['grants']!=expected_grants:
            raise ValueError('refund recovery or grant mismatch')
        fields={'source','txid','vout','tip_hash','tip_height','tip_mtp','tip_chainwork','node_version','mempool_sequence','rbf','chain_utxo','mempool_utxo','spend','funds_authorized','broadcast_authorized'}
        chain=next(c['chain'] for c in case['chains'] if c['config']['expected_profile_id']==leg['chain_profile'])
        expected_version={'bitcoin':'310100','purity':'290400'}[chain]
        hints=[result[name] for name in ['node_unspent','node_mempool','node_confirmed']]
        for hint in hints:
            if not isinstance(hint,dict) or set(hint)!=fields or hint['source']!='core_outpoint_hint' or hint['txid']!=fund['txid'] or hint['vout']!='0' or hint['node_version']!=expected_version or hint['rbf'] not in ['always','unknown'] or hint['funds_authorized'] is not False or hint['broadcast_authorized'] is not False:
                raise ValueError('invalid node outpoint hint')
            for key in ['tip_height','tip_mtp','node_version','mempool_sequence']:
                value=hint[key]
                if not isinstance(value,str) or not re.fullmatch('0|[1-9][0-9]{0,19}',value) or int(value)>2**64-1 or (key in ['node_version','mempool_sequence'] and int(value)==0):
                    raise ValueError('invalid node hint integer')
            if int(hint['tip_mtp'])<=int(leg['refund_locktime']):
                raise ValueError('node hint MTP maturity mismatch')
        unspent,mempool,spent=hints
        source=record['funding_observation'];current=confirmed['runtime']['funding_observation']
        for hint,reference in [(unspent,source),(mempool,source),(spent,current)]:
            if any(hint[key]!=reference[key] for key in ['tip_hash','tip_height','tip_chainwork']):
                raise ValueError('node hint verified tip mismatch')
        if unspent['tip_mtp']!=record['tip_mtp'] or mempool['tip_mtp']!=record['tip_mtp']:
            raise ValueError('node hint refund MTP mismatch')
        output={'amount_sat':leg['amount'],'script_pubkey':source['funding']['script_pubkey'],'confirmations':source['funding']['confirmations'],'coinbase':False}
        if unspent['chain_utxo']!=output or unspent['mempool_utxo']!=output or unspent['spend'] is not None or mempool['chain_utxo']!=output or mempool['mempool_utxo'] is not None or mempool['spend']!={'txid':expected['txid'],'wtxid':core['refund_wtxid'],'raw_hex':expected['raw']}:
            raise ValueError('node hint exact UTXO or refund mismatch')
        if any(spent[key] is not None for key in ['chain_utxo','mempool_utxo','spend']) or not int(unspent['mempool_sequence'])<=int(mempool['mempool_sequence'])<=int(spent['mempool_sequence']):
            raise ValueError('node hint confirmed absence or sequence mismatch')
    except (KeyError,TypeError,StopIteration,json.JSONDecodeError) as error:
        raise ValueError('incomplete refund evidence') from error


def validate_emergency_staging(case, evidence, replacing=False):
    try:
        refund=case['replacement'] if replacing else case['refund'];before=evidence['before'];after=evidence['after'];reopened=evidence['reopened'];candidate=evidence['candidate'];review=candidate['body']['review'];record=candidate['body']['record']
        def tagged(domain, value):
            tag=hashlib.sha256(domain.encode()).digest();return hashlib.sha256(tag+tag+json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
        snapshot=before['snapshot'];origin=snapshot['private_material']['recovery_origin']
        for value in [before['revision'],after['revision'],reopened['revision'],review['writer_epoch'],origin['source_epoch'],review['reviewed_at_utc'],review['expires_at_utc']]:
            if not isinstance(value,str) or not re.fullmatch('0|[1-9][0-9]{0,19}',value) or int(value)>2**64-1:raise ValueError('noncanonical emergency counter')
        if set(candidate)!={'body','context','raw_hex','txid'} or set(candidate['body'])!={'review','record'} or evidence['approvals']!=['STAGE_REFUND_REPLACEMENT' if replacing else 'STAGE_EMERGENCY_REFUND'] or (type(evidence['fresh_signature_calls']) is not int or evidence['fresh_signature_calls']!=1) or candidate['context']!=tagged('Purity/BrowserRefundReplacement/v1' if replacing else 'Purity/BrowserEmergencyRefund/v1',review) or review['state_digest']!=tagged('Purity/LocalRecoveryState/v1',snapshot):
            raise ValueError('emergency approval/digest mismatch')
        original=copy.deepcopy(snapshot);original['state']['recovery_only']=False;del original['private_material']['recovery_origin']
        if case.get('late_funding_enabled',False):
            source=evidence['origin_source'];original=source['snapshot']
            for value in [source['revision'],source['epoch']]:
                if not isinstance(value,str) or not re.fullmatch('[1-9][0-9]{0,19}',value) or int(value)>2**64-1:raise ValueError('noncanonical original source counter')
            if original['state']['recovery_only'] is not False or 'recovery_origin' in original['private_material'] or any(original[k]!=snapshot[k] for k in ['trade_id','agreement_id']) or source['revision']!=origin['source_revision'] or source['epoch']!=origin['source_epoch'] or int(source['revision'])>=int(before['revision']) or int(source['epoch'])>int(review['writer_epoch']):raise ValueError('late refund source is not the exact pre-ABORT journal')
        elif origin['source_revision']!='1':raise ValueError('emergency fixture source revision mismatch')
        if review['origin']!=origin or (not replacing and origin['state_digest']!=tagged('Purity/LocalRecoveryState/v1',original)) or int(origin['source_epoch'])<=0 or review['journal_revision']!=before['revision'] or int(after['revision'])!=int(before['revision'])+1 or int(before['revision'])<=0 or not re.fullmatch('[0-9a-f]{64}',review['nonce']):
            raise ValueError('emergency provenance mismatch')
        terms=case['context']['accept']['payload']['settlement'];leg=case['leg'];plan=review['plan'];params={k:v for k,v in refund['request'].items() if k!='signature_hex'}
        if review['kind']!=('purity-browser-refund-replacement-v1' if replacing else 'purity-browser-emergency-refund-v1') or review['trade_id']!=terms['trade_id'] or review['agreement_id']!=case['context']['accept']['payload']['agreement_id'] or review['local_author_pubkey']!=case['actor'] or review['leg']!=leg or any(snapshot[k]!=after['snapshot'][k] for k in ['trade_id','agreement_id','state','runtime','outbox']):
            raise ValueError('emergency source/state mismatch')
        if candidate['raw_hex']!=refund['expected']['raw'] or candidate['txid']!=refund['expected']['txid'] or record['signed_tx_hex']!=candidate['raw_hex'] or record['txid']!=candidate['txid'] or record['unsigned_tx_hex']!=plan['template']['unsigned_tx_hex'] or plan['template']['txid']!=candidate['txid'] or plan['template']['branch']!='refund' or json.loads(plan['parameters_json'])!=params or json.loads(record['request_json'])!=refund['request']:
            raise ValueError('emergency fresh candidate mismatch')
        for value in [plan,record]:
            if any(value[k] is not False for k in ['funds_authorized','broadcast_authorized','secret_exposure_authorized']):raise ValueError('emergency candidate permission claim')
        if review['reviewed_at_utc']!=plan['prepared_at_utc'] or review['expires_at_utc']!=plan['expires_at_utc'] or not int(plan['prepared_at_utc'])<=int(record['prepared_at_utc'])<=int(plan['expires_at_utc'])<=int(plan['prepared_at_utc'])+30 or int(record['tip_mtp'])<=int(terms[leg]['refund_locktime']):
            raise ValueError('emergency maturity/expiry mismatch')
        if replacing:
            history=snapshot['private_material'].get('emergency_refunds',[])
            old=history[-1]['body']['record'] if history else snapshot['private_material']['queued_refund']['record']
            prior={'kind':'emergency' if history else 'ordinary','context':history[-1]['context'] if history else tagged('Purity/BrowserRefundPredecessor/v1',old),'txid':old['txid'],'wtxid':old['wtxid'],'raw_hex':old['signed_tx_hex'],'fee_sat':old['fee_sat'],'vsize':old['vsize']}
            if review['predecessor']!=prior or set(review)!={'kind','trade_id','agreement_id','local_author_pubkey','leg','journal_revision','writer_epoch','origin','state_digest','nonce','chain','plan','node_hint','reviewed_at_utc','expires_at_utc','predecessor','package_hint','min_fee_increment_sat','fee_policy'}:raise ValueError('replacement predecessor/schema mismatch')
            validate_replacement_package(prior,review['node_hint'],review['package_hint'],record,review['min_fee_increment_sat'])
            policy=review['fee_policy']
            if set(policy)!={'target_blocks','min_sat_per_kvb','max_sat_per_kvb','require_estimate'} or type(policy['require_estimate']) is not bool or not 0<int(policy['target_blocks'])<=1008 or not 0<int(policy['min_sat_per_kvb'])<=int(policy['max_sat_per_kvb'])<=2100000000000000 or int(record['fee_sat'])<(int(policy['min_sat_per_kvb'])*int(record['vsize'])+999)//1000:raise ValueError('replacement local policy mismatch')
        if after['snapshot']['private_material']!={**snapshot['private_material'],'emergency_refunds':snapshot['private_material'].get('emergency_refunds',[])+[candidate]} or reopened['snapshot']!=after['snapshot'] or after['snapshot']['state']['recovery_only'] is not True:
            raise ValueError('emergency encrypted history mismatch')
    except (KeyError,TypeError,json.JSONDecodeError) as error:
        raise ValueError('incomplete emergency evidence') from error


def validate_emergency_dispatch(case, evidence, replacing=False, managed=False):
    try:
        before=evidence['before'];after=evidence['after'];reopened=evidence['persisted' if managed else 'reopened'];source=before['snapshot'];snapshot=after['snapshot'];candidate=source['private_material']['emergency_refunds'][-1]
        def tagged(domain, value):
            tag=hashlib.sha256(domain.encode()).digest();return hashlib.sha256(tag+tag+json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
        for value in [before['revision'],after['revision'],reopened['revision']]:
            if not isinstance(value,str) or not re.fullmatch('0|[1-9][0-9]{0,19}',value) or int(value)>2**64-1:raise ValueError('noncanonical dispatch revision')
        attempts=snapshot['private_material']['emergency_refund_attempts'];deliveries=snapshot['private_material']['emergency_refund_deliveries'];attempt=attempts[-1];body=attempt['body'];assessment=body['assessment'];record=assessment['record'];result=evidence['result']
        if set(attempt)!={'body','context'} or set(body)!={'kind','trade_id','agreement_id','candidate_context','txid','journal_revision','writer_epoch','origin','state_digest','nonce','max_fee_sat','assessment','node_hint','reviewed_at_utc','expires_at_utc'}|({'package_hint','min_fee_increment_sat'} if replacing else set())|({'admission'} if 'admission' in body else set()) or evidence['approvals']!=['BROADCAST_REFUND' if managed else 'BROADCAST_REFUND_REPLACEMENT' if replacing else 'BROADCAST_EMERGENCY_REFUND'] or attempt['context']!=tagged('Purity/BrowserRefundReplacementDispatch/v1' if replacing else 'Purity/BrowserEmergencyRefundDispatch/v1',body) or body['state_digest']!=tagged('Purity/LocalRecoveryState/v1',source):raise ValueError('dispatch scope digest mismatch')
        for value in [body[k] for k in ['journal_revision','writer_epoch','max_fee_sat','reviewed_at_utc','expires_at_utc']]+[record[k] for k in ['fee_sat','vsize','tip_mtp']]:
            if not isinstance(value,str) or not re.fullmatch('0|[1-9][0-9]{0,19}',value) or int(value)>2**64-1:raise ValueError('noncanonical dispatch counter')
        if body['kind']!=('purity-browser-refund-replacement-dispatch-v1' if replacing else 'purity-browser-emergency-refund-dispatch-v1') or body['origin']!=source['private_material']['recovery_origin'] or body['journal_revision']!=before['revision'] or int(body['writer_epoch'])<=0 or not re.fullmatch('[0-9a-f]{64}',body['nonce']) or int(after['revision'])!=int(before['revision'])+2 or body['candidate_context']!=candidate['context'] or body['txid']!=candidate['txid'] or body['trade_id']!=source['trade_id'] or body['agreement_id']!=source['agreement_id']:raise ValueError('dispatch approval reference mismatch')
        expected=case['replacement' if replacing else 'refund']['expected'];terms=case['context']['accept']['payload']['settlement'][case['leg']]
        if record['signed_tx_hex']!=expected['raw'] or record['txid']!=expected['txid'] or record['request_json']!=candidate['body']['record']['request_json'] or int(record['tip_mtp'])<=int(terms['refund_locktime']) or int(record['fee_sat'])>int(body['max_fee_sat']) or body['reviewed_at_utc']!=assessment['checked_at_utc'] or int(body['expires_at_utc'])!=min(int(assessment['expires_at_utc']),int(body['reviewed_at_utc'])+30):raise ValueError('dispatch native template/fee/lifetime mismatch')
        for value,keys in [(record,['funds_authorized','broadcast_authorized','secret_exposure_authorized']),(assessment,['funds_authorized','broadcast_authorized']),(assessment['node_hint'],['funds_authorized','broadcast_authorized']),(body['node_hint'],['funds_authorized','broadcast_authorized'])]:
            if any(value[k] is not False for k in keys):raise ValueError('dispatch permission claim')
        hint=body['node_hint'];policy=assessment['fee_policy'];fee_hint=assessment['node_hint']
        admission=body['admission'] if 'admission' in body else ('replacement' if replacing else 'unspent')
        if admission not in ['replacement','unspent'] or (not replacing and admission!='unspent') or (replacing and admission=='unspent' and body['package_hint'] is not None):raise ValueError('invalid dispatch admission')
        if replacing:
            if body['min_fee_increment_sat']!=candidate['body']['review']['min_fee_increment_sat']:raise ValueError('replacement increment changed at dispatch')
        if admission=='replacement':
            validate_replacement_package(candidate['body']['review']['predecessor'],hint,body['package_hint'],record,body['min_fee_increment_sat'])
        elif hint['spend'] is not None or hint['chain_utxo'] is None or hint['mempool_utxo']!=hint['chain_utxo'] :raise ValueError('dispatch positive availability missing')
        rate=int(policy['min_sat_per_kvb']);estimate=fee_hint.get('estimate')
        if fee_hint['source']=='core_fee_policy_hint':
            if set(fee_hint)!={'source','requested_blocks','tip_hash','tip_height','tip_mtp','tip_chainwork','mempool_min_sat_per_kvb','relay_min_sat_per_kvb','estimate','funds_authorized','broadcast_authorized','secret_exposure_authorized'} or fee_hint['secret_exposure_authorized'] is not False or fee_hint['requested_blocks']!=policy['target_blocks'] or fee_hint['tip_mtp']!=record['tip_mtp'] or any(fee_hint[k]!=record['funding_observation'][k] for k in ['tip_hash','tip_height','tip_chainwork']):raise ValueError('no-raw refund fee hint binding mismatch')
            for k in ['mempool_min_sat_per_kvb','relay_min_sat_per_kvb']:
                v=fee_hint[k]
                if not isinstance(v,str) or not re.fullmatch('0|[1-9][0-9]{0,19}',v) or int(v)>int(policy['max_sat_per_kvb']):raise ValueError('invalid no-raw refund minimum fee')
                rate=max(rate,int(v))
        elif fee_hint['source']!='core_policy_hint' or fee_hint['mempool_acceptance']!='allowed':raise ValueError('unsupported refund fee history')
        if estimate is not None:rate=max(rate,int(estimate['sat_per_kvb']))
        if (estimate is None and policy['require_estimate']) or rate<=0 or rate>int(policy['max_sat_per_kvb']) or assessment['effective_sat_per_kvb']!=str(rate) or assessment['required_fee_sat']!=str((rate*int(record['vsize'])+999)//1000) or int(record['fee_sat'])<int(assessment['required_fee_sat']):raise ValueError('dispatch current fee mismatch')
        if result!={'state':'accepted','txid':expected['txid']} or deliveries[-1]!={'attempt_context':attempt['context'],'observed_at_utc':deliveries[-1]['observed_at_utc'],'result':result} or int(deliveries[-1]['observed_at_utc'])<int(body['reviewed_at_utc']):raise ValueError('dispatch exact delivery mismatch')
        prior_attempts=source['private_material'].get('emergency_refund_attempts',[]);prior_deliveries=source['private_material'].get('emergency_refund_deliveries',[])
        if attempts!=prior_attempts+[attempt] or deliveries!=prior_deliveries+[deliveries[-1]] or snapshot!={**source,'private_material':{**source['private_material'],'emergency_refund_attempts':attempts,'emergency_refund_deliveries':deliveries}} or reopened['snapshot']!=snapshot or source['state']['recovery_only'] is not (not managed):raise ValueError('dispatch protected encrypted history changed')
    except (KeyError,TypeError,IndexError,json.JSONDecodeError) as error:
        raise ValueError('incomplete emergency dispatch evidence') from error


def validate_package_result(case,core,result):
    try:
        h=result['refund_package_hint'];child=core['package_child'];previous=result['node_mempool'];txid=case['refund']['expected']['txid']
        names={'source','txid','tip_hash','tip_height','tip_mtp','tip_chainwork','node_version','mempool_sequence','rbf','base_fee_sat','package_fee_sat','package_count','funds_authorized','broadcast_authorized'}
        if not isinstance(h,dict) or set(h)!=names or h['source']!='core_mempool_package_hint' or h['txid']!=txid or h['funds_authorized'] is not False or h['broadcast_authorized'] is not False or h['rbf'] not in ['always','unknown']:raise ValueError('package schema/identity/authority mismatch')
        for k in ['tip_height','tip_mtp','node_version','mempool_sequence','base_fee_sat','package_fee_sat','package_count']:
            v=h[k]
            if not isinstance(v,str) or not re.fullmatch('0|[1-9][0-9]{0,19}',v) or int(v)>2**64-1:raise ValueError('package noncanonical integer')
        profile=case['context']['accept']['payload']['settlement'][case['leg']]['chain_profile'];chain=next(c['chain'] for c in case['chains'] if c['config']['expected_profile_id']==profile)
        if h['node_version']!={'bitcoin':'310100','purity':'290400'}[chain] or any(h[k]!=previous[k] for k in ['tip_hash','tip_height','tip_mtp','tip_chainwork']) or int(h['mempool_sequence'])<=0 or int(h['mempool_sequence'])<int(previous['mempool_sequence']):raise ValueError('package snapshot/version mismatch')
        if child['input_txid']!=txid or child['input_vout']!='0' or child['txid']==txid or h['base_fee_sat']!=child['parent_base_fee_sat'] or h['package_fee_sat']!=child['package_base_fee_sat'] or h['package_count']!=child['count'] or child['count']!='2':raise ValueError('package actual parent/child mismatch')
        if int(h['base_fee_sat'])<=0 or int(child['fee_sat'])<=0 or int(h['package_fee_sat'])!=int(h['base_fee_sat'])+int(child['fee_sat']) or int(h['package_fee_sat'])>2100000000000000 or h['package_fee_sat']==child['reported_modified_descendant_sat']:raise ValueError('package actual fee versus priority-delta mismatch')
    except (KeyError,TypeError,StopIteration) as error:
        raise ValueError('incomplete package evidence') from error


def validate_replacement_package(prior,hint,package,record,increment):
    try:
        names={'source','txid','tip_hash','tip_height','tip_mtp','tip_chainwork','node_version','mempool_sequence','rbf','base_fee_sat','package_fee_sat','package_count','funds_authorized','broadcast_authorized'}
        values=[increment,prior['fee_sat'],prior['vsize'],record['fee_sat'],record['vsize']]+[package[k] for k in ['tip_height','tip_mtp','node_version','mempool_sequence','base_fee_sat','package_fee_sat','package_count']]
        if any(not isinstance(v,str) or not re.fullmatch('0|[1-9][0-9]{0,19}',v) or int(v)>2**64-1 for v in values):raise ValueError('noncanonical replacement integer')
        if set(package)!=names or package['source']!='core_mempool_package_hint' or package['txid']!=prior['txid'] or package['base_fee_sat']!=prior['fee_sat'] or package['rbf']!='always' or hint['rbf']!='always' or any(package[k]!=hint[k] for k in ['tip_hash','tip_height','tip_mtp','tip_chainwork','node_version','mempool_sequence']):raise ValueError('replacement package binding mismatch')
        if any(h[k] is not False for h in [hint,package] for k in ['funds_authorized','broadcast_authorized']) or hint['chain_utxo'] is None or hint['mempool_utxo'] is not None or hint['spend']!={'txid':prior['txid'],'wtxid':prior['wtxid'],'raw_hex':prior['raw_hex']}:raise ValueError('replacement exact conflict/confirmed UTXO missing')
        if not 0<int(increment)<=2100000000000000 or not 1<=int(package['package_count'])<=256 or not 0<int(prior['fee_sat'])<=int(package['package_fee_sat'])<=2100000000000000 or not int(package['package_fee_sat'])+int(increment)<=int(record['fee_sat'])<=2100000000000000 or not 0<int(record['vsize'])<=400000 or not 0<int(prior['vsize'])<=400000 or int(record['fee_sat'])*int(prior['vsize'])<=int(prior['fee_sat'])*int(record['vsize']):raise ValueError('replacement increment/final fee rate insufficient')
    except (KeyError,TypeError) as error:
        raise ValueError('incomplete replacement package evidence') from error


def validate_managed_raw_uploads(uploads):
    expected=[{'operation':op,'approved':True,'attempt_persisted':True} for op in ['funding_preflight','broadcast']]
    if not isinstance(uploads,list) or uploads!=expected or any(type(v.get(k)) is not bool for v in uploads for k in ['approved','attempt_persisted']):raise ValueError('refund raw upload preceded approval/attempt or was repeated')


def validate_managed_recovery(evidence,case,core):
    try:
        before=evidence['before'];after=evidence['after'];source=before['snapshot'];active=after['snapshot'];authorization=evidence['authorization']
        for value in [before['revision'],after['revision']]:
            if not isinstance(value,str) or not re.fullmatch('0|[1-9][0-9]{0,19}',value) or int(value)>2**64-1:raise ValueError('invalid managed checkpoint revision')
        if int(after['revision'])!=int(before['revision'])+1 or source['state']['recovery_only'] is not True or active['state']['recovery_only'] is not False or evidence['approvals']!=['APPROVE_RECOVERY'] or (type(evidence['proof_requests']) is not int or evidence['proof_requests']!=1):raise ValueError('managed checkpoint is not an independently approved atomic authorization')
        history=active['private_material']['recovery_authorizations'];record=history[-1];review=record['body']['review']
        if authorization!={'format':'purity-browser-recovery-authorization-result-v1','context':record['context'],'revision':after['revision'],'recovery_reactivated':True,'new_trades_allowed':False,'funds_authorized':False,'broadcast_authorized':False,'secret_exposure_authorized':False} or history!=source['private_material'].get('recovery_authorizations',[])+[record] or record['body']['origin']!=source['private_material']['recovery_origin'] or review['journal_revision']!=before['revision'] or review['preserved_state']!=source['state'] or set(review['chains'])!={'first','second'}:raise ValueError('managed authorization history/reference mismatch')
        for i,name in enumerate(['first','second']):
            contract=review['chains'][name]['contract'];funding=contract['funding'];actual=core['managed_contracts'][name];signed=case['candidates'][i]['core']
            if contract['outpoint_txid']!=signed['txid'] or contract['outpoint_vout']!='0' or contract['status']!='confirmed_no_confirmed_spend' or funding['txid']!=signed['txid'] or funding['wtxid']!=actual['wtxid'] or actual['wtxid']!=signed['wtxid'] or funding['creation_block_hash']!=actual['block_hash'] or funding['confirmations']!=actual['confirmations'] or actual['txid']!=signed['txid'] or not isinstance(actual['confirmations'],str) or not re.fullmatch('[1-9][0-9]{0,19}',actual['confirmations']) or int(actual['confirmations'])>2**64-1:raise ValueError('managed joint review did not bind both actually confirmed contracts')
        refunds=source['private_material']['emergency_refunds']
        if len(refunds)!=2 or 'managed_refunds' in source['private_material']:raise ValueError('expected two unprojected historical refund generations')
        entries=[];actions=[]
        for candidate in refunds:
            value=candidate['body']['record'];action_id='refund:'+value['txid']
            entries.append({'source':'emergency','candidate_context':candidate['context'],'action_id':action_id,'txid':value['txid'],'wtxid':value['wtxid'],'authorization_context':record['context']})
            actions.append({'action_id':action_id,'kind':'BROADCAST_REFUND','payload':{'type':'BROADCAST_REFUND','txid':value['txid'],'raw_hex':value['signed_tx_hex']},'acknowledged':False})
        expected=copy.deepcopy(source);expected['state']['recovery_only']=False;expected['runtime']['control']['state']['recovery_only']=False
        expected['private_material'].update(recovery_authorizations=history,managed_refunds={'format':'purity-browser-managed-refunds-v1','entries':entries});expected['outbox'].extend(actions)
        if active!=expected:raise ValueError('managed checkpoint changed unrelated bytes/history/ACK or omitted refund generation')
    except (KeyError,TypeError,IndexError) as error:
        raise ValueError('incomplete managed recovery evidence') from error


def validate_replacement_result(case,core,result,emergency_dispatch):
    try:
        validate_managed_raw_uploads(result['initial_refund_raw_uploads'])
        validate_emergency_staging(case,result['emergency_staging'])
        if emergency_dispatch:validate_emergency_dispatch(case,result['emergency_dispatch'])
        validate_package_result(case,core,result)
        validate_emergency_staging(case,result['replacement_staging'],True)
        validate_emergency_dispatch(case,result['replacement_dispatch'],True,case.get('managed_recovery_enabled',False))
        if case.get('managed_recovery_enabled',False):
            validate_managed_recovery(result['managed_recovery'],case,core)
            approved=result['managed_dispatch_approval'];candidate=result['replacement_staging']['candidate'];attempt=result['replacement_dispatch']['after']['snapshot']['private_material']['emergency_refund_attempts'][-1]['body']
            if approved['operation']!='BROADCAST_REFUND' or approved['action_id']!='refund:'+candidate['txid'] or approved['managed_candidate_context']!=candidate['context'] or approved['admission']!=attempt['admission'] or approved['review']!=attempt or approved['assessment']!=attempt['assessment']:raise ValueError('ordinary dispatch did not freshly approve exact latest managed candidate')
            validate_managed_raw_uploads(result['managed_raw_uploads'])
            for name in ['before','confirmed','removed','reincluded','reopened']:
                material=result[name]['private_material'];origin=result['managed_recovery']['before']['snapshot']['private_material']['recovery_origin']
                if material['managed_refunds']!=result['managed_recovery']['after']['snapshot']['private_material']['managed_refunds'] or material['recovery_authorizations']!=result['managed_recovery']['after']['snapshot']['private_material']['recovery_authorizations'] or material['recovery_origin']!=origin:raise ValueError('managed authority/source/projection lost after observation or cold recovery')
        expected=case['replacement']['expected'];record=result['replacement_staging']['candidate']['body']['record'];terms=case['context']['accept']['payload']['settlement'][case['leg']]
        if core['replacement']!={'txid':expected['txid'],'wtxid':record['wtxid'],'raw_hex':expected['raw'],'parent_removed':True,'child_removed':True,'fee_sat':'1000'} or any(core[k]!=v for k,v in {'refund_txid':expected['txid'],'refund_wtxid':record['wtxid'],'refund_raw':expected['raw'],'funding_txid':case['expected_funding']['txid']}.items()) or core['utxo_spent'] is not True or int(core['refund_parent_mtp'])<=int(terms['refund_locktime']) or core['original_block']==core['reincluded_block']:raise ValueError('actual replacement Core confirmation mismatch')
        hint=result['node_replacement']
        if hint['spend']!={'txid':expected['txid'],'wtxid':record['wtxid'],'raw_hex':expected['raw']} or hint['chain_utxo'] is None or hint['mempool_utxo'] is not None or hint['funds_authorized'] is not False:raise ValueError('replacement mempool reader mismatch')
        before=result['before']
        for name in ['confirmed','removed','reincluded','reopened']:
            view=result[name]
            if view['outbox']!=before['outbox'] or view['state']['settled'] is not False or view['state']['secret_exposure_possible'] is not False or view['state']['recovery_only'] is not (name!='confirmed') or 'observed_secret' in view['private_material']:raise ValueError('replacement changed state/history/secret')
        for name,key,block in [('confirmed','funding_spend_1',core['original_block']),('reincluded','funding_spend_2',core['reincluded_block'])]:
            spend=result[name]['private_material'][key]
            if spend['branch']!='refund' or spend['agreed_payment'] is not True or spend['secret_hex'] is not None or spend['spending_txid']!=expected['txid'] or spend['spending_tx_hex']!=expected['raw'] or spend['funding_observation']['funding']['spend']['block_hash']!=block:raise ValueError('replacement native chain spend/reorg mismatch')
        if result['reopen_denied'] is not True or result['reopened']['private_material']!=result['reincluded']['private_material']:raise ValueError('replacement cold recovery activated')
    except (KeyError,TypeError) as error:
        raise ValueError('incomplete replacement result') from error


def validate_eviction_result(case, core, result):
    try:
        e=core['eviction'];body=result['replacement_dispatch']['after']['snapshot']['private_material']['emergency_refund_attempts'][-1]['body'];hint=body['node_hint'];record=body['assessment']['record']
        if set(e)!={'kind','funding_txid','predecessor_txid','tip_hash','tip_height','parent_removed','child_removed','pool_empty','utxo'} or e['kind']!='controlled-regtest-mempool-eviction-v1' or e['funding_txid']!=case['expected_funding']['txid'] or e['predecessor_txid']!=case['refund']['expected']['txid'] or any(e[k] is not True for k in ['parent_removed','child_removed','pool_empty']):raise ValueError('incomplete controlled eviction')
        if not isinstance(e['tip_height'],str) or not re.fullmatch('0|[1-9][0-9]{0,19}',e['tip_height']) or int(e['tip_height'])>2**64-1 or not isinstance(e['tip_hash'],str) or not re.fullmatch('[0-9a-f]{64}',e['tip_hash']):raise ValueError('invalid eviction tip')
        output=e['utxo'];terms=case['context']['accept']['payload']['settlement'][case['leg']]
        expected={'amount_sat':terms['amount'],'script_pubkey':record['funding_observation']['script_pubkey'],'confirmations':record['funding_observation']['funding']['confirmations'],'coinbase':False}
        if output!=expected or hint['chain_utxo']!=output or hint['mempool_utxo']!=output or hint['spend'] is not None or hint['tip_hash']!=e['tip_hash'] or hint['tip_height']!=e['tip_height'] or body['admission']!='unspent' or body['package_hint'] is not None:raise ValueError('eviction lacks current positive funding UTXO')
        if not isinstance(output['confirmations'],str) or not re.fullmatch('[1-9][0-9]{0,19}',output['confirmations']) or int(output['confirmations'])>2**64-1:raise ValueError('invalid eviction confirmation depth')
    except (KeyError,TypeError,IndexError) as error:
        raise ValueError('incomplete eviction evidence') from error


def validate_late_funding_lifecycle(case,core,result):
    try:
        e=core['late_funding'];r=result['late_recovery'];expected=case['expected_funding'];terms=case['context']['accept']['payload']['settlement'];deadline=terms['deadlines']['first_funding_utc' if case['leg']=='first' else 'second_funding_utc'];lock=terms[case['leg']]['refund_locktime']
        def count(value):
            if not isinstance(value,str) or not re.fullmatch('0|[1-9][0-9]{0,19}',value) or int(value)>2**64-1:raise ValueError('noncanonical late-funding counter')
            return int(value)
        if e['kind']!='controlled-late-funding-v1' or any(e[k]!=expected[k] for k in ['txid','wtxid']) or e['funding_deadline_utc']!=deadline or e['initial_confirmations']!='0' or e['initial_mempool'] is not True or count(e['stalled_utc'])<=count(deadline) or count(e['confirmed_block_time'])<=count(deadline) or count(e['stalled_mtp'])>count(lock) or count(e['confirmation_mtp'])>count(lock):raise ValueError('funding was not stalled then confirmed late before MTP maturity')
        count(e['stalled_tip_height'])
        if any(not isinstance(e[k],str) or not re.fullmatch('[0-9a-f]{64}',e[k]) for k in ['txid','wtxid','stalled_tip_hash','funding_block']):raise ValueError('invalid late-funding chain identity')
        if any(r[k] is not True for k in ['unconfirmed_stage_denied','immature_stage_denied','ordinary_dispatch_denied','closed_before_confirmation']) or any(type(r[k]) is not int or r[k]!=0 for k in ['premature_grants','premature_signatures','peer_requests']):raise ValueError('early authority/signature or peer dependence')
        initial=r['initial'];original=initial['private_material'];delivery=initial['runtime']['funding_deliveries']
        if len(delivery)!=1 or delivery[0]['result']!={'state':'unknown','txid':expected['txid']} or any(a['acknowledged'] is not False for a in initial['outbox'] if a['kind']=='BROADCAST_FUNDING'):raise ValueError('lost original funding attempt or fabricated success')
        snapshots=[r[k] for k in ['initial','cold_unconfirmed','late_confirmed','mature']]+[result[k] for k in ['before','confirmed','removed','reincluded','reopened']]
        for snapshot in snapshots:
            state=snapshot['state'];material=snapshot['private_material']
            if any(state[k] is not True for k in ['recovery_only','funding_released','ready_sent','peer_ready','watch_installed']) or state['settled'] is not False or state['secret_exposure_possible'] is not False or snapshot['runtime']['watch']['paused'] is not True or any(k in material for k in ['observed_secret','recovery_authorizations','managed_refunds']):raise ValueError('late refund reactivated, settled or exposed secret')
            if any(material[k]!=original[k] for k in ['frozen_funding','queued_funding','funding_attempt_1','recovery_origin']) or snapshot['runtime']['funding_deliveries']!=delivery or snapshot['outbox']!=initial['outbox']:raise ValueError('late recovery rewrote original bytes/attempt/ACK/origin')
        cold=r['cold_unconfirmed']['runtime']['funding_observation']
        if cold['status']!='not_observed' or cold['funding'] is not None or cold['tip_hash']!=e['stalled_tip_hash'] or cold['tip_height']!=e['stalled_tip_height']:raise ValueError('cold unconfirmed observation disagrees with stalled Core path')
        for name in ['late_confirmed','mature']:
            observation=r[name]['runtime']['funding_observation']
            if observation['status']!='confirmed_no_confirmed_spend' or observation['funding']['txid']!=expected['txid'] or observation['funding']['creation_block_hash']!=e['funding_block']:raise ValueError('late funding confirmation is not exact Core output')
    except (KeyError,TypeError,IndexError) as error:
        raise ValueError('incomplete late-funding lifecycle evidence') from error


def validate_late_funding_result(case,core,result):
    validate_late_funding_lifecycle(case,core,result)
    validate_emergency_staging(case,result['emergency_staging'])
    validate_emergency_dispatch(case,result['emergency_dispatch'])
    validate_managed_raw_uploads(result['initial_refund_raw_uploads'])
    try:
        expected=case['refund']['expected'];terms=case['context']['accept']['payload']['settlement'][case['leg']];record=result['emergency_staging']['candidate']['body']['record'];before=result['before']
        if any(core[k]!=v for k,v in {'funding_txid':case['expected_funding']['txid'],'funding_wtxid':case['expected_funding']['wtxid'],'refund_txid':expected['txid'],'refund_wtxid':record['wtxid'],'refund_raw':expected['raw']}.items()) or core['utxo_spent'] is not True or int(core['refund_parent_mtp'])<=int(terms['refund_locktime']) or core['original_block']==core['reincluded_block'] or int(record['tip_mtp'])<=int(terms['refund_locktime']):raise ValueError('late refund not actually confirmed/mature or reorged')
        for name in ['confirmed','removed','reincluded','reopened']:
            snapshot=result[name]
            for field in ['emergency_refunds','emergency_refund_attempts','emergency_refund_deliveries']:
                if snapshot['private_material'][field]!=before['private_material'][field]:raise ValueError('late refund lost protected candidate/attempt/delivery history')
        for name,block,key in [('confirmed',core['original_block'],'funding_spend_1'),('reincluded',core['reincluded_block'],'funding_spend_2')]:
            snapshot=result[name];spend=snapshot['private_material'][key];observation=snapshot['runtime']['funding_observation']
            if spend['branch']!='refund' or spend['agreed_payment'] is not True or spend['secret_hex'] is not None or spend['spending_txid']!=expected['txid'] or spend['spending_wtxid']!=core['refund_wtxid'] or spend['spending_tx_hex']!=expected['raw'] or spend['funding_observation']['funding']['spend']['block_hash']!=block or observation['status']!='confirmed_spent' or observation['funding']['spend']['txid']!=expected['txid'] or observation['funding']['spend']['block_hash']!=block:raise ValueError('late refund witness or confirmed observation mismatch')
        if result['removed']['runtime']['funding_observation']['status']!='confirmed_no_confirmed_spend' or result['reopened']['private_material']!=result['reincluded']['private_material'] or any(result[name]['private_material']['funding_spend_1']!=result['confirmed']['private_material']['funding_spend_1'] for name in ['removed','reincluded','reopened']):raise ValueError('late refund reorg or cold history changed')
    except (KeyError,TypeError,IndexError) as error:
        raise ValueError('incomplete late refund settlement observation') from error


def validate_browser_refund_case(case,core,result,emergency_dispatch):
    if case.get('late_funding_enabled',False):validate_late_funding_result(case,core,result)
    elif case.get('replacement_enabled',False):validate_replacement_result(case,core,result,emergency_dispatch)
    else:validate_refund_result(case,core,result,emergency_dispatch)


def refund_control_stages(check_package, replacing, evict, late=False):
    if late:return ['prepare','stall','late_confirm','mature','emergency_preflight','confirm','remove','reinclude','finish']
    return ['prepare','mature','emergency_preflight']+(['package'] if check_package else [])+(['evict'] if evict else [])+(['replacement'] if replacing else [])+['confirm','remove','reinclude','finish']


if __name__ == '__main__':
    raise SystemExit('Core RPC fixture retired. Run the Electrum scenarios listed in tests/regtest/README.md.')
