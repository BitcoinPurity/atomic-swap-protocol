import { test,expect } from '@playwright/test';
import { riskFixture } from '../helpers/reveal-risk.mjs';
const fixture=riskFixture(),actor=fixture.context.order.author_pubkey,namespace='b2'.repeat(32);
test('Chrome persists Rust READY control state in encrypted journal and reload always enters recovery',async({page})=>{
  await page.goto('/');const args={context:fixture.context,readies:fixture.request.first_notice.payload.ready_events,actor,namespace};
  const initial=await page.evaluate(async({context,readies,actor,namespace})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js');
    const control=new wasm.BrowserSwapState(JSON.stringify(context),actor),meta=JSON.parse(control.snapshot());
    const initial={trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_agreement:[context.order,context.take,context.accept],fixture_only_secret:'07'.repeat(32)},runtime:{},outbox:[]};
    const journal=await BrowserSwapJournal.create(namespace,new Uint8Array(32).fill(9),initial);
    try{return await journal.withWriter(async writer=>{
      const current=await writer.read();control.record_ready_pair(...readies.map(v=>JSON.stringify(v)),true,context.now_utc);
      const saved=JSON.parse(control.snapshot());current.snapshot.state=saved.state;current.snapshot.runtime.control=saved;
      const revision=await writer.commit(current.revision,current.snapshot),persisted=await writer.read();
      return {revision,ready:persisted.snapshot.state.ready_sent,watch:persisted.snapshot.state.watch_installed,noFunds:saved.funds_authorized===false&&saved.secret_exposure_authorized===false,outbox:persisted.snapshot.outbox.length};
    });}finally{journal.close();control.free();}
  },args);
  expect(initial).toEqual({revision:'1',ready:true,watch:true,noFunds:true,outbox:0});
  await page.reload();
  const reopened=await page.evaluate(async({context,readies,actor,namespace})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js');
    const journal=await BrowserSwapJournal.open(namespace,new Uint8Array(32).fill(9));
    try{return await journal.withWriter(async writer=>{
      const current=await writer.read(),control=wasm.BrowserSwapState.recover(JSON.stringify(context),actor,JSON.stringify(current.snapshot.runtime.control));
      try{
        let denied=false;try{control.record_ready_pair(...readies.map(v=>JSON.stringify(v)),true,context.now_utc);}catch{denied=true;}
        const saved=JSON.parse(control.snapshot());current.snapshot.state=saved.state;current.snapshot.runtime.control=saved;
        await writer.commit(current.revision,current.snapshot);const persisted=await writer.read();
        return {denied,journalRecovery:persisted.snapshot.state.recovery_only,nativeRecovery:saved.state.recovery_only,readyRetained:saved.state.ready_sent,noFunds:saved.funds_authorized===false&&saved.secret_exposure_authorized===false,funding:saved.state.funding_released,exposure:saved.state.secret_exposure_possible,outbox:persisted.snapshot.outbox.length};
      }finally{control.free();}
    });}finally{journal.close();}
  },args);
  expect(reopened).toEqual({denied:true,journalRecovery:true,nativeRecovery:true,readyRetained:true,noFunds:true,funding:false,exposure:false,outbox:0});
});

test('Chrome retains the local READY obligation without peer READY across encrypted journal reload',async({page})=>{
  await page.goto('/');
  const args={context:fixture.context,readies:fixture.request.first_notice.payload.ready_events,actor,namespace:'b3'.repeat(32)};
  const saved=await page.evaluate(async({context,readies,actor,namespace})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js');
    const control=new wasm.BrowserSwapState(JSON.stringify(context),actor),meta=JSON.parse(control.snapshot());
    const own=readies.find(event=>event.author_pubkey===actor);
    const journal=await BrowserSwapJournal.create(namespace,new Uint8Array(32).fill(9),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_agreement:[context.order,context.take,context.accept]},runtime:{},outbox:[]});
    try{return await journal.withWriter(async writer=>{
      const current=await writer.read();control.record_local_ready(JSON.stringify(own),true,context.now_utc);
      const checkpoint=JSON.parse(control.snapshot());current.snapshot.state=checkpoint.state;current.snapshot.runtime={control:checkpoint,local_ready:own};
      await writer.commit(current.revision,current.snapshot);const persisted=await writer.read();
      return {ready:persisted.snapshot.state.ready_sent,watch:persisted.snapshot.state.watch_installed,peer:persisted.snapshot.state.peer_ready,outbox:persisted.snapshot.outbox.length,eventId:persisted.snapshot.runtime.local_ready.event_id};
    });}finally{journal.close();control.free();}
  },args);
  expect(saved).toEqual({ready:true,watch:true,peer:false,outbox:0,eventId:args.readies.find(event=>event.author_pubkey===actor).event_id});
  await page.reload();
  const recovered=await page.evaluate(async({context,readies,actor,namespace})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js');
    const journal=await BrowserSwapJournal.open(namespace,new Uint8Array(32).fill(9));
    try{return await journal.withWriter(async writer=>{
      const current=await writer.read(),control=wasm.BrowserSwapState.recover(JSON.stringify(context),actor,JSON.stringify(current.snapshot.runtime.control));
      try{
        const before=control.snapshot();let peerDenied=false,localDenied=false;
        try{control.record_peer_ready(JSON.stringify(readies.find(event=>event.author_pubkey!==actor)),context.now_utc);}catch{peerDenied=true;}
        try{control.record_local_ready(JSON.stringify(current.snapshot.runtime.local_ready),true,context.now_utc);}catch{localDenied=true;}
        const checkpoint=JSON.parse(control.snapshot());
        return {peerDenied,localDenied,unchanged:before===control.snapshot(),ready:checkpoint.state.ready_sent,watch:checkpoint.state.watch_installed,peer:checkpoint.state.peer_ready,recovery:checkpoint.state.recovery_only,funds:checkpoint.funds_authorized,exposure:checkpoint.secret_exposure_authorized,outbox:current.snapshot.outbox.length};
      }finally{control.free();}
    });}finally{journal.close();}
  },args);
  expect(recovered).toEqual({peerDenied:true,localDenied:true,unchanged:true,ready:true,watch:true,peer:false,recovery:true,funds:false,exposure:false,outbox:0});
});
