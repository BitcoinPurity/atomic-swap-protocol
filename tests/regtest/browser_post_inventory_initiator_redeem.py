"""Public structural checks for original-HTLC protection after inventory."""
import re


def validate_post_inventory_initiator_redeem(fixture,baseline,result,core):
    try:
        c=fixture['browser_swap_case'];terms=c['candidates'][1]['context']['accept']['payload']['settlement'];first=c['candidates'][1]['core']['txid'];target=core['target'];redeem=core['redeem']
        if c['post_inventory_initiator_redeem'] is not True or result['format']!='purity-browser-post-inventory-initiator-redeem-v1' or result['role']!='Initiator' or result['cold_initial'] is not True:raise ValueError('protective redeem must recover the cold Initiator')
        checkpoint={'format':'purity-browser-inventory-checkpoint-v1','ledger_json':baseline['inventory_result']['ledger_json']}
        if terms['initiator_party'] not in ['maker','taker']:raise ValueError('unknown Initiator party')
        expected_checkpoint=checkpoint if terms['initiator_party']=='maker' else None
        if result['maker_checkpoint']!=checkpoint or result['checkpoint']!=expected_checkpoint or result['source_checkpoint']!=expected_checkpoint or result['ledger_json']!=checkpoint['ledger_json'] or result['state']!=result['source_state'] or result['state']['recovery_only'] is not True or result['state']['role']!='Initiator' or any(type(v) is not bool for k,v in result['state'].items() if k!='role') or any(result[k] is not True for k in ['known_secret_preserved','old_material_preserved','outbox_preserved']):raise ValueError('protective redeem changed accounting, secret or quarantine')
        if any(result['state'][k] is not True for k in ['ready_sent','peer_ready','watch_installed','funding_released','secret_exposure_possible']):raise ValueError('Initiator public protection lost original monotonic flags')
        if target['removed_block']!=baseline['secondRedeemConfirmed']['block_hash'] or target['removed_depth']!='1' or target['funding_txid']!=first or int(target['funding_confirmations'])<1 or target['pool_empty'] is not True:raise ValueError('target lacks positive reorg and available funding evidence')
        if any(redeem[k]!=v for k,v in {'input_txid':first,'input_vout':'0','output_script':terms['second']['payout_script'],'output_amount':str(int(terms['second']['amount'])-1000),'fee_sat':'1000','sequence':'4294967293','confirmations':'1'}.items()):raise ValueError('actual protective redeem detached from old agreement')
        record=result['candidate']['record']
        if record['format']!='purity-browser-initiator-redeem-v1' or record['plan']['format']!='purity-browser-initiator-redeem-plan-v1' or record['plan']['target']['chain_profile']!=terms['second']['chain_profile'] or any(v[k] is not False for v in [record,record['plan']] for k in ['funds_authorized','broadcast_authorized','secret_exposure_authorized']):raise ValueError('protective record role, chain or authority differs from Native contract')
        if any(record[k]!=v for k,v in {'txid':redeem['txid'],'wtxid':redeem['wtxid'],'signed_tx_hex':redeem['raw_hex'],'fee_sat':'1000'}.items()) or record['plan']['target']['funding_txid']!=first or record['plan']['target']['funding_vout']!='0' or result['confirmed']!=redeem or result['outcome']!={'state':'accepted','txid':redeem['txid']}:raise ValueError('candidate does not bind actual confirmed protection')
        if result['approvals']!=['STAGE_INITIATOR_REDEEM','BROADCAST_INITIATOR_REDEEM'] or result['raw_uploads']!=['funding_preflight','broadcast'] or not result['query_legs'] or any(v!='second' for v in result['query_legs']):raise ValueError('protection lacks fresh one-chain approvals/dispatch')
        if any(type(result[k]) is not int or result[k]!=1 for k in ['signatures','new_candidates','new_attempts','new_deliveries']):raise ValueError('protected signature or durable attempt missing')
        for view,old in [(result['watch'],result['source_watch']),(result['peer_watch'],result['source_peer_watch'])]:
            if not isinstance(view['round'],str) or not re.fullmatch('(0|[1-9][0-9]{0,19})',view['round']) or int(view['round'])>0xffffffffffffffff or int(view['round'])<=int(old['round']):raise ValueError('post-inventory watch stopped')
            for n in ['first','second']:
                v=view['legs'][n]
                if any(v[k]!=x for k,x in core['final'][n].items()) or v['error'] is not None or any(type(v[k]) is not int or v[k]<1 for k in ['known_output_count','known_spend_count']):raise ValueError('protection not observed at final tips')
                if n=='second' and v['reorg_seen'] is not True:raise ValueError('first reorg history lost')
    except (KeyError,IndexError,TypeError) as error:
        raise ValueError('malformed post-inventory protective redeem') from error
