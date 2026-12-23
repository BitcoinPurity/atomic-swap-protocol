"""Independent dual Core -> owned browser wallet funding UI. Regtest only."""
import argparse
import hashlib
import re
from decimal import Decimal


def funding_addresses(request):
    if not isinstance(request, dict) or set(request) != {'op', 'addresses'} or request['op'] != 'fund':
        raise ValueError('invalid public funding request')
    addresses = request['addresses']
    if not isinstance(addresses, dict) or set(addresses) != {'bitcoin', 'purity'}:
        raise ValueError('invalid public funding addresses')
    if any(not isinstance(v, str) or not re.fullmatch(r'bcrt1q[0-9a-z]{38}', v) for v in addresses.values()):
        raise ValueError('invalid native witness address')
    return addresses


def public_context(events, now):
    selected = {kind: next(e for e in events if e['message_type'] == kind) for kind in ['ORDER', 'TAKE', 'ACCEPT']}
    market = selected['ORDER']['payload']['context']
    limits = {k: market[k] for k in ['base_asset_profile', 'quote_asset_profile', 'base_chain_profile', 'quote_chain_profile']}
    limits.update(base_decimals='8', quote_decimals='8', base_max_money='2100000000000000', quote_max_money='2100000000000000', base_dust='546', quote_dust='546')
    return {'order': selected['ORDER'], 'take': selected['TAKE'], 'accept': selected['ACCEPT'], 'asset_limits': limits, 'now_utc': now}


