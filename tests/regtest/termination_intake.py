"""Native ABORT/ACK checkpoint copies for creation, transport and intake."""
import json
from pathlib import Path
import subprocess

from checkpoint_matrix import snapshot
from control_creation import exercise as checkpoint_exercise
from control_checkpoint import exercise as outgoing_exercise
from durable_agent_process import call
from relay_transport import Relay


def exercise(root, parties, order, take, trade, kind, relays, helper, negotiator, agent, checkpoint_helper=None, nodes=None):
    evidence=[];configs=[];groups=[];creation=[];outgoing=[]
    def create(party, message_type):
        if checkpoint_helper and message_type==kind:
            command={'operation':message_type.lower(),'trade_id':trade,'lifetime_seconds':3600}
            if message_type=='ABORT':command.update({'phase':'NEGOTIATED','reason_code':'USER_ABORT'})
            creation.append(checkpoint_exercise(root,party,command,helper,negotiator))
    def dispatch(party, local):
        if checkpoint_helper and local['message_type']==kind:
            contact=take['payload']['contact'] if party==parties[0] else order['payload']['contact']
            outgoing.append(outgoing_exercise(root,party,trade,local,contact,checkpoint_helper,negotiator))
        if nodes is not None and local['message_type']==kind:
            from native_ready_dispatch import exercise as native_exercise
            contact=take['payload']['contact'] if party==parties[0] else order['payload']['contact']
            config=json.loads((party[0]/'agent.json').read_text())
            groups.append(native_exercise(root,party,trade,local,contact,config,agent,nodes))
    def event(party, message_type, receiving=False):
        _,config,_=party
        packet={key:config[key] for key in ['journal_path','checkpoint_path','order_path']}
        packet.update({'message_type':message_type,'trade_id':trade,'storage_id':trade,'operation':'inspect',
            'receive_mode':receiving,'public_fixture_journal_key_byte':Path(config['journal_key_path']).read_bytes()[0]})
        result=subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps(packet),capture_output=True,text=True,timeout=90)
        assert result.returncode==0,result.stderr
        return json.loads(result.stdout)['event']
    for party in parties:
        config=json.loads((party[0]/'agent.json').read_text())
        grant=config['relay_outbox'][0];grant['abort']={'phase':'NEGOTIATED','reason_code':'USER_ABORT','lifetime_seconds':3600}
        if kind=='ABORT_ACK' and not checkpoint_helper:grant['abort_ack_lifetime_seconds']=3600
        path=party[0]/'termination.json';path.write_text(json.dumps({**config,'relay_inbox':None}))
        create(party,'ABORT')
        prepared=call(agent,path)
        assert any(item['message_type']=='ABORT' and item['status']=='prepared' for item in prepared['control_preparations']),prepared
        local=event(party,'ABORT');assert local and local['payload']['known_transactions']==[]
        dispatch(party,local)
        configs.append((config,path))
        evidence.append({'key_byte':Path(party[1]['journal_key_path']).read_bytes()[0],'local_abort':local,'abort_prepared':prepared})
    for party,(_,path),entry in zip(parties,configs,evidence):
        sent=call(agent,path)
        assert any(item['status'].get('message_type')=='ABORT' and item['status']['accepted_relays']==2 for item in sent['relay_outbox']),sent
        entry['abort_sent']=sent
    if kind=='ABORT_ACK':
        for party,(config,path),entry in zip(parties,configs,evidence):
            path.write_text(json.dumps(config));received=call(agent,path)
            if checkpoint_helper:
                assert event(party,'ABORT',True)==evidence[1-parties.index(party)]['local_abort']
                assert event(party,'ABORT_ACK') is None
                entry['peer_abort_received']=received
                create(party,'ABORT_ACK')
                config['relay_outbox'][0]['abort_ack_lifetime_seconds']=3600
                path.write_text(json.dumps({**config,'relay_inbox':None}));received=call(agent,path)
            assert any(item['message_type']=='ABORT_ACK' and item['status']=='prepared' for item in received['control_preparations']),received
            peer_abort=event(party,'ABORT',True)
            assert peer_abort==evidence[1-parties.index(party)]['local_abort']
            ack=event(party,'ABORT_ACK');assert ack['payload']['abort_id']==peer_abort['event_id'] and ack['payload']['stopped_actions']==[]
            dispatch(party,ack)
            entry.update({'ack_prepared':received,'local_abort_ack':ack})
        for party,(config,path),entry in zip(parties,configs,evidence):
            path.write_text(json.dumps({**config,'relay_inbox':None}));sent=call(agent,path)
            assert any(item['status'].get('message_type')=='ABORT_ACK' and item['status']['accepted_relays']==2 for item in sent['relay_outbox']),sent
            entry['ack_sent']=sent
    for party in ([] if checkpoint_helper or nodes is not None else parties):
        peer=evidence[1-parties.index(party)]['local_abort' if kind=='ABORT' else 'local_abort_ack']
        contact=order['payload']['contact'] if party==parties[0] else take['payload']['contact']
        page=relays[0].fetch_private(contact,include_cursors=True)
        delivery=next(item for item in page['messages'] if item['inner']==peer)
        relay=Relay(root/f'peer-{kind}-{parties.index(party)}.log')
        try:
            relay.start();relay.publish(outer=delivery['outer'])
            page=relay.fetch_private(contact,include_cursors=True,limit=1)
            assert len(page['messages'])==1 and page['messages'][0]['inner']==peer
            outer_path=root/f'peer-{kind}-{parties.index(party)}.json';outer_path.write_text(json.dumps(delivery['outer']))
            for mode in ['direct','poll','empty']:
                command={'operation':('receive_' if mode=='direct' else 'poll_')+kind.lower(),'trade_id':trade,
                    'outer_path':str(outer_path),'relay_url':relay.url,'expected_cursor':page['messages'][0]['cursor'],
                    'boundary_cursor':page['boundary_cursor'],**({'empty_page':True} if mode=='empty' else {})}
                group=checkpoint_exercise(root,party,command,helper,negotiator)
                group.update({'delivery':page['messages'][0],'mode':mode,'contact':contact});groups.append(group)
        finally:relay.stop()
    for party,(config,path),entry in zip(parties,configs,evidence):
        path.write_text(json.dumps(config));received=call(agent,path)
        peer=event(party,kind,True)
        assert peer==evidence[1-parties.index(party)]['local_abort' if kind=='ABORT' else 'local_abort_ack']
        entry.update({'final_cycle':received,'peer_event':peer,'final_disk':snapshot(party[1]['journal_path'],party[1]['checkpoint_path'])})
        for field in ['funding_notice_preparations','refund_preparations','cancel_preparations','funding_queues','first_redeem_preparations','second_redeem_preparations']:
            assert received[field]==[],(field,received)
    return ({'creation':creation,'dispatch':outgoing} if checkpoint_helper else groups),evidence
