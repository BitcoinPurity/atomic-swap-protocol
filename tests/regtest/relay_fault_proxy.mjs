import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
import WebSocket, {WebSocketServer} from 'ws';

const modes=new Set(['forward','reject','drop_publish','drop_ack','hold_first_ack']);

export async function startRelayProxy(target,mode,emit=()=>{}) {
  const url=new URL(target);
  if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||!url.port||url.pathname!=='/ws'
    ||url.username||url.password||url.search||url.hash)throw new Error('loopback fixture target required');
  if(!modes.has(mode))throw new Error('unsupported fixture mode');
  const server=new WebSocketServer({host:'127.0.0.1',port:0,path:'/ws',
    perMessageDeflate:false,maxPayload:65536});
  const pairs=new Set();let next=0,heldOnce=false;
  server.on('connection',client=>{
    if(pairs.size>=8){client.terminate();return;}
    const upstream=new WebSocket(url,{perMessageDeflate:false,maxPayload:65536,handshakeTimeout:3000});
    const pair={client,upstream,held:false};pairs.add(pair);
    // Nostr IDs of this connection's publications, mapped to their signed event IDs.
    const connection=++next,pending=[],published=new Map();
    emit({event:'connection',connection});
    const end=()=>{client.terminate();upstream.terminate();};
    const timer=setTimeout(end,20000);
    client.on('error',end);upstream.on('error',end);
    client.on('close',()=>{clearTimeout(timer);pairs.delete(pair);upstream.terminate();});
    upstream.on('close',()=>client.terminate());
    upstream.on('open',()=>{for(const text of pending)upstream.send(text);pending.length=0;});
    client.on('message',(data,binary)=>{
      if(binary){end();return;}
      let message;try{message=JSON.parse(data.toString());}catch{end();return;}
      if(Array.isArray(message)&&message[0]==='EVENT') {
        let event;try{event=JSON.parse(message[1].content);}catch{end();return;}
        if(event?.message_type!=='PRIVATE'
          && !(event?.protocol==='purity-order'&&event?.message_type==='TRADE_RECEIPT')){end();return;}
        published.set(message[1].id,event.event_id);
        emit({event:'publish',connection,event_id:event.event_id,outer:event});
        if(mode==='drop_publish'){
          emit({event:'dropped_publish',connection,event_id:event.event_id});end();return;
        }
        if(mode==='reject') {
          client.send(JSON.stringify(['OK',message[1].id,false,'blocked: fixture rejection']));
          emit({event:'rejected',connection,event_id:event.event_id});return;
        }
      }
      if(upstream.readyState===WebSocket.OPEN)upstream.send(data,{binary:false});
      else if(pending.length<8)pending.push(data.toString());
      else end();
    });
    upstream.on('message',(data,binary)=>{
      if(binary){end();return;}
      let message;try{message=JSON.parse(data.toString());}catch{end();return;}
      if(Array.isArray(message)&&message[0]==='OK'&&published.has(message[1])) {
        const accepted=message[2]===true;
        let disposition='forwarded';
        if(accepted&&mode==='drop_ack')disposition='dropped';
        if(accepted&&mode==='hold_first_ack'&&!heldOnce) {
          heldOnce=true;pair.held=true;disposition='held';
        }
        emit({event:'upstream_ack',connection,event_id:published.get(message[1]),
          accepted,disposition});
        if(disposition==='dropped'){end();return;}
        if(disposition==='held')return;
      }
      if(client.readyState===WebSocket.OPEN)client.send(data,{binary:false});
    });
  });
  await once(server,'listening');
  return {url:`ws://127.0.0.1:${server.address().port}/ws`,
    setMode(value) {
      if(!modes.has(value))throw new Error('unsupported fixture mode');
      mode=value;
      for(const pair of pairs)if(pair.held){pair.client.terminate();pair.upstream.terminate();}
    },
    async close() {
      for(const pair of pairs){pair.client.terminate();pair.upstream.terminate();}
      await new Promise(resolve=>server.close(resolve));
    }};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  if(process.env.PURITY_PUBLIC_REGTEST_FIXTURES!=='1')throw new Error('public fixture opt-in required');
  const emit=row=>process.stdout.write(JSON.stringify(row)+'\n');
  const proxy=await startRelayProxy(process.argv[2],process.argv[3],emit);
  emit({event:'listening',url:proxy.url});
  const input=createInterface({input:process.stdin});
  input.on('line',line=>{const request=JSON.parse(line);proxy.setMode(request.mode);emit({event:'mode',mode:request.mode});});
  let closing=false;
  const stop=async()=>{if(closing)return;closing=true;input.close();await proxy.close();process.exit(0);};
  process.on('SIGTERM',stop);process.on('SIGINT',stop);input.on('close',stop);
}
