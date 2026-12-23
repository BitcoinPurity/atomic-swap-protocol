"""Public-signature privacy grants on independent real-settlement journal copies."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess


def exercise(root, request, peer, identity, expected, helper, nodes, proxies, chains):
    folder = root / ('public-receipts-' + request['trade_id'] + '-' + str(identity))
    folder.mkdir()
    source = {field: hashlib.sha256(Path(request[field]).read_bytes()).hexdigest()
              for field in ['journal_path', 'checkpoint_path']}
    copied = json.loads(json.dumps(request))
    for field in source:
        target = folder / Path(request[field]).name
        with sqlite3.connect(request[field]) as src, sqlite3.connect(target) as dst:
            src.backup(dst)
        target.chmod(0o600)
        copied[field] = str(target)
    copied['peer_proposal'] = peer
    copied['public_receipt'] = {'identity_scalar': identity, 'lifetime_seconds': 3600,
                               'approve': True, 'expected_receipt_id': expected}
    rows = []

    def invoke(data, kind):
        result = subprocess.run([helper, '--public-regtest-fixtures'], input=json.dumps(data),
                                text=True, capture_output=True, timeout=180)
        (folder / (kind + '.stderr')).write_text(result.stderr)
        assert result.returncode == 0, result.stderr
        checked = json.loads(result.stdout)
        assert checked['public_publication_requested'] is False
        rows.append({'kind': kind, 'privacy_grant':data['public_receipt'], **checked})
        return checked

    for kind in ['deny', 'wrong_id', 'wrong_identity', 'invalid_ttl', 'recovery', 'wrong_peer_body', 'advance_first', 'advance_second']:
        negative = json.loads(json.dumps(copied))
        config = negative['public_receipt']
        if kind == 'deny':
            config['approve'] = False
        elif kind == 'wrong_id':
            config['expected_receipt_id'] = 'ab'*32
        elif kind == 'wrong_identity':
            config['identity_scalar'] = 2 if identity == 1 else 1
        elif kind == 'invalid_ttl':
            config['lifetime_seconds'] = 0
        elif kind == 'recovery':
            negative['recovery_copy'] = True
        elif kind == 'wrong_peer_body':
            poisoned = folder / kind
            poisoned.mkdir()
            for field in source:
                target = poisoned / Path(copied[field]).name
                with sqlite3.connect(copied[field]) as src, sqlite3.connect(target) as dst:
                    src.backup(dst)
                target.chmod(0o600)
                negative[field] = str(target)
            script = """import{readFileSync}from'node:fs';import{createHash}from'node:crypto';import canonicalize from'canonicalize';import{schnorr}from'@noble/curves/secp256k1.js';
const p=JSON.parse(readFileSync(0,'utf8'));const{event_id,signature,...body}=p;body.payload.receipt_body.first.redeem_txid='ab'.repeat(32);body.nonce='ef'.repeat(32);
const hash=b=>createHash('sha256').update(b).digest();const digest=(tag,v)=>{const h=hash(Buffer.from(tag));return hash(Buffer.concat([h,h,Buffer.from(canonicalize(v))]));};
body.payload.receipt_id=digest('Purity/Receipt/v1',body.payload.receipt_body).toString('hex');const id=digest('Purity/purity-swap/1/RECEIPT_PROPOSE',body);
const key=[1,2,3].map(n=>{const k=Buffer.alloc(32);k[31]=n;return k;}).find(k=>Buffer.from(schnorr.getPublicKey(k)).toString('hex')===body.author_pubkey);
if(!key)throw Error('public fixture identity');console.log(JSON.stringify({...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,key)).toString('hex')}));"""
            negative['peer_proposal'] = json.loads(subprocess.run(['node','--input-type=module','-e',script],
                input=json.dumps(peer),text=True,capture_output=True,check=True).stdout)
        elif kind.startswith('advance_'):
            config['advance_leg'] = kind.removeprefix('advance_')
            leg_chain = chains[0 if config['advance_leg'] == 'first' else 1]
            assert leg_chain in nodes
            marker_fired = []

            def marker(call, chain=leg_chain):
                if call['method'] == 'gettxspendingprevout' and call['params'] == [[{'txid': 'ab'*32, 'vout': 0}]]:
                    assert not marker_fired
                    marker_fired.append(True)
                    nodes[chain].mine(1)

            proxies[leg_chain].server.before_forward = marker
        try:
            checked = invoke(negative, kind)
            assert 'error' in checked['receipt']
            assert not checked['local_public_receipts']
            assert checked['state_before'] == checked['state_after']
            assert checked['outbox_before'] == checked['outbox_after']
            if kind.startswith('advance_'):
                assert marker_fired == [True]
                checked['approval_boundary_fired'] = True
                rows[-1]['approval_boundary_fired'] = True
            if kind == 'wrong_peer_body':
                assert checked['approval_calls'] == 0
        finally:
            for proxy in proxies.values():
                proxy.server.before_forward = None
    made = invoke(copied, 'created')
    assert 'public_event' in made['receipt'], made['receipt']
    assert made['approval_calls'] == 1
    assert len(made['local_public_receipts']) == 1
    assert made['outbox_before'] == made['outbox_after']
    assert made['state_without_public_receipts_before'] == made['state_without_public_receipts_after']
    cached = invoke(copied, 'restart_reuse')
    assert cached['receipt']['public_event'] == made['receipt']['public_event']
    assert cached['approval_calls'] == 0
    assert cached['state_before'] == cached['state_after']
    assert cached['outbox_before'] == cached['outbox_after']
    assert all(hashlib.sha256(Path(request[field]).read_bytes()).hexdigest() == digest for field, digest in source.items())
    return rows
