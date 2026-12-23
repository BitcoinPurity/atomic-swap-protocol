"""Public library creation exits against pre-creation native journal snapshots."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import time

from checkpoint_matrix import PHASES, snapshot


def exercise(root, party, command, helper, negotiator, backends=None, funded=False, released=False):
    _,config,_=party
    order=json.loads(Path(config['order_path']).read_text())
    kind={'receive_funding_notice':'FUNDING_NOTICE','poll_funding_notice':'FUNDING_NOTICE','funding_notice':'FUNDING_NOTICE','abort':'ABORT','abort_ack':'ABORT_ACK','take':'TAKE','accept':'ACCEPT','ready':'READY','receive_take':'TAKE','receive_accept':'ACCEPT','poll_take':'TAKE','poll_accept':'ACCEPT','receive_ready':'READY','poll_ready':'READY','receive_abort':'ABORT','poll_abort':'ABORT','receive_abort_ack':'ABORT_ACK','poll_abort_ack':'ABORT_ACK'}[command['operation']]
    polling=command['operation'].startswith('poll_')
    empty=command.get('empty_page',False)
    receiving=polling or command['operation'].startswith('receive_')
    byte=Path(config['journal_key_path']).read_bytes()[0]
    assert byte in [41,42] and Path(config['journal_key_path']).read_bytes()==bytes([byte])*32
    if receiving and kind=='TAKE':
        h=hashlib.sha256(b'Purity/LocalOrderInbox/v1').digest()
        body=json.dumps({'order_id':order['event_id']},sort_keys=True,separators=(',',':')).encode()
        storage=hashlib.sha256(h+h+body).hexdigest()
    elif kind=='TAKE' or receiving and kind=='ACCEPT':
        h=hashlib.sha256(b'Purity/LocalTake/v1').digest()
        body=json.dumps({'order_id':order['event_id'],'intent_id':command['intent_id']},sort_keys=True,separators=(',',':')).encode()
        storage=hashlib.sha256(h+h+body).hexdigest()
    else:storage=order['event_id'] if kind=='ACCEPT' else command['trade_id']
    folder=root/f'{"empty-inbox" if empty else "inbox" if polling else "intake" if receiving else "creation"}-{kind}-{byte}';folder.mkdir()
    rows=[]
    for ordinal in range(1,2 if empty else 3 if polling and kind in ['READY','ABORT','ABORT_ACK','FUNDING_NOTICE'] else 4 if polling else 3 if kind=='ACCEPT' else 2):
        for phase,code in PHASES.items():
            case=folder/f'{ordinal}-{phase}';case.mkdir()
            for field in ['journal_path','checkpoint_path']:
                with sqlite3.connect(config[field]) as src,sqlite3.connect(case/Path(config[field]).name) as dst:src.backup(dst)
            packet={**command,'order_path':config['order_path'],'message_type':kind,'storage_id':storage,
                **({'receive_mode':True} if receiving else {}),
                'public_fixture_journal_key_byte':byte,'journal_path':str(case/'journal.sqlite'),
                'checkpoint_path':str(case/'checkpoint.sqlite'),**({'backends':backends} if backends else {})}
            def invoke(fields,success=True):
                p=subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps({**packet,**fields}),text=True,capture_output=True,timeout=90)
                if success:assert p.returncode==0,p.stderr;return json.loads(p.stdout)
                return p
            if empty:
                initial=invoke({})
                assert initial['poll_report']['received']==1 and initial['poll_report']['changed']==1
            before=invoke({'operation':'inspect'})
            assert (before['event'] is not None if empty else before['event'] is None),before
            before_disk=snapshot(packet['journal_path'],packet['checkpoint_path'])
            fault=invoke({'checkpoint_exit_phase':phase,'crash_after_state_commit_count':ordinal},False)
            assert fault.returncode==code,(kind,ordinal,phase,fault.returncode,fault.stderr)
            marker=json.loads(fault.stdout);assert marker=={'fixture_checkpoint_exit':{'phase':phase,'ordinal':ordinal}}
            crashed=snapshot(packet['journal_path'],packet['checkpoint_path'])
            recovered=None;retry=None;native_inspect=None;recovered_disk=None;refused=None
            native_config={**config,'journal_path':packet['journal_path'],'checkpoint_path':packet['checkpoint_path']}
            def native(operation,success=True):
                path=case/'native.json';path.write_text(json.dumps({**native_config,'command':operation}))
                start=int(time.time());p=subprocess.run([negotiator,'--config',str(path)],capture_output=True,text=True,timeout=40);end=int(time.time())
                assert start<=end<int(order['expires_at'])
                if success:assert p.returncode==0,p.stderr;return json.loads(p.stdout),[start,end]
                return p,[start,end]
            if phase=='after_prepare':
                bad=invoke({'operation':'inspect'},False)
                assert bad.returncode==1 and 'Conflict' in bad.stderr and not bad.stdout,bad.stderr
                bad_native,native_window=native({'operation':'inspect','storage_id':storage},False)
                assert bad_native.returncode==1 and 'local negotiation rejected' in bad_native.stderr and not bad_native.stdout
                final=snapshot(packet['journal_path'],packet['checkpoint_path']);assert final==crashed
                refused={'helper_conflict':True,'native_rejected':True}
            else:
                recovered=invoke({'operation':'inspect'})
                recovered_disk=snapshot(packet['journal_path'],packet['checkpoint_path'])
                assert recovered_disk['sealed_rows'][1:]==crashed['sealed_rows'][1:]
                if kind in ['READY','ABORT','ABORT_ACK','FUNDING_NOTICE'] or receiving:retry=invoke({})
                else:
                    retry,_=native(command)
                native_inspect,native_window=native({'operation':'inspect','storage_id':storage})
                assert native_inspect['present'] and native_inspect['own_frozen']==funded and native_inspect['funding_released']==released
                if kind=='READY' and receiving:assert native_inspect['peer_ready_event_id']==retry['event']['event_id']
                repeated=invoke({})
                assert repeated['event']==retry['event']
                if recovered['event'] is not None:assert retry['event']==recovered['event']
                final=snapshot(packet['journal_path'],packet['checkpoint_path'])
                assert final['pending'] is None and final['actual_digest']==final['current_digest']
            rows.append({'ordinal':ordinal,'phase':phase,'exit_code':code,'marker':marker,'before':before,'before_disk':before_disk,
                'crashed_disk':crashed,'recovered':recovered,'recovered_disk':recovered_disk,'retry':retry,
                'native_inspect':native_inspect,'native_window_utc':native_window,'refused':refused,'final_disk':final,
                **({'repeat_poll':repeated} if polling and phase!='after_prepare' else {})})
    return {'message_type':kind,'key_byte':byte,'storage_id':storage,'command':command,'order':order,'rows':rows}
