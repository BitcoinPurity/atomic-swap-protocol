import {expect,probeOfficialTlsDenial,readTlsNetwork} from './browser_tls_fixtures.mjs';

export async function collectControlTlsRecovery(pages,browser,{settlement_source=false}={}){
 const recovery_contexts={},mixed_source={format:'purity-browser-mixed-source-import-v1',actors:{}};
  const proof={format:'purity-browser-refund-tls-import-v1',actors:{}};
  for(const role of ['Initiator','Participant']){
   const source=await pages[role].evaluate(async()=>{const e=flow,{BrowserSwapJournal:J}=await import('/dist/journal.js'),j=await J.open(e.d.namespace,new Uint8Array(32).fill(e.d.keyByte),e.wasm);try{const saved=await j.withWriter(w=>w.read());return {d:e.d,snapshot:saved.snapshot,backup:await j.exportRecovery(new Uint8Array(32).fill(31))};}finally{j.close();}});
   const importedContext=await browser.newContext(),p=await importedContext.newPage();
   try{
    await p.goto('/');await expect(p.locator('#connect')).toBeEnabled();await probeOfficialTlsDenial(p);
    proof.actors[role]=await p.evaluate(async source=>{
     const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),{BrowserChainBackend:B}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher:W}=await import('/dist/watcher.js');
     const j=await J.importRecovery(source.d.namespace,new Uint8Array(32).fill(33),new Uint8Array(32).fill(31),source.backup,w);let raw_uploads=0;
     try{return await j.withWriter(async writer=>{
      const before=await writer.read(),s=before.snapshot,copy=structuredClone(s);copy.state.recovery_only=false;let ordinary_mutation_rejected=false;try{await writer.commit(before.revision,copy);}catch{ordinary_mutation_rejected=true;}
      const readers=Object.fromEntries(Object.entries(source.d.configs).map(([n,c])=>[n,new B(c,w,(url,o)=>{const q=JSON.parse(o.body);if(q.raw!==undefined||['broadcast','funding_preflight'].includes(q.op)){raw_uploads++;throw Error('read-only refund import attempted money upload');}return fetch(url,o);})])),stop=new AbortController();
      await new W(writer,source.d.context,source.d.actor,w,readers,{interval_ms:1}).run(()=>stop.abort(),stop.signal);
      const after=(await writer.read()).snapshot,privateCopy=structuredClone(s.private_material);if(source.snapshot.private_material.recovery_origin===undefined)delete privateCopy.recovery_origin;const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
      let mixed;
      if(source.settlement_source){
       const initial=await writer.read(),terms=JSON.parse(source.d.context).accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'1',max_age:'120'},parameters={policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount},first_recent_reorg_depth:'1',second_recent_reorg_depth:'1'};
       const summary=await new W(writer,source.d.context,source.d.actor,w,readers).withSettlementReview(parameters,(_review,summary)=>summary);
       const unchanged=same(initial,await writer.read());if(!unchanged||summary.journal_revision!==initial.revision||summary.writer_epoch!==writer.epoch||summary.trade_id!==initial.snapshot.trade_id||summary.agreement_id!==initial.snapshot.agreement_id||summary.local_author_pubkey!==source.d.actor)throw Error('imported complete source binding changed');
       mixed={format:summary.format,role:initial.snapshot.state.role,local_author_pubkey:summary.local_author_pubkey,trade_id:summary.trade_id,agreement_id:summary.agreement_id,journal_revision:summary.journal_revision,writer_epoch:summary.writer_epoch,state_digest:summary.state_digest,source_digest:summary.source_digest,outcome:summary.assessment.outcome,snapshot_unchanged:unchanged,history_legs:Object.keys(summary.history).sort(),checkpoint_present:initial.snapshot.private_material.inventory_resolution!==undefined,family_keys:Object.keys(initial.snapshot.private_material).filter(k=>/funding|redeem|reveal|receipt|inventory_resolution|negotiation_binding|recovery_authorizations|private_peer|private_relay/.test(k)).sort(),...Object.fromEntries(['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'].map(k=>[k,summary[k]]))};
      }
      return {...(mixed?{mixed_source:mixed}:{}),source_isolated:source.snapshot.state.recovery_only===true,import_isolated:s.state.recovery_only===true,watch_isolated:after.state.recovery_only===true&&after.runtime.watch.paused===true,source_history_preserved:same(privateCopy,source.snapshot.private_material),watch_history_preserved:same(after.private_material,s.private_material),outbox_preserved:same(s.outbox,source.snapshot.outbox)&&same(after.outbox,s.outbox),checkpoint_preserved:same(after.private_material.inventory_resolution??null,source.snapshot.private_material.inventory_resolution??null),state_preserved:same(s.state,source.snapshot.state)&&same(after.state,s.state),watch_continued:BigInt(after.runtime.watch.round)>BigInt(s.runtime.watch.round),ordinary_mutation_rejected,raw_uploads};
     });}finally{j.close();}
    },{...source,settlement_source});
    if(settlement_source){mixed_source.actors[role]=proof.actors[role].mixed_source;delete proof.actors[role].mixed_source;}
    recovery_contexts[role]=await readTlsNetwork(p);
   }finally{await importedContext.close();}
  }
 return {proof,recovery_contexts,...(settlement_source?{mixed_source}:{})};
}

export async function collectControlTlsEvidence(pages,tls,recovery_contexts){
 const page=pages.Initiator,security=await page.context().tlsSecurity;return {format:'purity-browser-normal-tls-v1',normal_verification:true,secure_context:await page.evaluate(()=>isSecureContext),frontend:tls.frontend,https_chain_endpoints:tls.chains,wss_relay_endpoints:tls.relays,security:{issuer:security.issuer,protocol:security.protocol,subjectName:security.subjectName},actors:Object.fromEntries(await Promise.all(Object.entries(pages).map(async([role,p])=>[role,await readTlsNetwork(p)]))),recovery_contexts};
}
