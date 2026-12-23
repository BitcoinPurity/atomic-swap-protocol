import {verifyInstalledSpendSuccessor} from './installed-refund-successor.mjs';
import {expect} from '@playwright/test';
import {fundedWorkspaceOrderSource} from './workspace-funded-order.mjs';
import {fundedWorkspaceTakerSource} from './workspace-taker.mjs';
import {configureBackupUI,uploadBackupUI,approveBackupUI,waitBackupStep} from './wallet-backup-ui.mjs';
import {fillInstalledRedeemForm} from './installed-redeem-ui.mjs';
import {approveRecoveryDialog} from './recovery-commit-ui.mjs';

export async function captureCoreInstalledRedeemWorkspaces(pages,parties,configs,controlled){
 const sources=[];
 await controlled(async()=>{
  for(const kind of ['maker','taker']){
   const actor=parties[kind],p=pages[kind];
   await p.evaluate(async()=>{const saved=await window.coreArchiveWriter.read();if(!saved.snapshot.state.funding_released||saved.snapshot.state.secret_exposure_possible||saved.snapshot.private_material.observed_secret!==undefined||saved.snapshot.private_material.observed_mempool_preimage!==undefined)throw Error('workspace capture not before public secret');});
   const data=kind==='maker'?await fundedWorkspaceOrderSource(p,actor,true):await fundedWorkspaceTakerSource(p,actor);
   sources.push({...data,kind,id:actor.session.session_id,wallet_id:actor.id,role:actor.session.role,configs:structuredClone(configs),backup_hex:(kind==='maker'?'54':'57').repeat(32),pre_public_archive:true,sourcePage:p});
  }
 });
 return sources;
}

