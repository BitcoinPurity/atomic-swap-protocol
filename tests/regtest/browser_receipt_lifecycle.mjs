export async function runBrowserReceiptLifecycle(pages,{relay_urls=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws']}={}){
 const roles=['Initiator','Participant'],urls=relay_urls;
 for(const role of roles)await pages[role].evaluate(async urls=>{
  const e=money,w=e.wasm,before=await e.writer.read(),context=JSON.parse(e.data.context),terms=context.accept.payload.settlement,scalar=e.data.actor===context.order.author_pubkey?1:2;
  const chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'120'},parameters={policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'};
  e.receipt={before,uploads:e.uploads.length,scalar,urls,parameters,counts:{private_approvals:0,public_consents:0,publication_approvals:0,private_signatures:0,public_signatures:0},default_denials:{private_receive:before.snapshot.private_material.peer_receipt_proposals===undefined}};
  e.receipt.signer=purpose=>q=>{if(q.purpose!==purpose||JSON.stringify(q).includes('07'.repeat(32)))throw Error('receipt signer received wrong purpose or private preimage');const key=purpose==='private-receipt-proposal'?'private_signatures':'public_signatures';e.receipt.counts[key]++;return w.sign_event(JSON.stringify(q.unsigned_event),scalar.toString(16).padStart(64,'0'),Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join(''),String(Math.floor(Date.now()/1000)));};
  e.receipt.base={first_backend:e.readers.first,second_backend:e.readers.second,parameters};
  const proposal=await e.writer.stageLocalReceiptProposal({...e.receipt.base,lifetime_seconds:'300',approve:q=>{if(q.operation!=='APPROVE_PRIVATE_RECEIPT_PROPOSAL')throw Error('wrong private approval');e.receipt.counts.private_approvals++;return true;},signer:e.receipt.signer('private-receipt-proposal')});if(!proposal)throw Error('missing approved private proposal');e.receipt.proposal=proposal;
 },urls);
 for(const role of roles)await pages[role].evaluate(async()=>{
  const e=money,{BrowserReceiptProposalPublisher:P}=await import('/dist/receipt-publisher.js'),p=new P(e.writer,e.wasm),key=e.receipt.scalar.toString(16).padStart(64,'0');let denied=false;try{await p.publish(e.receipt.proposal.action_id,key,e.receipt.urls);}catch{denied=true;}if(!denied)throw Error('private sender default enabled');e.receipt.default_denials.private_send=true;
  e.receipt.private_statuses=(await p.publish(e.receipt.proposal.action_id,key,e.receipt.urls,{send_receipt_proposals:()=>true})).map(v=>v.status);
 });
 for(const role of roles)await pages[role].evaluate(async()=>{
  const e=money,key=e.receipt.scalar===1?'15'.padStart(64,'0'):'16'.padStart(64,'0');e.receipt.private_received=[];
  for(const url of e.receipt.urls){const r=await e.watcher.pollPrivateReceiptProposals(key,url,{timeout_ms:500});e.receipt.private_received.push(r.changed);}
  const signed=await e.writer.stagePublicReceiptSignature({...e.receipt.base,lifetime_seconds:'300',approve:q=>{if(q.operation!=='CONSENT_PUBLIC_RECEIPT_SIGNATURE')throw Error('wrong public consent');e.receipt.counts.public_consents++;return true;},signer:e.receipt.signer('public-receipt-signature')});if(!signed)throw Error('missing public signature');e.receipt.signature=signed;
  const queued=await e.writer.stagePublicReceiptPublication({...e.receipt.base,approve:q=>{if(q.operation!=='AUTHORIZE_PUBLIC_RECEIPT_PUBLICATION')throw Error('wrong public publication');e.receipt.counts.publication_approvals++;return true;}});if(!queued)throw Error('missing approved public action');e.receipt.queued=queued;
 });
 for(const role of roles)await pages[role].evaluate(async()=>{
  const e=money,{BrowserPublicReceiptPublisher:P}=await import('/dist/public-receipt-publisher.js'),p=new P(e.writer,e.wasm,e.receipt.base);let denied=false;try{await p.publish(e.receipt.queued.event_id,e.receipt.urls);}catch{denied=true;}if(!denied)throw Error('public sender default enabled');e.receipt.default_denials.public_send=true;
  e.receipt.public_statuses=(await p.publish(e.receipt.queued.event_id,e.receipt.urls,{send_public_receipts:()=>true})).map(v=>v.status);
 });
 const actors={};
 for(const role of roles)actors[role]=await pages[role].evaluate(async()=>{
  const e=money,{BrowserPublicReceiptReceiver:R}=await import('/dist/public-receipt-receiver.js'),r=new R(e.writer,e.wasm,{timeout_ms:1500});let denied=false;try{await r.poll(e.receipt.urls[0]);}catch{denied=true;}if(!denied)throw Error('public receiver default enabled');e.receipt.default_denials.public_receive=true;e.receipt.public_received=[];
  for(const url of e.receipt.urls)e.receipt.public_received.push((await r.poll(url,{receive_public_receipts:()=>true})).changed);
  const pair=await e.writer.reviewSavedPublicReceiptPair(e.receipt.base),before=await e.writer.read();
  await e.writer.stageLocalReceiptProposal({...e.receipt.base,lifetime_seconds:'300',approve:()=>{throw Error('private reuse approval');},signer:()=>{throw Error('private reuse signer');}});
  await e.writer.stagePublicReceiptSignature({...e.receipt.base,lifetime_seconds:'300',approve:()=>{throw Error('public reuse consent');},signer:()=>{throw Error('public reuse signer');}});
  await e.writer.stagePublicReceiptPublication({...e.receipt.base,approve:()=>{throw Error('public reuse approval');}});const after=await e.writer.read(),s=after.snapshot,source=e.receipt.before.snapshot,funds=v=>v.outbox.filter(a=>!['RECEIPT_PROPOSE','TRADE_RECEIPT'].includes(a.kind)),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  e.receipt.saved=s;
  return {actor_pubkey:e.data.actor,public_event:JSON.parse(s.private_material.local_public_receipts.at(-1).event_json),private_event:JSON.parse(s.private_material.local_receipt_proposals.at(-1).event_json),peer_public_event_id:s.private_material.peer_public_receipts.at(-1).event_id,pair,counts:e.receipt.counts,default_denials:e.receipt.default_denials,private_statuses:e.receipt.private_statuses,public_statuses:e.receipt.public_statuses,private_received:e.receipt.private_received,public_received:e.receipt.public_received,peer_private_count:s.private_material.peer_receipt_proposals.length,peer_public_count:s.private_material.peer_public_receipts.length,public_source_count:Object.keys(s.runtime.public_receipt_sources).length,fund_uploads_before:e.receipt.uploads,fund_uploads_after:e.uploads.length,funds_state_unchanged:same(s.state,source.state),funds_outbox_unchanged:same(funds(s),funds(source)),prior_private_preserved:Object.entries(source.private_material).every(([k,v])=>same(v,s.private_material[k])),receipt_reuse_unchanged:same(before,after),flags:Object.fromEntries(['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'].map(k=>[k,pair[k]]))};
 });
 return {format:'purity-browser-core-receipt-lifecycle-v1',actors};
}
