"""Native READY creation from local Electrum indexes without fixture READY events."""
import argparse
from contextlib import ExitStack
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

from durable_agent_process import call
from electrum_fixture import ElectrumFixture
from refund_dispatch import spend_fixture
from relay_transport import Relay

FUNDING_OPERATIONS = ('funding_notice_preparations','funding_preparations','funding_queues',
    'refund_preparations','cancel_preparations','first_redeem_preparations','second_redeem_preparations',
    'funding_dispatches','refund_dispatches','cancel_dispatches','first_redeem_dispatches','second_redeem_dispatches')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--reverse',action='store_true');parser.add_argument('--abort',action='store_true');parser.add_argument('--report',required=True)
    parser.add_argument('--agent',default='target/debug/purity_swap_regtest_agent')
    parser.add_argument('--spend-helper',default='target/debug/examples/regtest_observed_spend')
    args=parser.parse_args();old=os.environ.get('PURITY_REGTEST_EVENTS_PATH')
    with tempfile.TemporaryDirectory(prefix='purity-native-ready-') as tmp, ExitStack() as stack:
        root=Path(tmp);clock=int(time.time())
        chains={name:stack.enter_context(ElectrumFixture(name,root,clock,marker))
                for marker,name in enumerate(('bitcoin','purity'),91)}
        try:
            anchor=clock-1;vectors=root/'vectors';vectors.mkdir()
            env={**os.environ,'PURITY_REGTEST_ANCHOR_UTC':str(anchor),'PURITY_VECTOR_OUTPUT_DIR':str(vectors),
                'PURITY_REGTEST_PROFILE_DIR':str(root),'PURITY_REGTEST_REVERSE_LEGS':'1' if args.reverse else '0'}
            env.pop('PURITY_REGTEST_BUY_ORDER',None)
            subprocess.run(['node','tools/generate_vectors.mjs'],env=env,check=True,capture_output=True)
            os.environ['PURITY_REGTEST_EVENTS_PATH']=str(vectors/'events.json')
            events=json.loads((vectors/'events.json').read_text());trade=events[2]['event']['payload']['trade_id']
            # Any accidental dependence on fixture READY must fail.
            events[6]=None;events[7]=None;(vectors/'events.json').write_text(json.dumps(events))
            context=json.loads((vectors/'context.json').read_text())
            for name,asset in context['assets'].items():(root/f'{name}-asset.json').write_text(json.dumps(asset['asset']))
            key=root/'journal.key';key.write_bytes(bytes([42])*32);key.chmod(0o600)
            relays=[Relay(root/f'relay-{i}.log') for i in range(2)]
            for relay in relays:
                relay.start()
                stack.callback(relay.stop)
            parties=[]
            for scalar in [1,2]:
                party=root/f'party-{scalar}';party.mkdir()
                identity=party/'identity.key';identity.write_bytes(bytes(31)+bytes([scalar]));identity.chmod(0o600)
                mailbox=party/'mailbox.key';mailbox.write_bytes(bytes(31)+bytes([20+scalar]));mailbox.chmod(0o600)
                packet={'journal_path':str(party/'journal.sqlite'),'checkpoint_path':str(party/'checkpoint.sqlite'),'observed_at_utc':int(time.time()),'verification_at_utc':anchor+1,'refund':False}
                seeded=spend_fixture(args.spend_helper,{**packet,'operation':'seed_agreement_draft'});assert seeded['event'] is None and seeded['revision']==1,seeded
                config={'config_version':'1',**{field:packet[field] for field in ['journal_path','checkpoint_path']},'journal_key_path':str(key),'base_asset_profile_path':str(root/'purity-asset.json'),'quote_asset_profile_path':str(root/'bitcoin-asset.json'),'base_dust_sat':546,'quote_dust_sat':546,'max_blocks':128,'interval_ms':100,
                    **{name:chain.connection for name,chain in chains.items()}}
                path=party/'agent.json';path.write_text(json.dumps(config));default=call(args.agent,path)
                assert default['ready_preparations']==[] and default['relay_outbox']==[],default
                assert spend_fixture(args.spend_helper,{**packet,'operation':'inspect_local_ready'})['event'] is None
                config['relay_inbox']=[{'trade_id':trade,'relay_urls':[relay.url for relay in relays],'key_path':str(mailbox),'max_events':64}]
                config['relay_outbox']=[{'trade_id':trade,'relay_urls':[relay.url for relay in relays],'identity_key_path':str(identity),'ready_lifetime_seconds':3600}]
                path.write_text(json.dumps(config));prepared=call(args.agent,path)
                assert prepared['ready_preparations']==[{'trade_id':trade,'status':'prepared'}],prepared
                assert prepared['relay_outbox'][0]['status']['status']=='not_ready' and prepared['relay_outbox'][0]['status']['attempts']==0,prepared
                saved=spend_fixture(args.spend_helper,{**packet,'operation':'inspect_local_ready'})
                assert saved['pending'] and saved['event']['author_pubkey']==events[scalar-1]['event']['author_pubkey'],saved
                assert int(saved['event']['expires_at'])==int(saved['event']['created_at'])+3600,saved
                assert not saved['own_frozen'] and not saved['funding_released'],saved
                for leg in ['first','second']:assert saved['watch_plan'][leg]['from_height']=='0',saved
                for cap in saved['event']['payload']['capabilities']:
                    assert cap['mempool'] is False and cap['history']=='block-hint' and cap['rbf']=='Unknown',cap
                parties.append({'scalar':scalar,'packet':packet,'config':config,'path':path,'default':default,'prepared':prepared,'saved':saved})
            for party in parties:
                contact=events[2-party['scalar']]['event']['payload']['contact']
                assert all(not relay.fetch_private(contact) for relay in relays)
            evidence=[]
            for party in parties:
                saved=party['saved'];config=party['config'];path=party['path']
                path.write_text(json.dumps({**config,'relay_outbox':None}))
                withdrawn=call(args.agent,path);assert withdrawn['relay_outbox']==[] and withdrawn['ready_preparations']==[],withdrawn
                path.write_text(json.dumps(config));sent=call(args.agent,path)
                assert sent['ready_preparations']==[{'trade_id':trade,'status':'already_prepared'}],sent
                assert sent['relay_outbox'][0]['status']=={'message_type':'READY','status':'transport_accepted','attempts':2,'accepted_relays':2},sent
                contact=events[2-party['scalar']]['event']['payload']['contact']
                deliveries=[relay.fetch_private(contact) for relay in relays]
                assert deliveries[0]==deliveries[1] and all(len(items)==1 and items[0]['inner']==saved['event'] for items in deliveries),deliveries
                evidence.append({'scalar':party['scalar'],'default':party['default'],'prepared':party['prepared'],'saved':saved,'withdrawn':withdrawn,'sent':sent,'deliveries':deliveries})
            for party,entry in zip(parties,evidence):
                received=call(args.agent,party['path']);repeated=call(args.agent,party['path'])
                final=spend_fixture(args.spend_helper,{**party['packet'],'operation':'inspect_local_ready'})
                peer=parties[2-party['scalar']]['saved']['event']
                assert final['event']==party['saved']['event'] and final['peer_ready_event_id']==peer['event_id'] and not final['pending'],final
                assert repeated['ready_preparations']==[{'trade_id':trade,'status':'already_prepared'}] and repeated['relay_outbox'][0]['status']['status']=='no_pending',repeated
                assert not final['own_frozen'] and not final['funding_released'],final
                for cycle in [party['prepared'],entry['withdrawn'],entry['sent'],received,repeated]:
                    assert all(not cycle[field] for field in FUNDING_OPERATIONS),cycle
                entry.update({'received':received,'repeated':repeated,'final':final})
            abort_evidence=[]
            if args.abort:
                for party in parties:
                    state=spend_fixture(args.spend_helper,{**party['packet'],'operation':'inspect_local_ready'})
                    assert state['local_abort_event'] is None and state['local_abort_ack_event'] is None,state
                    grant=party['config']['relay_outbox'][0]
                    grant['abort']={'phase':'NEGOTIATED','reason_code':'USER_ABORT','lifetime_seconds':3600}
                    grant['abort_ack_lifetime_seconds']=3600
                    party['path'].write_text(json.dumps(party['config']))
                    prepared=call(args.agent,party['path'])
                    assert prepared['control_preparations']==[{'trade_id':trade,'message_type':'ABORT','status':'prepared'},{'trade_id':trade,'message_type':'ABORT_ACK','status':'no_peer_abort'}],prepared
                    assert all(item['status']['attempts']==0 for item in prepared['relay_outbox']),prepared
                    saved=spend_fixture(args.spend_helper,{**party['packet'],'operation':'inspect_local_ready'})
                    abort=saved['local_abort_event'];assert abort['payload']['known_transactions']==[] and abort['author_pubkey']==party['saved']['event']['author_pubkey'],saved
                    assert saved['watch_plan']==party['saved']['watch_plan'] and not saved['own_frozen'] and not saved['funding_released'],saved
                    party['path'].write_text(json.dumps({**party['config'],'relay_outbox':None}))
                    withdrawn=call(args.agent,party['path']);assert withdrawn['control_preparations']==[] and withdrawn['relay_outbox']==[],withdrawn
                    assert spend_fixture(args.spend_helper,{**party['packet'],'operation':'inspect_local_ready'})['local_abort_event']==abort
                    party['path'].write_text(json.dumps(party['config']))
                    abort_evidence.append({'scalar':party['scalar'],'prepared':prepared,'saved':saved,'withdrawn':withdrawn})
                for party,entry in zip(parties,abort_evidence):
                    sent=call(args.agent,party['path']);assert any(item['status']=={'message_type':'ABORT','status':'transport_accepted','attempts':2,'accepted_relays':2} for item in sent['relay_outbox']),sent
                    contact=events[2-party['scalar']]['event']['payload']['contact']
                    deliveries=[relay.fetch_private(contact) for relay in relays]
                    assert deliveries[0]==deliveries[1],deliveries
                    assert all(any(row['inner']==entry['saved']['local_abort_event'] for row in rows) for rows in deliveries),deliveries
                    entry.update({'sent':sent,'abort_deliveries':deliveries})
                for party,entry in zip(parties,abort_evidence):
                    received=call(args.agent,party['path'])
                    saved=spend_fixture(args.spend_helper,{**party['packet'],'operation':'inspect_local_ready'})
                    peer_abort=abort_evidence[2-party['scalar']]['saved']['local_abort_event']
                    assert saved['peer_abort_event']==peer_abort,saved
                    ack=saved['local_abort_ack_event'];assert ack['payload']['abort_id']==peer_abort['event_id'] and ack['payload']['stopped_actions']==[],saved
                    if any(item['message_type']=='ABORT_ACK' and item['status']=='prepared' for item in received['control_preparations']):
                        assert all(item['status'].get('message_type')!='ABORT_ACK' or item['status'].get('attempts',0)==0 for item in received['relay_outbox']),received
                    entry.update({'received':received,'ack_saved':saved})
                for party,entry in zip(parties,abort_evidence):
                    sent_ack=call(args.agent,party['path'])
                    contact=events[2-party['scalar']]['event']['payload']['contact']
                    deliveries=[relay.fetch_private(contact) for relay in relays]
                    assert deliveries[0]==deliveries[1] and all(any(row['inner']==entry['ack_saved']['local_abort_ack_event'] for row in rows) for rows in deliveries),deliveries
                    entry.update({'sent_ack':sent_ack,'ack_deliveries':deliveries})
                for party,entry in zip(parties,abort_evidence):
                    final_cycle=call(args.agent,party['path']);final=spend_fixture(args.spend_helper,{**party['packet'],'operation':'inspect_local_ready'})
                    assert final['local_abort_event']==entry['saved']['local_abort_event'] and final['local_abort_ack_event']==entry['ack_saved']['local_abort_ack_event'],final
                    assert final['peer_abort_ack_event']['payload']['abort_id']==final['local_abort_event']['event_id'] and final['control_pending']==[False,False],final
                    assert final['watch_plan']==party['saved']['watch_plan'] and not final['own_frozen'] and not final['funding_released'],final
                    restore={'recovery_path':str(party['path'].parent/'restored.sqlite'),'recovery_checkpoint_path':str(party['path'].parent/'restored-checkpoint.sqlite')}
                    recovered=spend_fixture(args.spend_helper,{**party['packet'],**restore,'operation':'restore_ready_control'})
                    assert recovered['recovery_only'] and recovered['outbox_empty'] and recovered['local_abort_event']==final['local_abort_event'] and recovered['local_abort_ack_event']==final['local_abort_ack_event'],recovered
                    restore_config={**party['config'],'journal_path':restore['recovery_path'],'checkpoint_path':restore['recovery_checkpoint_path']};restore_path=party['path'].parent/'restored.json';restore_path.write_text(json.dumps(restore_config))
                    recovery_cycle=call(args.agent,restore_path)
                    assert all(item['status']=='isolated' for item in recovery_cycle['control_preparations']) and all(item['status'].get('attempts',0)==0 for item in recovery_cycle['relay_outbox']),recovery_cycle
                    assert all(not final_cycle[field] for field in FUNDING_OPERATIONS),final_cycle
                    entry.update({'final_cycle':final_cycle,'final':final,'recovered':recovered,'recovery_cycle':recovery_cycle})
            assert all(chain.broadcast_calls==0 for chain in chains.values())
            report={'status':'passed','source':'electrum','reverse':args.reverse,'fixture_ready_events_removed':True,'native_abort_ack_enabled':args.abort,'abort_evidence':abort_evidence,'trade_id':trade,'parties':evidence,'broadcast_calls':0,
                'scope_limits':'Optional native both-role ABORT/ACK creation, withdrawal, dual-relay delivery, exact peer acknowledgement and recovery-only refusal. No funding in these trades. Actual native READY generation/watch installation, withdrawal, dual-relay PRIVATE fanout and both-role receipt with fixture READY rows removed. ORDER/TAKE/ACCEPT are public fixtures. Separate once processes, not all native-agent crashes or full funding/settlement lifecycle. Regtest only.'}
            path=Path(args.report);path.parent.mkdir(parents=True,exist_ok=True)
            path.write_text(json.dumps(report,indent=2)+'\n');print(json.dumps({'status':'passed','source':'electrum','reverse':args.reverse,'abort':args.abort}))
        finally:
            if old is None:os.environ.pop('PURITY_REGTEST_EVENTS_PATH',None)
            else:os.environ['PURITY_REGTEST_EVENTS_PATH']=old


if __name__=='__main__':main()