export async function runCoreInstalledRedeem({browser,pages,sources,control,originals,fundings,successor=false}){
 for(const p of Object.values(pages)){
  await p.getByRole('button',{name:'Stop foreground monitoring of both chains',exact:true}).click();await expect(p.locator('#wallet-watch-status')).toContainText('Stopped');
  await p.getByRole('button',{name:'Lock wallet',exact:true}).click();await expect(p.locator('#wallet-status')).toContainText('Wallet locked');
 }
 const contexts=[],redeems=[],rewinds=[],rows=[],successors=[];
 try{
  for(const [index,role] of ['Initiator','Participant'].entries()){
   const d=sources.find(s=>s.role===role),target=fundings[1-index].chain,source=fundings[index].chain,leg=index===0?'second':'first',ctx=await browser.newContext();contexts.push(ctx);
   const p=await ctx.newPage();await configureBackupUI(p,d.settings);
   for(const asset of ['bitcoin','purity'])await p.locator('#balance-'+asset+'-profile').fill(d.configs[asset].profile_json);
   await uploadBackupUI(p,d);const prefix=d.kind==='maker'?'':'taker-';
   await p.locator('#backup-restore-'+(d.kind==='maker'?'order':'taker')).selectOption({index:1});
   await p.locator('#backup-restore-'+prefix+'review').click();await waitBackupStep(p);await expect(p.locator('#backup-restore-status')).toContainText('source review complete');
   await p.locator('#backup-restore-'+prefix+'migrate').click();const migrateTitle=d.kind==='maker'?'Isolation of selected orders':'Queued recovery of selected single session';await waitBackupStep(p,migrateTitle);await approveBackupUI(p,migrateTitle);await waitBackupStep(p);await expect(p.locator('#backup-restore-status')).toContainText(d.kind==='maker'?'Order group recovered in isolation':'Taker session recovered in isolation');
   await p.locator('#backup-restore-wallet-prepare').click();await waitBackupStep(p);await expect(p.locator('#backup-restore-status')).toContainText('Current full source prepared');
   await p.locator('#backup-restore-wallet-review').click();await waitBackupStep(p);await expect(p.locator('#backup-restore-status')).toContainText('Wallet record review complete');
   await p.locator('#backup-restore-wallet-install').click();await waitBackupStep(p,'Installation of quarantine wallet records');await approveBackupUI(p,'Installation of quarantine wallet records');await waitBackupStep(p);await expect(p.locator('#backup-restore-status')).toContainText('Wallet records installed in isolation');
   const installation=JSON.parse(await p.locator('#backup-restore-result').textContent());expect(installation.status).toBe('completed');expect(installation.wallet_id).toBe(d.wallet_id);
   await p.locator('#backup-restore-wallet-view').click();await waitBackupStep(p);await expect(p.locator('#backup-restore-wallet-public')).toContainText('Original sessions (');
   const metadata=JSON.parse(await p.locator('#backup-restore-wallet-view-details').textContent()).recovery.metadata;expect(metadata.source_id).toBe(installation.source_id);expect(metadata.archive_id).toBe(installation.archive_id);installation.installation_id=metadata.installation_id;expect(installation.installation_id).toMatch(/^[0-9a-f]{64}$/);
   await p.evaluate(({d,source,target,installation})=>{
    window.installedRedeemCore={mode:'observe',raw:[],approvals:[],noSecret:true,wrong_chain:0,stage_calls:0,send_calls:0,chain_reads:0};
    const fetcher=fetch;globalThis.fetch=async(url,init)=>{
     const state=installedRedeemCore,expected=state.mode==='target'?d.configs[target].endpoint:state.mode==='offline-observe'?'http://127.0.0.1:1/offline-source':d.configs[source].endpoint;
     if(url!==expected){state.wrong_chain++;throw Error('unexpected installed protective chain request');}
     state.chain_reads++;const q=JSON.parse(init.body);if(q.raw)state.raw.push(q.op);return fetcher(url,init);
    };
    window.installedRedeemIdentity={...installation,session_id:d.id};
   },{d:{id:d.id,configs:d.configs},source,target,installation});
   await p.evaluate(async()=>{
    const {BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js'),stage=L.prototype.stageInstalledPublicRedeem,send=L.prototype.sendInstalledPublicRedeem,history=L.prototype.readInstalledPublicRedeemHistory,observe=L.prototype.observeInstalledFunding,ready={};window.installedRedeemReady={};
    const begin=operations=>{for(const op of operations)window.installedRedeemReady[op]=new Promise(resolve=>ready[op]=resolve);};
    const bind=(operation,callback)=>(q,signal)=>{if(q.operation!==operation||['source_id','installation_id','wallet_id','session_id'].some(k=>q[k]!==installedRedeemIdentity[k]))throw Error('installed Core redeem approval identity changed');installedRedeemCore.approvals.push(operation);if(operation==='SIGN_RECOVERY_PUBLIC_REDEEM')installedRedeemCore.noSecret&&=!/"(?:secret_hex|preimage|private_key)"\s*:/.test(JSON.stringify(q));const result=callback(q,signal);ready[operation]();return result;};
    L.prototype.stageInstalledPublicRedeem=function(id,cfg,o){installedRedeemCore.stage_calls++;const role=installedRedeemIdentity.role;begin(['STAGE_'+role.toUpperCase()+'_REDEEM','SIGN_RECOVERY_PUBLIC_REDEEM']);window.installedRedeemStage=stage.call(this,id,cfg,{...o,approve_stage:bind('STAGE_'+role.toUpperCase()+'_REDEEM',o.approve_stage),approve_sign:bind('SIGN_RECOVERY_PUBLIC_REDEEM',o.approve_sign)});return window.installedRedeemStage;};
    L.prototype.sendInstalledPublicRedeem=function(id,cfg,o){installedRedeemCore.send_calls++;const role=installedRedeemIdentity.role;begin(['DISCLOSE_RECOVERY_PUBLIC_REDEEM','BROADCAST_'+role.toUpperCase()+'_REDEEM']);window.installedRedeemSend=send.call(this,id,cfg,{...o,approve_disclose:bind('DISCLOSE_RECOVERY_PUBLIC_REDEEM',o.approve_disclose),approve_broadcast:bind('BROADCAST_'+role.toUpperCase()+'_REDEEM',o.approve_broadcast)});return window.installedRedeemSend;};
    L.prototype.readInstalledPublicRedeemHistory=function(...args){window.installedRedeemHistory=history.apply(this,args);return window.installedRedeemHistory;};
    L.prototype.observeInstalledFunding=function(...args){window.installedRedeemObserve=observe.apply(this,args);return window.installedRedeemObserve;};
   });
   await p.evaluate(role=>{installedRedeemIdentity.role=role;},role);
   await p.locator('#backup-redeem-session').selectOption(d.id);await fillInstalledRedeemForm(p);await p.locator('#backup-redeem-creation_height').fill(fundings[1-index].height);
   await p.locator('#backup-redeem-history').click();await waitBackupStep(p);await expect(p.locator('#backup-redeem-status')).toContainText('Redeem history authenticated');await expect(p.locator('#backup-redeem-stage')).toBeDisabled();
   await p.locator('#backup-redeem-observe').click();await waitBackupStep(p);await expect(p.locator('#backup-redeem-status')).toContainText('Verified public secret');
   const knowledge=JSON.parse(await p.locator('#backup-redeem-observation').textContent()).confirmed_public_knowledge,wanted=index===0?originals[1]:redeems[0];expect(knowledge.source_txid).toBe(wanted.txid);expect(knowledge.source_wtxid).toBe(wanted.wtxid);expect(knowledge.source_block_hash).toBe(wanted.block_hash);
   const rewind=await control({op:'rewind_archive_redeem',chain:target,txid:originals[index].txid});expect(rewind.funding_unspent).toBe(true);expect(rewind.mempool_empty).toBe(true);expect(rewind.zero_peers).toBe(true);rewinds.push(rewind);
   await p.locator('#backup-restore-close').click();await p.locator('#'+source+'-chain').fill('http://127.0.0.1:1/offline-source');await p.getByRole('button',{name:'Save public settings',exact:true}).click();
   for(const asset of ['bitcoin','purity'])await p.locator('#balance-'+asset+'-profile').fill(d.configs[asset].profile_json);
   await p.locator('#backup-restore-key').fill(d.backup_hex);await p.locator('#backup-restore-unlock').fill(d.unlock);await p.locator('#backup-restore-id').fill(installation.source_id);await p.locator('#backup-restore-kind').selectOption('lineage');await p.locator('#backup-restore-open').click();await waitBackupStep(p);await expect(p.locator('#backup-restore-status')).toContainText('Backup authenticated and isolated');
   await p.locator('#backup-redeem-session').selectOption(d.id);await p.locator('#backup-redeem-history').click();await waitBackupStep(p);await expect(p.locator('#backup-redeem-status')).toContainText('Redeem history authenticated');
   await p.evaluate(()=>{installedRedeemCore.mode='offline-observe';});await p.locator('#backup-redeem-observe').click();await waitBackupStep(p);await expect(p.locator('#backup-redeem-status')).toContainText('Verified public secret');
   const retained=JSON.parse(await p.locator('#backup-redeem-observation').textContent());expect(retained.chain_read_error).toBe('CHAIN_READ_FAILED');expect(retained.confirmed_public_knowledge).toEqual(knowledge);
   await p.evaluate(()=>{installedRedeemCore.mode='target';});await p.locator('#backup-redeem-stage').click();
   for(const [operation,title] of [['STAGE_'+role.toUpperCase()+'_REDEEM','Prepare to install the wallet for exchange.'],['SIGN_RECOVERY_PUBLIC_REDEEM','Signing for installation of wallets']]){await p.evaluate(async operation=>{await Promise.race([window.installedRedeemReady[operation],window.installedRedeemStage.then(()=>{throw Error('Core stage ended without expected approval');})]);},operation);await approveRecoveryDialog(p,title);}
   await waitBackupStep(p);await expect(p.locator('#backup-redeem-status')).toContainText('Original redeem candidate saved');const candidate=JSON.parse(await p.locator('#backup-redeem-result').textContent());expect(candidate.role).toBe(role);expect(candidate.leg).toBe(leg);await expect(p.locator('#backup-redeem-candidate')).toHaveValue('');await expect(p.locator('#backup-redeem-send')).toBeDisabled();
   await p.locator('#backup-redeem-candidate').selectOption(candidate.candidate_context);await p.locator('#backup-redeem-send').click();
   for(const [operation,title] of [['DISCLOSE_RECOVERY_PUBLIC_REDEEM','Disclosure of installation wallet exchange'],['BROADCAST_'+role.toUpperCase()+'_REDEEM','Original exchange rate for broadcast installation wallets']]){await p.evaluate(async operation=>{await Promise.race([window.installedRedeemReady[operation],window.installedRedeemSend.then(()=>{throw Error('Core send ended without expected approval');})]);},operation);await approveRecoveryDialog(p,title);}
   await waitBackupStep(p);await expect(p.locator('#backup-redeem-status')).toContainText('Service reported receipt');const confirmed=await control({op:'confirm_archive_redeem',chain:target,txid:candidate.txid});expect(confirmed.txid).toBe(candidate.txid);expect(confirmed.wtxid).toBe(candidate.wtxid);expect(confirmed.fee_sat).toBe(candidate.fee_sat);expect(confirmed.confirmations).toBe('1');expect(confirmed.block_hash).not.toBe(rewind.old_block_hash);redeems.push(confirmed);
   await p.locator('#backup-redeem-history').click();await waitBackupStep(p);await expect(p.locator('#backup-redeem-status')).toContainText('Redeem history authenticated');
   const history=JSON.parse(await p.locator('#backup-redeem-records').textContent()),trace=await p.evaluate(()=>installedRedeemCore);expect(history.signatures).toHaveLength(1);expect(history.signatures[0].txid).toBe(candidate.txid);expect(history.sends.at(-1).result.state).toBe('accepted');expect(trace.noSecret).toBe(true);expect(trace.wrong_chain).toBe(0);expect(trace.raw).toEqual(['funding_preflight','broadcast']);expect(trace.stage_calls).toBe(1);expect(trace.send_calls).toBe(1);expect(trace.approvals).toEqual(['STAGE_'+role.toUpperCase()+'_REDEEM','SIGN_RECOVERY_PUBLIC_REDEEM','DISCLOSE_RECOVERY_PUBLIC_REDEEM','BROADCAST_'+role.toUpperCase()+'_REDEEM']);expect(history.recovery_reactivated).toBe(false);
   await p.locator('#backup-restore-close').click();await p.locator('#backup-restore-key').fill(d.backup_hex);await p.locator('#backup-restore-unlock').fill(d.unlock);await p.locator('#backup-restore-id').fill(installation.source_id);await p.locator('#backup-restore-kind').selectOption('lineage');await p.locator('#backup-restore-open').click();await waitBackupStep(p);await expect(p.locator('#backup-restore-status')).toContainText('Backup authenticated and isolated');await p.locator('#backup-redeem-session').selectOption(d.id);await p.locator('#backup-redeem-history').click();await waitBackupStep(p);await expect(p.locator('#backup-redeem-status')).toContainText('Redeem history authenticated');
   const cold=JSON.parse(await p.locator('#backup-redeem-records').textContent()),coldTrace=await p.evaluate(()=>installedRedeemCore);expect(cold.signatures).toEqual(history.signatures);expect(cold.sends).toEqual(history.sends);expect(cold.sdk.epoch).toBe(history.sdk.epoch);expect(coldTrace).toEqual(trace);await expect(p.locator('#backup-redeem-candidate')).toHaveValue('');await expect(p.locator('#backup-redeem-stage')).toBeDisabled();await expect(p.locator('#backup-redeem-send')).toBeDisabled();await expect(p.locator('#wallet-status')).toContainText('Wallet locked');await expect(d.sourcePage.locator('#wallet-status')).toContainText('Wallet locked');
   rows.push({role,leg,chain:target,archive_id:history.archive_id,session_id:d.id,candidate_context:candidate.candidate_context,txid:candidate.txid,wtxid:candidate.wtxid,fee_sat:candidate.fee_sat,fresh_signature_records:history.signatures.length,pre_public_archive:d.pre_public_archive,source_locked:true,wallet_locked:true,cold_same:true,cold_no_signature_records:true,cold_no_stage_or_send:true,cold_no_raw:true,cold_no_epoch:true,source_offline:true,source_read_error_retained:true,known_secret_hash:knowledge.secret_hash,knowledge_source_txid:knowledge.source_txid,knowledge_source_wtxid:knowledge.source_wtxid,knowledge_source_block_hash:knowledge.source_block_hash,raw_operations:trace.raw,recovery_reactivated:false,source_id:installation.source_id,installation_id:installation.installation_id,wallet_id:installation.wallet_id,workspace_restored:true,installation_completed:true,explicit_candidate_selected:true,approvals:trace.approvals});
   if(successor)successors.push(await verifyInstalledSpendSuccessor({browser,page:p,data:d,original:rows.at(-1),mode:'redeem'}));
   await p.locator('#backup-restore-close').click();
  }
  return {redeems,rewinds,rows,successors};
 }finally{for(const ctx of contexts)await ctx.close();}
}
