"""Seed coverage-guided fuzzing from the repository's public frozen fixtures."""
import json
from pathlib import Path
from struct import pack

root = Path(__file__).resolve().parents[1]
for name in ('wire', 'transactions', 'inventory', 'htlc', 'trade_state', 'private_message', 'relay_frame'):
    (root / 'fuzz' / 'corpus' / name).mkdir(parents=True, exist_ok=True)
events = json.loads((root / 'test-vectors/events.json').read_text())
for index, vector in enumerate(events):
    (root / f'fuzz/corpus/wire/event-{index}').write_text(
        json.dumps(vector['event'], separators=(',', ':')))
for vector in json.loads((root / 'test-vectors/htlc.json').read_text())['transactions']:
    (root / 'fuzz/corpus/transactions' / vector['name']).write_bytes(bytes.fromhex(vector['raw_hex']))
(root / 'fuzz/corpus/inventory/reservations').write_bytes(bytes(range(128)))

secret = bytes(range(32))
for name, locktime, amount, fee in (
    ('refund-boundary', 500_000_000, 1_000, 454),
    ('height-rejected', 499_999_999, 1_000, 454),
    ('dust-rejected', 500_000_000, 1_000, 455),
):
    (root / 'fuzz' / 'corpus' / 'htlc' / name).write_bytes(secret + pack('<IQQ', locktime, amount, fee))

reveal_after_ready = bytes([
    0,
    0, 1, 0, 0, 0, 0,
    1, 0, 0, 0, 0, 0,
    2, 0, 10, 12, 0, 0,
    3, 31, 10, 12, 8, 2,
    7, 0, 0, 0, 0, 0,
    4, 0, 0, 0, 0, 0,
    6, 0, 0, 0, 0, 0,
])
(root / 'fuzz' / 'corpus' / 'trade_state' / 'initiator-reveal-then-reorg').write_bytes(reveal_after_ready)
(root / 'fuzz' / 'corpus' / 'trade_state' / 'participant-no-reveal').write_bytes(bytes([1]) + reveal_after_ready[1:])
(root / 'fuzz' / 'corpus' / 'private_message' / 'public-fuzz-entropy').write_bytes(bytes(range(97)))

nostr_corpus = root / 'fuzz' / 'corpus' / 'relay_frame'
private = json.loads((root / 'test-vectors/private.json').read_text())['outer']
for name, event, kind in (('public', events[0]['event'], 8787), ('private', private, 8788)):
    content = json.dumps(event, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    wrapped = {'id': '00' * 32, 'pubkey': '00' * 32, 'created_at': int(event['created_at']), 'kind': kind,
               'tags': [['c', event['network_context']], ['y', event['message_type']], ['u', event['author_pubkey']]],
               'content': content, 'sig': '00' * 64}
    (nostr_corpus / name).write_text(json.dumps(wrapped, ensure_ascii=False, separators=(',', ':')))
