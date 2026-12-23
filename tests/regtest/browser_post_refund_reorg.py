"""Public structural checks for double-refund recovery after inventory release."""
import re


def validate_post_refund_reorg(fixture,baseline,result,core):
    try:
        terms=fixture['candidates'][0]['context']['accept']['payload']['settlement'];ledger=baseline['inventory_result']['ledger_json'];maker='Initiator' if terms['initiator_party']=='maker' else 'Participant'
        if fixture['post_refund_reorg'] is not True or result['format']!='purity-browser-post-refund-reorg-v1' or result['ledger_json']!=ledger or set(result['actors'])!={'Initiator','Participant'}:raise ValueError('detached post-refund inventory')
        if set(core['targets'])!={'first','second'} or set(core['refunds'])!={'first','second'}:raise ValueError('incomplete two-chain refund recovery')
        for i,(role,n) in enumerate([('Initiator','first'),('Participant','second')]):
            a=result['actors'][role];leg=terms[n];fund=fixture['candidates'][i]['core']['txid'];target=core['targets'][n];refund=core['refunds'][n];checkpoint={'format':'purity-browser-inventory-checkpoint-v1','ledger_json':ledger} if role==maker else None
            if a['leg']!=n or a['cold_initial'] is not True or a['checkpoint']!=checkpoint or a['source_checkpoint']!=checkpoint or a['state']!=a['source_state'] or a['state']['role']!=role or a['state']['recovery_only'] is not True or any(type(v) is not bool for k,v in a['state'].items() if k!='role') or any(a[k] is not True for k in ['old_material_preserved','outbox_preserved']) or a['public_secret'] is not False:raise ValueError('refund rewrites accounting, secret or isolation')
            if target['removed_block']!=baseline[role+'Refund']['block_hash'] or target['removed_depth']!='1' or target['funding_txid']!=fund or int(target['funding_confirmations'])<1 or target['pool_empty'] is not True or target['locktime']!=leg['refund_locktime'] or int(target['tip_mtp'])<=int(leg['refund_locktime']):raise ValueError('original refund target is not positively available and MTP mature')
            if any(refund[k]!=v for k,v in {'input_txid':fund,'input_vout':'0','output_script':leg['refund_script'],'output_amount':str(int(leg['amount'])-2000),'fee_sat':'2000','locktime':leg['refund_locktime'],'sequence':'4294967293','confirmations':'1'}.items()):raise ValueError('Core refund does not match original agreement')
            c=a['candidate'];record=c['body']['record'];review=c['body']['review'];plan=review['plan']
            if c['txid']!=refund['txid'] or c['raw_hex']!=refund['raw_hex'] or not re.fullmatch('[0-9a-f]{64}',c['context']) or any(record[k]!=v for k,v in {'txid':refund['txid'],'wtxid':refund['wtxid'],'fee_sat':'2000'}.items()) or review['leg']!=n or plan['frozen_funding_txid']!=fund or plan['tip_mtp']!=target['tip_mtp'] or plan['refund_locktime']!=leg['refund_locktime'] or a['confirmed']!=refund:raise ValueError('candidate does not bind current exact refund')
            if a['attempt_candidate_context']!=c['context'] or not re.fullmatch('[0-9a-f]{64}',a['dispatch_context']) or a['delivery_attempt_context']!=a['dispatch_context'] or a['outcome']!={'state':'accepted','txid':refund['txid']} or a['approvals']!=['STAGE_EMERGENCY_REFUND','BROADCAST_EMERGENCY_REFUND'] or a['raw_uploads']!=['funding_preflight','broadcast'] or not a['query_legs'] or any(v!=n for v in a['query_legs']) or any(type(a[k]) is not int or a[k]!=1 for k in ['signatures','new_candidates','new_attempts','new_deliveries']):raise ValueError('refund lacks fresh own-chain approval, signer or durable upload')
            w=a['watch'];old=a['source_watch']
            if not isinstance(w['round'],str) or not re.fullmatch('(0|[1-9][0-9]{0,19})',w['round']) or int(w['round'])>0xffffffffffffffff or int(w['round'])<=int(old['round']):raise ValueError('post-inventory observation stopped')
            for name in ['first','second']:
                v=w['legs'][name]
                if any(v[k]!=x for k,x in core['final'][name].items()) or v['reorg_seen'] is not True or v['error'] is not None or any(type(v[k]) is not int or v[k]<1 for k in ['known_output_count','known_spend_count']):raise ValueError('reorg history or final two-chain watch missing')
    except (KeyError,IndexError,TypeError) as error:
        raise ValueError('malformed post-refund reorg transcript') from error
