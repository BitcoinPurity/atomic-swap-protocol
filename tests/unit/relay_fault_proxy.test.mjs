import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import WebSocket, {WebSocketServer} from 'ws';
import {startRelayProxy} from '../regtest/relay_fault_proxy.mjs';

async function fixture(mode) {
  const received=[];
  const server=new WebSocketServer({host:'127.0.0.1',port:0,perMessageDeflate:false});
  await once(server,'listening');
  server.on('connection',socket=>socket.on('message',data=>{
    const message=JSON.parse(data.toString());received.push(message);
    if(message[0]==='EVENT')socket.send(JSON.stringify(['OK',message[1].id,true,'']));
  }));
  const records=[];
  let proxy;
  try {proxy=await startRelayProxy(`ws://127.0.0.1:${server.address().port}/ws`,mode,row=>records.push(row));}
  catch(error) {await new Promise(resolve=>server.close(resolve));throw error;}
  async function connect() {
    const socket=new WebSocket(proxy.url,{perMessageDeflate:false});
    await once(socket,'open');
    assert.equal(socket.extensions,'');
    return socket;
  }
  async function close() {
    await proxy.close();
    for(const socket of server.clients)socket.terminate();
    await new Promise(resolve=>server.close(resolve));
  }
  return {received,records,proxy,connect,close};
}

// The proxy reads the wrapped signed event without verifying either signature.
const wrapped=(event,id='01'.repeat(32))=>['EVENT',{id,pubkey:'02'.repeat(32),created_at:0,kind:8788,tags:[],content:JSON.stringify(event),sig:'03'.repeat(64)}];

test('drop_publish connects but drops the exact publication before upstream admission',async()=>{
 const f=await fixture('drop_publish');
 try{
  const socket=await f.connect(),closed=once(socket,'close');
  socket.send(JSON.stringify(wrapped({message_type:'PRIVATE',event_id:'lost-ready'})));
  await closed;
  assert.equal(f.received.filter(x=>x[0]==='EVENT').length,0);
  assert.equal(f.records.filter(x=>x.event==='publish').length,1);
  assert.equal(f.records.filter(x=>x.event==='dropped_publish').length,1);
 }finally{await f.close();}
});
const signed={message_type:'PRIVATE',event_id:'ab'.repeat(32),payload:{ciphertext:'public-test'}},publish=wrapped(signed);

test('forward preserves genuine upstream acceptance; reject never publishes upstream',async()=>{
  for(const mode of ['forward','reject']) {
    const f=await fixture(mode);
    try {
      const socket=await f.connect(),ack=once(socket,'message');
      socket.send(JSON.stringify(publish));
      const ok=JSON.parse((await ack)[0]);
      assert.deepEqual(ok.slice(0,3),['OK',publish[1].id,mode==='forward']);
      assert.equal(f.received.filter(row=>row[0]==='EVENT').length,Number(mode==='forward'));
      assert.equal(f.records.filter(row=>row.event==='upstream_ack').length,Number(mode==='forward'));
      socket.terminate();
    } finally {await f.close();}
  }
});

test('dropped OK means real upstream acceptance but no client OK',async()=>{
  const f=await fixture('drop_ack');
  try {
    const socket=await f.connect(),closed=once(socket,'close');
    const answers=[];socket.on('message',data=>answers.push(JSON.parse(data.toString())));
    socket.send(JSON.stringify(publish));await closed;
    assert.deepEqual(answers,[]);
    assert.deepEqual(f.received.at(-1),publish);
    assert.equal(f.records.at(-1).disposition,'dropped');
    assert.equal(f.records.at(-1).accepted,true);
    assert.equal(f.records.at(-1).event_id,signed.event_id);
  } finally {await f.close();}
});

test('held first OK is observable before release, next connection forwards normally',async()=>{
  const f=await fixture('hold_first_ack');
  try {
    const socket=await f.connect(),closed=once(socket,'close');
    let answered=false;socket.on('message',()=>{answered=true;});
    socket.send(JSON.stringify(publish));
    const deadline=Date.now()+2000;
    while(!f.records.some(row=>row.disposition==='held')) {
      assert.ok(Date.now()<deadline);await new Promise(resolve=>setTimeout(resolve,5));
    }
    assert.equal(answered,false);assert.equal(f.received.at(-1)[1].id,publish[1].id);
    f.proxy.setMode('forward');await closed;
    const resumed=await f.connect(),ack=once(resumed,'message');
    resumed.send(JSON.stringify(publish));assert.equal(JSON.parse((await ack)[0])[2],true);
    resumed.terminate();
    assert.equal(f.records.filter(row=>row.event==='upstream_ack').length,2);
  } finally {await f.close();}
});

test('fixture rejects remote targets, unsupported modes and unsupported publication',async()=>{
  for(const url of ['wss://example.org/ws','ws://localhost:1234/ws','ws://127.0.0.1:1234/ws?x=1','ws://user@127.0.0.1:1234/ws'])
    await assert.rejects(startRelayProxy(url,'forward'),/loopback/);
  await assert.rejects(startRelayProxy('ws://127.0.0.1:1234/ws','other'),/mode/);
  const f=await fixture('forward');
  try {
    const socket=await f.connect(),closed=once(socket,'close');
    socket.send(JSON.stringify(wrapped({...signed,protocol:'purity-order',message_type:'ORDER'})));
    await closed;assert.equal(f.received.filter(row=>row[0]==='EVENT').length,0);
  } finally {await f.close();}
});


test('public receipt forwards exact bytes through genuine OK',async()=>{
  const f=await fixture('forward');
  try {
    const socket=await f.connect(),ack=once(socket,'message');
    const receipt={protocol:'purity-order',message_type:'TRADE_RECEIPT',event_id:'cd'.repeat(32),payload:{receipt_id:'ef'.repeat(32)}},event=wrapped(receipt);
    socket.send(JSON.stringify(event));
    const received=await Promise.race([ack,once(socket,'close').then(()=>{throw new Error('public receipt rejected before OK');})]);
    assert.equal(JSON.parse(received[0])[2],true);
    assert.deepEqual(f.received.at(-1),event);
    assert.deepEqual(f.records.find(row=>row.event==='publish').outer,receipt);
    socket.terminate();
  } finally {await f.close();}
});

test('connection attempts are observable independently of publications and ACKs',async()=>{
  const f=await fixture('forward');
  try {
    assert.deepEqual(f.records,[]);
    const socket=await f.connect();
    assert.deepEqual(f.records.filter(r=>r.event==='connection'),[{event:'connection',connection:1}]);
    assert.equal(f.records.filter(r=>r.event==='publish').length,0);
    socket.terminate();
  } finally {await f.close();}
});
