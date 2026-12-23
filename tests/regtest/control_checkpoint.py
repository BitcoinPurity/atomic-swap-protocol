"""Guarded control ACK/requeue process exits; public native CLI state only."""
import json
from pathlib import Path
import sqlite3
import subprocess
import time

from checkpoint_matrix import PHASES, snapshot
from relay_transport import Relay


def exercise(root, party, storage, event, contact, helper, negotiator, funded=False):
    _,config,_=party
    name=f"{event['message_type']}-{event['author_pubkey'][:8]}"
    case_root=root/f'checkpoint-{name}';case_root.mkdir()
    byte=Path(config['journal_key_path']).read_bytes()[0]
    assert byte in [41,42] and Path(config['journal_key_path']).read_bytes()==bytes([byte])*32
    def clone(label):
        folder=case_root/label;folder.mkdir()
        for field in ['journal_path','checkpoint_path']:
            with sqlite3.connect(config[field]) as src,sqlite3.connect(folder/Path(config[field]).name) as dst:src.backup(dst)
        return {'journal_path':str(folder/'journal.sqlite'),'checkpoint_path':str(folder/'checkpoint.sqlite'),
            'public_fixture_journal_key_byte':byte,'storage_id':storage,'event_id':event['event_id'],'message_type':event['message_type']}
    def invoke(packet,success=True):
        proc=subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps(packet),text=True,capture_output=True,timeout=90)
        if success:assert proc.returncode==0,proc.stderr;return json.loads(proc.stdout)
        return proc
    def native(packet,success=True):
        path=Path(packet['journal_path']).with_name('native.json')
        path.write_text(json.dumps({**config,**{field:packet[field] for field in ['journal_path','checkpoint_path']},
            'command':{'operation':'inspect','storage_id':storage}}))
        started=int(time.time())
        proc=subprocess.run([negotiator,'--config',str(path)],text=True,capture_output=True,timeout=40)
        finished=int(time.time())
        assert finished<int(json.loads(Path(config['order_path']).read_text())['expires_at'])
        if success:assert proc.returncode==0,proc.stderr;return json.loads(proc.stdout),[started,finished]
        return proc,[started,finished]
    rows=[]
    for operation in ['ack','requeue']:
        for phase,code in PHASES.items():
            packet=clone(f'{operation}-{phase}')
            before=invoke({**packet,'operation':'inspect'})
            assert before['event']==event and before['pending'],before
            if operation=='requeue':
                assert invoke({**packet,'operation':'ack'})['pending'] is False
                before=invoke({**packet,'operation':'inspect'})
            before_disk=snapshot(packet['journal_path'],packet['checkpoint_path'])
            key_refusals=[]
            if operation=='ack' and phase=='before_prepare':
                for invalid in [40,43,'41',None]:
                    bad=invoke({**packet,'operation':'inspect','public_fixture_journal_key_byte':invalid},False)
                    assert bad.returncode==1 and 'invalid public fixture journal key selector' in bad.stderr and not bad.stdout
                    assert snapshot(packet['journal_path'],packet['checkpoint_path'])==before_disk
                    key_refusals.append({'value':invalid,'exit_code':1,'unchanged':True})
            fault=invoke({**packet,'operation':operation,'checkpoint_exit_phase':phase,'crash_after_state_commit_once':True},False)
            assert fault.returncode==code,(name,operation,phase,fault.returncode,fault.stdout,fault.stderr)
            assert json.loads(fault.stdout)=={'fixture_checkpoint_exit':{'phase':phase,'ordinal':1}}
            crashed=snapshot(packet['journal_path'],packet['checkpoint_path'])
            assert crashed['sealed_rows'][1]==before_disk['sealed_rows'][1]
            committed=phase in ['after_state_commit','after_finish']
            original=[row for row in before_disk['sealed_rows'][2] if row[:2]==(storage,event['event_id'])][0]
            target=[row for row in crashed['sealed_rows'][2] if row[:2]==(storage,event['event_id'])][0]
            assert target[:3]==original[:3] and target[3]==(int(operation=='ack') if committed else original[3])
            refused=None;recovered=None;retry=None;final=None;native_result=None;recovered_disk=None
            if phase=='after_prepare':
                rejected=invoke({**packet,'operation':'inspect'},False)
                assert rejected.returncode==1 and 'Conflict' in rejected.stderr and not rejected.stdout,rejected.stderr
                refused_native,native_window=native(packet,False)
                assert refused_native.returncode==1 and 'local negotiation rejected' in refused_native.stderr and not refused_native.stdout,refused_native.stderr
                final=snapshot(packet['journal_path'],packet['checkpoint_path']);assert final==crashed
                refused={'helper_conflict':True,'native_rejected':True}
            else:
                recovered=invoke({**packet,'operation':'inspect'})
                recovered_disk=snapshot(packet['journal_path'],packet['checkpoint_path'])
                assert recovered_disk['sealed_rows'][1:]==crashed['sealed_rows'][1:]
                assert recovered_disk['pending'] is None and recovered_disk['actual_digest']==recovered_disk['current_digest']
                assert recovered['event']==event and recovered['pending']==(operation=='requeue' if committed else operation=='ack')
                retry=invoke({**packet,'operation':operation})
                assert retry['event']==event and retry['pending']==(operation=='requeue')
                assert retry['result']==('AlreadyAcked' if operation=='ack' and committed else 'Acked' if operation=='ack' else committed is False),retry
                native_result,native_window=native(packet)
                assert native_result['own_frozen']==funded and not native_result['funding_released']
                final=snapshot(packet['journal_path'],packet['checkpoint_path'])
                assert final['sealed_rows'][1]==before_disk['sealed_rows'][1]
                assert final['pending'] is None and final['actual_digest']==final['current_digest']
            rows.append({'operation':operation,'phase':phase,'exit_code':code,'before':before,'before_disk':before_disk,
                'marker':json.loads(fault.stdout),'key_refusals':key_refusals,'native_window_utc':native_window,
                'crashed_disk':crashed,'recovered':recovered,'recovered_disk':recovered_disk,'retry':retry,'refused':refused,'native_inspect':native_result,'final_disk':final})
    relays=[Relay(case_root/f'relay-{i}.log') for i in range(2)]
    try:
        for relay in relays:relay.start()
        packet=clone('relay-accepted-before-ack')
        before=invoke({**packet,'operation':'inspect'})
        before_disk=snapshot(packet['journal_path'],packet['checkpoint_path'])
        fault=invoke({**packet,'operation':'publish','contact':contact,'relay_urls':[r.url for r in relays],
            'exit_after_relay_acceptance':True},False)
        assert fault.returncode==85,(fault.returncode,fault.stderr)
        marker=json.loads(fault.stdout);assert marker['phase']=='relay_accepted_before_ack' and marker['event_id']==event['event_id']
        first_deliveries=[r.fetch_private(contact) for r in relays]
        assert first_deliveries[0]==first_deliveries[1] and len(first_deliveries[0])==1
        assert first_deliveries[0][0]['inner']==event
        crashed=snapshot(packet['journal_path'],packet['checkpoint_path'])
        assert crashed['sealed_rows'][1:]==before_disk['sealed_rows'][1:]
        recovered=invoke({**packet,'operation':'inspect'});assert recovered['pending'] and recovered['event']==event
        retry=invoke({**packet,'operation':'publish','contact':contact,'relay_urls':[r.url for r in relays]})
        assert retry['pending'] is False and retry['event']==event
        deliveries=[r.fetch_private(contact) for r in relays]
        assert deliveries[0]==deliveries[1] and len(deliveries[0])==2
        assert all(row['inner']==event for row in deliveries[0])
        repeated=invoke({**packet,'operation':'publish','contact':contact,'relay_urls':[r.url for r in relays]})
        assert repeated['result']=='NoPending' and [r.fetch_private(contact) for r in relays]==deliveries
        final=snapshot(packet['journal_path'],packet['checkpoint_path'])
        rows.append({'operation':'publish','phase':'relay_accepted_before_ack','exit_code':85,'before':before,
            'before_disk':before_disk,'crashed_disk':crashed,'recovered':recovered,'retry':retry,'repeated':repeated,
            'marker':marker,'first_deliveries':first_deliveries,'deliveries':deliveries,'final_disk':final})
    finally:
        for relay in relays:relay.stop()
    return {'message_type':event['message_type'],'event':event,'storage_id':storage,'key_byte':byte,'contact':contact,'rows':rows}
