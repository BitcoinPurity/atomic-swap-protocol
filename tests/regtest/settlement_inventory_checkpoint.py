"""Approval and guarded inventory exits on copies of a native two-reservation journal."""
import json
import sqlite3
import subprocess
import time

from checkpoint_matrix import PHASES, snapshot


def capture(root, config):
    folder=root/'settlement-checkpoint-source';folder.mkdir()
    for field,name in [('journal_path','journal.sqlite'),('checkpoint_path','checkpoint.sqlite')]:
        with sqlite3.connect(config[field]) as src,sqlite3.connect(folder/name) as dst:src.backup(dst)
    return folder


def exercise(root, source, config, helper, negotiator, trade, order, backends, policy,
             scope='native-refund-library-inventory-checkpoint-v1'):
    folder=root/'settlement-checkpoint-cases';folder.mkdir()
    source_disk=snapshot(source/'journal.sqlite',source/'checkpoint.sqlite')
    started=int(time.time())
    rows=[]
    def invoke(packet,success=True):
        p=subprocess.run([helper,'--public-regtest-fixtures'],input=json.dumps(packet),text=True,capture_output=True,timeout=30)
        if not success:return p
        assert p.returncode==0,p.stderr
        return json.loads(p.stdout)
    for phase,code in {**PHASES,'before_decision':91,'after_decision':92}.items():
        case=folder/phase;case.mkdir()
        for name in ['journal.sqlite','checkpoint.sqlite']:
            with sqlite3.connect(source/name) as src,sqlite3.connect(case/name) as dst:src.backup(dst)
        packet={'journal_path':str(case/'journal.sqlite'),'checkpoint_path':str(case/'checkpoint.sqlite'),
                'public_fixture_journal_key_byte':41,'trade_id':trade,'order_id':order,
                'backends':backends,'policy':policy}
        before=invoke({**packet,'operation':'inspect'})
        before_disk=snapshot(packet['journal_path'],packet['checkpoint_path'])
        denied=invoke({**packet,'operation':'resolve','approve':False})
        denied_disk=snapshot(packet['journal_path'],packet['checkpoint_path'])
        assert denied['result'] is None and denied['approval_calls']==1
        assert denied_disk['sealed_rows'][1:]==before_disk['sealed_rows'][1:]
        invalid=[]
        if phase=='before_prepare':
            for fields in [{'public_fixture_journal_key_byte':42}, {'approval_exit_phase':'unknown'},
                           {'approval_exit_phase':'before_decision','approve':False},
                           {'checkpoint_exit_phase':'unknown','crash_after_state_commit_once':True}]:
                bad=invoke({**packet,'operation':'resolve','approve':True,**fields},False)
                assert bad.returncode==1 and not bad.stdout
                assert snapshot(packet['journal_path'],packet['checkpoint_path'])==denied_disk
                invalid.append({'fields':fields,'exit_code':1,'disk_unchanged':True})
        fault_fields={'checkpoint_exit_phase':phase,'crash_after_state_commit_once':True} if phase in PHASES else {'approval_exit_phase':phase}
        fault=invoke({**packet,'operation':'resolve','approve':True,**fault_fields},False)
        assert fault.returncode==code,(phase,fault.returncode,fault.stderr)
        marker=json.loads(fault.stdout)
        assert marker==({'fixture_checkpoint_exit':{'phase':phase,'ordinal':1}} if phase in PHASES else {'fixture_approval_exit':phase})
        crashed=snapshot(packet['journal_path'],packet['checkpoint_path'])
        recovered=recovered_disk=retry=repeat=None
        if phase=='after_prepare':
            refused=invoke({**packet,'operation':'inspect'},False)
            assert refused.returncode==1 and not refused.stdout
            command=case/'native.json';command.write_text(json.dumps({**config,
                'journal_path':packet['journal_path'],'checkpoint_path':packet['checkpoint_path'],
                'command':{'operation':'inspect','storage_id':order}}))
            native=subprocess.run([negotiator,'--config',str(command)],capture_output=True,text=True,timeout=30)
            assert native.returncode==1 and not native.stdout and 'local negotiation rejected' in native.stderr
            final=snapshot(packet['journal_path'],packet['checkpoint_path']);assert final==crashed
            refusal={'helper_exit':1,'native_exit':1,'native_local_rejected':True,'disk_unchanged':True}
        else:
            refusal=None
            recovered=invoke({**packet,'operation':'inspect'})
            recovered_disk=snapshot(packet['journal_path'],packet['checkpoint_path'])
            retry=invoke({**packet,'operation':'resolve','approve':True})
            repeat=invoke({**packet,'operation':'resolve','approve':False})
            assert repeat['result']['already_recorded'] and repeat['approval_calls']==0
            final=snapshot(packet['journal_path'],packet['checkpoint_path'])
        rows.append({'phase':phase,'exit_code':code,'marker':marker,'before':before,'before_disk':before_disk,
            'denied':denied,'denied_disk':denied_disk,'invalid':invalid,'crashed_disk':crashed,
            'recovered':recovered,'recovered_disk':recovered_disk,'retry':retry,'repeat':repeat,
            'refusal':refusal,'final_disk':final})
    source_after=snapshot(source/'journal.sqlite',source/'checkpoint.sqlite')
    assert source_after==source_disk
    return {'scope':scope,'source_before':source_disk,
        'source_after':source_after,'rows':rows,'no_relay_calls':True,'read_only_chain_calls':True,
        'no_funds_authority':True,'started_utc':started,'finished_utc':int(time.time())}
