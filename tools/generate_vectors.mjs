// Specification fixtures only. All keys, coins and transaction inputs below are public and unusable.
// This program has no network, wallet, RPC or broadcast interface.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { CipherSuite, HkdfSha256 } from '@hpke/core';
import { DhkemX25519HkdfSha256 } from '@hpke/dhkem-x25519';
import { Chacha20Poly1305 } from '@hpke/chacha20poly1305';

const hex = b => Buffer.from(b).toString('hex');
const bytes = s => Buffer.from(s, 'hex');
const sha = b => createHash('sha256').update(b).digest();
const hash160 = b => createHash('ripemd160').update(sha(b)).digest();
const cat = (...b) => Buffer.concat(b.map(x => Buffer.from(x)));
const jcs = o => Buffer.from(canonicalize(o));
const tagged = (t, b) => { const h = sha(Buffer.from(t)); return sha(cat(h, h, b)); };
const digest = (t, o) => hex(tagged(t, jcs(o)));
const outputDir = process.env.PURITY_VECTOR_OUTPUT_DIR;
const legacyMarket = process.env.PURITY_VECTOR_LEGACY_MARKET === '1';
if (legacyMarket && !outputDir) throw Error('legacy compatibility fixtures require a separate output directory');
const mailboxNamespace = process.env.PURITY_REGTEST_MAILBOX_NAMESPACE;
if (mailboxNamespace && !outputDir) throw Error('isolated mailboxes require a separate output directory');
const anchorText = process.env.PURITY_REGTEST_ANCHOR_UTC;
const swapFeeCapText = process.env.PURITY_REGTEST_SWAP_FEE_CAP;
if (swapFeeCapText !== undefined && (!/^[1-9][0-9]{0,4}$/.test(swapFeeCapText) || BigInt(swapFeeCapText) < 1000n || BigInt(swapFeeCapText) > 10000n || !outputDir)) throw Error('swap fee fixture requires 1000..10000 sat and a separate output directory');
const swapFeeCap = swapFeeCapText ?? '1000';
const reverseLegs = process.env.PURITY_REGTEST_REVERSE_LEGS === '1';
const buyOrder = process.env.PURITY_REGTEST_BUY_ORDER === '1';
const runtimeProfileDir = process.env.PURITY_REGTEST_PROFILE_DIR;
const quoteAmount = process.env.PURITY_REGTEST_QUOTE_AMOUNT ?? '100000';
if (process.env.PURITY_REGTEST_QUOTE_AMOUNT !== undefined && (!outputDir || !/^[1-9][0-9]{4,8}$/.test(quoteAmount) || BigInt(quoteAmount) <= BigInt(swapFeeCap)))
  throw Error('fixture quote amount requires a separate output directory and must exceed the swap fee cap');
