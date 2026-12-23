"""Public-only structure/amount oracle; actual Core verifies ECDSA and policy."""
import hashlib
import re
from decimal import Decimal


def fee_request(request, chains, kind):
    if not isinstance(request, dict) or set(request) != {'op', 'chain', 'txid', 'kind'} or request['op'] != 'confirm_fee' or request['chain'] not in chains or request['kind'] != kind or kind not in {'CPFP', 'CANCEL'} or not isinstance(request['txid'], str) or not re.fullmatch(r'[0-9a-f]{64}', request['txid']):
        raise ValueError('invalid fee confirmation request')
    return request


def sats(value):
    amount = Decimal(str(value)) * 100000000
    if not amount.is_finite() or amount != amount.to_integral_value() or not 0 <= amount <= 2100000000000000:
        raise ValueError('invalid transaction amount')
    return int(amount)


def verify_fee_transaction(tx, fee_sat, parent, kind):
    if kind not in {'CPFP', 'CANCEL'} or not isinstance(fee_sat, str) or not re.fullmatch(r'[1-9][0-9]*', fee_sat) or int(fee_sat) > 10000 or tx['version'] != 2 or tx['locktime'] != 0 or len(tx['vout']) != 1:
        raise ValueError('fee template mismatch')
    original = parent['tx']
    change = original['vout'][1]
    if change['n'] != 1 or not re.fullmatch(r'0014[0-9a-f]{40}', change['scriptPubKey']['hex']):
        raise ValueError('owned native change missing')
    if kind == 'CPFP':
        expected = [(original['txid'], 1, change['scriptPubKey']['hex'])]
        total = sats(change['value'])
    else:
        if len(parent['input_amounts']) != len(original['vin']) or len(parent['input_scripts']) != len(original['vin']):
            raise ValueError('original input evidence incomplete')
        expected = [(v['txid'], v['vout'], script) for v, script in zip(original['vin'], parent['input_scripts'])]
        total = sum(int(v) for v in parent['input_amounts'])
    if len(tx['vin']) != len(expected):
        raise ValueError('fee input count mismatch')
    for inp, (txid, vout, script) in zip(tx['vin'], expected):
        witness = inp.get('txinwitness', [])
        if inp['txid'] != txid or inp['vout'] != vout or inp['sequence'] != 4294967293 or inp['scriptSig']['hex'] != '' or len(witness) != 2 or not re.fullmatch(r'(02|03)[0-9a-f]{64}', witness[1]) or not re.fullmatch(r'30(?:[0-9a-f]{2})+01', witness[0]):
            raise ValueError('fee input/witness mismatch')
        pubhash = hashlib.new('ripemd160', hashlib.sha256(bytes.fromhex(witness[1])).digest()).hexdigest()
        if script != '0014' + pubhash:
            raise ValueError('fee witness owner mismatch')
    out = tx['vout'][0]
    if out['n'] != 0 or out['scriptPubKey']['hex'] != change['scriptPubKey']['hex'] or sats(out['value']) != total - int(fee_sat):
        raise ValueError('fee output owner/amount mismatch')
