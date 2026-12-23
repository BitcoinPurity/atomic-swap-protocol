import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash,createHmac} from 'node:crypto';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import canonicalize from 'canonicalize';
import {signetControlFixture} from '../helpers/signet-controls.mjs';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),j=JSON.stringify,aux=new Uint8Array(32).fill(41),entropy=new Uint8Array(96).fill(42);
function verifyIndependent(raw,expected){
 const e=JSON.parse(raw),{event_id,signature,...body}=e;assert.deepEqual(body,expected);assert.equal(raw,canonicalize(e));
 const tag=createHash('sha256').update(`Purity/${e.protocol}/${e.protocol_version}/${e.message_type}`).digest(),id=createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).digest();
 assert.equal(event_id,id.toString('hex'));assert(schnorr.verify(Buffer.from(signature,'hex'),id,Buffer.from(e.author_pubkey,'hex')));
 for(const name of ['secret_hex','private_key','maker_identity_nonce'])assert(!raw.includes(name));return e;
}
function prepared(f,p,draft=f.draft){return JSON.parse(w.prepare_signet_swap_control(f.seeds[p],f.nonces[p],j(f.contexts[p]),j(draft),f.event_nonce));}
function signed(f,p,draft=f.draft){return w.sign_signet_swap_control(f.seeds[p],f.nonces[p],j(f.contexts[p]),j(draft),f.event_nonce,aux);}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])test(`Signet ABORT ${side}/${initiator}/${party} commits exact signed contract with no funds authority`,()=>{
 assert.equal(typeof w.prepare_signet_swap_control,'function');const f=signetControlFixture(side,initiator),c=f.contexts[party],terms=c.accept.payload.settlement;
 const body={protocol:'purity-swap',protocol_version:'1',message_type:'ABORT',network_context:c.order.network_context,author_pubkey:c[party==='maker'?'order':'take'].author_pubkey,created_at:f.now,expires_at:f.draft.expires_at,nonce:f.event_nonce,extensions:[],payload:{trade_id:terms.trade_id,agreement_id:c.accept.payload.agreement_id,phase:'NEGOTIATED',reason_code:'USER_ABORT',known_transactions:[]}};
 const preview=prepared(f,party);assert.deepEqual(preview.body,body);for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(preview[k],false);
 const raw=signed(f,party),event=verifyIndependent(raw,body),history=JSON.parse(w.verify_signet_swap_control(f.seeds[party],f.nonces[party],j(c),raw,true));
 assert.equal(history.inner_event_json,raw);assert.equal(history.inner_event_id,event.event_id);assert.equal(history.local_author_pubkey,body.author_pubkey);assert.equal(history.message_type,'ABORT');
 assert.deepEqual(f.seeds[party],new Uint8Array(32).fill(party==='maker'?17:18));
});
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Signet ABORT/ACK ${side}/${initiator} private exchange binds original peer and exact abort`,()=>{
 const f=signetControlFixture(side,initiator);assert.equal(typeof w.inspect_signet_peer_swap_control,'function');
 for(const party of ['maker','taker']){
  const peer=party==='maker'?'taker':'maker',a=signed(f,party),ca=j(f.contexts[party]),cp=j(f.contexts[peer]);
  const outer=w.seal_signet_swap_control(f.seeds[party],f.nonces[party],ca,a,entropy),view=JSON.parse(w.inspect_signet_peer_swap_control(f.seeds[peer],f.nonces[peer],cp,outer));
  assert.equal(view.inner_event_json,a);assert.equal(view.inner_event_id,JSON.parse(a).event_id);assert.equal(view.outer_event_id,JSON.parse(outer).event_id);
  const d={message_type:'ABORT_ACK',peer_abort_json:a,expires_at:f.draft.expires_at},ack=signed(f,peer,d),body=prepared(f,peer,d).body;
  verifyIndependent(ack,body);assert.deepEqual(body.payload,{trade_id:f.contexts[peer].accept.payload.trade_id,agreement_id:f.contexts[peer].accept.payload.agreement_id,abort_id:JSON.parse(a).event_id,stopped_actions:[]});
  const envelope=w.seal_signet_swap_control(f.seeds[peer],f.nonces[peer],cp,ack,entropy),opened=JSON.parse(w.inspect_signet_peer_swap_control(f.seeds[party],f.nonces[party],ca,envelope));
  assert.equal(opened.message_type,'ABORT_ACK');assert.equal(opened.inner_event_json,ack);assert.throws(()=>w.inspect_signet_peer_swap_control(f.seeds[peer],f.nonces[peer],cp,envelope));
 }
});
test('Signet controls reject wrong owner, identity path, network, forged original and ambiguous or inflated claims',()=>{
 const f=signetControlFixture(),c=j(f.contexts.maker),d=j(f.draft);assert.equal(typeof w.prepare_signet_swap_control,'function');
 for(const [seed,nonce,context]of [[f.seeds.taker,f.nonces.maker,c],[f.seeds.maker,'00'.repeat(32),c],[f.seeds.maker,'a1'.repeat(32),c],[f.seeds.maker,f.nonces.maker,j({...f.contexts.maker,maker_identity_nonce:'a3'.repeat(32)})],[f.seeds.maker,f.nonces.maker,j(signetFundingFixture(false).context)]])assert.throws(()=>w.prepare_signet_swap_control(seed,nonce,context,d,f.event_nonce));
 const forged=structuredClone(f.contexts.maker);forged.accept.signature='00'.repeat(64);assert.throws(()=>w.prepare_signet_swap_control(f.seeds.maker,f.nonces.maker,j(forged),d,f.event_nonce));
 for(const change of [{expires_at:f.now},{expires_at:'1800003602'},{expires_at:'01800000101'},{phase:'bad phase'},{reason_code:'bad reason'},{known_transactions:[{leg:'first',txid:'ff'.repeat(32),kind:'funding'},{leg:'first',txid:'ff'.repeat(32),kind:'funding'}]},{known_transactions:[{leg:'second',txid:'ff'.repeat(32),kind:'funding'},{leg:'first',txid:'ff'.repeat(32),kind:'funding'}]},{stopped_actions:['BROADCAST_FUNDING']},{trade_id:'ff'.repeat(32)}])assert.throws(()=>prepared(f,'maker',{...f.draft,...change}));
 assert.throws(()=>w.prepare_signet_swap_control(f.seeds.maker,f.nonces.maker,c,d.replace('"phase":','"phase":"OTHER","phase":'),f.event_nonce));
 assert.throws(()=>w.prepare_signet_swap_control(f.seeds.maker,f.nonces.maker,c,d,'00'.repeat(32)));
 const self=signed(f,'maker');assert.throws(()=>prepared(f,'maker',{message_type:'ABORT_ACK',peer_abort_json:self,expires_at:f.draft.expires_at}));
 assert.throws(()=>prepared(f,'taker',{message_type:'ABORT_ACK',peer_abort_json:self,expires_at:f.draft.expires_at,stopped_actions:['STOP']}));
});
test('historical Signet controls survive expiry but cannot renew or encrypt for sending after expiry',()=>{
 const f=signetControlFixture(),raw=signed(f,'maker'),later=j({...f.contexts.maker,now_utc:f.draft.expires_at});
 const history=JSON.parse(w.verify_signet_swap_control(f.seeds.maker,f.nonces.maker,later,raw,true));assert.equal(history.inner_event_json,raw);
 assert.throws(()=>w.seal_signet_swap_control(f.seeds.maker,f.nonces.maker,later,raw,entropy));
 const outer=w.seal_signet_swap_control(f.seeds.maker,f.nonces.maker,j(f.contexts.maker),raw,entropy);
 assert.throws(()=>w.inspect_signet_peer_swap_control(f.seeds.taker,f.nonces.taker,j({...f.contexts.taker,now_utc:f.draft.expires_at}),outer));
 assert.throws(()=>w.verify_signet_swap_control(f.seeds.maker,f.nonces.maker,j({...f.contexts.maker,now_utc:String(f.at)}),raw,true));
 const changed=JSON.parse(raw);changed.payload.reason_code='CHANGED';assert.throws(()=>w.verify_signet_swap_control(f.seeds.taker,f.nonces.taker,j(f.contexts.taker),j(changed),false));
});

test('Signet ACK reference authentication binds original opposite-party abort and retains advisory peer claims without executing them',()=>{
 assert.equal(typeof w.verify_signet_swap_control_ack,'function');const f=signetControlFixture(),abort=signed(f,'maker'),draft={message_type:'ABORT_ACK',peer_abort_json:abort,expires_at:f.draft.expires_at},ack=signed(f,'taker',draft);
 const checked=(a,b,local=false)=>JSON.parse(w.verify_signet_swap_control_ack(f.seeds[local?'taker':'maker'],f.nonces[local?'taker':'maker'],j(f.contexts[local?'taker':'maker']),a,b,local));
 assert.equal(checked(abort,ack).abort_reference_authenticated,true);assert.equal(checked(abort,ack,true).abort_reference_authenticated,true);
 const other=w.sign_signet_swap_control(f.seeds.maker,f.nonces.maker,j(f.contexts.maker),j(f.draft),'ab'.repeat(32),aux);assert.throws(()=>checked(other,ack));assert.throws(()=>checked(ack,abort));
 let key=createHmac('sha512','Bitcoin seed').update(f.seeds.taker).digest();const path=[707552,1,3,...Array.from({length:11},(_,i)=>Number.parseInt(f.nonces.taker.slice(i*6,i*6+6),16)),1];
 for(const index of path){const input=Buffer.alloc(37);key.subarray(0,32).copy(input,1);input.writeUInt32BE(index+0x80000000,33);const next=createHmac('sha512',key.subarray(32)).update(input).digest(),scalar=(BigInt('0x'+key.subarray(0,32).toString('hex'))+BigInt('0x'+next.subarray(0,32).toString('hex')))%secp256k1.Point.Fn.ORDER;Buffer.from(scalar.toString(16).padStart(64,'0'),'hex').copy(next);key.fill(0);key=next;}
 const e=JSON.parse(ack),{signature,event_id,...body}=e;body.payload.stopped_actions=['BROADCAST_FUNDING'];const tag=createHash('sha256').update('Purity/purity-swap/1/ABORT_ACK').digest(),id=createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).digest();
 let advisory;try{advisory=canonicalize({...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,key.subarray(0,32),aux)).toString('hex')});}finally{key.fill(0);}
 const peer=checked(abort,advisory);assert.equal(peer.abort_reference_authenticated,true);assert.deepEqual(JSON.parse(peer.inner_event_json).payload.stopped_actions,['BROADCAST_FUNDING']);for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(peer[k],false);
 assert.throws(()=>checked(abort,advisory,true));
});