const signetProfiles = process.env.PURITY_SIGNET_VECTOR_PROFILES === '1';
const readyTtlText = process.env.PURITY_REGTEST_READY_TTL_SECONDS;
const readyTtl = readyTtlText === undefined ? 300 : Number(readyTtlText);
if (readyTtlText !== undefined && (!/^[1-9][0-9]*$/.test(readyTtlText) || readyTtl > 3600 || !outputDir)) throw Error('READY fixture TTL requires 1..3600 seconds and a separate output directory');
const orderTtlText = process.env.PURITY_REGTEST_ORDER_TTL_SECONDS;
const orderTtl = orderTtlText === undefined ? 300 : Number(orderTtlText);
if (orderTtlText !== undefined && (!/^[1-9][0-9]*$/.test(orderTtlText) || orderTtl > 3600 || !outputDir)) throw Error('ORDER fixture TTL requires 1..3600 seconds and a separate output directory');
const fundingOffsets = process.env.PURITY_REGTEST_FUNDING_DEADLINE_OFFSETS;
const extendedSettlement = process.env.PURITY_REGTEST_EXTENDED_SETTLEMENT_WINDOW === '1';
if (extendedSettlement && (!outputDir || fundingOffsets !== undefined)) throw Error('extended settlement window requires a separate output directory and its own funding offsets');
const [maxFirstFundingOffset, maxSecondFundingOffset, revealOffset] = extendedSettlement ? [1200, 1600, 1800] : [400, 800, 1000];
const [firstFundingOffset, secondFundingOffset] = fundingOffsets === undefined ? [maxFirstFundingOffset, maxSecondFundingOffset] : fundingOffsets.split(',').map(Number);
if (fundingOffsets !== undefined && (!/^\d{3},\d{3}$/.test(fundingOffsets) || !outputDir || firstFundingOffset <= 250 || firstFundingOffset > 400 || secondFundingOffset <= firstFundingOffset || secondFundingOffset > 800)) throw Error('funding fixture deadlines require ordered offsets within the TAKE constraints and a separate output directory');
const anchor = anchorText === undefined ? 1_800_000_000 : Number(anchorText);
if (!Number.isSafeInteger(anchor) || anchor < 500_000_000 || anchor > 0xffff_ffff - 7200) throw Error('invalid regtest anchor time');
if (anchorText !== undefined && !outputDir) throw Error('dynamic fixtures require a separate output directory');
if (reverseLegs && !outputDir) throw Error('reversed fixtures require a separate output directory');
if (buyOrder && !outputDir) throw Error('BUY fixtures require a separate output directory');
if (runtimeProfileDir && !outputDir) throw Error('runtime profiles require a separate output directory');
if (signetProfiles && (!outputDir || runtimeProfileDir)) throw Error('Signet fixtures require a separate output directory and profile set');
const at = offset => String(anchor + offset);
const save = (p, o) => writeFileSync(outputDir ? join(outputDir, basename(p)) : p, JSON.stringify(o, null, 2) + '\n');
const scalar = n => bytes(n.toString(16).padStart(64, '0'));
const makerKey = scalar(1), takerKey = scalar(2);
const maker = hex(schnorr.getPublicKey(makerKey)), taker = hex(schnorr.getPublicKey(takerKey));
const key = n => hex(secp256k1.getPublicKey(scalar(n), true));
const p2wpkh = k => '0014' + hex(hash160(bytes(k)));
const secret = Buffer.alloc(32, 7), secretHash = hex(sha(secret));
const profiles = Object.fromEntries(['bitcoin','purity'].map(c => {
  const p = JSON.parse(readFileSync(runtimeProfileDir ? join(runtimeProfileDir, `${c}.json`) : `specs/chain-profiles/${c}-${signetProfiles ? 'signet-v1' : 'vector'}.json`));
  if (runtimeProfileDir && (p.chain !== c || p.network !== 'regtest' || p.runtime_enabled !== true)) throw Error('invalid runtime fixture chain profile');
  return [c, { id: digest('Purity/ChainProfile/v1', p), profile: p }];
}));
const assets = Object.fromEntries(['bitcoin','purity'].map(c => {
  const a = { asset_version:'1', ticker:c === 'bitcoin' ? 'BTC' : legacyMarket ? 'PUR' : 'BTC1', chain_profile:profiles[c].id, decimals:'8' };
  return [c, { id:digest('Purity/AssetProfile/v1', a), asset:a }];
}));
const context = { context_version:'1', market:legacyMarket ? 'PUR/BTC' : 'BTC1/BTC', base_asset_profile:assets.purity.id, quote_asset_profile:assets.bitcoin.id, base_chain_profile:profiles.purity.id, quote_chain_profile:profiles.bitcoin.id };
const contextId = digest('Purity/NetworkContext/v1', context);
save('test-vectors/context.json', { profiles, assets, context, network_context:contextId });
const contact = (owner, n) => {
  const encryption_pubkey=hex(x25519.getPublicKey(scalar(n))), mailbox_salt=hex(mailboxNamespace ? tagged('Purity/TestMailbox/v1',cat(Buffer.from(mailboxNamespace),scalar(n+100))) : scalar(n+100));
  return { owner_pubkey:owner,encryption_pubkey,mailbox_salt,recipient_key_id:hex(tagged('Purity/EncryptionKey/v1',bytes(encryption_pubkey))),recipient_mailbox:hex(tagged('Purity/Mailbox/v1',cat(bytes(owner),bytes(encryption_pubkey),bytes(mailbox_salt)))),transport_hints:['wss://relay.invalid'] };
};
const makerContact=contact(maker,21), takerContact=contact(taker,22);
let nonceCounter=1000;
const sign = (body, sk) => {
  const event_id=hex(tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,jcs(body)));
  return { ...body,event_id,signature:hex(schnorr.sign(bytes(event_id),sk,Buffer.alloc(32))) };
};
const vectors=[];
const event = (type,payload,sk=makerKey,protocol='purity-order',nonce) => {
  const body={protocol,protocol_version:'1',message_type:type,network_context:contextId,author_pubkey:hex(schnorr.getPublicKey(sk)),created_at:at(0),expires_at:at(type==='READY'?readyTtl:type==='ORDER'?orderTtl:300),nonce:nonce??hex(scalar(nonceCounter++)),extensions:[],payload};
  const e=sign(body,sk); vectors.push({name:type+'-'+vectors.length,canonical_hex:hex(jcs(body)),event:e}); return e;
};
const order=event('ORDER',{context,side:buyOrder?'BUY':'SELL',price:{N:quoteAmount,D:'1'},amount:'100000000',min_fill:'10000000',initiator_party:reverseLegs?'taker':'maker',capabilities:{swap_versions:['1'],template_ids:['p2wsh-sha256-cltv-v1']},contact:makerContact});
const chainIds=[profiles.bitcoin.id,profiles.purity.id].sort();
const risk={policy_version:'test-v1',clock_uncertainty_seconds:'2',chains:chainIds.map(chain_profile=>({chain_profile,min_confirmations:'1',min_chainwork_delta:'0',mtp_advance_seconds:'10',mtp_lag_seconds:'10',confirmation_budget_seconds:'60',observation_budget_seconds:'60',reorg_margin_seconds:'60',fee_bump_margin_seconds:'60',required_observation:'confirmed-only',require_replacement:false}))};
const take=event('TAKE',{order_id:order.event_id,observed_revision:'0',fill_amount:'100000000',base_amount:'100000000',quote_amount:quoteAmount,keysets:chainIds.map((chain_profile,i)=>({chain_profile,redeem_pubkey:key(30+i*2),refund_pubkey:key(31+i*2)})),destinations:chainIds.map((chain_profile,i)=>({chain_profile,payout_script:p2wpkh(key(30+i*2)),refund_script:p2wpkh(key(31+i*2))})),contact:takerContact,...(reverseLegs?{secret_hash:secretHash}:{}),constraints:{swap_versions:['1'],template_ids:['p2wsh-sha256-cltv-v1'],min_lock_gap:'600',max_lock_gap:'7200',latest_first_funding_utc:at(maxFirstFundingOffset),latest_second_funding_utc:at(maxSecondFundingOffset),latest_reveal_utc:at(revealOffset),risk,fees:chainIds.map(chain_profile=>({chain_profile,max_fee:swapFeeCap,min_net_amount:'90000',min_cpfp_reserve:'10000'}))}},takerKey);
const acceptNonce=hex(scalar(nonceCounter++));
const tradeId=hex(tagged('Purity/Trade/v1',cat(bytes(order.event_id),bytes(take.event_id),bytes(acceptNonce))));
const tk = c => take.payload.keysets.find(k=>k.chain_profile===profiles[c].id);
const dest = c => take.payload.destinations.find(k=>k.chain_profile===profiles[c].id);
const terms={terms_version:'1',swap_version:'1',template_id:'p2wsh-sha256-cltv-v1',trade_id:tradeId,order_id:order.event_id,take_id:take.event_id,context,maker_pubkey:maker,taker_pubkey:taker,initiator_party:reverseLegs?'taker':'maker',first:{chain_profile:profiles.purity.id,asset_profile:assets.purity.id,amount:'100000000',redeem_pubkey:tk('purity').redeem_pubkey,refund_pubkey:key(12),payout_script:dest('purity').payout_script,refund_script:p2wpkh(key(12)),refund_locktime:at(7200),fee_cap:swapFeeCap,min_net_amount:String(100000000n-BigInt(swapFeeCap)),cpfp_reserve:'10000'},second:{chain_profile:profiles.bitcoin.id,asset_profile:assets.bitcoin.id,amount:quoteAmount,redeem_pubkey:key(11),refund_pubkey:tk('bitcoin').refund_pubkey,payout_script:p2wpkh(key(11)),refund_script:dest('bitcoin').refund_script,refund_locktime:at(3600),fee_cap:swapFeeCap,min_net_amount:String(BigInt(quoteAmount)-BigInt(swapFeeCap)),cpfp_reserve:'10000'},secret_hash:secretHash,secret_size:'32',deadlines:{first_funding_utc:at(firstFundingOffset),second_funding_utc:at(secondFundingOffset),latest_reveal_utc:at(revealOffset)},risk};
if (buyOrder) {
  const pur = terms.first;
  terms.first = {...terms.second,redeem_pubkey:tk('bitcoin').redeem_pubkey,refund_pubkey:key(12),payout_script:dest('bitcoin').payout_script,refund_script:p2wpkh(key(12)),refund_locktime:at(7200)};
  terms.second = {...pur,redeem_pubkey:key(11),refund_pubkey:tk('purity').refund_pubkey,payout_script:p2wpkh(key(11)),refund_script:dest('purity').refund_script,refund_locktime:at(3600)};
}
if (reverseLegs) {
  const first = terms.first;
  terms.first = { ...terms.second, refund_locktime: at(7200) };
  terms.second = { ...first, refund_locktime: at(3600) };
}
const agreement=digest('Purity/Settlement/v1',terms);
event('ACCEPT',{order_id:order.event_id,take_id:take.event_id,trade_id:tradeId,fill_amount:'100000000',price:order.payload.price,settlement:terms,agreement_id:agreement,reservation_deadline:at(extendedSettlement ? 890 : 250)},makerKey,'purity-order',acceptNonce);
event('REJECT',{order_id:order.event_id,take_id:take.event_id,reason_code:'INDEPENDENT_REJECTION_EXAMPLE'});
const update=event('ORDER_UPDATE',{order_id:order.event_id,revision:'1',previous_update_id:order.event_id,remaining_amount:'100000000',reserved_amount:'100000000',status:'RESERVED'});
event('CANCEL',{order_id:order.event_id,revision:'2',previous_update_id:update.event_id,reason_code:'STOP_NEW_TAKES'});
const common={trade_id:tradeId,agreement_id:agreement};
const readiness={observation_start:chainIds.map(chain_profile=>{
  const profile=Object.values(profiles).find(p=>p.id===chain_profile).profile;
  return {chain_profile,height:runtimeProfileDir||signetProfiles?profile.identity.anchor_height:'101',block_hash:runtimeProfileDir||signetProfiles?profile.identity.anchor_hash:'11'.repeat(32)};
}),capabilities:chainIds.map(chain_profile=>({chain_profile,mempool:false,history:'block-hint',rbf:'Unknown'}))};
const readyInitiator=event('READY',{...common,sender_role:'Initiator',...readiness},reverseLegs?takerKey:makerKey,'purity-swap');
const readyParticipant=event('READY',{...common,sender_role:'Participant',...readiness},reverseLegs?makerKey:takerKey,'purity-swap');
event('FUNDING_NOTICE',{...common,leg:'first',txid:'44'.repeat(32),vout:'0',amount:terms.first.amount,script_hash:'55'.repeat(32),ready_events:[readyInitiator,readyParticipant]},reverseLegs?takerKey:makerKey,'purity-swap');
const abort=event('ABORT',{...common,phase:'WAIT_INITIATOR_CONFIRMATIONS',reason_code:'CUTOFF',known_transactions:[]},makerKey,'purity-swap');
event('ABORT_ACK',{...common,abort_id:abort.event_id,stopped_actions:['first-funding-rebroadcast']},takerKey,'purity-swap');
const receiptBody={receipt_version:'1',trade_id:tradeId,order_id:order.event_id,agreement_id:agreement,maker_pubkey:maker,taker_pubkey:taker,context,base_amount:'100000000',quote_amount:quoteAmount,price:order.payload.price,first:{funding_txid:'44'.repeat(32),funding_vout:'0',redeem_txid:'66'.repeat(32),block_hash:'77'.repeat(32),block_height:'110',block_mtp:at(100)},second:{funding_txid:'88'.repeat(32),funding_vout:'0',redeem_txid:'99'.repeat(32),block_hash:'aa'.repeat(32),block_height:'111',block_mtp:at(90)},settled_time_mtp:at(100)};
const receiptId=digest('Purity/Receipt/v1',receiptBody);
event('RECEIPT_PROPOSE',{...common,receipt_id:receiptId,receipt_body:receiptBody},makerKey,'purity-swap');
event('TRADE_RECEIPT',{receipt_id:receiptId,receipt_body:receiptBody});
event('TRADE_RECEIPT',{receipt_id:receiptId,receipt_body:receiptBody},takerKey);
save('test-vectors/events.json',vectors);
save('test-vectors/derivations.json',{order_id:order.event_id,take_id:take.event_id,accept_nonce:acceptNonce,trade_id:tradeId,settlement:terms,agreement_id:agreement,receipt_body:receiptBody,receipt_id:receiptId});

