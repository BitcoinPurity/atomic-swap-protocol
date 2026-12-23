from urllib.parse import urlsplit


def validate_browser_tls_result(fixture,value):
    try:
        tls=fixture['browser_swap_case']['tls'] if 'browser_swap_case' in fixture else fixture['tls'];hosts=['api.purity.org','matcher.purity.org','orders.purity.org','swap.purity.org']
        if set(value)!={'format','normal_verification','secure_context','frontend','https_chain_endpoints','wss_relay_endpoints','security','actors','recovery_contexts'} or value['format']!='purity-browser-normal-tls-v1' or value['normal_verification'] is not True or value['secure_context'] is not True:raise ValueError('normal TLS missing')
        if value['frontend']!=tls['frontend'] or value['https_chain_endpoints']!=tls['chains'] or value['wss_relay_endpoints']!=tls['relays'] or len(set(tls['chains']))!=2 or len(set(tls['relays']))!=2 or [c['config']['endpoint'] for c in fixture['chains']]!=tls['chains']:raise ValueError('TLS endpoints changed or collapsed')
        faults=tls.get('fault_relays',[])
        if tls.get('ready_exit',False) is True and (len(set(faults))!=2 or set(faults)&set(tls['relays'])) or tls.get('ready_exit',False) is not True and faults:raise ValueError('invalid controlled loss relays')
        for raw,scheme in [(tls['frontend'],'https'),*[(e,'https') for e in tls['chains']],*[(e,'wss') for e in tls['relays']+faults]]:
            url=urlsplit(raw)
            if url.scheme!=scheme or url.hostname!='127.0.0.1' or not url.port or url.username or url.password or url.query or url.fragment:raise ValueError('invalid independent TLS fixture endpoint')
        security=value['security']
        if set(security)!={'issuer','protocol','subjectName'} or security['issuer']!='Purity isolated browser test CA' or security['subjectName']!='localhost' or security['protocol'] not in ['TLS 1.2','TLS 1.3']:raise ValueError('unverified frontend security')
        origins=sorted([tls['frontend'],*[e.removesuffix('/v1/query') for e in tls['chains']]])
        fee_only=tls.get('fee_only',False) is True
        roles={'Initiator'} if fee_only else {'Initiator','Participant'}
        if set(value['actors'])!=roles or set(value['recovery_contexts'])!=roles:raise ValueError('missing actor network evidence')
        for role,actor,is_recovery in [(r,a,False) for r,a in value['actors'].items()]+[(r,a,True) for r,a in value['recovery_contexts'].items()]:
            if set(actor)!={'blocked_http_hosts','blocked_ws_hosts','allowed_http_origins','allowed_ws_urls','unexpected_egress'} or actor['blocked_http_hosts']!=hosts or actor['blocked_ws_hosts']!=hosts or actor['allowed_http_origins']!=origins or actor['allowed_ws_urls']!=([] if is_recovery or fee_only else sorted(tls['relays']+(faults if role=='Initiator' else []))) or type(actor['unexpected_egress']) is not int or actor['unexpected_egress']!=0:raise ValueError('official service or unintended egress permitted')
    except (KeyError,TypeError,ValueError) as error:
        raise ValueError('invalid actual browser TLS evidence') from error
