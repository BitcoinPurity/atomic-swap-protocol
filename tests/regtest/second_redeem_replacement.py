"""Second-leg replacement signing and dispatch against an Electrum index."""
import json
import subprocess
import time

from checkpoint_matrix import read_public_trade_state
from durable_agent_process import call
from electrum_fixture import observe_confirmation, run_fixture_callback, run_public_fixture, wire_hash
from guarded_secret_reveal import index_redeem


def exercise_electrum(args, root, spend, env, chain, funding, term, original, config, path):
    mode = args.second_redeem_replacement
    scope = config['second_redeem_dispatch']
    original_grant, = scope['trades']
    trade = original_grant['trade_id']
    quote = {'target_blocks':2,'max_fee_sat':1000,'min_net_amount_sat':546,'max_quote_age_seconds':30}
    packet = {**spend,'backend':chain.connection,
              'replacement_quote_policy':{'quote_policy':quote,'min_fee_increment_sat':100}}

    def invoke(operation, **fields):
        return run_public_fixture(args.spend_helper,env=env,**{**packet,**fields},operation=operation)

    def prepare(**fields):
        return invoke('reprice_second_redeem_with_quote',**fields)

    def dispatch(expected, grant=None, policy=None):
        if args.second_redeem_replacement_agent:
            config.pop('second_redeem_dispatch',None)
            if grant is not None:
                config['second_redeem_dispatch'] = {'reveal_policy':policy or scope['reveal_policy'],'trades':[grant]}
            path.write_text(json.dumps(config))
            outcome, = call(args.agent,path)['second_redeem_dispatches']
            assert outcome=={'trade_id':trade,'status':expected},outcome
            return outcome
        fields = {} if grant is None else {'approved_txid':grant['txid'],'approved_wtxid':grant['wtxid'],
                                           'reveal_policy':policy or scope['reveal_policy']}
        outcome = invoke('dispatch_second_redeem_replacement',**fields)
        assert (outcome['status'] or outcome['error'])==expected,outcome
        return outcome

    count = chain.broadcast_calls
    private = prepare(panic_on_signer=True)
    assert private['error']=='State' and private['signer_calls']==0,private
    path.write_text(json.dumps(config))
    for expected in ('broadcast_accepted','in_mempool'):
        rows = call(args.agent,path)['second_redeem_dispatches']
        assert rows==[{'trade_id':trade,'status':expected}],rows
    publication = read_public_trade_state(spend['journal_path'])['second_redeem_publication']
    assert publication['txid']==original.txid
    assert chain.broadcast_calls==count+1 and chain.pending_txids==[original.txid]
    no_bump = prepare(panic_on_signer=True)
    assert no_bump['status']=='no_bump_needed' and no_bump['signer_calls']==0,no_bump
    chain.estimate_sat_per_kvb = None
    unavailable = prepare(panic_on_signer=True)
    assert unavailable['error']=='LocalPolicy' and unavailable['signer_calls']==0,unavailable
    chain.estimate_sat_per_kvb = 5000
    wrong = prepare(wrong_key=True)
    assert wrong['error']=='Binding(Contract)' and wrong['signer_calls']==1,wrong
    assert wrong['second_redeem_candidates']==1 and not wrong['own_risk_paused']
    results = {'mode':mode,'agent_dispatch':args.second_redeem_replacement_agent,
               'original_txid':original.txid,'publication':publication,'confirmed':None}
    if mode in ('sign-confirm','sign-expiry'):
        quote['max_quote_age_seconds'] = 2 if mode=='sign-expiry' else 30
        raced = run_fixture_callback(args.spend_helper,root,
            {**packet,'operation':'reprice_second_redeem_with_quote','reorg_on_sign':True},
            lambda: time.sleep(3.2) if mode=='sign-expiry' else chain.confirm(original.txid),
            env=env,fields=('signer_reorg_marker','signer_reorg_release'))
        assert raced['error'] in ('Backend','Binding(Risk)') and raced['signer_calls']==1,raced
        assert raced['own_risk_paused'] and raced['signer_wait_released'] and raced['second_redeem_candidates']==1,raced
        follow = prepare(panic_on_signer=True)
        assert follow['signer_calls']==0 and follow['second_redeem_candidates']==1 and follow['own_risk_paused'],follow
        assert chain.broadcast_calls==count+1
        return {**results,'signer_race':raced,'follow':follow,'broadcast_requests':1}

    if mode=='crash':
        fault = subprocess.run([args.spend_helper,'--public-regtest-fixtures'],
            input=json.dumps({**packet,'operation':'reprice_second_redeem_with_quote','crash_after_queue':True}),
            env=env,text=True,capture_output=True,timeout=35)
        assert fault.returncode==89,fault.stderr
        results['queue_crash_exit_code'] = fault.returncode
    else:
        prepared = prepare()
        assert 'queued' in prepared['status'] and prepared['signer_calls']==1,prepared
    saved = read_public_trade_state(spend['journal_path'])
    replacement, = saved['second_redeem_replacements']
    assert replacement['previous_txid']==original.txid and saved['queued_second_redeem']['raw_hex']==original.raw
    follow = prepare(panic_on_signer=True)
    assert follow['status']=='existing_candidate' and follow['signer_calls']==0,follow
    fee = follow['second_redeem_fee_sat']
    assert 600<=fee<=1000
    index_redeem(chain,term,funding,replacement['txid'],replacement['raw_hex'],fee,replaces=original.txid)
    candidate = chain.transactions[replacement['txid']]
    grant = {**original_grant,'txid':candidate.txid,'wtxid':wire_hash(candidate.raw),'max_fee_sat':fee}
    results['replacement'] = {'txid':candidate.txid,'wtxid':grant['wtxid'],'fee_sat':fee}
    original_observed = dispatch('older_candidate_in_mempool')
    refused = dispatch('rejected',{**grant,'wtxid':'00'*32})
    capped = {**scope['reveal_policy'],'max_redeem_fee_sat':fee-1}
    dispatch('local_policy_rejected' if args.second_redeem_replacement_agent else 'LocalPolicy',grant,capped)
    assert chain.broadcast_calls==count+1 and chain.pending_txids==[original.txid]
    guards = invoke('check_second_redeem_replacement_guards',reveal_policy=scope['reveal_policy'],
                    recovery_path=str(root/'replacement-recovery.sqlite'))
    assert guards=={'rewrite_probes_rejected':5,'deletion_rejected':True,'append_rejected':True,
        'valid_append_without_outbox_rejected':True,'recovery_dispatch_rejected':True,'revision_unchanged':True,
        'recovery_only':True,'recovery_pending':0,'recovery_observation':'older_candidate_in_mempool'},guards
    results.update(recovery_guards=guards,approved_outpoint_observed=original_observed,wrong_witness=refused)
    if mode=='eviction':
        original.height = None
        results['evicted'] = dispatch('not_found',grant)
        assert chain.broadcast_calls==count+1 and not chain.pending_txids
        original.height = 0
    if mode=='optin':
        def refuse_replacement(method, params):
            if method=='blockchain.transaction.broadcast' and params==[candidate.raw]:
                raise ValueError('fixture service did not accept replacement')
        chain.before_answer = refuse_replacement
        dispatch('unknown',grant)
        chain.before_answer = None
        dispatch('unknown',grant)
        assert chain.broadcast_calls==count+2 and chain.pending_txids==[original.txid]
        return {**results,'service_outcome':'unknown','broadcast_requests':2}

    dispatch('broadcast_accepted',grant)
    assert chain.pending_txids==[candidate.txid]
    dispatch('in_mempool')
    confirmed = observe_confirmation(chain,candidate,chain.confirm(candidate.txid))
    dispatch('confirmed')
    if mode=='reorg':
        original.height = 0
        candidate.height = None
        chain.headers.pop()
        chain.append_position(timestamp=chain.clock+1)
        results['reorg'] = dispatch('revalidation_required',grant)
        assert read_public_trade_state(spend['journal_path'])['watch_reorg_pending']['second'] is True
    final = read_public_trade_state(spend['journal_path'])
    assert final['second_redeem_publication']==publication and final['second_redeem_replacements']==[replacement]
    assert chain.broadcast_calls==count+2
    return {**results,'confirmed':confirmed,'broadcast_requests':2}
