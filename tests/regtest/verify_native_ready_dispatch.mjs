import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
import {htlcScript} from './verify_funding_preparation.mjs';

const sha=value=>createHash('sha256').update(value).digest();
const hash=value=>sha(value).toString('hex');
const jcs=value=>Buffer.from(canonicalize(value));
function verifyNoFunding(cycle,report) {
  const fields=['funding_notice_preparations','funding_preparations','refund_preparations','cancel_preparations',
    'first_redeem_preparations','second_redeem_preparations','funding_dispatches',
    'refund_dispatches','cancel_dispatches','first_redeem_dispatches','second_redeem_dispatches'];
  if(report.source==='electrum') {
    assert.equal(cycle.source,'electrum');
    fields.push('funding_queues');
  } else fields.push('cpfp_preparations','cpfp_dispatches');
  for(const field of fields)assert.deepEqual(cycle[field],[]);
}
const tagged=(tag,value)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,jcs(value)]));};

export async function verifyNativeReadyDispatch(reports,kind='READY',fundingCheck=null) {
  assert(['READY','ABORT','ABORT_ACK','FUNDING_NOTICE'].includes(kind));
  const funded=kind==='FUNDING_NOTICE',terminated=kind==='ABORT'||kind==='ABORT_ACK';
  if(funded)assert.equal(typeof fundingCheck,'function');
  const groupKey=funded?'native_funding_notice_dispatch':kind==='READY'?'native_ready_dispatch':'native_termination_dispatch';
  assert.equal(reports.length,funded?1:2);const directions=new Set(),events=new Set();
  let windows=0,cycles=0,publications=0;
  const signed=event=>{
    const {event_id,signature,...body}=event;
    assert.equal(tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
    assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
    events.add(event_id);
  };
  function open(disk,g,p) {
    assert.equal(hash(Buffer.from(JSON.stringify(disk.sealed_rows))),disk.actual_digest);
    assert.equal(disk.current_digest,disk.actual_digest);assert.equal(disk.pending,null);
    const [epoch,trades,outbox]=disk.sealed_rows;assert.equal(epoch,disk.writer_epoch);
    assert(Number.isSafeInteger(epoch)&&epoch>0);
    assert.deepEqual(disk.trades,trades.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
    assert.deepEqual(disk.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
    const decode=(aad,sealed)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,g.key_byte),Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
    const states=new Map(trades.map(([id,rev,sealed])=>[id,decode(['state',id,rev],sealed)]));
    if(funded)return fundingCheck(disk,g,p,{states,decode,signed});
    for(const state of states.values()) {
      assert.notEqual(state.funding_released,true);assert.notEqual(state.secret_exposure_possible,true);
      for(const field of ['frozen_funding','initiator_secret','local_swap_secret','observed_secret'])assert.equal(state[field],undefined);
      if(state.kind==='maker_order_v1') {
        assert.equal(state.order_id,p.order.event_id);assert.deepEqual(state.accepted[p.take.event_id],p.accept);
        assert.equal(state.inventory.closed,false);assert.equal(state.inventory.remaining,Number(p.order.payload.amount));
        assert.equal(state.inventory.reserved,Number(p.take.payload.fill_amount));
        assert.deepEqual(state.inventory.trades[p.trade_id],{amount:Number(p.take.payload.fill_amount),resolution:null,take:p.take.event_id});
      }
      if(state.kind==='local_take_v1') {
        assert.deepEqual(state.order,p.order);assert.deepEqual(state.take,p.take);assert.deepEqual(state.accept,p.accept);
      }
    }
    const state=states.get(p.trade_id);assert(state);assert.equal(state.ready_sent,true);assert.equal(state.watch_installed,true);
    const ready=p.ready[g.key_byte-41].final.ready_event;
    assert.deepEqual(state.ready_event,ready);signed(ready);
    if(kind==='READY')assert.deepEqual(ready,g.event);
    else {
      const entry=p.termination.find(x=>x.key_byte===g.key_byte),peer=p.termination.find(x=>x.key_byte!==g.key_byte);
      assert.deepEqual(state.local_abort_event,entry.local_abort);signed(state.local_abort_event);
      assert.equal(state.local_abort_event_id,entry.local_abort.event_id);
      assert.deepEqual(entry.local_abort.payload,{trade_id:p.trade_id,agreement_id:p.accept.payload.agreement_id,
        phase:'NEGOTIATED',reason_code:'USER_ABORT',known_transactions:[]});
      if(kind==='ABORT')assert.deepEqual(state.local_abort_event,g.event);
      else {
        assert.deepEqual(state.local_abort_ack_event,g.event);assert.equal(state.local_abort_ack_event_id,g.event.event_id);
        assert.deepEqual(state.peer_abort_event,peer.local_abort);signed(state.peer_abort_event);
        assert.equal(state.peer_abort_event_id,peer.local_abort.event_id);
        assert.deepEqual(g.event.payload,{trade_id:p.trade_id,agreement_id:p.accept.payload.agreement_id,
          abort_id:peer.local_abort.event_id,stopped_actions:[]});
      }
    }
    assert.deepEqual(state.signed_agreement_transcript,{version:'1',verified_at_utc:p.accept.created_at,
      future_tolerance_seconds:'0',order:p.order,take:p.take,accept:p.accept});
    assert.equal(state.watch_plan.agreement_id,p.accept.payload.agreement_id);
    const terms=p.accept.payload.settlement;
    for(const leg of ['first','second']) {
      assert.equal(state.watch_plan[leg].chain_profile,terms[leg].chain_profile);
      assert.equal(state.watch_plan[leg].script_pubkey,`0020${hash(htlcScript(terms[leg],terms.secret_hash))}`);
      assert.equal(state.watch_plan[leg].from_height,'0');
      assert.equal(state.watch_plan[leg].from_block_hash,ready.payload.observation_start.find(x=>x.chain_profile===terms[leg].chain_profile).block_hash);
    }
    for(const [trade,id,sealed,sent] of outbox) {
      assert([0,1].includes(sent));const action=decode(['action',trade,id],sealed);signed(action.event);
      assert(['TAKE','ACCEPT','READY','ABORT','ABORT_ACK'].includes(action.type));
      assert.equal(action.type,action.event.message_type);assert.equal(action.event.event_id,id);
    }
    const target=outbox.filter(row=>row[0]===p.trade_id&&row[1]===g.event.event_id);assert.equal(target.length,1);
    assert.deepEqual(decode(['action',target[0][0],target[0][1]],target[0][2]),{type:kind,event:g.event});
    return {states,state,sent:target[0][3]};
  }
  function invocation(i,g,p,row,index) {
    const a=open(i.before_disk,g,p),b=open(i.after_disk,g,p),before=i.before_disk,after=i.after_disk;
    assert.equal(after.writer_epoch,before.writer_epoch+1);
    assert.deepEqual(after.sealed_rows[1].map(x=>x[0]),before.sealed_rows[1].map(x=>x[0]));
    const expected=structuredClone(a.state),[start,end]=i.window_utc;
    assert(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start<=end);
    assert(start>=row.window_utc[0]&&end<=row.window_utc[1]);
    expected.watch_cursors={};if(!funded)expected.watch_hits=[];expected.watch_reorg_pending={first:false,second:false};
    for(const leg of ['first','second']) {
      const chain=p.accept.payload.settlement[leg].chain_profile===p.order.payload.context.base_chain_profile?'purity':'bitcoin';
      const tip=row.chain_tips[chain],cursor=b.state.watch_cursors[leg];
      const expectedHeight=(funded?102:101)+Number(funded&&g.leg==='second'&&chain===(p.reverse?'bitcoin':'purity'));
      assert(Number.isSafeInteger(tip.height)&&tip.height===expectedHeight);assert.match(tip.hash,/^[0-9a-f]{64}$/);
      const observed=Number(cursor.observed_at_utc);assert(Number.isSafeInteger(observed)&&observed>=start&&observed<=end);
      if(index===0&&kind==='READY')assert.equal(a.state.watch_cursors,undefined);
      else {
        assert(observed>=Number(a.state.watch_cursors[leg].observed_at_utc));
        assert.deepEqual(a.state.watch_cursors[leg],{next_height:String(tip.height+1),tip_height:String(tip.height),
          tip_hash:tip.hash,observed_at_utc:a.state.watch_cursors[leg].observed_at_utc});
        if(!funded)assert.deepEqual(a.state.watch_hits,[]);assert.deepEqual(a.state.watch_reorg_pending,{first:false,second:false});
      }
      expected.watch_cursors[leg]={next_height:String(tip.height+1),tip_height:String(tip.height),
        tip_hash:tip.hash,observed_at_utc:String(observed)};
    }
    assert.deepEqual(b.state,expected);
    for(const old of before.sealed_rows[1]) {
      const next=after.sealed_rows[1].find(x=>x[0]===old[0]);
      if(old[0]===p.trade_id)assert.equal(next[1],old[1]+2);
      else assert.deepEqual(next,old);
    }
    const killed=row.mode==='supervised_kill'&&index===0;
    const unknown=row.mode==='unknown_response'&&index===0;
    const repeated=index===row.invocations.length-1;
    const sent=killed||unknown?0:1;
    assert.equal(b.sent,sent);
    const expectedOutbox=structuredClone(before.sealed_rows[2]);
    expectedOutbox.find(x=>x[0]===p.trade_id&&x[1]===g.event.event_id)[3]=sent;
    assert.deepEqual(after.sealed_rows[2],expectedOutbox);
    if(killed) {assert.equal(i.exit_code,-9);assert.equal(i.cycle,null);}
    else {
      const cycle=i.cycle;assert(cycle);
      assert.equal(cycle.backend_errors,0);assert.equal(cycle.safety_paused_trades,0);
      assert.equal(cycle.trades,before.sealed_rows[1].length);
      for(const field of ['ready_preparations','control_preparations','order_negotiations','relay_inbox'])assert.deepEqual(cycle[field],[]);
      verifyNoFunding(cycle,p);
      assert.deepEqual(cycle.relay_outbox,[{trade_id:p.trade_id,status:{message_type:repeated?'READY':kind,
        status:repeated?'no_pending':unknown?'retryable':'transport_accepted',
        attempts:repeated?0:2,accepted_relays:repeated||unknown?0:row.mode==='single_accept'?1:2}}]);
      if(row.mode==='supervised_kill'&&index===1){assert.equal(i.exit_code,null);assert.equal(i.termination,'supervisor_stopped');}
      else assert.equal(i.exit_code,0);
      cycles++;
    }
  }
  async function delivery(entry,g) {
    signed(entry.inner);signed(entry.outer);assert.deepEqual(entry.inner,g.event);
    const {payload:p,event_id,signature,...H}=entry.outer;
    assert.equal(H.message_type,'PRIVATE');for(const field of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(H[field],g.event[field]);
    assert.equal(p.recipient_mailbox,g.contact.recipient_mailbox);assert.equal(p.recipient_key_id,g.contact.recipient_key_id);
    assert.equal(p.padding_mode,'bucket-1024');const {enc,ciphertext,...M}=p,key=Buffer.alloc(32);key[31]=g.key_byte===41?22:21;
    const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
    const recipientKey=await suite.kem.importKey('raw',key,false);
    const context=await suite.createRecipientContext({recipientKey,enc:Buffer.from(enc,'hex'),info:jcs({domain:'Purity/Private/v1',network_context:H.network_context,...M})});
    const plain=Buffer.from(await context.open(Buffer.from(ciphertext,'base64url'),jcs({header:H,encryption:M,enc})));
    const n=plain.readUInt32BE();assert(n<=16384&&n+4<=plain.length);assert.equal(plain.length%1024,0);
    assert(plain.subarray(n+4).every(x=>x===0));assert(jcs(g.event).equals(plain.subarray(4,n+4)));
  }
  for(const p of reports) {
    assert.equal(typeof p.reverse,'boolean');assert(!directions.has(p.reverse));directions.add(p.reverse);
    if(p.source===undefined) assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
    else {
     assert.equal(p.source,'electrum');
     assert.deepEqual(Object.keys(p.electrum_methods).sort(),['bitcoin','purity']);
     for(const methods of Object.values(p.electrum_methods))assert(methods.includes('blockchain.headers.subscribe'));
    }
    for(const event of [p.order,p.take,p.accept])signed(event);
    assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
    assert.equal(p.accept.payload.agreement_id,tagged('Purity/Settlement/v1',p.accept.payload.settlement));
    assert.equal(p.accept.payload.settlement.initiator_party,p.reverse?'taker':'maker');assert.equal(p.accept.payload.trade_id,p.trade_id);
    assert.deepEqual(p.accept.payload.settlement.context,p.order.payload.context);
    assert.equal(p.order.network_context,tagged('Purity/NetworkContext/v1',p.order.payload.context));
    const tag=sha(Buffer.from('Purity/Trade/v1'));
    assert.equal(p.trade_id,hash(Buffer.concat([tag,tag,Buffer.from(p.order.event_id,'hex'),Buffer.from(p.take.event_id,'hex'),Buffer.from(p.accept.nonce,'hex')])));
    assert.equal(p[groupKey].length,2);const parties=new Set();
    if(terminated){assert.equal(p.termination_kind,kind);assert.equal(p.termination.length,2);}
    for(const g of p[groupKey]) {
      assert([41,42].includes(g.key_byte));assert(!parties.has(g.key_byte));parties.add(g.key_byte);
      assert.equal(g.storage_id,p.trade_id);assert.equal(g.message_type,kind);signed(g.event);
      const key=Buffer.alloc(32);key[31]=g.key_byte-40;assert.equal(Buffer.from(schnorr.getPublicKey(key)).toString('hex'),g.event.author_pubkey);
      if(!funded)assert.deepEqual(g.event,kind==='READY'?p.ready[g.key_byte-41].final.ready_event:
        p.termination.find(x=>x.key_byte===g.key_byte)[kind==='ABORT'?'local_abort':'local_abort_ack']);
      assert.deepEqual(g.contact,g.key_byte===41?p.take.payload.contact:p.order.payload.contact);
      assert.equal(g.event.payload.trade_id,p.trade_id);assert.equal(g.event.payload.agreement_id,p.accept.payload.agreement_id);
      assert.equal(p.ready[g.key_byte-41].final.ready_event.payload.sender_role,(g.key_byte===41)!==p.reverse?'Initiator':'Participant');
      assert.deepEqual(g.source_before,g.source_after);assert.equal(open(g.source_before,g,p).sent,0);
      if(terminated) {
        const entry=p.termination.find(x=>x.key_byte===g.key_byte),peer=p.termination.find(x=>x.key_byte!==g.key_byte);
        assert(entry.abort_prepared.control_preparations.some(x=>x.message_type==='ABORT'&&x.status==='prepared'));
        assert(entry.abort_sent.relay_outbox.some(x=>x.status.message_type==='ABORT'&&x.status.accepted_relays===2));
        if(kind==='ABORT_ACK') {
          assert(entry.ack_prepared.control_preparations.some(x=>x.message_type==='ABORT_ACK'&&x.status==='prepared'));
          assert(entry.ack_sent.relay_outbox.some(x=>x.status.message_type==='ABORT_ACK'&&x.status.accepted_relays===2));
        }
        assert.deepEqual(entry.peer_event,peer[kind==='ABORT'?'local_abort':'local_abort_ack']);signed(entry.peer_event);
        const final=open(entry.final_disk,g,p);assert.equal(final.sent,1);
        assert.deepEqual(final.state[kind==='ABORT'?'peer_abort_event':'peer_abort_ack_event'],entry.peer_event);
        assert.equal(final.state[kind==='ABORT'?'peer_abort_event_id':'peer_abort_ack_event_id'],entry.peer_event.event_id);
        assert.equal(entry.final_cycle.backend_errors,0);assert.equal(entry.final_cycle.safety_paused_trades,0);
        verifyNoFunding(entry.final_cycle,p);
      }
      assert.equal(g.rows.length,3);const modes=new Set();
      for(const row of g.rows) {
        assert(['single_accept','unknown_response','supervised_kill'].includes(row.mode));assert(!modes.has(row.mode));modes.add(row.mode);
        assert.deepEqual(row.before_disk.sealed_rows.slice(1),g.source_before.sealed_rows.slice(1));
        assert.equal(row.invocations.length,row.mode==='single_accept'?2:3);
        assert.deepEqual(row.invocations[0].before_disk,row.before_disk);
        assert(row.window_utc[0]<=row.window_utc[1]);assert(row.window_utc[1]<Number(p.order.expires_at)&&row.window_utc[1]<Number(g.event.expires_at));
        if(funded)assert(row.window_utc[1]<Number(p.accept.payload.settlement.deadlines[`${g.leg}_funding_utc`]));
        for(let index=0;index<row.invocations.length;index++) {
          if(index>0)assert.deepEqual(row.invocations[index].before_disk,row.invocations[index-1].after_disk);
          invocation(row.invocations[index],g,p,row,index);
        }
        const single=row.mode==='single_accept',firstCounts=single?[1,0]:row.mode==='unknown_response'?[1,1]:[1,0];
        const finalCounts=single?[1,0]:row.mode==='unknown_response'?[2,2]:[2,1];
        assert.deepEqual(row.first_deliveries.map(x=>x.length),firstCounts);assert.deepEqual(row.deliveries.map(x=>x.length),finalCounts);
        assert.equal(row.proxies.length,2);
        for(let index=0;index<2;index++) {
          const entries=row.deliveries[index],records=row.proxies[index];
          for(const entry of entries){await delivery(entry,g);publications++;}
          assert.deepEqual(entries.slice(0,firstCounts[index]),row.first_deliveries[index]);
          assert.equal(new Set(entries.map(entry=>entry.outer.event_id)).size,entries.length);
          const pubs=records.filter(x=>x.event==='publish'),acks=records.filter(x=>x.event==='upstream_ack');
          assert.equal(pubs.length,single?1:finalCounts[index]);assert.equal(acks.length,finalCounts[index]);
          for(const pub of pubs){assert.equal(pub.event_id,pub.outer.event_id);await delivery({inner:g.event,outer:pub.outer},g);}
          assert.deepEqual(acks.map(x=>x.event_id),entries.map(x=>x.outer.event_id));
          for(const ack of acks){assert.equal(ack.accepted,true);const pub=pubs.find(x=>x.connection===ack.connection);assert(pub);assert.deepEqual(pub.outer,entries.find(x=>x.outer.event_id===ack.event_id).outer);}
          assert.deepEqual(acks.map(x=>x.disposition),single?index===0?['forwarded']:[]:row.mode==='unknown_response'?['dropped','forwarded']:index===0?['held','forwarded']:['forwarded']);
          if(single&&index===1)assert.equal(records.filter(x=>x.event==='rejected').length,1);
        }
        const left=row.proxies[0].filter(x=>x.event==='publish').map(x=>x.outer),right=row.proxies[1].filter(x=>x.event==='publish').map(x=>x.outer);
        assert.deepEqual(row.mode==='supervised_kill'?left.slice(1):left,right);
        if(row.mode==='supervised_kill') {
          const starts=row.supervision.filter(x=>x.event==='agent_started'),exits=row.supervision.filter(x=>x.event==='agent_exited');
          assert.equal(starts.length,2);assert.notEqual(starts[0].pid,starts[1].pid);assert.deepEqual(starts.map(x=>x.restarts),[0,1]);
          assert.equal(exits.length,1);assert.equal(exits[0].pid,starts[0].pid);assert.equal(exits[0].exit_code,-9);
          assert.deepEqual(row.supervision.filter(x=>x.event==='stopped'),[{event:'stopped',pid:starts[1].pid}]);
          assert.deepEqual(row.supervision.filter(x=>Array.isArray(x.relay_outbox)),[row.invocations[1].cycle]);
        } else assert.deepEqual(row.supervision,[]);
        windows++;
      }
    }
  }
  return {ok:true,directions:directions.size,network_windows:windows,supervised_kills:windows/3,completed_native_cycles:cycles,
    delivered_ciphertexts:publications,unique_signed_events:events.size,
    ...(kind==='READY'?{}:{message_type:kind}),
    limits:`Actual ${kind} sender and continuous agent supervision; exact ${kind==='READY'?'initial watch scan and bounded refresh':'bounded watch refresh'} only. ${funded?'Frozen funding and local secret snapshots; no money dispatch in fault copies':'No funding'}; not a full Phase 5 gate.`};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const args=process.argv.slice(2),kind=args[0]==='--termination'?args.splice(0,2)[1]:'READY';
    assert(['READY','ABORT','ABORT_ACK'].includes(kind));
    const groupKey=kind==='READY'?'native_ready_dispatch':'native_termination_dispatch';
    const reports=args.map(path=>JSON.parse(readFileSync(path))),receipt=await verifyNativeReadyDispatch(reports,kind);let negatives=0;
    for(let d=0;d<2;d++)for(let g=0;g<2;g++)for(let row=0;row<3;row++) {
      for(const mutate of [x=>{x.rows[row].invocations.at(-1).cycle.relay_outbox[0].status.accepted_relays=1;},
        x=>{x.rows[row].chain_tips.purity.hash='00'.repeat(32);},
        x=>{x.rows[row].invocations[0].after_disk.outbox[0].sent=9;},
        x=>{x.rows[row].deliveries[0][0].outer.signature='00'.repeat(64);},
        x=>{x.rows[row].window_utc[1]=Number(x.event.expires_at);},
        x=>{x.rows[row].proxies[0].find(p=>p.event==='upstream_ack').disposition='invented';}]) {
        const bad=structuredClone(reports);mutate(bad[d][groupKey][g]);await assert.rejects(verifyNativeReadyDispatch(bad,kind));negatives++;
      }
    }
    if(kind!=='READY')for(let d=0;d<2;d++)for(let g=0;g<2;g++) {
      for(const mutate of [x=>{x.termination_kind=kind==='ABORT'?'ABORT_ACK':'ABORT';},
        x=>{x.termination[g].final_cycle.funding_dispatches=[{}];},
        x=>{x.termination[g].peer_event.signature='00'.repeat(64);},
        x=>{x.native_termination_dispatch[g].event.payload.agreement_id='00'.repeat(32);},
        x=>{x.termination[g].final_disk.sealed_rows[2][0][3]=9;}]) {
        const bad=structuredClone(reports);mutate(bad[d]);await assert.rejects(verifyNativeReadyDispatch(bad,kind));negatives++;
      }
    }
    console.log(JSON.stringify({...receipt,report_mutations_rejected:negatives}));
  } catch(error) {
    console.error(JSON.stringify({ok:false,error:error.code??error.name,frame:error.stack?.split('\n').find(x=>x.trim().startsWith('at '))}));process.exitCode=1;
  }
}
