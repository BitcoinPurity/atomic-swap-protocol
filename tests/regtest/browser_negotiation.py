import json
import re


def validate_browser_negotiation(context,value,core,*,first_funding_only=False):
    try:
        if set(value)!={'format','order_id','take_id','accept_id','trade_id','agreement_id','discovery','actors'} or value['format']!='purity-browser-core-negotiation-v1':raise ValueError('invalid negotiation schema')
        accept=context['accept']['payload'];terms=accept['settlement']
        expected={'order_id':context['order']['event_id'],'take_id':context['take']['event_id'],'accept_id':context['accept']['event_id'],'trade_id':accept['trade_id'],'agreement_id':accept['agreement_id']}
        if any(value[k]!=v for k,v in expected.items()):raise ValueError('negotiation ID mismatch')
        if value['discovery']!={'maker_relays':2,'taker_relays':2,'order_seen':True} or any(type(value['discovery'][k]) is not int for k in ['maker_relays','taker_relays']):raise ValueError('order discovery incomplete')
        if set(value['actors'])!={'maker','taker'}:raise ValueError('missing negotiation actor')
        keys={'actor_pubkey','source_id','role','context_json','ready_before','funding_before','secret_exposure_before','recovery_only_before','private_transport','peer_received','binding_preserved','ready_delivery','ready_received','funding_notice_delivery','funding_notice_received','peer_ready','peer_notice_txid'}
        for party,a in value['actors'].items():
            own=context['order' if party=='maker' else 'take'];role='Initiator' if terms['initiator_party']==party else 'Participant';peer='secondFunding' if role=='Initiator' else 'firstFunding'
            if set(a)!=keys or a['actor_pubkey']!=own['author_pubkey'] or a['source_id']!=own['event_id'] or a['role']!=role or a['peer_notice_txid']!=(None if first_funding_only and role=='Initiator' else core[peer]['txid']):raise ValueError('negotiated source or peer funding mismatch')
            bound=json.loads(a['context_json'])
            if set(bound)!=set(context) or any(bound[k]!=v for k,v in context.items() if k!='now_utc') or not isinstance(bound['now_utc'],str) or not re.fullmatch('0|[1-9][0-9]{0,19}',bound['now_utc']) or not int(context['now_utc'])<=int(bound['now_utc'])<int(accept['reservation_deadline']) or int(bound['now_utc'])>0xffffffffffffffff:raise ValueError('negotiated context changed signed fields or creation time')
            if any(a[k] is not False for k in ['ready_before','funding_before','secret_exposure_before','recovery_only_before']) or any(a[k] is not True for k in ['binding_preserved','peer_ready']):raise ValueError('negotiation conferred action permission')
            if any(a[k]!=['accepted','accepted'] for k in ['private_transport','ready_delivery']) or any(a[k]!=[1,0] for k in ['peer_received','ready_received']) or a['funding_notice_delivery']!=([] if first_funding_only and role=='Participant' else ['accepted','accepted']) or a['funding_notice_received']!=([] if first_funding_only and role=='Initiator' else [1,0]):raise ValueError('negotiation transport incomplete')
    except (KeyError,TypeError,ValueError) as error:
        raise ValueError('invalid actual browser negotiation evidence') from error
