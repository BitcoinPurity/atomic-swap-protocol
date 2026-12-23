"""Read and compare the compiled browser's Electrum fee quote."""
import hashlib
import json
from pathlib import Path
import subprocess


def browser_fee_fixture(profile_path):
    profile = json.loads(profile_path.read_text())
    canonical = json.dumps(profile, sort_keys=True, separators=(',', ':')).encode()
    tag = hashlib.sha256(b'Purity/ChainProfile/v1').digest()
    return {'profile_json': json.dumps(profile),
            'expected_profile_id': hashlib.sha256(tag + tag + canonical).hexdigest(),
            'max_age_seconds': '30', 'timeout_ms': 15000, 'max_headers': 12}


def observe_browser_fee(node_executable, config, quote):
    blocks = quote['requested_blocks']
    try:
        process = subprocess.run([str(node_executable), str(Path(__file__).with_name('browser_fee_probe.mjs'))],
                                 input=json.dumps({'config': config, 'blocks': blocks}),
                                 capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired, UnicodeError):
        raise RuntimeError('browser fee probe failed') from None
    if process.returncode != 0:
        raise RuntimeError('browser fee probe failed')
    try:
        response = json.loads(process.stdout)
    except ValueError:
        raise ValueError('invalid browser fee probe response') from None
    if not isinstance(response, dict):
        raise ValueError('invalid browser fee probe response')
    hint, tip = response.get('hint'), response.get('tip')
    current = quote['tip']
    expected_tip = {'profile': config['expected_profile_id'],
                    'chain': json.loads(config['profile_json'])['chain'],
                    'network': 'regtest', 'source': 'electrum', 'tip_hash': current['hash'],
                    'height': current['height'], 'mtp': current['mtp'], 'block_time': current['block_time'],
                    'chainwork': current['chainwork'], 'funds_authorized': False}
    flags = ('funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized')
    expected_hint = {'source': 'electrum_fee_quote', 'requested_blocks': blocks, 'tip_hash': current['hash'],
                     'tip_height': current['height'], 'tip_mtp': current['mtp'], 'tip_chainwork': current['chainwork'],
                     'estimate': quote['estimate'], **dict.fromkeys(flags, False)}
    if (set(response) != {'hint', 'tip', 'immutable', 'requests'}
            or hint != expected_hint or any(hint[key] is not False for key in flags)
            or not isinstance(tip, dict) or any(tip.get(key) != value for key, value in expected_tip.items())
            or tip['funds_authorized'] is not False or response['immutable'] is not True
            or response['requests'] != [{'op': 'electrum_fee', 'blocks': blocks,
                                         'expected_tip_hash': current['hash']}, {'op': 'tip'}]):
        raise ValueError('invalid browser fee probe response')
    return {'hint': hint, 'tip': expected_tip}
