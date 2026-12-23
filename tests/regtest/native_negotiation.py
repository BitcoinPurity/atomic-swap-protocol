"""Native signed negotiation and READY using isolated Electrum indexes and real relays."""
import argparse
from contextlib import ExitStack
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from durable_agent_process import call
from electrum_fixture import ElectrumFixture
from relay_transport import Relay


def negotiate(binary, path, config, command):
    path.write_text(json.dumps({**config, 'command': command}))
    result = subprocess.run([binary, '--config', str(path)], text=True,
                            capture_output=True, timeout=40, check=True)
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--native-dispatch', action='store_true')
    parser.add_argument('--native-ready-dispatch', action='store_true')
    parser.add_argument('--native-termination-dispatch', choices=['ABORT','ABORT_ACK'])
    parser.add_argument('--keep-failure', action='store_true')
    parser.add_argument('--checkpoint-controls', action='store_true')
    parser.add_argument('--checkpoint-helper', default='target/debug/examples/regtest_control_checkpoint')
    parser.add_argument('--checkpoint-creation', action='store_true')
    parser.add_argument('--creation-helper', default='target/debug/examples/regtest_control_creation')
    parser.add_argument('--checkpoint-intake', action='store_true')
    parser.add_argument('--checkpoint-inbox', action='store_true')
    parser.add_argument('--checkpoint-empty-inbox', action='store_true')
    parser.add_argument('--relay-pagination', action='store_true')
    parser.add_argument('--checkpoint-peer-ready', action='store_true')
    parser.add_argument('--checkpoint-peer-termination', choices=['ABORT','ABORT_ACK'])
    parser.add_argument('--checkpoint-termination-controls', choices=['ABORT','ABORT_ACK'])
    parser.add_argument('--report', required=True)
    parser.add_argument('--negotiator', default='target/debug/purity_swap_regtest_negotiator')
    parser.add_argument('--agent', default='target/debug/purity_swap_regtest_agent')
    args = parser.parse_args()
    if args.native_termination_dispatch and any([args.native_dispatch,args.native_ready_dispatch,
        args.checkpoint_controls,args.checkpoint_creation,args.checkpoint_intake,args.checkpoint_inbox,
        args.checkpoint_empty_inbox,args.relay_pagination,args.checkpoint_peer_ready,
        args.checkpoint_peer_termination,args.checkpoint_termination_controls]):
        parser.error('--native-termination-dispatch must run separately from other dispatch/checkpoint modes')
    if args.native_ready_dispatch and any([args.native_dispatch,args.checkpoint_controls,args.checkpoint_creation,
        args.checkpoint_intake,args.checkpoint_inbox,args.checkpoint_empty_inbox,args.relay_pagination,
        args.checkpoint_peer_ready,args.checkpoint_peer_termination,args.checkpoint_termination_controls]):
        parser.error('--native-ready-dispatch must run separately from other dispatch/checkpoint modes')
    if args.native_dispatch and any([args.checkpoint_controls,args.checkpoint_creation,
        args.checkpoint_intake,args.checkpoint_inbox,args.checkpoint_empty_inbox,args.relay_pagination,
        args.checkpoint_peer_ready,args.checkpoint_peer_termination,args.checkpoint_termination_controls]):
        parser.error('--native-dispatch must run separately from checkpoint modes')
    tmp=tempfile.mkdtemp(prefix='purity-native-negotiation-')
    completed=False
    try:
        root = Path(tmp)
        with ExitStack() as stack:
            clock = int(time.time())
            chains = {name:stack.enter_context(ElectrumFixture(name,root,clock,marker))
                      for marker,name in enumerate(('bitcoin','purity'),101)}
            vectors = root/'vectors'
            vectors.mkdir()
            anchor = int(time.time())-1
            env = {**os.environ, 'PURITY_REGTEST_ANCHOR_UTC': str(anchor),
                   'PURITY_VECTOR_OUTPUT_DIR': str(vectors),
                   'PURITY_REGTEST_PROFILE_DIR': str(root),
                   'PURITY_REGTEST_REVERSE_LEGS': '1' if args.reverse else '0'}
            env.pop('PURITY_REGTEST_BUY_ORDER', None)
            subprocess.run(['node', 'tools/generate_vectors.mjs'], env=env, check=True, capture_output=True)
            events = json.loads((vectors/'events.json').read_text())
            order = events[0]['event']
            proposal = events[1]['event']['payload'].copy()
            for field in ['order_id', 'base_amount', 'quote_amount']:
                del proposal[field]
            terms = events[2]['event']['payload']['settlement'].copy()
            for field in ['trade_id', 'order_id', 'take_id', 'context', 'maker_pubkey', 'taker_pubkey']:
                del terms[field]
            reservation = int(events[2]['event']['payload']['reservation_deadline'])
            # The executable must create its own TAKE/ACCEPT and both READYs.
            for index in [1, 2, 6, 7]:
                events[index] = None
            (vectors/'events.json').write_text(json.dumps(events))
            (root/'order.json').write_text(json.dumps(order))
            (root/'proposal.json').write_text(json.dumps(proposal))
            (root/'terms.json').write_text(json.dumps(terms))
            context = json.loads((vectors/'context.json').read_text())
            for name, asset in context['assets'].items():
                (root/f'{name}-asset.json').write_text(json.dumps(asset['asset']))
            relays = [Relay(root/f'relay-{i}.log') for i in range(2)]
            for relay in relays:
                relay.start()
                stack.callback(relay.stop)
            urls = ['ws://127.0.0.1:1/ws', *[r.url for r in relays]]
            parties = []
            for scalar in [1, 2]:
                party = root/f'party-{scalar}'
                party.mkdir()
                for name, key in [('journal', bytes([40+scalar])*32),
                                  ('identity', bytes(31)+bytes([scalar])),
                                  ('mailbox', bytes(31)+bytes([20+scalar]))]:
                    file = party/f'{name}.key'
                    file.write_bytes(key)
                    file.chmod(0o600)
                config = {'config_version': '1', 'journal_path': str(party/'journal.sqlite'),
                          'checkpoint_path': str(party/'checkpoint.sqlite'),
                          'journal_key_path': str(party/'journal.key'),
                          'identity_key_path': str(party/'identity.key'),
                          'mailbox_key_path': str(party/'mailbox.key'),
                          'order_path': str(root/'order.json'), 'relay_urls': urls,
                          'purity_profile_path': str(chains['purity'].profile_path),
                          'bitcoin_profile_path': str(chains['bitcoin'].profile_path),
                          'base_asset_profile_path': str(root/'purity-asset.json'),
                          'quote_asset_profile_path': str(root/'bitcoin-asset.json')}
                path = party/'negotiator.json'
                parties.append((party, config, path))
            maker, taker = parties
            checkpoint_rows=[]
            creation_rows=[]
            intake_rows=[]
            peer_ready_rows=[]
            native_dispatch_rows=[]
            native_ready_rows=[]
            def intake(party,kind,delivery,storage=None):
                if args.checkpoint_intake or args.checkpoint_inbox or args.checkpoint_empty_inbox or args.relay_pagination:
                    if args.relay_pagination:
                        from control_pagination import exercise
                        result=exercise(root,party,taker,kind,delivery,relays,args.creation_helper,args.negotiator,
                            proposal_path=root/'proposal.json',storage_id=storage)
                        intake_rows.append(result)
                        return
                    from control_creation import exercise
                    path=root/f'intake-{kind}.json';path.write_text(json.dumps(delivery['outer']))
                    command={'operation':f'receive_{kind.lower()}','outer_path':str(path),'take_id':delivery['inner']['event_id']}
                    if kind=='ACCEPT':
                        command['intent_id']='11'*32
                        command['take_id']=delivery['inner']['payload']['take_id']
                    if args.checkpoint_inbox or args.checkpoint_empty_inbox:
                        contact=order['payload']['contact'] if kind=='TAKE' else take_event['payload']['contact']
                        page=relays[0].fetch_private(contact,include_cursors=True)
                        assert len(page['messages'])==1 and page['messages'][0]['outer']==delivery['outer']
                        delivery=page['messages'][0]
                        command={**command,'operation':f'poll_{kind.lower()}','relay_url':relays[0].url,'expected_cursor':delivery['cursor'],'boundary_cursor':page['boundary_cursor']}
                    if args.checkpoint_empty_inbox:command['empty_page']=True
                    result=exercise(root,party,command,args.creation_helper,args.negotiator)
                    result['delivery']=delivery
                    if storage:assert result['storage_id']==storage
                    intake_rows.append(result)
            def creation(party,command,backends=None):
                if args.checkpoint_creation:
                    from control_creation import exercise
                    creation_rows.append(exercise(root,party,command,args.creation_helper,args.negotiator,backends))
            def checkpoint(party,storage,event,contact):
                if args.native_dispatch:
                    from native_control_dispatch import exercise
                    native_dispatch_rows.append(exercise(root,party,storage,event,contact,args.negotiator))
                if args.checkpoint_controls:
                    from control_checkpoint import exercise
                    checkpoint_rows.append(exercise(root,party,storage,event,contact,args.checkpoint_helper,args.negotiator))
            def op(party, command):
                return negotiate(args.negotiator, party[2], party[1], command)
            if args.checkpoint_creation:
                assert op(taker,{'operation':'inspect','storage_id':'00'*32})=={'present':False}
                creation(taker,{'operation':'take','intent_id':'11'*32,'proposal_path':str(root/'proposal.json'),'lifetime_seconds':300})
            take = op(taker, {'operation': 'take', 'intent_id': '11'*32,
                             'proposal_path': str(root/'proposal.json'), 'lifetime_seconds': 300})
            storage = take['storage_id']
            take_event = take['event']
            checkpoint(taker,storage,take_event,order['payload']['contact'])
            take_retry = op(taker, {'operation': 'take', 'intent_id': '11'*32,
                                   'proposal_path': str(root/'proposal.json'), 'lifetime_seconds': 300})
            assert take_retry == take
            take_sent = op(taker, {'operation': 'send_take', 'storage_id': storage})
            assert take_sent == {'events_acked': 1, 'attempts': 3, 'accepted_relays': 2}, take_sent
            take_deliveries = [r.fetch_private(order['payload']['contact']) for r in relays]
            assert take_deliveries[0] == take_deliveries[1]
            assert len(take_deliveries[0]) == 1 and take_deliveries[0][0]['inner'] == take_event
            if args.checkpoint_intake or args.checkpoint_inbox or args.checkpoint_empty_inbox or args.relay_pagination:
                assert op(maker,{'operation':'inspect','storage_id':order['event_id']})=={'present':False}
                intake(maker,'TAKE',take_deliveries[0][0])
            take_poll = op(maker, {'operation': 'poll_takes', 'max_events': 1})
            reports = [item['report'] for item in take_poll['relays'] if 'report' in item]
            assert [r['changed'] for r in reports] == [1, 0] and reports[1]['duplicates'] == 1, take_poll
            before_accept = op(maker, {'operation': 'inspect', 'storage_id': order['event_id']})
            assert before_accept == {'present': False}, before_accept
            creation(maker,{'operation':'accept','take_id':take_event['event_id'],'settlement_template_path':str(root/'terms.json'),
                'reservation_deadline':reservation,'lifetime_seconds':300})
            accept = op(maker, {'operation': 'accept', 'take_id': take_event['event_id'],
                               'settlement_template_path': str(root/'terms.json'),
                               'reservation_deadline': reservation, 'lifetime_seconds': 300})['event']
            trade = accept['payload']['trade_id']
            assert accept['payload']['take_id'] == take_event['event_id']
            accepted_inventory = op(maker, {'operation': 'inspect', 'storage_id': order['event_id']})
            assert accepted_inventory['inventory']['reserved'] == 100000000
            assert accepted_inventory['pending_count'] == 1
            accept_retry = op(maker, {'operation': 'accept', 'take_id': take_event['event_id'],
                                     'settlement_template_path': str(root/'terms.json'),
                                     'reservation_deadline': reservation, 'lifetime_seconds': 300})
            assert accept_retry['event'] == accept
            checkpoint(maker,order['event_id'],accept,take_event['payload']['contact'])
            accept_sent = op(maker, {'operation': 'send_accepts'})
            assert accept_sent == {'events_acked': 1, 'attempts': 3, 'accepted_relays': 2}, accept_sent
            accept_deliveries = [r.fetch_private(take_event['payload']['contact']) for r in relays]
            assert accept_deliveries[0] == accept_deliveries[1]
            assert len(accept_deliveries[0]) == 1 and accept_deliveries[0][0]['inner'] == accept
            intake(taker,'ACCEPT',accept_deliveries[0][0],storage)
            accept_poll = op(taker, {'operation': 'poll_accept', 'storage_id': storage, 'max_events': 1})
            reports = [item['report'] for item in accept_poll['relays'] if 'report' in item]
            assert [r['changed'] for r in reports] == [1, 0] and reports[1]['duplicates'] == 1, accept_poll
            taker_draft = op(taker, {'operation': 'inspect', 'storage_id': trade})
            maker_draft = op(maker, {'operation': 'inspect', 'storage_id': trade})
            assert taker_draft['transcript'] == maker_draft['transcript']
            assert taker_draft['transcript']['take'] == take_event
            assert taker_draft['transcript']['accept'] == accept
            for draft in [taker_draft, maker_draft]:
                assert draft['ready_event'] is None and not draft['own_frozen'] and not draft['funding_released']
            assert op(taker, {'operation': 'resume_accept', 'storage_id': storage}) == {'trade_id': trade}
            requeue = op(maker, {'operation': 'requeue', 'storage_id': order['event_id'], 'event_id': accept['event_id']})
            assert requeue['changed']
            resent = op(maker, {'operation': 'send_accepts'})
            assert resent['events_acked'] == 1
            repeated = op(taker, {'operation': 'poll_accept', 'storage_id': storage, 'max_events': 64})
            assert sum(item.get('report', {}).get('changed', 0) for item in repeated['relays']) == 0
            # Pages re-read the clock tolerance before their cursor, so a later
            # poll delivers the same envelopes again as duplicates.
            after_boundary = op(taker, {'operation': 'poll_accept', 'storage_id': storage, 'max_events': 64})
            assert sum(item.get('report', {}).get('changed', 0) for item in after_boundary['relays']) == 0
            reports = [item['report'] for cycle in [repeated, after_boundary] for item in cycle['relays'] if 'report' in item]
            assert reports and all(r['received'] == r['duplicates'] > 0 for r in reports), (repeated, after_boundary)
            ready_evidence = []
            for party, config, _ in parties:
                agent_config = {key: config[key] for key in ['config_version', 'journal_path', 'checkpoint_path', 'journal_key_path', 'base_asset_profile_path', 'quote_asset_profile_path']}
                agent_config.update({'base_dust_sat': 546, 'quote_dust_sat': 546, 'max_blocks': 128,
                                     'interval_ms': 100,
                                     'relay_inbox': [{'trade_id': trade, 'relay_urls': urls, 'key_path': str(party/'mailbox.key'), 'max_events': 64}],
                                     'relay_outbox': [{'trade_id': trade, 'relay_urls': urls, 'identity_key_path': str(party/'identity.key'), 'ready_lifetime_seconds': 3600}],
                                     **{name: chain.connection for name, chain in chains.items()}})
                path = party/'agent.json'
                path.write_text(json.dumps({**agent_config, **({'relay_inbox':None} if args.checkpoint_peer_ready else {})}))
                creation((party,config,_),{'operation':'ready','trade_id':trade,'lifetime_seconds':3600},
                    {name:agent_config[name] for name in ['purity','bitcoin']})
                prepared = call(args.agent, path)
                assert prepared['ready_preparations'] == [{'trade_id': trade, 'status': 'prepared'}], prepared
                if args.native_ready_dispatch:
                    from native_ready_dispatch import exercise
                    saved=op((party,config,_),{'operation':'inspect','storage_id':trade})
                    contact=take_event['payload']['contact'] if saved['ready_event']['author_pubkey']==order['author_pubkey'] else order['payload']['contact']
                    native_ready_rows.append(exercise(root,(party,config,_),trade,saved['ready_event'],contact,
                        agent_config,args.agent,chains))
                if args.checkpoint_controls:
                    saved=op((party,config,_),{'operation':'inspect','storage_id':trade})
                    contact=take_event['payload']['contact'] if saved['ready_event']['author_pubkey']==order['author_pubkey'] else order['payload']['contact']
                    checkpoint((party,config,_),trade,saved['ready_event'],contact)
                sent = call(args.agent, path)
                assert sent['relay_outbox'][0]['status']['accepted_relays'] == 2, sent
                ready_evidence.append({'prepared': prepared, 'sent': sent, 'path': path, **({'config':agent_config} if args.checkpoint_peer_ready else {})})
            for p, evidence in zip(parties, ready_evidence):
                if args.checkpoint_peer_ready:
                    from control_creation import exercise
                    peer = op(parties[1-parties.index(p)], {'operation':'inspect','storage_id':trade})['ready_event']
                    contact = order['payload']['contact'] if p == maker else take_event['payload']['contact']
                    deliveries = relays[0].fetch_private(contact,include_cursors=True)
                    delivery = next(item for item in deliveries['messages'] if item['inner']==peer)
                    test_relay = Relay(root/f'peer-ready-{parties.index(p)}.log')
                    try:
                        test_relay.start();test_relay.publish(outer=delivery['outer'])
                        page = test_relay.fetch_private(contact,include_cursors=True,limit=1)
                        assert len(page['messages'])==1 and page['messages'][0]['inner']==peer
                        outer_path=root/f'peer-ready-{parties.index(p)}.json';outer_path.write_text(json.dumps(delivery['outer']))
                        for mode in ['direct','poll','empty']:
                            command={'operation':'receive_ready' if mode=='direct' else 'poll_ready','trade_id':trade,
                                'outer_path':str(outer_path),'relay_url':test_relay.url,'expected_cursor':page['messages'][0]['cursor'],
                                'boundary_cursor':page['boundary_cursor'],**({'empty_page':True} if mode=='empty' else {})}
                            group=exercise(root,p,command,args.creation_helper,args.negotiator)
                            group.update({'delivery':page['messages'][0],'mode':mode,'contact':contact})
                            peer_ready_rows.append(group)
                    finally:test_relay.stop()
                    evidence['path'].write_text(json.dumps(evidence.pop('config')))
                received = call(args.agent, evidence.pop('path'))
                final = op(p, {'operation': 'inspect', 'storage_id': trade})
                assert final['ready_event'] is not None and final['peer_ready_event_id'] is not None, final
                assert not final['own_frozen'] and not final['funding_released'], final
                evidence.update({'received': received, 'final': final})
            termination_rows=[];termination_evidence=[]
            if args.native_termination_dispatch or args.checkpoint_peer_termination or args.checkpoint_termination_controls:
                from termination_intake import exercise as termination_exercise
                termination_rows,termination_evidence=termination_exercise(root,parties,order,take_event,trade,
                    args.native_termination_dispatch or args.checkpoint_peer_termination or args.checkpoint_termination_controls,relays,args.creation_helper,args.negotiator,args.agent,
                    args.checkpoint_helper if args.checkpoint_termination_controls else None,
                    nodes=chains if args.native_termination_dispatch else None)
            report = {'version': '1', 'reverse': args.reverse, 'trade_id': trade,
                      'order': order, 'take': take_event, 'accept': accept, 'take_sent': take_sent,
                      'take_poll': take_poll, 'before_accept': before_accept,
                      'accept_sent': accept_sent, 'accept_poll': accept_poll,
                      'take_deliveries': take_deliveries, 'accept_deliveries': accept_deliveries,
                      'maker_draft': maker_draft, 'taker_draft': taker_draft,
                      'requeue': requeue, 'resent': resent, 'repeated': repeated, 'after_boundary': after_boundary,
                      'ready': ready_evidence,
                      **({'native_dispatch':native_dispatch_rows} if args.native_dispatch else {}),
                      **({'native_ready_dispatch':native_ready_rows} if args.native_ready_dispatch else {}),
                      **({'native_termination_dispatch':termination_rows,'termination':termination_evidence,
                          'termination_kind':args.native_termination_dispatch} if args.native_termination_dispatch else {}),
                      **({'checkpoint_peer_termination':termination_rows,'termination':termination_evidence,
                          'termination_kind':args.checkpoint_peer_termination} if args.checkpoint_peer_termination else {}),
                      **({'checkpoint_termination_controls':termination_rows,'termination':termination_evidence,
                          'termination_kind':args.checkpoint_termination_controls} if args.checkpoint_termination_controls else {}),
                      **({'checkpoint_peer_ready':peer_ready_rows} if args.checkpoint_peer_ready else {}),
                      **({'checkpoint_controls':checkpoint_rows} if args.checkpoint_controls else {}),
                      **({'checkpoint_creation':creation_rows} if args.checkpoint_creation else {}),
                      **({'checkpoint_intake':intake_rows} if args.checkpoint_intake and not args.checkpoint_inbox and not args.checkpoint_empty_inbox else {}),
                      **({'relay_pagination':intake_rows} if args.relay_pagination else {}),
                      **({'checkpoint_empty_inbox':intake_rows} if args.checkpoint_empty_inbox else {}),
                      **({'checkpoint_inbox':intake_rows} if args.checkpoint_inbox and not args.checkpoint_empty_inbox else {}),
                      'source':'electrum','electrum_methods':{name:sorted(set(chain.calls)) for name,chain in chains.items()},
                      'limits': 'No funding; public regtest keys; unsigned proposal/template from vectors; no continuous complete swap or crash-matrix claim.'}
            assert all(chain.broadcast_calls==0 for chain in chains.values())
            target=Path(args.report)
            target.parent.mkdir(parents=True,exist_ok=True)
            target.write_text(json.dumps(report, indent=2)+'\n')
            print(json.dumps({'ok': True, 'reverse': args.reverse, 'trade_id': trade}))
            completed=True
    finally:
        if completed or not args.keep_failure:
            shutil.rmtree(tmp)
        else:
            print(f'failed fixture retained at {tmp}',file=sys.stderr)


if __name__ == '__main__':
    main()
