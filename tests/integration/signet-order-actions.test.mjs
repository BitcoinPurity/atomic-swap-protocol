import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {schnorr} from '@noble/curves/secp256k1.js';
import canonicalize from 'canonicalize';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';
import {controlBody} from '../../web/dist/wallet-control.js';
import {rejectBody} from '../../web/dist/wallet-reject.js';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),j=JSON.stringify,now='1800000001';
const seed=new Uint8Array(32).fill(17),taker=new Uint8Array(32).fill(18),parent='a1'.repeat(32),child='a2'.repeat(32),tn='b1'.repeat(32);
const entropy={nonce:'37'.repeat(32),aux:'38'.repeat(32)};
function fixture(side='SELL',initiator='maker'){
 const r=signetFundingFixture(true,side,initiator==='taker'),market=JSON.parse(w.public_signet_market_profile());
 const order=w.sign_signet_maker_order(seed,parent,initiator==='maker'?'Initiator':'Participant',j({side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:'1800000600'}),j(entropy),now);
 const ledger=w.create_browser_order_ledger(order,j(market.asset_limits),JSON.parse(order).author_pubkey,now);
 for(const fee of r.context.take.payload.constraints.fees)fee.min_net_amount=fee.chain_profile===market.context.quote_chain_profile?'49000':'49999000';
 const takeDraft={observed_revision:'0',fill_amount:'50000000',expires_at:'1800000300',constraints:r.context.take.payload.constraints};
 const take=w.sign_signet_take(taker,tn,order,'[]',j(takeDraft),j(entropy),now),t=r.context.accept.payload.settlement;
 const acceptDraft={expires_at:'1800000300',reservation_deadline:r.context.accept.payload.reservation_deadline,first_locktime:t.first.refund_locktime,second_locktime:t.second.refund_locktime,...t.deadlines};
 return {market,order,ledger,take,takeDraft,acceptDraft,accept:()=>w.sign_signet_accept(seed,parent,child,ledger,take,j(acceptDraft),j(entropy),now)};
}
function independentlyVerify(raw,body){
 const event=JSON.parse(raw),{event_id,signature,...unsigned}=event;
 assert.deepEqual(unsigned,body);assert.equal(raw,canonicalize(event));
 const tag=createHash('sha256').update(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`).digest();
 const expected=createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).digest('hex');
 assert.equal(event_id,expected);assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
 for(const name of ['private_key','secret_hex','maker_identity_nonce'])assert(!raw.includes(name));
 return event;
}

test('owned Signet controls match independent v1 bodies and signatures across directions and roles',()=>{
 assert.equal(typeof w.prepare_signet_order_control,'function');assert.equal(typeof w.sign_signet_order_control,'function');
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker']){
  const f=fixture(side,role),draft={message_type:'ORDER_UPDATE',expires_at:'1800000101'};
  const prepared=JSON.parse(w.prepare_signet_order_control(seed,parent,f.ledger,j(draft),entropy.nonce,now));
  const expected=controlBody(f.order,f.ledger,'ORDER_UPDATE','unused',entropy.nonce,'100',now);
  assert.deepEqual(prepared,{body:expected,funds_authorized:false});
  const signed=w.sign_signet_order_control(seed,parent,f.ledger,j(draft),j(entropy),now);independentlyVerify(signed,expected);
  const updated=JSON.parse(w.prepare_browser_order_control(f.ledger,signed,now)).ledger_json;
  const cancelDraft={message_type:'CANCEL',reason_code:'USER_CANCEL',expires_at:'1800000101'},e={nonce:'39'.repeat(32),aux:entropy.aux};
  const cancelled=w.sign_signet_order_control(seed,parent,updated,j(cancelDraft),j(e),now);
  const body=controlBody(f.order,updated,'CANCEL','USER_CANCEL',e.nonce,'100',now);independentlyVerify(cancelled,body);
  assert.equal(body.payload.revision,'2');assert.equal(body.payload.previous_update_id,JSON.parse(signed).event_id);
  assert.equal(JSON.parse(JSON.parse(w.prepare_browser_order_control(updated,cancelled,now)).ledger_json).closed,true);
 }
 assert.deepEqual(seed,new Uint8Array(32).fill(17));
});

test('Signet control preserves reservations, requires a fresh TAKE revision and never releases on cancel or expiry',()=>{
 assert.equal(typeof w.sign_signet_order_control,'function');const f=fixture(),accept=f.accept();
 const reserved=JSON.parse(w.prepare_browser_order_accept(f.ledger,f.take,accept,now)).ledger_json;
 const draft={message_type:'ORDER_UPDATE',expires_at:'1800000101'},update=w.sign_signet_order_control(seed,parent,reserved,j(draft),j(entropy),now);
 assert.equal(JSON.parse(update).payload.reserved_amount,'50000000');assert.equal(JSON.parse(update).payload.remaining_amount,'100000000');
 const after=JSON.parse(w.prepare_browser_order_control(reserved,update,now)).ledger_json;
 assert.throws(()=>w.prepare_signet_accept(seed,parent,'a3'.repeat(32),after,f.take,j(f.acceptDraft),entropy.nonce,now));
 const next=w.sign_signet_take(new Uint8Array(32).fill(19),'b2'.repeat(32),f.order,j([JSON.parse(update)]),j({...f.takeDraft,observed_revision:'1'}),j(entropy),now);
 const second=w.sign_signet_accept(seed,parent,'a3'.repeat(32),after,next,j(f.acceptDraft),j(entropy),now);
 const full=JSON.parse(w.prepare_browser_order_accept(after,next,second,now)).ledger_json;
 const cancel=w.sign_signet_order_control(seed,parent,full,j({message_type:'CANCEL',reason_code:'STOP',expires_at:'1800000101'}),j({nonce:'39'.repeat(32),aux:entropy.aux}),now);
 const closed=JSON.parse(w.prepare_browser_order_control(full,cancel,now)).ledger_json;
 assert.equal(JSON.parse(w.validate_browser_order_ledger(closed,'1800000700')).reserved_amount,'100000000');
 assert.throws(()=>w.prepare_signet_order_control(seed,parent,closed,j(draft),entropy.nonce,now));
});

test('Signet REJECT independently commits live original linkage and interoperates with PRIVATE transport',()=>{
 assert.equal(typeof w.prepare_signet_reject,'function');assert.equal(typeof w.sign_signet_reject,'function');
 const f=fixture(),draft={reason_code:'MAKER_DECLINED',expires_at:'1800000101'};
 const expected=rejectBody(f.order,f.take,entropy.nonce,draft.reason_code,draft.expires_at,now);
 assert.deepEqual(JSON.parse(w.prepare_signet_reject(seed,parent,f.ledger,f.take,j(draft),entropy.nonce,now)),{body:expected,funds_authorized:false});
 const rejected=w.sign_signet_reject(seed,parent,f.ledger,f.take,j(draft),j(entropy),now);independentlyVerify(rejected,expected);
 const context=party=>j({order_json:f.order,take_json:f.take,asset_limits_json:j(f.market.asset_limits),local_author_pubkey:JSON.parse(party==='maker'?f.order:f.take).author_pubkey});
 const outer=w.seal_signet_order_message(seed,parent,context('maker'),rejected,new Uint8Array(96).fill(41),now);
 const opened=JSON.parse(w.open_signet_order_message(taker,tn,context('taker'),outer,now));
 assert.equal(opened.message_type,'REJECT');assert.equal(opened.inner_event_json,rejected);assert.equal(JSON.parse(f.ledger).reserved_amount,'0');
});

test('Signet REJECT refuses already accepted TAKE but permits declining a live stale TAKE after cancellation',()=>{
 assert.equal(typeof w.sign_signet_reject,'function');const f=fixture(),draft=j({reason_code:'STALE',expires_at:'1800000101'});
 const reserved=JSON.parse(w.prepare_browser_order_accept(f.ledger,f.take,f.accept(),now)).ledger_json;
 assert.throws(()=>w.prepare_signet_reject(seed,parent,reserved,f.take,draft,entropy.nonce,now));
 const cancel=w.sign_signet_order_control(seed,parent,f.ledger,j({message_type:'CANCEL',reason_code:'STOP',expires_at:'1800000101'}),j(entropy),now);
 const closed=JSON.parse(w.prepare_browser_order_control(f.ledger,cancel,now)).ledger_json;
 assert.equal(JSON.parse(w.sign_signet_reject(seed,parent,closed,f.take,draft,j(entropy),now)).message_type,'REJECT');
 assert.equal(JSON.parse(closed).reserved_amount,'0');
});

test('Signet actions reject altered inventory, roots, contacts, network and ambiguous drafts without exposing keys',()=>{
 assert.equal(typeof w.prepare_signet_order_control,'function');const f=fixture(),draft=j({message_type:'ORDER_UPDATE',expires_at:'1800000101'});
 const bad=JSON.parse(f.ledger);bad.reserved_amount='1';
 for(const args of [[taker,parent,f.ledger],[seed.subarray(0,16),parent,f.ledger],[seed,child,f.ledger],[seed,'00'.repeat(32),f.ledger],[seed,parent,j(bad)]])assert.throws(()=>w.prepare_signet_order_control(...args,draft,entropy.nonce,now));
 for(const d of [{message_type:'OTHER',expires_at:'1800000101'},{message_type:'ORDER_UPDATE',expires_at:'1800000101',reserved_amount:'0'},
  {message_type:'ORDER_UPDATE',expires_at:'1800000101',reason_code:'UNUSED'},{message_type:'CANCEL',expires_at:'1800000101'},
  {message_type:'CANCEL',expires_at:'1800000101',reason_code:'bad reason'},{message_type:'CANCEL',expires_at:'1800000101',reason_code:'x'.repeat(65)},
  {message_type:'ORDER_UPDATE',expires_at:'1800000601'},{message_type:'ORDER_UPDATE',expires_at:now},{message_type:'ORDER_UPDATE',expires_at:'01800000101'}])assert.throws(()=>w.prepare_signet_order_control(seed,parent,f.ledger,j(d),entropy.nonce,now));
 assert.throws(()=>w.prepare_signet_order_control(seed,parent,f.ledger,draft.replace('"message_type":','"message_type":"CANCEL","message_type":'),entropy.nonce,now));
 const order=JSON.parse(f.order),contact={...order.payload.contact,transport_hints:['wss://other.example']};order.payload.contact=contact;
 const raw={...JSON.parse(f.ledger),order_json:j(order)};assert.throws(()=>w.prepare_signet_order_control(seed,parent,j(raw),draft,entropy.nonce,now));
 const reg=signetFundingFixture(false).context,ledger=w.create_browser_order_ledger(j(reg.order),j(reg.asset_limits),reg.order.author_pubkey,reg.now_utc);
 assert.throws(()=>w.prepare_signet_order_control(seed,parent,ledger,draft,entropy.nonce,now));
});

test('Signet REJECT rejects foreign, expired, forged or duplicate-key inputs and settlement fields',()=>{
 assert.equal(typeof w.prepare_signet_reject,'function');const f=fixture(),draft=j({reason_code:'NO',expires_at:'1800000101'});
 for(const d of [{reason_code:'NO',expires_at:'1800000301'},{reason_code:'NO',expires_at:now},{reason_code:'bad reason',expires_at:'1800000101'},
  {reason_code:'NO',expires_at:'1800000101',settlement:{}},{reason_code:'NO',expires_at:'01800000101'}])assert.throws(()=>w.prepare_signet_reject(seed,parent,f.ledger,f.take,j(d),entropy.nonce,now));
 assert.throws(()=>w.prepare_signet_reject(taker,parent,f.ledger,f.take,draft,entropy.nonce,now));
 assert.throws(()=>w.prepare_signet_reject(seed,parent,f.ledger,f.take.replace('"nonce":','"nonce":"'+'00'.repeat(32)+'","nonce":'),draft,entropy.nonce,now));
 assert.throws(()=>w.prepare_signet_reject(seed,parent,f.ledger,f.take,draft,entropy.nonce,'1800000301'));
 const forged=JSON.parse(f.take);forged.signature='00'.repeat(64);assert.throws(()=>w.prepare_signet_reject(seed,parent,f.ledger,j(forged),draft,entropy.nonce,now));
});
