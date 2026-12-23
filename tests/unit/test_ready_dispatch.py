import copy
from pathlib import Path
import subprocess
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'regtest'))
from native_ready_dispatch import accepted_ready_cycle


class ReadyDispatchTests(unittest.TestCase):
    def test_termination_selector_never_confuses_abort_ack_or_ready(self):
        for kind in ['ABORT','ABORT_ACK']:
            good={'relay_outbox':[{'trade_id':'public-trade','status':{'message_type':kind,
                'status':'transport_accepted','attempts':2,'accepted_relays':2}}]}
            for other in ['READY','ABORT','ABORT_ACK']:
                if other==kind:continue
                bad=copy.deepcopy(good);bad['relay_outbox'][0]['status']['message_type']=other
                self.assertIsNone(accepted_ready_cycle([bad],'public-trade',kind))
                self.assertEqual(accepted_ready_cycle([bad,good],'public-trade',kind),good)
            for field,value in [('status','retryable'),('accepted_relays',1),('attempts',0)]:
                bad=copy.deepcopy(good);bad['relay_outbox'][0]['status'][field]=value
                self.assertIsNone(accepted_ready_cycle([bad],'public-trade',kind))
            self.assertIsNone(accepted_ready_cycle([good],'different-trade',kind))

    def test_termination_network_mode_is_independent_from_other_matrices(self):
        script=Path(__file__).resolve().parents[1]/'regtest/native_negotiation.py'
        modes=[['--native-dispatch'],['--native-ready-dispatch'],['--checkpoint-controls'],
            ['--checkpoint-creation'],['--checkpoint-intake'],['--checkpoint-inbox'],
            ['--checkpoint-empty-inbox'],['--relay-pagination'],['--checkpoint-peer-ready'],
            ['--checkpoint-peer-termination','ABORT'],['--checkpoint-termination-controls','ABORT_ACK']]
        for kind in ['ABORT','ABORT_ACK']:
            for flags in modes:
                with self.subTest(kind=kind,flags=flags):
                    result=subprocess.run([sys.executable,str(script),'--report','unused.json',
                        '--native-termination-dispatch',kind,*flags],text=True,capture_output=True,timeout=30)
                    self.assertEqual(result.returncode,2)
                    self.assertIn('--native-termination-dispatch must run separately',result.stderr)
                    self.assertEqual(result.stdout,'')

    def test_cycle_selector_requires_exact_trade_and_ready_transport_result(self):
        good={'relay_outbox':[{'trade_id':'public-trade','status':{'message_type':'READY',
            'status':'transport_accepted','attempts':2,'accepted_relays':2}}]}
        for field,value in [('message_type','ABORT'),('status','retryable'),('accepted_relays',0),('attempts',1)]:
            bad=copy.deepcopy(good);bad['relay_outbox'][0]['status'][field]=value
            self.assertIsNone(accepted_ready_cycle([bad],'public-trade'))
            self.assertEqual(accepted_ready_cycle([bad,good],'public-trade'),good)
        self.assertIsNone(accepted_ready_cycle([good],'different-trade'))
        duplicate=copy.deepcopy(good);duplicate['relay_outbox']*=2
        self.assertIsNone(accepted_ready_cycle([duplicate],'public-trade'))
        self.assertIsNone(accepted_ready_cycle([{'event':'agent_started'}],'public-trade'))

    def test_ready_network_mode_is_independent_from_other_matrices(self):
        script=Path(__file__).resolve().parents[1]/'regtest/native_negotiation.py'
        modes=[['--native-dispatch'],['--checkpoint-controls'],['--checkpoint-creation'],
            ['--checkpoint-intake'],['--checkpoint-inbox'],['--checkpoint-empty-inbox'],
            ['--relay-pagination'],['--checkpoint-peer-ready'],['--checkpoint-peer-termination','ABORT'],
            ['--checkpoint-termination-controls','ABORT_ACK']]
        for flags in modes:
            with self.subTest(flags=flags):
                result=subprocess.run([sys.executable,str(script),
                    '--report','unused.json','--native-ready-dispatch',*flags],
                    text=True,capture_output=True,timeout=30)
                self.assertEqual(result.returncode,2)
                self.assertIn('--native-ready-dispatch must run separately',result.stderr)
                self.assertEqual(result.stdout,'')


if __name__=='__main__':
    unittest.main()