const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
const M={encryption_version:'1',kem_id:'32',kdf_id:'1',aead_id:'3',padding_mode:'bucket-1024',recipient_mailbox:makerContact.recipient_mailbox,recipient_key_id:makerContact.recipient_key_id};
const H={protocol:'purity-wire',protocol_version:'1',message_type:'PRIVATE',network_context:contextId,author_pubkey:taker,created_at:take.created_at,expires_at:take.expires_at,nonce:hex(scalar(2000)),extensions:[]};
const info={domain:'Purity/Private/v1',network_context:contextId,...M};
const recipientKey=await suite.kem.importKey('raw',bytes(makerContact.encryption_pubkey),true);
const sender=await suite.createSenderContext({recipientPublicKey:recipientKey,info:jcs(info),ekm:scalar(23)});
const enc=hex(sender.enc),aad={header:H,encryption:M,enc};
const inner=jcs(take),plain=Buffer.alloc(Math.ceil((4+inner.length)/1024)*1024);plain.writeUInt32BE(inner.length);inner.copy(plain,4);
const ciphertext=Buffer.from(await sender.seal(plain,jcs(aad)));
const outer=sign({...H,payload:{...M,enc,ciphertext:ciphertext.toString('base64url')}},takerKey);
save('test-vectors/private.json',{warning:'PUBLIC TEST KEYS ONLY',test_recipient_private_key:hex(scalar(21)),test_ephemeral_ikm:hex(scalar(23)),inner:take,info_object:info,info_hex:hex(jcs(info)),aad_object:aad,aad_hex:hex(jcs(aad)),enc,ciphertext:hex(ciphertext),plaintext_hex:hex(plain),outer});

