"""Observe a Participant redeem at an Electrum-reported refund lock boundary."""
import time

from electrum_fixture import observe_confirmation, run_public_fixture, script_hash, wire_hash
from native_refund_competition import adversarial_refund_candidate, advance_mtp


def exercise_electrum(args,env,terms,chain,funding,funding_position,second_redeem,queued,dispatch):
    mode = args.late_first_redeem
    lock = int(terms['first']['refund_locktime'])
    script = script_hash(funding.outputs[0][0])
    original = {'tx_hash':funding.txid,'tx_pos':0,'height':funding.height,'value':funding.outputs[0][1]}
    assert original in chain.query('blockchain.scripthash.listunspent',script) and not chain.pending_txids
    refund = adversarial_refund_candidate(env,terms,chain,funding,500)
    equal = advance_mtp(chain,lock)
    boundary = advance_mtp(chain,lock+1) if mode=='mature' else equal
    assert original in chain.query('blockchain.scripthash.listunspent',script) and not chain.pending_txids
    request = {**dispatch,'first_backend':chain.connection,'refund':False,'observed_at_utc':int(time.time())}
    count = chain.broadcast_calls
    denied = run_public_fixture(args.spend_helper,env=env,operation='dispatch_first_redeem',
                                **{**request,'approved_wtxid':'00'*32})
    assert denied['status']=='rejected' and chain.broadcast_calls==count and not chain.pending_txids,denied
    accepted = run_public_fixture(args.spend_helper,env=env,operation='dispatch_first_redeem',**request)
    assert accepted['status']=='broadcast_accepted',accepted
    redeem = chain.transactions[queued['txid']]
    assert chain.pending_txids==[redeem.txid]
    position = observe_confirmation(chain,redeem,chain.confirm(redeem.txid,timestamp=boundary['mtp']))
    verified = run_public_fixture(args.spend_helper,env=env,operation='dispatch_first_redeem',**request)
    assert verified['status']=='confirmed' and verified['historical_block_hash']==position['block_hash'],verified
    assert chain.broadcast_calls==count+1 and not chain.pending_txids
    mature = advance_mtp(chain,lock+1)
    assert not chain.query('blockchain.scripthash.listunspent',script)
    assert {'tx_hash':redeem.txid,'height':position['height']} in chain.query('blockchain.scripthash.get_history',script)
    assert refund.height is None
    return {'status':'passed','source':'electrum','mode':mode,'reverse':args.reverse,'trade_id':terms['trade_id'],
            'refund_txid':refund.txid,'refund_wtxid':wire_hash(refund.raw),'refund_locktime':lock,
            'equal':equal,'boundary':boundary,'mature_after_spend':mature,'funding':funding_position,
            'first_redeem':position,'second_redeem':second_redeem,'denied':denied,'confirmed':verified,'broadcast_requests':1}
