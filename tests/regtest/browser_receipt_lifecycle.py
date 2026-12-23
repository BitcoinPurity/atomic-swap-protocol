from browser_receipt_proof import validate_receipt_probe


def validate_receipt_lifecycle(candidates, value, core):
    try:
        if set(value) != {'format','actors'} or value['format'] != 'purity-browser-core-receipt-lifecycle-v1' or set(value['actors']) != {'Initiator','Participant'}:
            raise ValueError('invalid receipt lifecycle parties')
        terms=candidates[0]['context']['accept']['payload']['settlement'];events={};pairs={}
        flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized']
        required={'actor_pubkey','public_event','private_event','peer_public_event_id','pair','counts','default_denials','private_statuses','public_statuses','private_received','public_received','peer_private_count','peer_public_count','public_source_count','fund_uploads_before','fund_uploads_after','funds_state_unchanged','funds_outbox_unchanged','prior_private_preserved','receipt_reuse_unchanged','flags','cold_denials','import_denials'}
        for role,a in value['actors'].items():
            party=('maker' if role=='Initiator' else 'taker') if terms['initiator_party']=='maker' else ('taker' if role=='Initiator' else 'maker')
            if set(a)!=required or a['actor_pubkey']!=terms[party+'_pubkey'] or a['public_event']['author_pubkey']!=a['actor_pubkey']:
                raise ValueError('receipt lifecycle identity or schema mismatch')
            if a['counts']!={k:1 for k in ['private_approvals','public_consents','publication_approvals','private_signatures','public_signatures']} or any(type(v) is not int for v in a['counts'].values()):raise ValueError('extra receipt approval or signature')
            if set(a['default_denials'])!={'private_send','private_receive','public_send','public_receive'} or any(v is not True for v in a['default_denials'].values()):raise ValueError('receipt default grants')
            if a['private_statuses']!=['accepted','accepted'] or a['public_statuses']!=['accepted','accepted'] or a['private_received']!=[1,0] or a['public_received']!=[1,0]:raise ValueError('receipt transport or duplicate mismatch')
            if any(type(a[k]) is not int or a[k]!=v for k,v in [('peer_private_count',1),('peer_public_count',1),('public_source_count',2)]):raise ValueError('receipt history mismatch')
            if type(a['fund_uploads_before']) is not int or a['fund_uploads_before']!=a['fund_uploads_after'] or type(a['fund_uploads_after']) is not int or any(a[k] is not True for k in ['funds_state_unchanged','funds_outbox_unchanged','prior_private_preserved','receipt_reuse_unchanged']):raise ValueError('receipt changed funds or source')
            for field in ['cold_denials','import_denials']:
                if set(a[field])!={'sign','send','receive','pair'} or any(v is not True for v in a[field].values()):raise ValueError('isolated receipt operation enabled')
            if set(a['flags'])!=set(flags) or any(v is not False for v in a['flags'].values()):raise ValueError('receipt authority mismatch')
            public=a['public_event'];private=a['private_event'];pair=a['pair']
            if private['author_pubkey']!=a['actor_pubkey'] or private['protocol']!='purity-swap' or private['message_type']!='RECEIPT_PROPOSE' or private['network_context']!=public['network_context'] or private['payload']!={'trade_id':terms['trade_id'],'agreement_id':candidates[0]['context']['accept']['payload']['agreement_id'],**public['payload']}:raise ValueError('private proposal binding mismatch')
            if pair['format']!='purity-browser-saved-public-receipt-pair-v1' or pair['local_author_pubkey']!=a['actor_pubkey'] or any(pair[k] is not False for k in flags):raise ValueError('pair claim granted authority')
            events[party]=public;pairs[party]=pair
        if events['maker']['event_id']==events['taker']['event_id']:raise ValueError('duplicate public receipt author')
        for role,a in value['actors'].items():
            own='maker' if a['actor_pubkey']==terms['maker_pubkey'] else 'taker';other='taker' if own=='maker' else 'maker'
            if a['peer_public_event_id']!=events[other]['event_id']:raise ValueError('wrong peer receipt')
            pair=a['pair'];proof={k:v for k,v in pair.items() if k not in ['maker_event_id','taker_event_id']};proof.update(format='purity-browser-current-receipt-proof-v1',local_author_pubkey=terms['maker_pubkey'])
            normal_pair={**proof,'format':'purity-browser-current-receipt-pair-v1','maker_event_id':pair['maker_event_id'],'taker_event_id':pair['taker_event_id']}
            validate_receipt_probe(candidates,{'format':'purity-browser-core-current-receipt-v1','unchanged':True,'network_uploads':0,'proof':proof,'pair':normal_pair,'signed_events':[events['maker'],events['taker']]},core)
    except (KeyError,TypeError,IndexError,ValueError) as error:
        raise ValueError('invalid actual browser receipt lifecycle evidence') from error
