"""Native peer funding claims: private journal snapshots never leave this host."""
import json

from checkpoint_matrix import snapshot
from control_creation import exercise as checkpoint_exercise
from relay_transport import Relay


def exercise(root, party, contact, trade, leg, relays, helper, negotiator):
    original=snapshot(party[1]['journal_path'],party[1]['checkpoint_path'])
    deliveries=[]
    for relay in relays:
        page=relay.fetch_private(contact,include_cursors=True)
        matches=[item for item in page['messages'] if item['inner']['message_type']=='FUNDING_NOTICE'
            and item['inner']['payload']['leg']==leg]
        assert matches
        deliveries.append(matches[0])
    assert deliveries[0]['inner']==deliveries[1]['inner']
    relay=Relay(root/f'funding-intake-{leg}.log')
    groups=[]
    try:
        relay.start();relay.publish(outer=deliveries[0]['outer'])
        page=relay.fetch_private(contact,include_cursors=True,limit=1)
        assert len(page['messages'])==1 and page['messages'][0]['inner']==deliveries[0]['inner']
        outer=root/f'funding-intake-{leg}.json';outer.write_text(json.dumps(deliveries[0]['outer']))
        for mode in ['direct','poll','empty']:
            command={'operation':('receive_' if mode=='direct' else 'poll_')+'funding_notice',
                'trade_id':trade,'leg':leg,'outer_path':str(outer),'relay_url':relay.url,
                'expected_cursor':page['messages'][0]['cursor'],'boundary_cursor':page['boundary_cursor'],
                **({'empty_page':True} if mode=='empty' else {})}
            group=checkpoint_exercise(root,party,command,helper,negotiator,
                funded=leg=='second',released=leg=='second')
            group.update({'delivery':page['messages'][0],'mode':mode,'contact':contact,'leg':leg})
            groups.append(group)
    finally:
        relay.stop()
    after=snapshot(party[1]['journal_path'],party[1]['checkpoint_path'])
    assert after==original
    return {'leg':leg,'groups':groups,'native_deliveries':deliveries,
        'source_before_disk':original,'source_after_disk':after}
