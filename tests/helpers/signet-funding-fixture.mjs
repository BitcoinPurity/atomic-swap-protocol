import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash,createHmac} from 'node:crypto';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {x25519} from '@noble/curves/ed25519.js';
import canonicalize from 'canonicalize';

export function signetFundingFixture(signet,side='SELL',reverse=false,anchor=1800000000){
  const dir=mkdtempSync(join(tmpdir(),'purity-signet-funding-'));
  try{
    const child=spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env:{...process.env,
      PURITY_VECTOR_OUTPUT_DIR:dir,PURITY_SIGNET_VECTOR_PROFILES:signet?'1':'0',PURITY_REGTEST_ANCHOR_UTC:String(anchor),
      PURITY_REGTEST_BUY_ORDER:side==='BUY'?'1':'0',PURITY_REGTEST_REVERSE_LEGS:reverse?'1':'0'},encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);
    const identities=JSON.parse(readFileSync(join(dir,'context.json')));
    const events=JSON.parse(readFileSync(join(dir,'events.json'))).map(item=>item.event);
    const event=type=>events.find(event=>event.message_type===type);
    const {context:c}=identities;
    return {identities,context:{order:event('ORDER'),take:event('TAKE'),accept:event('ACCEPT'),now_utc:String(anchor+1),
      asset_limits:{base_asset_profile:c.base_asset_profile,quote_asset_profile:c.quote_asset_profile,
        base_chain_profile:c.base_chain_profile,quote_chain_profile:c.quote_chain_profile,base_decimals:'8',
        quote_decimals:'8',base_max_money:'2100000000000000',quote_max_money:'2100000000000000',base_dust:'546',quote_dust:'546'}},
      first_notice:event('FUNDING_NOTICE'),
      initiator_ready:events.find(e=>e.message_type==='READY'&&e.payload.sender_role==='Initiator'),
      participant_ready:events.find(e=>e.message_type==='READY'&&e.payload.sender_role==='Participant')};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

const sha=value=>createHash('sha256').update(value).digest();
const hex=value=>Buffer.from(value).toString('hex');
const bytes=value=>Buffer.from(value,'hex');
const tagged=(domain,value)=>{
  const tag=sha(Buffer.from(domain));
  return hex(sha(Buffer.concat([tag,tag,value])));
};
function ownedSignetKeys(seed,nonce){
  const derive=(parent,index)=>{
    const input=Buffer.alloc(37);
    parent.subarray(0,32).copy(input,1);
    input.writeUInt32BE(index+0x80000000,33);
    const child=createHmac('sha512',parent.subarray(32)).update(input).digest();
    const scalar=(BigInt('0x'+hex(parent.subarray(0,32)))+BigInt('0x'+hex(child.subarray(0,32))))%secp256k1.Point.Fn.ORDER;
    bytes(scalar.toString(16).padStart(64,'0')).copy(child);
    return child;
  };
  const root=createHmac('sha512','Bitcoin seed').update(seed).digest();
  const chunks=Array.from({length:11},(_,i)=>Number.parseInt(nonce.slice(i*6,i*6+6),16));
  const parent=[707552,1,3,...chunks].reduce(derive,root);
  const keys=[1,4,5,6,7,8,9,10].map(slot=>derive(parent,slot).subarray(0,32));
  const owner_pubkey=hex(schnorr.getPublicKey(keys[0])),encryption_pubkey=hex(x25519.getPublicKey(keys[6])),mailbox_salt=hex(keys[7]);
  return {identity:keys[0],contact:{owner_pubkey,encryption_pubkey,mailbox_salt,
    recipient_key_id:tagged('Purity/EncryptionKey/v1',bytes(encryption_pubkey)),
    recipient_mailbox:tagged('Purity/Mailbox/v1',Buffer.concat([owner_pubkey,encryption_pubkey,mailbox_salt].map(bytes))),
    transport_hints:[]},public:{format:'purity-signet-swap-public-v1',identity_pubkey:owner_pubkey,
    bitcoin:{redeem_pubkey:hex(secp256k1.getPublicKey(keys[1],true)),refund_pubkey:hex(secp256k1.getPublicKey(keys[2],true))},
    purity:{redeem_pubkey:hex(secp256k1.getPublicKey(keys[3],true)),refund_pubkey:hex(secp256k1.getPublicKey(keys[4],true))},
    secret_hash:hex(sha(sha(keys[5])))}};
}

export function ownedSignetFundingFixture(seed,nonce,receive,{reverse=false,side='SELL',modifyTerms,anchor,fundingConfirmations}={}){
  const f=signetFundingFixture(true,side,reverse,anchor);
  const keys=ownedSignetKeys(seed,nonce),own=keys.public,takerKey=Buffer.alloc(32,0);takerKey[31]=2;
  const signed=(event,key)=>{
    const {event_id,signature,...body}=event;
    const id=tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,Buffer.from(canonicalize(body)));
    return {...body,event_id:id,signature:hex(schnorr.sign(bytes(id),key,Buffer.alloc(32)))};
  };
  const {order,take,accept}=f.context;
  order.author_pubkey=own.identity_pubkey;
  order.payload.contact=keys.contact;
  f.context.order=signed(order,keys.identity);
  take.payload.order_id=f.context.order.event_id;
  if (fundingConfirmations) {
    for (const risk of take.payload.constraints.risk.chains) {
      const chain = risk.chain_profile === f.identities.profiles.bitcoin.id ? 'bitcoin' : 'purity';
      risk.min_confirmations = fundingConfirmations[chain];
    }
    accept.payload.settlement.risk = take.payload.constraints.risk;
  }
  f.context.take=signed(take,takerKey);
  const tradeId=tagged('Purity/Trade/v1',Buffer.concat([f.context.order.event_id,f.context.take.event_id,accept.nonce].map(bytes)));
  const terms=accept.payload.settlement;
  Object.assign(terms,{trade_id:tradeId,order_id:f.context.order.event_id,take_id:f.context.take.event_id,maker_pubkey:own.identity_pubkey});
  if(!reverse)terms.secret_hash=own.secret_hash;
  for(const leg of ['first','second']){
    const role=(leg==='first')!==reverse?'refund':'redeem';
    const entry=terms[leg],chain=entry.chain_profile===f.identities.profiles.bitcoin.id?'bitcoin':'purity';
    entry[role+'_pubkey']=own[chain][role+'_pubkey'];
    entry[role==='refund'?'refund_script':'payout_script']=receive[chain].script_pubkey;
  }
  modifyTerms?.(terms);
  const agreementId=tagged('Purity/Settlement/v1',Buffer.from(canonicalize(terms)));
  accept.author_pubkey=own.identity_pubkey;
  Object.assign(accept.payload,{trade_id:tradeId,agreement_id:agreementId,order_id:terms.order_id,take_id:terms.take_id});
  f.context.accept=signed(accept,keys.identity);
  for(const [name,owned] of [['initiator_ready',!reverse],['participant_ready',reverse]]){
    const event=f[name],key=owned?keys.identity:takerKey;
    event.author_pubkey=hex(schnorr.getPublicKey(key));
    Object.assign(event.payload,{trade_id:tradeId,agreement_id:agreementId});
    f[name]=signed(event,key);
  }
  return {...f,own,contact:keys.contact,localLeg:reverse?'second':'first'};
}
