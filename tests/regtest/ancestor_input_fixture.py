"""Confirmed public-key ancestry fixtures from the test Electrum index."""
import hashlib
from copy import deepcopy

from electrum_fixture import observe_confirmation, run_public_fixture, script_hash, signed_input_spend


def public_test_wif(scalar):
    data = b'\xef' + scalar.to_bytes(32, 'big') + b'\x01'
    data += hashlib.sha256(hashlib.sha256(data).digest()).digest()[:4]
    number = int.from_bytes(data, 'big')
    alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
    encoded = ''
    while number:
        number, digit = divmod(number, 58)
        encoded = alphabet[digit] + encoded
    return encoded


def electrum_ancestor_inputs(chain, locators, owner):
    keys = [owner,owner+40]
    rows = []
    evidence = []
    for locator in locators:
        root = chain.transactions[locator['root_txid']]
        position = observe_confirmation(chain,root,{'height':locator['root_height'],
                                                   'block_hash':locator['intended_root_block']})
        locator['steps'] = []
        rows.append(root)
        evidence.append({'root':{'raw_hex':root.raw,**position},'steps':[]})
    for hop in range(2):
        current = []
        for row,recipient in zip(rows,keys,strict=True):
            script,amount = row.outputs[0]
            prevout = {'txid':row.txid,'vout':'0','amount_sat':str(amount),'script_pubkey':script}
            tx = signed_input_spend(chain,prevout,owner if hop==0 else recipient,2000,recipient=recipient)
            assert chain.query('blockchain.transaction.broadcast',tx.raw)==tx.txid
            current.append(tx)
        confirmation = chain.confirm(*(tx.txid for tx in current))
        for locator,record,tx in zip(locators,evidence,current,strict=True):
            point = observe_confirmation(chain,tx,confirmation)
            locator['steps'].append({'txid':tx.txid,**confirmation,'next_output_vout':0})
            locator['outpoint'] = f'{tx.txid}:0'
            record['steps'].append({'raw_hex':tx.raw,**point})
        rows = current
    return keys,evidence


def reject_ancestor_locators(root, chain, helper, env, request, keys):
    cases = []
    for mode in ('root','block','height','transaction','output','missing_step','ownership'):
        bad = deepcopy(request)
        leg = request['leg']
        bad.update(journal_path=str(root/f'{leg}-invalid-{mode}.sqlite'),
                   checkpoint_path=str(root/f'{leg}-invalid-{mode}-checkpoint.sqlite'))
        last = bad['locators'][-1]
        step = last['steps'][-1]
        if mode=='root':
            last['root_txid'] = '00'*32
        elif mode=='block':
            step['block_hash'] = last['opposite_root_block']
        elif mode=='height':
            step['height'] -= 1
        elif mode=='transaction':
            step['txid'] = '00'*32
        elif mode=='output':
            step['next_output_vout'] = 1
        elif mode=='missing_step':
            last['steps'].pop()
        else:
            bad['input_scalars'] = keys[::-1]
        calls = chain.broadcast_calls
        result = run_public_fixture(helper,env=env,**bad)
        assert result['result'].get('Err') and result['signer_calls']==0, (mode,result)
        assert result['revision']==result['before_revision'] and result['pending_funds']==0, (mode,result)
        assert result['frozen_funding'] is None and result['funding_input_locators'] is None, (mode,result)
        assert chain.broadcast_calls==calls
        for locator in request['locators']:
            txid = locator['outpoint'].split(':')[0]
            script = chain.transactions[txid].outputs[0][0]
            entries = chain.query('blockchain.scripthash.listunspent',script_hash(script))
            assert any(row['tx_hash']==txid and row['tx_pos']==0 for row in entries)
        cases.append({'mode':mode,'locators':bad['locators'],'result':result,'inputs_unspent':[True,True]})
    return cases
