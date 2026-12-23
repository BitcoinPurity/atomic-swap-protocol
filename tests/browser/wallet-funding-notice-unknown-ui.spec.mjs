import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionTwoWalletUI,prepareAndBroadcastUI} from '../helpers/wallet-two-leg-ui.mjs';

for(const [side,initiator,delayMs,consentDelayMs=0] of [['BUY','maker',0],['BUY','taker',0],['SELL','maker',0],['SELL','taker',0],['BUY','maker',17000],['BUY','maker',0,6500]])test(`funded notice unknown recovery ${side}/${initiator} preserves the original and requires fresh send consent${delayMs?' waits for original send request completion':consentDelayMs?' waits for original send consent request':''}`,async({page,context},info)=>{
 test.setTimeout(360000);const service=await walletWatchServers();let noticeSender;
 try{
  const onLoaded=p=>p.evaluate(async({delayMs,consentDelayMs})=>{
   const {BrowserSwapJournal:J}=await import('/dist/journal.js'),withWriter=J.prototype.withWriter;
   J.prototype.withWriter=function(fn){return withWriter.call(this,w=>{window.noticeOriginalWriter=w;return fn(w);});};
   if(delayMs){
    const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),run=W.prototype.runSwapWatch;
    window.noticeControlledProbe={calls:0,delay_started:false,delay_finished:false};
    W.prototype.runSwapWatch=function(id,configs,options){
     return run.call(this,id,configs,{...options,observe:(status,actions)=>{
      const send=actions.sendFundingNotice;
      return options.observe(status,{...actions,sendFundingNotice:(...args)=>{
       const call=++window.noticeControlledProbe.calls,start=performance.now();
       const pending=(async()=>{
        const result=await send(...args);
        if(call===3){
         const probe=window.noticeControlledProbe;probe.original_sdk_ms=performance.now()-start;probe.original_accepted=result?.accepted??null;probe.publications_at_sdk=window.noticePublications;probe.ack_losses_at_sdk=window.noticeAckLosses;probe.delay_started=true;const delayed=performance.now();
         await new Promise(resolve=>setTimeout(resolve,delayMs));
         probe.delay_ms=performance.now()-delayed;probe.delay_finished=true;probe.operation_ms=performance.now()-start;
        }
        return result;
       })();
       if(call===3)window.noticeControlledThirdSend=pending.then(result=>({completed:true,accepted:result?.accepted??null}),()=>({completed:false,accepted:null}));
       return pending;
      }});
     }});
    };
   }
   const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),run=W.prototype.runSwapWatch;
   window.noticeConsentBoundary={calls:0,records:[]};const ready=[];window.noticeSendApprovalReady=Array.from({length:3},()=>new Promise(resolve=>ready.push(resolve)));let controlledStart;window.noticeControlledConsentStart=new Promise(resolve=>controlledStart=resolve);
   W.prototype.runSwapWatch=function(id,configs,options){
    return run.call(this,id,configs,{...options,observe:(status,actions)=>{
     const send=actions.sendFundingNotice;
     return options.observe(status,{...actions,sendFundingNotice:(urls,request)=>{
      const call=++window.noticeConsentBoundary.calls,start=performance.now(),record={call,finished:false,app_approve_entered:false,delay_started:false,delay_finished:false};window.noticeConsentBoundary.records.push(record);
      const pending=(async()=>{try{const result=await send(urls,{...request,approve:async(q,signal)=>{
       if(q.operation!=='SEND_FUNDING_NOTICE'||typeof q.notice_json!=='string')throw Error('original notice consent missing');record.notice_sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(q.notice_json))),n=>n.toString(16).padStart(2,'0')).join('');record.publications_before_approval=window.noticePublications;record.approval_callback_ms=Math.round(performance.now()-start);
       if(consentDelayMs&&call===2){record.delay_started=true;controlledStart(true);const at=performance.now();window.noticeConsentDelayDone=new Promise(resolve=>setTimeout(resolve,consentDelayMs));await window.noticeConsentDelayDone;record.delay_ms=Math.round(performance.now()-at);record.delay_finished=true;}
       const approval=request.approve(q,signal);record.app_approve_entered=true;record.app_approve_ms=Math.round(performance.now()-start);ready[call-1]({call,ready:true});const allowed=await approval;record.approved=allowed;return allowed;
      }});record.accepted=result?.accepted??null;return result;}catch(error){record.failed=true;throw error;}finally{record.finished=true;record.duration_ms=Math.round(performance.now()-start);record.publications_after=window.noticePublications;ready[call-1]({call,ready:false});if(call===2)controlledStart(false);}})();
      window.noticeSendRequestCompletion=pending.then(result=>({completed:true,accepted:result?.accepted??null}),()=>({completed:false,accepted:null}));
      return pending;
     }});
    }});
   };
  },{delayMs,consentDelayMs});
  const f=await provisionTwoWalletUI(page,context,service,side,initiator,onLoaded,{clock_uncertainty_seconds:'30'}),sender=f.firstPage,peer=f.secondPage,party=f.parties[initiator];
  noticeSender=sender;const txid=await prepareAndBroadcastUI(sender,party,f.parties.context,service),raw=service.fundingCalls.filter(q=>q.op==='electrum_funding_broadcast').at(-1).raw;
  for(const p of [sender,peer])await p.evaluate(()=>{window.coreHoldRequested=true;});
  await Promise.all([sender,peer].map(p=>expect.poll(()=>p.evaluate(()=>window.coreHeld===true),{timeout:15000}).toBe(true)));
  try{await service.mineFunding(f.firstChain,raw,txid);}finally{for(const p of [sender,peer])await p.evaluate(()=>{window.coreHoldRequested=false;window.releaseCoreHold();});}
  await sender.locator('#funding-notice-sign').click();
  await sender.getByRole('button',{name:'Approval to sign and line up funding notices',exact:true}).click();
  await expect(sender.locator('#funding-notice-status')).toContainText('signed and queued');
  const event=await sender.locator('#funding-notice-id').textContent();expect(event).toMatch(/^[0-9a-f]{64}$/);
  const preserved=()=>sender.evaluate(async party=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();
   const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),{canonicalJson}=await import('/dist/canonical.js'),wallet=await W.open(party.id,JSON.parse(localStorage.getItem('purity-trading-public-v1')),Uint8Array.from(party.unlock.match(/../g),x=>parseInt(x,16)),w);
   try{
    const s=(await window.noticeOriginalWriter.read()).snapshot,record=await wallet.getFundingNoticeRecord(party.session.session_id);
    if(!record||!s.private_material.frozen_funding)throw Error('original funded notice missing');
    const current={notice:canonicalJson(record),frozen:canonicalJson(s.private_material.frozen_funding)};window.noticeOriginalBaseline??=current;
    return {original_notice:current.notice===window.noticeOriginalBaseline.notice,original_funding:current.frozen===window.noticeOriginalBaseline.frozen,funding_released:s.state.funding_released,secret_exposure_possible:s.state.secret_exposure_possible,recovery_only:s.state.recovery_only,settled:s.state.settled,inventory_resolved:s.private_material.inventory_resolution!==undefined};
   }finally{wallet.close();}
  },party);
  const unchanged={original_notice:true,original_funding:true,funding_released:true,secret_exposure_possible:false,recovery_only:false,settled:false,inventory_resolved:false};expect(await preserved()).toEqual(unchanged);
  await sender.evaluate(()=>{
   const Socket=WebSocket;window.noticeLoseAcks=true;window.noticeAckLosses=0;window.noticePublications=0;
   window.WebSocket=class extends Socket{
    constructor(...args){super(...args);this.addEventListener('message',e=>{if(window.noticeLoseAcks&&JSON.parse(e.data)[0]==='OK'){window.noticeAckLosses++;e.stopImmediatePropagation();this.close();}});}
    send(data){if(typeof data==='string'&&JSON.parse(data)[0]==='EVENT')window.noticePublications++;return super.send(data);}
   };
  });
  await sender.locator('#funding-notice-send').click();
  await sender.getByRole('button',{name:'Authorize the private delivery of original funds notification',exact:true}).click();
  expect(await sender.evaluate(()=>window.noticeSendRequestCompletion)).toEqual({completed:true,accepted:0});
  await expect(sender.locator('#funding-notice-status')).toContainText('0/2',{timeout:15000});
  await expect(sender.locator('#funding-notice-publications li')).toHaveCount(2);
  const initial=await sender.locator('#funding-notice-publications li').allTextContents();expect(initial.every(t=>t.includes('; unknown; '))).toBe(true);
  expect(await sender.evaluate(()=>({publications:window.noticePublications,ack_losses:window.noticeAckLosses}))).toEqual({publications:2,ack_losses:2});expect(await preserved()).toEqual(unchanged);
  await peer.locator('#funding-notice-receive').click();
  await expect(peer.locator('#funding-notice-status')).toContainText('2/2',{timeout:15000});
  await expect(peer.locator('#funding-notice-peer-id')).toHaveText(event,{timeout:15000});
  await expect(peer.locator('#funding-notice-peer-body')).toContainText(txid);
  await sender.locator('#funding-notice-history').click();
  await expect(sender.locator('#funding-notice-status')).toContainText('history authenticated');
  expect(await sender.evaluate(()=>window.noticePublications)).toBe(2);
  await sender.locator('#funding-notice-send').click();
  if(consentDelayMs)expect(await sender.evaluate(()=>window.noticeControlledConsentStart)).toBe(true);
  expect(await sender.evaluate(()=>window.noticeSendApprovalReady[1])).toEqual({call:2,ready:true});
  await expect(sender.getByRole('dialog')).toContainText('Privately sends original funds notification');
  await sender.keyboard.press('Escape');
  expect(await sender.evaluate(()=>window.noticeSendRequestCompletion)).toEqual({completed:true,accepted:null});
  await expect(sender.locator('#funding-notice-status')).toContainText('Declined');
  expect(await sender.evaluate(()=>window.noticePublications)).toBe(2);
  await sender.evaluate(()=>{window.noticeLoseAcks=false;});
  await sender.locator('#funding-notice-send').click();
  expect(await sender.evaluate(()=>window.noticeSendApprovalReady[2])).toEqual({call:3,ready:true});
  await expect(sender.getByRole('dialog')).toContainText('Privately sends original funds notification');
  expect(await sender.evaluate(()=>window.noticePublications)).toBe(2);
  await sender.getByRole('button',{name:'Authorize the private delivery of original funds notification',exact:true}).click();
  expect(await sender.evaluate(()=>window.noticeSendRequestCompletion)).toEqual({completed:true,accepted:2});
  await expect(sender.locator('#funding-notice-status')).toContainText('2/2',{timeout:15000});
  await expect(sender.locator('#funding-notice-publications li')).toHaveCount(4);
  const history=await sender.locator('#funding-notice-publications li').allTextContents();expect(new Set(history.filter(t=>t.includes('; unknown; ')))).toEqual(new Set(initial));expect(history.filter(t=>t.includes('; accepted; '))).toHaveLength(2);expect(new Set(history.map(t=>t.match(/outer event ([0-9a-f]{64})/)[1])).size).toBe(4);
  await expect(sender.locator('#funding-notice-id')).toHaveText(event);await expect(sender.locator('#funding-notice-sign')).toBeDisabled();await expect(sender.locator('#funding-txid')).toHaveText(txid);expect(await preserved()).toEqual(unchanged);
  await peer.locator('#funding-notice-receive').click();await expect(peer.locator('#funding-notice-status')).toContainText('2/2',{timeout:15000});await expect(peer.locator('#funding-notice-peer-id')).toHaveText(event,{timeout:15000});
  expect(await sender.evaluate(()=>window.noticePublications)).toBe(4);expect(service.fundingCalls.filter(q=>q.op==='electrum_funding_broadcast')).toHaveLength(1);
  if(consentDelayMs){const probe=await sender.evaluate(()=>window.noticeConsentBoundary);expect(probe.calls).toBe(3);expect(probe.records).toHaveLength(3);const second=probe.records[1];expect(second).toMatchObject({finished:true,delay_started:true,delay_finished:true,app_approve_entered:true,approved:false,accepted:null,publications_before_approval:2,publications_after:2});expect(second.delay_ms).toBeGreaterThanOrEqual(consentDelayMs);expect(probe.records.map(r=>r.accepted)).toEqual([0,null,2]);expect(probe.records.map(r=>r.publications_before_approval)).toEqual([0,2,2]);expect(new Set(probe.records.map(r=>r.notice_sha256)).size).toBe(1);for(const r of probe.records){expect(r.app_approve_entered).toBe(true);expect(r.duration_ms).toBeLessThan(30000);}}
  await info.attach('funded-notice-unknown-recovery',{body:JSON.stringify({side,initiator,ack_losses:2,publication_attempts:4,initial_unknown:2,retained_unknown:2,new_accepted:2,unique_outer_events:4,refusal_sent_nothing:true,peer_received_despite_unknown:true,original:await preserved(),funding_broadcasts:1,actual_core_used:false}),contentType:'application/json'});
 }finally{
  try{
   if(noticeSender){const before=await noticeSender.evaluate(()=>structuredClone(window.noticeConsentBoundary));if(consentDelayMs)await noticeSender.evaluate(()=>window.noticeConsentDelayDone);const after=await noticeSender.evaluate(()=>structuredClone(window.noticeConsentBoundary));await info.attach('funding-notice-send-consent-boundary',{body:JSON.stringify({before,after,controlled_consent_delay_ms:consentDelayMs}),contentType:'application/json'});}
   if(delayMs){
    const observed=await page.evaluate(()=>({...window.noticeControlledProbe}));
    const completion=await page.evaluate(()=>window.noticeControlledThirdSend);
    const finished=await page.evaluate(()=>({...window.noticeControlledProbe}));
    await info.attach('funding-notice-resend-request-completion',{body:JSON.stringify({observed,completion,finished}),contentType:'application/json'});
    expect(completion).toEqual({completed:true,accepted:2});expect(finished.calls).toBe(3);expect(finished.original_accepted).toBe(2);expect(finished.publications_at_sdk).toBe(4);expect(finished.ack_losses_at_sdk).toBe(2);expect(finished.delay_ms).toBeGreaterThanOrEqual(delayMs);expect(finished.operation_ms).toBeLessThan(30000);
   }
  }finally{service.close();}
 }
});