const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const compact=n=>{if(n>=253)throw Error('fixture size exceeds short CompactSize');return Buffer.from([n]);};
const variable=b=>cat(compact(b.length),b);
const T=anchor+3600;
const tBytes=u32(T); // positive four-byte ScriptNum for this timestamp, minimal
const script=cat(bytes('6382012088a820'),bytes(secretHash),bytes('8821'),bytes(key(11)),bytes('ac6704'),tBytes,bytes('b17521'),bytes(key(12)),bytes('ac68'));
const scriptPub=cat(bytes('0020'),sha(script));
const inputKey=scalar(10),inputPub=secp256k1.getPublicKey(inputKey,true);
const pubhash=hash160(inputPub),scriptCode=cat(bytes('76a914'),pubhash,bytes('88ac'));
const seq=u32(0xfffffffd),version=u32(2);
const output=(amount,s)=>cat(u64(amount),variable(s));
const sourceOutpoint=cat(Buffer.alloc(32,0x42),u32(1));
const transactions=[];
const makeTx=(name,outpoint,inputAmount,code,outputs,lock,sk,witnessItems)=>{
 const outs=cat(...outputs),lockBytes=u32(lock);
 const preimage=cat(version,sha(sha(outpoint)),sha(sha(seq)),outpoint,variable(code),u64(inputAmount),seq,sha(sha(outs)),lockBytes,u32(1));
 const sighash=sha(sha(preimage));
 const compactSig=secp256k1.sign(sighash,sk,{prehash:false,extraEntropy:false});
 const sig=cat(secp256k1.Signature.fromBytes(compactSig).toBytes('der'),Buffer.from([1]));
 const witness=witnessItems(sig),vin=cat(compact(1),outpoint,Buffer.from([0]),seq),vout=cat(compact(outputs.length),outs);
 const stripped=cat(version,vin,vout,lockBytes);
 const raw=cat(version,bytes('0001'),vin,vout,compact(witness.length),...witness.map(variable),lockBytes);
 const tx={name,stripped_hex:hex(stripped),raw_hex:hex(raw),txid:hex(Buffer.from(sha(sha(stripped))).reverse()),wtxid:hex(Buffer.from(sha(sha(raw))).reverse()),sighash_preimage:hex(preimage),sighash:hex(sighash),signature_compact:hex(compactSig),signing_pubkey:hex(secp256k1.getPublicKey(sk,true)),input_amount:String(inputAmount),script_code:hex(code)};
 transactions.push(tx);return tx;
};
const funding=makeTx('funding',sourceOutpoint,201000,scriptCode,[output(100000,scriptPub),output(100000,bytes(p2wpkh(hex(inputPub))))],0,inputKey,sig=>[sig,inputPub]);
const htlcOutpoint=cat(Buffer.from(bytes(funding.txid)).reverse(),u32(0));
makeTx('redeem',htlcOutpoint,100000,script,[output(99000,bytes(p2wpkh(key(11))))],0,scalar(11),sig=>[sig,secret,Buffer.from([1]),script]);
makeTx('refund',htlcOutpoint,100000,script,[output(98000,bytes(p2wpkh(key(12))))],T,scalar(12),sig=>[sig,Buffer.alloc(0),script]);
makeTx('cancel',sourceOutpoint,201000,scriptCode,[output(198000,bytes(p2wpkh(hex(inputPub))))],0,inputKey,sig=>[sig,inputPub]);
save('test-vectors/htlc.json',{warning:'SYNTHETIC INPUTS: never broadcast or fund; not evidence of node acceptance',secret:hex(secret),secret_hash:secretHash,refund_locktime:String(T),witness_script:hex(script),script_pubkey:hex(scriptPub),transactions});
save('test-vectors/jcs.json',[
 {name:'RFC8785 number serialization sample',input:'{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001]}',canonical:'{"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27]}'},
 {name:'RFC8785 UTF-16 ordering keys',input:'{"€":"euro","\\r":"CR","דּ":"hebrew","1":"one","😀":"emoji","\\u0080":"control","ö":"o"}',canonical:'{"\\r":"CR","1":"one","\u0080":"control","ö":"o","€":"euro","😀":"emoji","דּ":"hebrew"}'},
 {name:'string escaping and literals',input:'{"z":[true,false,null],"a":"\\u000f\\n\\\"\\\\/"}',canonical:'{"a":"\\u000f\\n\\\"\\\\/","z":[true,false,null]}'},
]);
const scenarios=[
 ['V3-M1','cancel_broadcast_original_confirms','FUNDING_CANCEL_BROADCAST','original funding reaches risk depth','HTLC_RECOVERY; do not release inventory'],
 ['V3-M2','legacy_input','INITIATOR_FUNDING_CREATED','legacy or nested input','reject before signer/freeze'],
 ['V3-M3','non_rbf_refund_pinning','SECRET_OBSERVED','Never/OptIn backend rejects replacement','reconcile and recover; no guaranteed redeem win'],
 ['V3-M4','mtp_advance_budget_breached','WAIT_PARTICIPANT_CONFIRMATIONS','tip MTP outruns assumed advance','disable first reveal'],
 ['V3-M5','take_role_override','OPEN','TAKE includes initiator_party','reject unknown field'],
 ['V3-M6','mtp_equals_locktime','REFUND_WAIT','tip MTP == refund locktime','remain REFUND_WAIT'],
 ['V3-M7','peer_ready_lost','WAIT_READY','own READY sent; peer funding arrives','watch and retrieve READY; do not forget or unsafe-fund'],
 ['V3-M8','secret_in_sign_request','WAIT_PARTICIPANT_CONFIRMATIONS','SignRequest carries preimage or full secret witness','reject SecretInRequest'],
];
save('test-vectors/state-scenarios.json',scenarios.map(([requirement,name,initial,event,assertion])=>({requirement,name,initial,event,expected:'reject-or-recover',assertion,execution_status:'specification-only; runtime test required in Phase 5/6'})));
console.log(`Generated ${vectors.length} signed events, HPKE, 4 synthetic transactions and 8 specified failure scenarios.`);