def htlc_witness_script(secret_hash, leg):
    if not re.fullmatch(r'[0-9a-f]{64}', secret_hash) or any(not re.fullmatch(r'0[23][0-9a-f]{64}', leg[k]) for k in ['redeem_pubkey', 'refund_pubkey']):
        raise ValueError('invalid HTLC public commitments')
    value = int(leg['refund_locktime'])
    if not 500000000 <= value <= 0xffffffff or str(value) != leg['refund_locktime']:
        raise ValueError('invalid absolute timestamp lock')
    lock = value.to_bytes((value.bit_length() + 7) // 8, 'little')
    if lock[-1] & 0x80:
        lock += b'\0'
    script = bytes.fromhex('6382012088a820' + secret_hash + '8821' + leg['redeem_pubkey'] + 'ac67') + bytes([len(lock)]) + lock + bytes.fromhex('b17521' + leg['refund_pubkey'] + 'ac68')
    return script.hex()


def htlc_script_pubkey(secret_hash, leg):
    return '0020' + hashlib.sha256(bytes.fromhex(htlc_witness_script(secret_hash, leg))).hexdigest()


def verify_refund_transaction(tx, fee_sat, parent, leg, secret_hash, parent_mtp):
    inputs, outputs = tx['vin'], tx['vout']
    if len(inputs) != 1 or len(outputs) != 1 or tx['version'] != 2 or tx['locktime'] != int(leg['refund_locktime']) or int(parent_mtp) <= int(leg['refund_locktime']):
        raise ValueError('refund transaction/time mismatch')
    inp, output = inputs[0], outputs[0]
    witness = inp.get('txinwitness', [])
    if inp['txid'] != parent['txid'] or inp['vout'] != 0 or inp['sequence'] != 4294967293 or inp['scriptSig']['hex'] != '' or len(witness) != 3 or witness[1] != '' or witness[-1] != htlc_witness_script(secret_hash, leg):
        raise ValueError('refund parent/branch/script mismatch')
    if parent['amount_sat'] != leg['amount'] or parent['script_pubkey'] != htlc_script_pubkey(secret_hash, leg) or fee_sat != '1000' or output['n'] != 0 or output['scriptPubKey']['hex'] != leg['refund_script'] or int(Decimal(str(output['value'])) * 100000000) != int(leg['amount']) - int(fee_sat):
        raise ValueError('refund payment/fee mismatch')


def verify_redeem_transaction(tx, fee_sat, parent, leg, secret_hash):
    inputs, outputs = tx['vin'], tx['vout']
    if len(inputs) != 1 or len(outputs) != 1 or tx['version'] != 2 or tx['locktime'] != 0:
        raise ValueError('redeem transaction mismatch')
    inp, output = inputs[0], outputs[0]
    witness = inp.get('txinwitness', [])
    if inp['txid'] != parent['txid'] or inp['vout'] != 0 or inp['sequence'] != 4294967293 or inp['scriptSig']['hex'] != '' or len(witness) != 4 or not re.fullmatch(r'[0-9a-f]{64}', witness[1]) or hashlib.sha256(bytes.fromhex(witness[1])).hexdigest() != secret_hash or witness[2] != '01' or witness[-1] != htlc_witness_script(secret_hash, leg):
        raise ValueError('redeem parent/secret/branch/script mismatch')
    if parent['amount_sat'] != leg['amount'] or parent['script_pubkey'] != htlc_script_pubkey(secret_hash, leg) or fee_sat != '1000' or output['n'] != 0 or output['scriptPubKey']['hex'] != leg['payout_script'] or int(Decimal(str(output['value'])) * 100000000) != int(leg['amount']) - int(fee_sat):
        raise ValueError('redeem payment/fee mismatch')


def verify_both_redeems(transactions, proofs, fundings, terms):
    if len(transactions) != 2 or len(proofs) != 2 or len(fundings) != 2 or {p['chain'] for p in fundings} != {'bitcoin', 'purity'} or len({p['txid'] for p in proofs}) != 2:
        raise ValueError('incomplete or repeated cross-chain redemption')
    for tx, proof, parent, name in zip(transactions, proofs, reversed(fundings), ['second', 'first']):
        if proof['chain'] != parent['chain'] or proof['funding_txid'] != parent['txid'] or proof['txid'] != tx['txid'] or not re.fullmatch(r'[1-9][0-9]*', proof['confirmations']) or proof['secret_size'] != 32 or proof['observed_secret_hash'] != terms['secret_hash']:
            raise ValueError('redemption chain/parent/confirmation mismatch')
        verify_redeem_transaction(tx, proof['fee_sat'], parent, terms[name], terms['secret_hash'])
    if transactions[0]['vin'][0]['txinwitness'][1] != transactions[1]['vin'][0]['txinwitness'][1]:
        raise ValueError('cross-chain preimage changed')


def verify_archive_history_ui(histories, rows):
    def bad():
        raise ValueError('invalid separate archive history UI evidence')

    def is_id(value):
        return isinstance(value, str) and re.fullmatch(r'[0-9a-f]{64}', value) is not None

    def check_private(value):
        if isinstance(value, dict):
            if {'seed', 'seed_hex', 'private_material', 'private_key', 'identity_key_hex', 'encryption_key_hex', 'key_hex', 'secret', 'secret_hex', 'signed_context_json', 'ledger_json', 'document_json', 'ciphertext', 'raw_transaction', 'raw_tx'}.intersection(value):
                bad()
            for item in value.values():
                check_private(item)
        elif isinstance(value, list):
            for item in value:
                check_private(item)

    flags = {'records_validated', 'runtime_restored', 'source_latestness_verified', 'funds_authorized', 'signing_authorized', 'broadcast_authorized', 'secret_exposure_authorized', 'inventory_release_authorized', 'receipt_authorized', 'recovery_reactivated'}
    if not isinstance(histories, list) or len(histories) != 2 or len(rows) != 2:
        bad()
    expected = {(row['archive_id'], row['session_id'], row['role']) for row in rows}
    seen, wallets = set(), set()
    for item in histories:
        if not isinstance(item, dict) or set(item) != {'format', 'role', 'archive_id', 'session_id', 'warm', 'cold'} or item['format'] != 'purity-owned-core-archive-history-ui-v1':
            bad()
        identity = item['archive_id'], item['session_id'], item['role']
        if identity not in expected or identity in seen or not all(is_id(v) for v in identity[:2]):
            bad()
        seen.add(identity)
        reports, times = [], []
        for phase in ['warm', 'cold']:
            sample = item[phase]
            if not isinstance(sample, dict) or set(sample) != {'report', 'summary', 'probe'} or not isinstance(sample['summary'], str) or sample['probe'] != {'calls': 1, 'effects': 0, 'done': True} or type(sample['probe']['calls']) is not int or type(sample['probe']['effects']) is not int or sample['probe']['done'] is not True:
                bad()
            report = sample['report']
            if not isinstance(report, dict) or report.get('format') != 'purity-local-wallet-recovery-archive-history-v1' or report.get('archive_id') != item['archive_id'] or not is_id(report.get('wallet_id')) or report.get('archive_authenticated') is not True or report.get('root_authenticated') is not True or report.get('recovery_only') is not True or any(report.get(k) is not False for k in flags):
                bad()
            utc = report.get('evaluated_at_utc')
            if not isinstance(utc, str) or not re.fullmatch(r'0|[1-9][0-9]{0,19}', utc) or int(utc) > 2**64-1:
                bad()
            check_private(report)
            for key, inventory, allowed in [('unreviewed_session_rows', 'session_rows', {'verified', 'orphan', 'unreviewed'}), ('unreviewed_sdk_rows', 'sdk_rows', {'verified', 'missing', 'orphan'})]:
                values = report.get(inventory)
                if not isinstance(values, list) or len(values) > 65536 or any(not isinstance(v, dict) or not isinstance(v.get('key'), str) or not v['key'] or v.get('status') not in allowed for v in values):
                    bad()
                keys = [v['key'] for v in values]
                if keys != sorted(set(keys)) or report.get(key) != [v['key'] for v in values if v['status'] != 'verified']:
                    bad()
            if report.get('orphan_session_rows') != [v['key'] for v in report['session_rows'] if v['status'] == 'orphan']:
                bad()
            sessions = report.get('sessions')
            if not isinstance(sessions, list) or len(sessions) > 128 or any(not isinstance(v, dict) or not is_id(v.get('session_id')) for v in sessions) or len({v['session_id'] for v in sessions}) != len(sessions):
                bad()
            own = [v for v in sessions if v['session_id'] == item['session_id']]
            if len(own) != 1 or own[0].get('role') != item['role'] or own[0].get('sdk_status') != 'verified' or not is_id(own[0].get('sdk_namespace')):
                bad()
            own = own[0]
            for name in ['market_pending', 'funds_pending', 'terminal_pending', 'sdk_outbox_total', 'sdk_outbox_pending']:
                cap = 1024 if name.startswith('sdk_') else 65536
                if type(own.get(name)) is not int or not 0 <= own[name] <= cap:
                    bad()
            if own['sdk_outbox_pending'] > own['sdk_outbox_total']:
                bad()
            sdk = [v for v in report['sdk_rows'] if v.get('session_id') == item['session_id'] and v.get('kind') == 'swap']
            if len(sdk) != 1 or sdk[0].get('key') != own['sdk_namespace'] or sdk[0]['status'] != 'verified' or sdk[0].get('funding_released') is not True or sdk[0].get('secret_exposure_possible') is not False or type(sdk[0].get('outbox_total')) is not int or type(sdk[0].get('outbox_pending')) is not int or sdk[0].get('outbox_total') != own['sdk_outbox_total'] or sdk[0].get('outbox_pending') != own['sdk_outbox_pending']:
                bad()
            reports.append({k: v for k, v in report.items() if k != 'evaluated_at_utc'})
            times.append(int(utc))
        if reports[0] != reports[1] or times[1] < times[0] or reports[0]['wallet_id'] in wallets:
            bad()
        wallets.add(reports[0]['wallet_id'])
    if seen != expected:
        bad()


def verify_archive_refund_evidence(rows, refunds):
    fields = {'role', 'leg', 'chain', 'archive_id', 'session_id', 'candidate_context', 'txid', 'wtxid', 'fee_sat', 'fresh_signatures', 'boundary_signatures', 'source_locked', 'wallet_locked', 'cold_same', 'cold_no_signing', 'cold_no_raw', 'cold_no_epoch', 'counterparty_offline', 'raw_operations', 'recovery_reactivated'}
    if len(rows) != 2 or len(refunds) != 2 or {r['chain'] for r in refunds} != {'bitcoin', 'purity'} or len({r['txid'] for r in refunds}) != 2:
        raise ValueError('incomplete archived refunds')
    if {r['role'] for r in rows} != {'Initiator', 'Participant'} or len({r['archive_id'] for r in rows}) != 2 or len({r['session_id'] for r in rows}) != 2:
        raise ValueError('archive ownership evidence repeated')
    for row in rows:
        if set(row) != fields or row['leg'] != ('first' if row['role'] == 'Initiator' else 'second') or row['raw_operations'] != ['funding_preflight', 'broadcast'] or row['recovery_reactivated'] is not False:
            raise ValueError('archive ownership/permission mismatch')
        if any(not isinstance(row[k], str) or not re.fullmatch(r'[0-9a-f]{64}', row[k]) for k in ['archive_id', 'session_id', 'candidate_context', 'txid', 'wtxid']):
            raise ValueError('invalid archive public reference')
        if type(row['fresh_signatures']) is not int or row['fresh_signatures'] != 1 or type(row['boundary_signatures']) is not int or row['boundary_signatures'] != 0:
            raise ValueError('unexpected archive signing count')
        if any(row[k] is not True for k in ['source_locked', 'wallet_locked', 'cold_same', 'cold_no_signing', 'cold_no_raw', 'cold_no_epoch', 'counterparty_offline']):
            raise ValueError('archive recovery isolation/history mismatch')
        matches = [r for r in refunds if r['chain'] == row['chain'] and r['txid'] == row['txid'] and r['wtxid'] == row['wtxid'] and r['fee_sat'] == row['fee_sat'] and isinstance(r['confirmations'], str) and re.fullmatch(r'[1-9][0-9]*', r['confirmations'])]
        if len(matches) != 1:
            raise ValueError('archive candidate differs from actual refund')


def verify_settings_revocation_evidence(rows, fundings, refunds):
    hashes = {'wallet_id', 'session_id', 'funding_txid', 'funding_wtxid',
              'refund_txid', 'refund_wtxid', 'before_history_hash',
              'cancelled_history_hash', 'cold_history_hash'}
    checks = {'pending_dialog_observed', 'dialog_revoked', 'wallet_locked',
              'watch_stopped', 'original_histories_equal', 'cold_histories_equal',
              'saved_settings_unchanged', 'no_new_raw', 'reopened_original_journal',
              'resumed_original_watch', 'input_event_programmatic', 'funding_released'}
    counts = {'signed_records', 'cancelled_signed_records', 'cold_signed_records'}
    fields = hashes | checks | counts | {'format', 'role', 'chain', 'field',
        'raw_calls', 'secret_exposure_possible', 'private_signer_counters_instrumented'}
    if not isinstance(rows, list) or len(rows) != 2 or len(fundings) != 2 or len(refunds) != 2:
        raise ValueError('incomplete funded settings revocation evidence')
    if any(not isinstance(row, dict) or set(row) != fields for row in rows):
        raise ValueError('invalid funded settings evidence fields')
    if {row['role'] for row in rows} != {'Initiator', 'Participant'} or any(len({row[k] for row in rows}) != 2 for k in ['wallet_id', 'session_id', 'chain']):
        raise ValueError('missing or repeated funded actor')
    for row in rows:
        if row['format'] != 'purity-core-settings-revocation-v1' or row['field'] not in {'trading-relays', 'bitcoin-chain', 'purity-chain', 'bitcoin-profile', 'purity-profile'}:
            raise ValueError('invalid settings revocation context')
        if any(not isinstance(row[k], str) or not re.fullmatch(r'[0-9a-f]{64}', row[k]) for k in hashes):
            raise ValueError('invalid settings revocation public reference')
        if any(row[k] is not True for k in checks) or row['secret_exposure_possible'] is not False or row['private_signer_counters_instrumented'] is not False:
            raise ValueError('settings cancellation or recovery incomplete')
        if any(type(row[k]) is not int or not 1 <= row[k] <= 9007199254740991 for k in counts) or len({row[k] for k in counts}) != 1 or type(row['raw_calls']) is not int or row['raw_calls'] != 0:
            raise ValueError('settings edit caused signing or raw disclosure')
        if len({row[k] for k in ['before_history_hash', 'cancelled_history_hash', 'cold_history_hash']}) != 1:
            raise ValueError('settings edit changed original histories')
        funding = fundings[0 if row['role'] == 'Initiator' else 1]
        if any(row['funding_' + k] != funding[k] for k in ['txid', 'wtxid']) or row['chain'] != funding['chain']:
            raise ValueError('settings evidence differs from original Core funding')
        matches = [proof for proof in refunds if proof['chain'] == row['chain'] and proof['txid'] == row['refund_txid'] and proof['wtxid'] == row['refund_wtxid'] and isinstance(proof['confirmations'], str) and re.fullmatch(r'[1-9][0-9]*', proof['confirmations'])]
        if len(matches) != 1:
            raise ValueError('settings recovery differs from confirmed refund')


def verify_installed_refund_evidence(rows, refunds):
    metadata = {'source_id', 'installation_id', 'wallet_id', 'workspace_restored', 'installation_completed', 'explicit_candidate_selected', 'approvals'}
    if not isinstance(rows, list) or len(rows) != 2:
        raise ValueError('incomplete installed refunds')
    shared = []
    for row in rows:
        if not isinstance(row, dict) or not metadata.issubset(row):
            raise ValueError('missing installed refund source metadata')
        if any(not isinstance(row[k], str) or not re.fullmatch(r'[0-9a-f]{64}', row[k]) for k in ['source_id', 'installation_id', 'wallet_id']):
            raise ValueError('invalid installed source reference')
        if any(row[k] is not True for k in ['workspace_restored', 'installation_completed', 'explicit_candidate_selected']) or row['approvals'] != ['STAGE_EMERGENCY_REFUND', 'SIGN_RECOVERY_REFUND', 'DISCLOSE_RECOVERY_REFUND', 'BROADCAST_EMERGENCY_REFUND']:
            raise ValueError('installed recovery or independent approval incomplete')
        if 'fresh_signature_records' not in row or 'boundary_signature_records' not in row or 'fresh_signatures' in row or 'boundary_signatures' in row:
            raise ValueError('ambiguous installed signature record counts')
        base = {k: v for k, v in row.items() if k not in metadata | {'fresh_signature_records', 'boundary_signature_records'}}
        # Shared verification checks record cardinality; this mode does not claim signer instrumentation.
        base['fresh_signatures'] = row['fresh_signature_records']
        base['boundary_signatures'] = row['boundary_signature_records']
        shared.append(base)
    if any(len({row[k] for row in rows}) != 2 for k in ['source_id', 'installation_id', 'wallet_id']):
        raise ValueError('installed recovery sources repeated')
    verify_archive_refund_evidence(shared, refunds)


def archive_rewind_request(request, fundings, originals, rewinds, recoveries):
    if not isinstance(request, dict) or set(request) != {'op', 'chain', 'txid'} or request['op'] != 'rewind_archive_redeem' or len(fundings) != 2 or len(originals) != 2 or len(rewinds) != len(recoveries) or len(recoveries) not in {0, 1}:
        raise ValueError('invalid archived redeem rewind phase')
    index = len(recoveries)
    proof, parent = originals[index], fundings[1-index]
    if request['chain'] != proof['chain'] or proof['chain'] != parent['chain'] or request['txid'] != proof['txid'] or not re.fullmatch(r'[0-9a-f]{64}', request['txid']):
        raise ValueError('rewind differs from original public redemption')
    return proof, parent


def verify_archive_redeem_evidence(rows, recoveries, rewinds, originals, fundings, terms):
    fields = {'role', 'leg', 'chain', 'archive_id', 'session_id', 'candidate_context', 'txid', 'wtxid', 'fee_sat', 'fresh_signatures', 'pre_public_archive', 'source_locked', 'wallet_locked', 'cold_same', 'cold_no_signing', 'cold_no_raw', 'cold_no_epoch', 'source_offline', 'source_read_error_retained', 'known_secret_hash', 'knowledge_source_txid', 'knowledge_source_wtxid', 'knowledge_source_block_hash', 'raw_operations', 'recovery_reactivated'}
    flags = {'pre_public_archive', 'source_locked', 'wallet_locked', 'cold_same', 'cold_no_signing', 'cold_no_raw', 'cold_no_epoch', 'source_offline', 'source_read_error_retained'}
    if any(len(v) != 2 for v in [rows, recoveries, rewinds, originals, fundings]) or [r['role'] for r in rows] != ['Initiator', 'Participant'] or len({r['archive_id'] for r in rows}) != 2 or len({r['session_id'] for r in rows}) != 2:
        raise ValueError('incomplete archived redemption evidence')
    for i, row in enumerate(rows):
        proof, rewind, parent = recoveries[i], rewinds[i], fundings[1-i]
        source = originals[1] if i == 0 else recoveries[0]
        if set(row) != fields or row['leg'] != ('second' if i == 0 else 'first') or row['chain'] != parent['chain'] or row['raw_operations'] != ['funding_preflight', 'broadcast'] or row['recovery_reactivated'] is not False or any(row[k] is not True for k in flags) or type(row['fresh_signatures']) is not int or row['fresh_signatures'] != 1:
            raise ValueError('archive redemption ownership/authority mismatch')
        if any(not isinstance(row[k], str) or not re.fullmatch(r'[0-9a-f]{64}', row[k]) for k in ['archive_id', 'session_id', 'candidate_context', 'txid', 'wtxid', 'known_secret_hash', 'knowledge_source_txid', 'knowledge_source_wtxid', 'knowledge_source_block_hash']):
            raise ValueError('invalid archive redemption public reference')
        if row['known_secret_hash'] != terms['secret_hash'] or any(row['knowledge_source_'+k] != source[k] for k in ['txid', 'wtxid', 'block_hash']):
            raise ValueError('archive public knowledge source mismatch')
        if proof['chain'] != parent['chain'] or proof['funding_txid'] != parent['txid'] or any(row[k] != proof[k] for k in ['txid', 'wtxid', 'fee_sat']) or row['fee_sat'] != '1000' or not isinstance(proof['confirmations'], str) or not re.fullmatch(r'[1-9][0-9]*', proof['confirmations']):
            raise ValueError('archive redemption differs from actual Core spend')
        if rewind['chain'] != parent['chain'] or rewind['old_txid'] != originals[i]['txid'] or rewind['old_block_hash'] != originals[i]['block_hash'] or rewind['funding_txid'] != parent['txid'] or any(rewind[k] is not True for k in ['mempool_empty', 'funding_unspent', 'zero_peers']):
            raise ValueError('archived target restoration not independently verified')


def verify_installed_redeem_evidence(rows, recoveries, rewinds, originals, fundings, terms):
    metadata = {'source_id', 'installation_id', 'wallet_id', 'workspace_restored',
                'installation_completed', 'explicit_candidate_selected', 'approvals',
                'cold_no_stage_or_send'}
    if not isinstance(rows, list) or len(rows) != 2:
        raise ValueError('incomplete installed redemptions')
    shared = []
    for row in rows:
        if not isinstance(row, dict) or not metadata.issubset(row) or row.get('role') not in ('Initiator', 'Participant'):
            raise ValueError('missing installed redemption metadata')
        if any(not isinstance(row[k], str) or not re.fullmatch(r'[0-9a-f]{64}', row[k]) for k in ['source_id', 'installation_id', 'wallet_id']):
            raise ValueError('invalid installed redemption source reference')
        role = row['role'].upper()
        if any(row[k] is not True for k in ['workspace_restored', 'installation_completed', 'explicit_candidate_selected', 'cold_no_stage_or_send']) or row['approvals'] != ['STAGE_'+role+'_REDEEM', 'SIGN_RECOVERY_PUBLIC_REDEEM', 'DISCLOSE_RECOVERY_PUBLIC_REDEEM', 'BROADCAST_'+role+'_REDEEM']:
            raise ValueError('installed redemption approvals or isolation incomplete')
        if 'fresh_signature_records' not in row or row.get('cold_no_signature_records') is not True or 'fresh_signatures' in row or 'cold_no_signing' in row:
            raise ValueError('ambiguous installed redemption signature evidence')
        base = {k: v for k, v in row.items() if k not in metadata | {'fresh_signature_records', 'cold_no_signature_records'}}
        # Shared checks measure authenticated records; no Native signing-call count is claimed.
        base['fresh_signatures'] = row['fresh_signature_records']
        base['cold_no_signing'] = row['cold_no_signature_records']
        shared.append(base)
    if any(len({row[k] for row in rows}) != 2 for k in ['source_id', 'installation_id', 'wallet_id']):
        raise ValueError('installed redemption sources repeated')
    verify_archive_redeem_evidence(shared, recoveries, rewinds, originals, fundings, terms)


def verify_inventory_ui(proof, terms, agreement_id, accept_id, resolution='Settled', expected_order_amount='100000000'):
    if resolution not in {'Settled', 'RefundConfirmed'}:
        raise ValueError('unsupported inventory acceptance resolution')
    if (not isinstance(expected_order_amount, str)
            or not re.fullmatch(r'[1-9][0-9]{0,19}', expected_order_amount)
            or not 100000000 <= int(expected_order_amount) <= 0xffffffffffffffff):
        raise ValueError('invalid expected inventory order amount')
    remaining = expected_order_amount if resolution == 'RefundConfirmed' else str(int(expected_order_amount) - 100000000)
    reads = (proof or {}).get('cold_ui_reads')
    if not isinstance(reads, dict) or set(reads) != {'history', 'signatures', 'maker_state', 'accept'} or any(type(n) is not int or n != 1 for n in reads.values()):
        raise ValueError('inventory cold UI reads missing or duplicated')
    if not proof or proof.get('watch_continued_in_isolation') is not True:
        raise ValueError('inventory checkpoint did not retain isolated observation')
    if not proof or proof.get('cold_equal') is not True or proof.get('accept_id_before') != accept_id or proof.get('accept_id_after') != accept_id:
        raise ValueError('inventory cold history or original acceptance differs')
    if proof.get('before', {}).get('remaining_amount') != expected_order_amount or proof['before'].get('reserved_amount') != '100000000' or proof.get('after', {}).get('remaining_amount') != remaining or proof['after'].get('reserved_amount') != '0':
        raise ValueError('inventory terminal conservation differs')
    history, signatures = proof.get('history', []), proof.get('signatures', [])
    if len(history) != 1 or len(signatures) != 1 or history[0].get('status') != 'completed' or signatures[0].get('status') != 'signed':
        raise ValueError('inventory intent is not a signed completed resolution')
    row, signed = history[0], signatures[0]
    for field, expected in [('order_id', terms['order_id']), ('trade_id', terms['trade_id']), ('agreement_id', agreement_id)]:
        if row.get(field) != expected or row.get('body', {}).get(field) != expected:
            raise ValueError('inventory resolution differs from the exact settled trade')
    if row['body'].get('resolution') != resolution or signed.get('body') != row['body']:
        raise ValueError('inventory ownership and resolution bodies differ')
    for field in ['checkpoint_revision', 'checkpoint_epoch']:
        if not isinstance(row.get(field), str) or not re.fullmatch(r'[1-9][0-9]*', row[field]):
            raise ValueError('inventory paired checkpoint missing')


def verify_fee_ui(proof, candidate, kind, leg):
    fields = {'txid', 'candidate_context', 'kind', 'leg', 'approval_buttons', 'cold_equal',
              'cold_io', 'cold_controls_disabled', 'cold_sdk_unchanged', 'signature_records', 'disclosure_records'}
    approvals = ['Save your fee candidate', 'Sign your fee transaction', 'Broadcast your fee transaction', 'Disclose your signed fee transaction']
    if not isinstance(proof, dict) or set(proof) != fields or not isinstance(candidate, dict):
        raise ValueError('missing actual fee UI proof')
    if kind not in {'CPFP', 'CANCEL'} or leg not in {'first', 'second'} or proof['kind'] != kind or proof['leg'] != leg or candidate.get('kind') != kind or candidate.get('leg') != leg:
        raise ValueError('fee UI role or kind differs')
    if proof['txid'] != candidate.get('txid') or proof['candidate_context'] != candidate.get('context') or proof['approval_buttons'] != approvals:
        raise ValueError('fee UI approval or original candidate differs')
    if proof['cold_equal'] is not True or proof['cold_sdk_unchanged'] is not True or proof['cold_controls_disabled'] is not True or proof['cold_io'] != {'queries': [], 'publishes': 0} or type(proof['cold_io']['publishes']) is not int:
        raise ValueError('fee cold history or isolation differs')
    if any(type(proof[k]) is not int or proof[k] != 1 for k in ['signature_records', 'disclosure_records']):
        raise ValueError('fee exact signed and disclosure history missing')


def verify_browser_runtime_pair(primary, peer, engine, peer_engine=None):
    engines = {'chromium', 'firefox', 'webkit'}
    if engine not in engines or peer_engine is not None and (
            peer_engine not in engines or peer_engine == engine):
        raise ValueError('browser runtime engine pair differs')
    if (peer_engine is None) != (peer is None):
        raise ValueError('browser runtime peer evidence differs')
    capabilities = {'secure_context', 'web_crypto', 'indexed_db', 'web_locks', 'websocket', 'native_wallet'}
    fields = capabilities | {'engine', 'version', 'user_agent'}
    records = [(primary, engine)] + ([] if peer_engine is None else [(peer, peer_engine)])
    for record, expected in records:
        if not isinstance(record, dict) or set(record) != fields or record['engine'] != expected:
            raise ValueError('browser runtime record differs')
        if any(record[field] is not True for field in capabilities) or any(
                not isinstance(record[field], str) or not record[field].strip()
                for field in ['version', 'user_agent']):
            raise ValueError('browser runtime capabilities differ')


def verify_core_tls_evidence(fixture, value):
    from urllib.parse import urlsplit
    try:
        tls = fixture['tls']
        fields = {'format', 'normal_verification', 'frontend', 'chain_endpoints',
                  'relay_endpoints', 'control_endpoint', 'actors'}
        if set(value) != fields or value['format'] != 'purity-owned-core-tls-v1' or value['normal_verification'] is not True:
            raise ValueError('normal TLS evidence missing')
        if value['frontend'] != tls['frontend'] or value['chain_endpoints'] != tls['chains'] or value['relay_endpoints'] != tls['relays'] or value['control_endpoint'] != tls['control']:
            raise ValueError('TLS endpoints differ')
        if len(tls['chains']) != 2 or len(set(tls['chains'])) != 2 or len(tls['relays']) != 2 or len(set(tls['relays'])) != 2:
            raise ValueError('independent TLS services missing')
        if [c['endpoint'] for c in fixture['chains']] != tls['chains'] or fixture['control'] != tls['control']:
            raise ValueError('runtime TLS routes differ')
        for raw, scheme, path in [(tls['frontend'], 'https', ''), (tls['control'], 'https', '/control'),
                                  *[(p, 'https', '/v1/query') for p in tls['chains']],
                                  *[(p, 'wss', '/ws') for p in tls['relays']]]:
            url = urlsplit(raw)
            if url.scheme != scheme or url.hostname != '127.0.0.1' or not url.port or url.path != path or url.username or url.password or url.query or url.fragment:
                raise ValueError('invalid isolated TLS endpoint')
        if set(value['actors']) != {'maker', 'taker'}:
            raise ValueError('independent actor evidence missing')
        hosts = ['api.purity.org', 'matcher.purity.org', 'orders.purity.org', 'swap.purity.org']
        for party, actor in value['actors'].items():
            if set(actor) != {'secure_context', 'security', 'network'} or actor['secure_context'] is not True:
                raise ValueError('actor secure context missing')
            security = actor['security']
            if set(security) != {'issuer', 'subjectName', 'protocol'} or security['issuer'] != 'Purity isolated browser test CA' or security['subjectName'] != 'localhost' or security['protocol'] not in ['TLS 1.2', 'TLS 1.3']:
                raise ValueError('actor certificate identity differs')
            origins = [tls['frontend'], *[p.removesuffix('/v1/query') for p in tls['chains']]]
            if party == 'maker':
                origins.append(tls['control'].removesuffix('/control'))
            network = actor['network']
            if set(network) != {'blocked_http_hosts', 'blocked_ws_hosts', 'allowed_http_origins', 'allowed_ws_urls', 'unexpected_egress'} or network['blocked_http_hosts'] != hosts or network['blocked_ws_hosts'] != hosts or network['allowed_http_origins'] != sorted(origins) or network['allowed_ws_urls'] != sorted(tls['relays']) or type(network['unexpected_egress']) is not int or network['unexpected_egress'] != 0:
                raise ValueError('unexpected actor network route')
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        raise ValueError('invalid owned Core TLS evidence') from error


def parse_args(argv=None):
    parser = argparse.ArgumentParser()
    for name in ['bitcoin', 'purity', 'directory']:
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--side', choices=['BUY', 'SELL'], required=True)
    parser.add_argument('--initiator', choices=['maker', 'taker'], required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--refund', action='store_true')
    mode.add_argument('--archive-refund', action='store_true')
    mode.add_argument('--installed-refund', action='store_true')
    mode.add_argument('--archive-redeem', action='store_true')
    mode.add_argument('--installed-redeem', action='store_true')
    mode.add_argument('--first-redeem', action='store_true')
    mode.add_argument('--swap', action='store_true')
    mode.add_argument('--fee-kind', choices=['CPFP', 'CANCEL'])
    parser.add_argument('--fee-leg', choices=['first', 'second'], default='first')
    parser.add_argument('--market-ui', action='store_true')
    parser.add_argument('--partial-fill', action='store_true')
    parser.add_argument('--inventory-ui', action='store_true')
    parser.add_argument('--receipt-ui', action='store_true')
    parser.add_argument('--settings-revocation', action='store_true')
    parser.add_argument('--installed-redeem-successor', action='store_true')
    parser.add_argument('--browser', choices=['chromium', 'firefox', 'webkit'], default='chromium')
    parser.add_argument('--peer-browser', choices=['chromium', 'firefox', 'webkit'])
    parser.add_argument('--tls', action='store_true')
    args = parser.parse_args(argv)
    if args.tls and (args.browser != 'chromium' or args.peer_browser or not args.market_ui):
        parser.error('--tls requires owned Chromium --market-ui without --peer-browser')
    if args.peer_browser and (not args.market_ui or args.peer_browser == args.browser):
        parser.error('--peer-browser requires a different engine and --market-ui')
    if args.installed_redeem_successor and not args.installed_redeem:
        parser.error('--installed-redeem-successor requires --installed-redeem')
    if args.partial_fill and not (args.market_ui and args.inventory_ui and (args.swap or args.refund)):
        parser.error('--partial-fill requires market UI, inventory UI and swap/refund')
    if args.market_ui and not (args.swap or args.refund or args.fee_kind):
        parser.error('--market-ui requires --swap, --refund or --fee-kind')
    if args.inventory_ui and not (args.market_ui and (args.swap or args.refund)):
        parser.error('--inventory-ui requires --market-ui with --swap or --refund')
    if args.receipt_ui and not (args.inventory_ui and args.swap):
        parser.error('--receipt-ui requires --inventory-ui --market-ui --swap')
    if args.settings_revocation and not (args.refund and args.market_ui and args.inventory_ui):
        parser.error('--settings-revocation requires --refund --market-ui --inventory-ui')
    return args


if __name__ == '__main__':
    raise SystemExit('Core RPC fixture retired. Run the Electrum scenarios listed in tests/regtest/README.md.')
