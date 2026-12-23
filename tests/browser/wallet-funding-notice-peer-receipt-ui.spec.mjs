import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionTwoWalletUI,prepareAndBroadcastUI,publishNoticeUI} from '../helpers/wallet-two-leg-ui.mjs';

for(const mode of ['lost-ack','not-published'])test(`notice helper requires authenticated peer receipt ${mode}`,async({page,context},info)=>{
 test.setTimeout(360000);const service=await walletWatchServers();
 try{
  const onLoaded=p=>p.evaluate(async()=>{const {BrowserSwapJournal:J}=await import('/dist/journal.js'),withWriter=J.prototype.withWriter;J.prototype.withWriter=function(fn){return withWriter.call(this,w=>{window.noticeContractWriter=w;return fn(w);});};});
  const f=await provisionTwoWalletUI(page,context,service,'BUY','taker',onLoaded,{clock_uncertainty_seconds:'30'}),sender=f.firstPage,peer=f.secondPage,txid=await prepareAndBroadcastUI(sender,f.parties.taker,f.parties.context,service),raw=service.fundingCalls.filter(q=>q.op==='electrum_funding_broadcast').at(-1).raw;
  for(const p of [sender,peer])await p.evaluate(()=>{window.coreHoldRequested=true;});
  await Promise.all([sender,peer].map(p=>expect.poll(()=>p.evaluate(()=>window.coreHeld===true),{timeout:15000}).toBe(true)));
  try{await service.mineFunding(f.firstChain,raw,txid);}finally{for(const p of [sender,peer])await p.evaluate(()=>{window.coreHoldRequested=false;window.releaseCoreHold();});}
  await sender.evaluate(mode=>{
   const Socket=WebSocket;window.noticeContractCounters={publish_calls:0,wire_sends:0,blocked:0,ack_losses:0};
   window.WebSocket=class extends Socket{
    constructor(...args){super(...args);this.addEventListener('message',e=>{if(mode==='lost-ack'&&JSON.parse(e.data)[0]==='OK'){window.noticeContractCounters.ack_losses++;e.stopImmediatePropagation();this.close();}});}
    send(data){if(typeof data==='string'&&JSON.parse(data)[0]==='EVENT'){window.noticeContractCounters.publish_calls++;if(mode==='not-published'){window.noticeContractCounters.blocked++;this.close();return;}window.noticeContractCounters.wire_sends++;}return super.send(data);}
   };
  },mode);
  let completed=false,returned=null,failure=null;
  try{returned=await publishNoticeUI(sender,peer);completed=true;}catch(e){const message=String(e?.message??'');failure=message.includes('#funding-notice-peer-id')?'peer_notice':message.includes('#funding-notice-status')?'sender_status':'other';}
  const event=await sender.locator('#funding-notice-id').textContent();expect(event).toMatch(/^[0-9a-f]{64}$/);await expect(sender.locator('#funding-notice-status')).toContainText('0/2');
  await peer.locator('#funding-notice-receive').click();await expect(peer.locator('#funding-notice-status')).toContainText('2/2',{timeout:15000});
  const received=await peer.locator('#funding-notice-peer-id').textContent(),counters=await sender.evaluate(()=>window.noticeContractCounters),state=await sender.evaluate(async()=>{const s=(await window.noticeContractWriter.read()).snapshot;return {funding_released:s.state.funding_released,secret_exposure_possible:s.state.secret_exposure_possible,settled:s.state.settled};});
  expect(counters).toEqual(mode==='lost-ack'?{publish_calls:2,wire_sends:2,blocked:0,ack_losses:2}:{publish_calls:2,wire_sends:0,blocked:2,ack_losses:0});expect(state).toEqual({funding_released:true,secret_exposure_possible:false,settled:false});expect(service.fundingCalls.filter(q=>q.op==='electrum_funding_broadcast')).toHaveLength(1);
  if(mode==='lost-ack'){expect(received).toBe(event);await expect(peer.locator('#funding-notice-peer-body')).toContainText(txid);}else expect(received).toBe('');
  await info.attach('notice-helper-peer-receipt',{body:JSON.stringify({mode,helper_completed:completed,helper_returned_original_id:returned===event,failure_boundary:failure,peer_has_original:received===event,counters,state,funding_broadcasts:1,actual_core_used:false}),contentType:'application/json'});
  expect(completed).toBe(mode==='lost-ack');if(mode==='lost-ack')expect(returned).toBe(event);else expect(failure).toBe('peer_notice');
 }finally{service.close();}
});
