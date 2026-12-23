import json
import re
from browser_tls_result import validate_browser_tls_result


def validate_ready_exit(fixture,result,core):
    try:
        context=fixture['candidates'][0]['context'];terms=context['accept']['payload']['settlement'];late=fixture.get('late_first_funding',False) is True
        if set(result)!={'format','firstFunding','maturity','firstRefund','ready_expires_at','drop_count','negotiation_bound','actors','inventory','limits'}|({'tls_evidence'} if 'tls' in fixture else set())|({'lateFunding'} if late else set()) or result['format']!='purity-browser-core-ready-exit-v1':raise ValueError('wrong READY exit scope')
        if 'tls' in fixture:validate_browser_tls_result(fixture,result['tls_evidence'])
        if result['negotiation_bound'] is not True or type(result['drop_count']) is not int or result['drop_count']!=2 or not result['limits']:raise ValueError('missing negotiation or transport loss')
        for name,action in [('firstFunding','confirm_first_funding'),('maturity','mature_refunds'),('firstRefund','confirm_first_refund')]:
            if result[name]!=core[action]:raise ValueError('READY exit differs from actual Core')
        if result['firstFunding']['txid']!=fixture['candidates'][0]['core']['txid'] or result['firstFunding']['confirmations']!='1' or result['firstRefund']['confirmations']!='1':raise ValueError('wrong first funding or refund')
        if result['maturity']['first']['locktime']!=terms['first']['refund_locktime'] or int(result['maturity']['first']['tip_mtp'])<=int(terms['first']['refund_locktime']):raise ValueError('refund has not strictly matured')
        if late:
            value=result['lateFunding'];held=value['held'];fund=result['firstFunding']
            if terms['initiator_party']!='taker' or set(value)!={'held','released_at_utc','confirmed_at_utc','checkpoint_preserved','ledger_preserved'} or held!=core['hold_first_funding'] or set(held)!={'format','txid','wtxid','confirmations','mempool_present','tip_hash','tip_height','observed_at_utc'} or held['format']!='purity-regtest-held-first-funding-v1':raise ValueError('late first confirmation requires the actual unfunded maker release')
            if held['txid']!=fund['txid'] or held['wtxid']!=fund['wtxid'] or held['confirmations']!='0' or held['mempool_present'] is not True or not re.fullmatch('[0-9a-f]{64}',held['tip_hash']) or int(held['tip_height'])>=int(fund['height']):raise ValueError('funding was not held unconfirmed before release')
            if any(not isinstance(v,str) or not re.fullmatch('[1-9][0-9]{0,19}',v) for v in [held['observed_at_utc'],value['released_at_utc'],value['confirmed_at_utc']]) or not int(held['observed_at_utc'])<int(result['ready_expires_at'])<=int(value['released_at_utc'])<int(value['confirmed_at_utc']) or value['confirmed_at_utc']!=fund['observed_at_utc'] or value['checkpoint_preserved'] is not True or value['ledger_preserved'] is not True:raise ValueError('late funding changed the release or time ordering')
        if set(result['actors'])!={'Initiator','Participant'}:raise ValueError('missing continuing party')
        keys={'actor_pubkey','ready_delivery','ready_received','expired_republish_denied','abort_delivery','views','participant_funding_denied','approvals','signatures','uploads','history_preserved','outbox_preserved','binding_preserved','cold_isolated','cold_watch_continued','import_isolated','import_history_preserved','import_network_sends'}
        for role,a in result['actors'].items():
            party=terms['initiator_party'] if role=='Initiator' else ('taker' if terms['initiator_party']=='maker' else 'maker')
            if set(a)!=keys|({'import_watch_continued'} if 'tls' in fixture else set()) or 'tls' in fixture and a['import_watch_continued'] is not True or a['actor_pubkey']!=context['order' if party=='maker' else 'take']['author_pubkey'] or a['ready_delivery']!=(['unknown','unknown'] if role=='Initiator' else ['accepted','accepted']) or a['ready_received']!=([1,0] if role=='Initiator' else [0,0]) or a['abort_delivery']!=['accepted','accepted']:raise ValueError('READY loss or actor binding changed')
            if any(a[k] is not True for k in ['expired_republish_denied','history_preserved','outbox_preserved','binding_preserved','cold_isolated','cold_watch_continued','import_isolated','import_history_preserved']) or a['participant_funding_denied'] is not (role=='Participant') or type(a['import_network_sends']) is not int or a['import_network_sends']!=0:raise ValueError('exit lost isolation or history')
            if a['approvals']!=(['QUEUE_FUNDING','BROADCAST_FUNDING','STAGE_EMERGENCY_REFUND','BROADCAST_EMERGENCY_REFUND'] if role=='Initiator' else []) or type(a['signatures']) is not int or a['signatures']!=(1 if role=='Initiator' else 0):raise ValueError('unexpected funds action or approval')
            uploads=a['uploads']
            if not isinstance(uploads,list) or any(x not in ['funding_preflight','broadcast'] for x in uploads) or uploads.count('broadcast')!=(2 if role=='Initiator' else 0) or role=='Participant' and uploads:raise ValueError('unexpected raw upload')
            if role=='Initiator':
                first=uploads.index('broadcast');second=len(uploads)-1
                if first<1 or second<=first+1 or uploads[second]!='broadcast' or any(x!='funding_preflight' for x in uploads[:first]+uploads[first+1:second]):raise ValueError('raw uploads lack checked preflight ordering')
            phases=['before_expiry','after_expiry','after_abort',*(['after_release','late_confirmed'] if late else []),'final']
            if set(a['views'])!=set(phases):raise ValueError('missing observation phases')
            previous=0
            for i,name in enumerate(phases):
                v=a['views'][name];state={'role':role,'ready_sent':True,'peer_ready':role=='Initiator','watch_installed':True,'funding_released':role=='Initiator','secret_exposure_possible':False,'settled':False,'recovery_only':i>=2}
                if v['state']!=state or any(type(v['state'][k]) is not bool for k in state if k!='role') or v['paused'] is not (i>=2) or v['observation_error'] is not False or v['reorg_seen'] is not False:raise ValueError('READY exit changed obligation or funds state')
                if not re.fullmatch('[1-9][0-9]{0,19}',v['round']) or int(v['round'])<=previous:raise ValueError('watch did not continue')
                previous=int(v['round'])
                if (int(v['observed_at_utc'])<int(result['ready_expires_at'])) is not (i==0):raise ValueError('READY expiry was not exercised')
                confirmed=not late or name in ['late_confirmed','final']
                if late and (type(v['first_output_count']) is not int or v['first_output_count']!=int(confirmed) or name=='after_release' and int(v['observed_at_utc'])<int(result['lateFunding']['released_at_utc']) or name=='late_confirmed' and int(v['observed_at_utc'])<int(result['lateFunding']['confirmed_at_utc'])):raise ValueError('late funding was not observed after release')
                if any(v[k]!=(result['firstFunding'][source] if confirmed else None) for k,source in [('first_output_txid','txid'),('first_output_block','block_hash'),('first_output_height','height')]) or v['first_spend_txid']!=(result['firstRefund']['txid'] if name=='final' else None) or any(type(v[k]) is not int or v[k]!=0 for k in ['second_output_count','second_spend_count']):raise ValueError('watch missed exact funding or refund')
        inventory=result['inventory'];released=terms['initiator_party']=='taker'
        if set(inventory)!={'maker_role','released','proof_requests','approval_requests','ledger_preserved','before_ledger_json','ledger_json'} or {k:v for k,v in inventory.items() if k not in ['before_ledger_json','ledger_json']}!={'maker_role':'Participant' if released else 'Initiator','released':released,'proof_requests':1 if released else 0,'approval_requests':1 if released else 0,'ledger_preserved':True}:raise ValueError('funded maker released without positive evidence')
        before=json.loads(inventory['before_ledger_json']);after=json.loads(inventory['ledger_json'])
        if before['order_id']!=context['order']['event_id'] or before['maker_pubkey']!=context['order']['author_pubkey'] or json.loads(before['order_json'])!=context['order'] or json.loads(before['asset_limits_json'])!=context['asset_limits'] or before['remaining_amount']!=context['order']['payload']['amount'] or before['reserved_amount']!=context['accept']['payload']['fill_amount'] or len(before['entries'])!=1 or before['entries'][0]['kind']!='Accept' or json.loads(before['entries'][0]['take_json'])!=context['take'] or json.loads(before['entries'][0]['accept_json'])!=context['accept']:raise ValueError('inventory lost signed reservation')
        if released:
            expected={**before,'reserved_amount':'0','available_amount':before['remaining_amount'],'entries':after['entries']}
            if after!=expected or len(after['entries'])!=2 or after['entries'][0]!=before['entries'][0] or after['entries'][1]['kind']!='Resolution' or json.loads(after['entries'][1]['record_json'])['body']['resolution']!='UnreleasedAborted':raise ValueError('unfunded maker changed amount or acceptance')
        elif after!=before:raise ValueError('funded maker ledger changed')
    except (KeyError,TypeError,IndexError,ValueError) as error:
        raise ValueError('invalid actual READY exit evidence') from error
