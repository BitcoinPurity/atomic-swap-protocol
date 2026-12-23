import {reviewOwnedWorkspaceArchiveHistory} from './workspace-archive-history-browser.mjs';
import {expect} from '@playwright/test';
import {prepareOwnedArchiveHistory,reviewOwnedArchiveHistory} from './funded-archive-history-browser.mjs';
import {verifyInventoryArchiveHistory} from './inventory-archive-history-proof.mjs';
import {reviewFreshRecoveryCarriers} from './fresh-recovery-history-browser.mjs';
import {makeV2LineageFixture} from './recovery-lineage-v2-fixture.mjs';
import {createHash} from 'node:crypto';
export async function reviewOwnedInventoryArchive(page,party,mode,{captureLedger=false}={}){
 const source=await page.evaluate(async ({party,captureLedger})=>{const f=walletFunding,t=makerAccept,owner=party==='maker'?f.wallet:f.peerWallet,id=party==='maker'?f.id:f.peerId,session=await owner.getSession(id),ledgerJson=(await owner.getMakerState(t.pub.session_id)).ledger_json,ledger=JSON.parse(ledgerJson),actor={id:owner.id,unlock:'47'.repeat(32),session:{session_id:id,role:session.role}};if(owner.id!==t.maker.id)throw Error('inventory fixture must select original maker owner');localStorage.setItem('purity-trading-public-v1',JSON.stringify({...t.settings,relays:f.urls,bitcoin_chain:f.configs.bitcoin.endpoint,purity_chain:f.configs.purity.endpoint}));localStorage.setItem('purity-wallet-selected-v1',actor.id);t.maker.close();t.taker.close();return {actor,parent_session_id:t.pub.session_id,trade_id:JSON.parse(t.record.accept_json).payload.trade_id,reserved_amount:ledger.reserved_amount,remaining_amount:ledger.remaining_amount,
  ...(captureLedger?{ledger_digest:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ledgerJson))),n=>n.toString(16).padStart(2,'0')).join('')}:{}),
 };},{party,captureLedger});
 await page.reload();await expect(page.locator('#wallet-id option[value="'+source.actor.id+'"]')).toHaveCount(1);await page.locator('#wallet-id').selectOption(source.actor.id);await page.getByLabel('Wallet unlock key').fill(source.actor.unlock);await page.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await expect(page.locator('#wallet-status')).toContainText('Wallet unlocked');await page.getByRole('button',{name:'Lock wallet',exact:true}).click();await expect(page.locator('#wallet-status')).toContainText('Wallet locked');
 await prepareOwnedArchiveHistory(page,source.actor);const proof=await reviewOwnedArchiveHistory(page),retry=mode!=='normal',pending=['pair-again','signature-completion'].includes(mode);
 Object.assign(proof.expected,{funding_released:true,required_families:['inventory-signature'],record_counts:{'inventory-signature':retry?2:1,'inventory-attempt':retry&&mode!=='signature-completion'?2:0,'inventory-retry':retry?1:0},controls:[],disclosures:[],inventory:{parent_session_id:source.parent_session_id,trade_id:source.trade_id,signature_statuses:retry?['signed',mode==='signature-completion'?'intent':'signed']:['signed'],attempt_statuses:retry&&mode!=='signature-completion'?['prepared','prepared']:[],retry_count:retry?1:0,resolution_status:pending?'prepared':'completed',unresolved_count:pending?(mode==='signature-completion'?2:1):0,reserved_amount:source.reserved_amount,remaining_amount:source.remaining_amount}});
 if(captureLedger)proof.expected.inventory.ledger_digest=source.ledger_digest;
 verifyInventoryArchiveHistory(proof);proof.workspace=await reviewOwnedWorkspaceArchiveHistory(page,proof);return proof;
}

export async function reviewFreshPendingInventory(page,browser,baseURL,proof,data){
 const {archive_id:archiveId,wallet_id:walletId,target_session_id:sessionId,inventory}=proof.expected;
 const {settings,backup_bytes:backupBytes,unlock_bytes:unlockBytes}=data;
 const terminalHistory=proof.warm.report.sessions.find(r=>r.session_id===sessionId).terminal_history;
 expect(inventory.resolution_status).toBe('prepared');
 expect(data.sources_closed).toBe(true);
 const workspaceId=createHash('sha256').update(data.packet).digest('hex');
 const {legacyId,v3Id,legacy,v3}=await page.evaluate(async({settings,backupBytes,unlockBytes,packet,workspaceId})=>{
  if(!document.getElementById('wallet-status').textContent.includes('Wallet locked'))throw Error('inventory source wallet is still open');
  const w=await import('/wasm/purity_wasm.js');
  await w.default();
  const {BrowserWalletRecoveryWorkspace:Workspace,BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
  const backup=Uint8Array.from(backupBytes),unlock=Uint8Array.from(unlockBytes);
  try{
   const workspace=await Workspace.open(workspaceId,settings,backup,unlock,w);
   let legacy,v3;
   try{
    if(await workspace.exportEncrypted()!==packet)throw Error('inventory workspace changed before export');
    legacy=await workspace.exportLineage(w);
    v3=await workspace.exportBundle(w);
   }finally{workspace.close();}
   const ids=[];
   for(const carrier of [legacy,v3]){
    const imported=await Lineage.import(settings,backup,unlock,carrier,w);
    ids.push(imported.id);
    imported.close();
   }
   return {legacyId:ids[0],v3Id:ids[1],legacy,v3};
  }finally{backup.fill(0);unlock.fill(0);}
 },{settings,backupBytes,unlockBytes,packet:data.packet,workspaceId});
 const v2=await page.evaluate(makeV2LineageFixture,{packet:legacy,id:legacyId,backupBytes});
 const carriers=[
  {kind:'archive',packet:data.archive,id:archiveId},
  {kind:'workspace',packet:data.packet,id:workspaceId},
  {kind:'legacy',packet:legacy,id:legacyId,format:'purity-wallet-recovery-lineage-v1',version:'1'},
  v2,
  {kind:'v3',packet:v3,id:v3Id,format:'purity-wallet-recovery-bundle-v3',version:'3'},
 ];
 return reviewFreshRecoveryCarriers(browser,baseURL,carriers,{
  settings,backupBytes,unlockBytes,archiveId,workspaceId,walletId,sessionId,
  inventory:{terminalHistory,pending:inventory.unresolved_count,parentSessionId:inventory.parent_session_id,
   resolutionKey:terminalHistory.inventory_resolution.slot,reserved:inventory.reserved_amount,remaining:inventory.remaining_amount},
 });
}
