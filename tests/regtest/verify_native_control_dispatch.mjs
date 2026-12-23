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

const sha=value=>createHash('sha256').update(value).digest();
const hash=value=>sha(value).toString('hex');
const jcs=value=>Buffer.from(canonicalize(value));
const tagged=(tag,value)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,jcs(value)]));};

export async function verifyNativeDispatch(reports) {
  assert.equal(reports.length,2,'both role orders required');
  const directions=new Set(),events=new Set();let windows=0,publications=0;
  const signed=event=>{
    const {event_id,signature,...body}=event;
    assert.equal(tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
    assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
    events.add(event_id);
  };
  function disk(value,group,report) {
    assert.equal(hash(Buffer.from(JSON.stringify(value.sealed_rows))),value.actual_digest);
    assert.equal(value.current_digest,value.actual_digest);assert.equal(value.pending,null);
    const [epoch,trades,outbox]=value.sealed_rows;assert.equal(epoch,value.writer_epoch);
    assert.deepEqual(value.trades,trades.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
    assert.deepEqual(value.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
    const open=(aad,sealed)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,group.key_byte),
      Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
    const states=new Map(trades.map(([id,revision,sealed])=>[id,open(['state',id,revision],sealed)]));
    for(const state of states.values()) {
      for(const field of ['funding_released','secret_exposure_possible'])assert.notEqual(state[field],true);
      for(const field of ['frozen_funding','initiator_secret','local_swap_secret'])assert.equal(state[field],undefined);
      if(state.signed_agreement_transcript) {
        assert.deepEqual(state.signed_agreement_transcript,{version:'1',verified_at_utc:report.accept.created_at,
          future_tolerance_seconds:'0',order:report.order,take:report.take,accept:report.accept});
      }
      if(state.kind==='order_inbox_v1') {
        assert.deepEqual(state.order,report.order);assert.deepEqual(state.takes[report.take.event_id],report.take);
      }
    }
    const state=states.get(group.storage_id);assert(state);
    if(group.message_type==='TAKE') {
      assert.equal(state.kind,'local_take_v1');assert.deepEqual(state.take,group.event);
      assert.deepEqual(state.order,report.order);
      assert.equal(group.storage_id,tagged('Purity/LocalTake/v1',{order_id:state.order.event_id,intent_id:state.intent_id}));
    } else {
      assert.equal(state.kind,'maker_order_v1');
      assert.equal(state.order_id,report.order.event_id);assert.deepEqual(state.takes[report.take.event_id],report.take);
      assert.deepEqual(state.accepted[group.event.payload.take_id],group.event);
      assert.equal(state.inventory.reserved,Number(group.event.payload.fill_amount));
      assert.equal(state.inventory.remaining,Number(report.order.payload.amount));assert.equal(state.inventory.closed,false);
      assert.deepEqual(state.inventory.trades[report.trade_id],{amount:Number(report.take.payload.fill_amount),
        resolution:null,take:report.take.event_id});
      assert.equal(group.storage_id,group.event.payload.order_id);
    }
    for(const [trade,id,sealed,sent] of outbox) {
      assert([0,1].includes(sent));const action=open(['action',trade,id],sealed);
      assert.equal(action.event.event_id,id);assert.equal(action.type,action.event.message_type);signed(action.event);
    }
    const targets=outbox.filter(row=>row[0]===group.storage_id&&row[1]===group.event.event_id);
    assert.equal(targets.length,1);
    assert.deepEqual(open(['action',targets[0][0],targets[0][1]],targets[0][2]),{type:group.message_type,event:group.event});
    return targets[0][3];
  }
  async function delivery(entry,group) {
    signed(entry.inner);signed(entry.outer);assert.deepEqual(entry.inner,group.event);
    const {payload:p,event_id,signature,...H}=entry.outer;
    for(const field of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(H[field],group.event[field]);
    assert.equal(H.message_type,'PRIVATE');assert.equal(p.recipient_mailbox,group.contact.recipient_mailbox);
    assert.equal(p.recipient_key_id,group.contact.recipient_key_id);assert.equal(p.padding_mode,'bucket-1024');
    const {enc,ciphertext,...M}=p,key=Buffer.alloc(32);key[31]=group.key_byte===41?22:21;
    const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
    const recipientKey=await suite.kem.importKey('raw',key,false);
    const context=await suite.createRecipientContext({recipientKey,enc:Buffer.from(enc,'hex'),
      info:jcs({domain:'Purity/Private/v1',network_context:H.network_context,...M})});
    const plain=Buffer.from(await context.open(Buffer.from(ciphertext,'base64url'),jcs({header:H,encryption:M,enc})));
    const n=plain.readUInt32BE();assert(n<=16384&&n+4<=plain.length);assert.equal(plain.length%1024,0);
    assert(plain.subarray(n+4).every(value=>value===0));assert(jcs(group.event).equals(plain.subarray(4,n+4)));
  }
  for(const report of reports) {
    assert.equal(typeof report.reverse,'boolean');assert(!directions.has(report.reverse));directions.add(report.reverse);
    if(report.source===undefined) assert.deepEqual(report.nodes,{bitcoin:310100,purity:290400});
    else {
     assert.equal(report.source,'electrum');
     assert.deepEqual(Object.keys(report.electrum_methods).sort(),['bitcoin','purity']);
     for(const methods of Object.values(report.electrum_methods))assert(methods.includes('blockchain.headers.subscribe'));
    }
    for(const event of [report.order,report.take,report.accept])signed(event);
    assert.equal(report.take.payload.order_id,report.order.event_id);
    assert.equal(report.accept.payload.take_id,report.take.event_id);
    assert.equal(report.accept.payload.agreement_id,tagged('Purity/Settlement/v1',report.accept.payload.settlement));
    assert.equal(report.accept.payload.settlement.initiator_party,report.reverse?'taker':'maker');
    assert.equal(report.accept.payload.trade_id,report.trade_id);
    assert.deepEqual(report.accept.payload.settlement.context,report.order.payload.context);
    assert.equal(report.order.network_context,tagged('Purity/NetworkContext/v1',report.order.payload.context));
    const tradeTag=sha(Buffer.from('Purity/Trade/v1'));
    assert.equal(report.trade_id,hash(Buffer.concat([tradeTag,tradeTag,Buffer.from(report.order.event_id,'hex'),
      Buffer.from(report.take.event_id,'hex'),Buffer.from(report.accept.nonce,'hex')])));
    assert.equal(report.native_dispatch.length,2);
    const kinds=new Set();
    for(const group of report.native_dispatch) {
      assert(['TAKE','ACCEPT'].includes(group.message_type));assert(!kinds.has(group.message_type));kinds.add(group.message_type);
      assert.deepEqual(group.event,group.message_type==='TAKE'?report.take:report.accept);
      assert.equal(group.key_byte,group.message_type==='TAKE'?42:41);
      assert.deepEqual(group.contact,group.message_type==='TAKE'?report.order.payload.contact:report.take.payload.contact);
      assert.deepEqual(group.source_before,group.source_after);assert.equal(disk(group.source_before,group,report),0);
      assert.equal(group.rows.length,3);const modes=new Set();
      for(const row of group.rows) {
        assert(['single_accept','unknown_response','supervised_kill'].includes(row.mode));assert(!modes.has(row.mode));modes.add(row.mode);
        assert.equal(disk(row.before_disk,group,report),0);assert.equal(disk(row.after_disk,group,report),1);
        assert.deepEqual(row.before_disk.sealed_rows.slice(1),group.source_before.sealed_rows.slice(1));
        assert.deepEqual(row.after_disk.sealed_rows[1],row.before_disk.sealed_rows[1]);
        const expected=structuredClone(row.before_disk.sealed_rows[2]);
        expected.find(item=>item[0]===group.storage_id&&item[1]===group.event.event_id)[3]=1;
        assert.deepEqual(row.after_disk.sealed_rows[2],expected);
        assert.equal(row.after_disk.writer_epoch-row.before_disk.writer_epoch,row.mode==='single_accept'?1:2);
        if(row.mode==='single_accept')assert.equal(row.interrupted_disk,null);
        else {
          assert.equal(disk(row.interrupted_disk,group,report),0);
          assert.deepEqual(row.interrupted_disk.sealed_rows.slice(1),row.before_disk.sealed_rows.slice(1));
          assert.equal(row.interrupted_disk.writer_epoch-row.before_disk.writer_epoch,1);
        }
        assert(row.window_utc[0]<=row.window_utc[1]);
        assert(row.window_utc[1]<Number(group.event.expires_at));assert(row.window_utc[1]<Number(report.order.expires_at));
        const single=row.mode==='single_accept';
        assert.deepEqual(row.result,{events_acked:1,attempts:2,accepted_relays:single?1:2});
        assert.deepEqual(row.repeated,{events_acked:0,attempts:0,accepted_relays:0});
        assert.deepEqual(row.initial_result,row.mode==='supervised_kill'?null:
          row.mode==='unknown_response'&&group.message_type==='ACCEPT'?{exit_code:1,local_negotiation_rejected:true}:
          {events_acked:Number(single),attempts:2,accepted_relays:Number(single)});
        const firstCounts=single?[1,0]:row.mode==='unknown_response'?[1,1]:[1,0];
        const finalCounts=single?[1,0]:row.mode==='unknown_response'?[2,2]:[2,1];
        assert.deepEqual(row.first_deliveries.map(items=>items.length),firstCounts);
        assert.deepEqual(row.deliveries.map(items=>items.length),finalCounts);
        assert.equal(row.proxies.length,2);
        for(let index=0;index<2;index++) {
          const entries=row.deliveries[index],records=row.proxies[index];
          for(const entry of entries){await delivery(entry,group);publications++;}
          assert.deepEqual(entries.slice(0,firstCounts[index]),row.first_deliveries[index]);
          assert.equal(new Set(entries.map(entry=>entry.outer.event_id)).size,entries.length);
          const pubs=records.filter(record=>record.event==='publish');
          const acks=records.filter(record=>record.event==='upstream_ack');
          assert.equal(pubs.length,single?1:finalCounts[index]);assert.equal(acks.length,finalCounts[index]);
          for(const pub of pubs) {
            assert.equal(pub.event_id,pub.outer.event_id);
            await delivery({outer:pub.outer,inner:group.event},group);
          }
          assert.deepEqual(acks.map(ack=>ack.event_id),entries.map(entry=>entry.outer.event_id));
          for(const ack of acks) {
            assert.equal(ack.accepted,true);
            const pub=pubs.find(pub=>pub.connection===ack.connection);assert(pub);
            assert.equal(pub.event_id,ack.event_id);assert.deepEqual(pub.outer,entries.find(entry=>entry.outer.event_id===ack.event_id).outer);
          }
          assert.deepEqual(acks.map(ack=>ack.disposition),single?index===0?['forwarded']:[]:
            row.mode==='unknown_response'?['dropped','forwarded']:index===0?['held','forwarded']:['forwarded']);
          if(single&&index===1)assert.equal(records.filter(record=>record.event==='rejected').length,1);
        }
        const left=row.proxies[0].filter(record=>record.event==='publish').map(record=>record.outer);
        const right=row.proxies[1].filter(record=>record.event==='publish').map(record=>record.outer);
        assert.deepEqual(row.mode==='supervised_kill'?left.slice(1):left,right);
        if(row.mode==='supervised_kill') {
          const starts=row.supervision.filter(record=>record.event==='agent_started');
          const exits=row.supervision.filter(record=>record.event==='agent_exited');
          assert.equal(starts.length,2);assert.notEqual(starts[0].pid,starts[1].pid);
          assert.deepEqual(starts.map(record=>record.restarts),[0,1]);
          assert.deepEqual(exits.map(record=>record.exit_code),[-9,0]);
          assert.deepEqual(exits.map(record=>record.pid),starts.map(record=>record.pid));
          assert.equal(row.supervision.filter(record=>record.event==='restarting').length,1);
          assert.deepEqual(row.supervision.filter(record=>'events_acked' in record),[row.result]);
        } else assert.deepEqual(row.supervision,[]);
        windows++;
      }
    }
  }
  return {ok:true,directions:directions.size,network_windows:windows,supervised_kills:4,
    delivered_ciphertexts:publications,unique_signed_events:events.size,
    limits:'Real native negotiation CLI and supervisor, TAKE/ACCEPT only; no funding or complete Phase 5 gate.'};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const reports=process.argv.slice(2).map(path=>JSON.parse(readFileSync(path)));
    const receipt=await verifyNativeDispatch(reports);
    let negatives=0;
    for(let direction=0;direction<2;direction++)for(let group=0;group<2;group++)for(let row=0;row<3;row++) {
      for(const mutate of [r=>{r.rows[row].result.accepted_relays=0;},
        r=>{r.rows[row].after_disk.outbox[0].sent=0;},
        r=>{r.rows[row].deliveries[0][0].outer.signature='00'.repeat(64);},
        r=>{r.rows[row].window_utc[1]=Number(r.event.expires_at);},
        r=>{r.rows[row].proxies[0].find(p=>p.event==='upstream_ack').disposition='invented';}]) {
        const bad=structuredClone(reports);mutate(bad[direction].native_dispatch[group]);
        await assert.rejects(verifyNativeDispatch(bad));negatives++;
      }
    }
    console.log(JSON.stringify({...receipt,report_mutations_rejected:negatives}));
  } catch(error) {
    console.error(JSON.stringify({ok:false,error:error.code??error.name,frame:error.stack?.split('\n').find(line=>line.trim().startsWith('at '))}));
    process.exitCode=1;
  }
}
