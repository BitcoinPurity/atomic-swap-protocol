import {verifyInstalledRefundSuccessor} from './installed-refund-successor.mjs';
import {expect} from '@playwright/test';
import {fundedWorkspaceOrderSource} from './workspace-funded-order.mjs';
import {fundedWorkspaceTakerSource} from './workspace-taker.mjs';
import {configureBackupUI,uploadBackupUI,approveBackupUI,waitBackupStep} from './wallet-backup-ui.mjs';
import {fillInstalledRefundForm} from './installed-refund-ui.mjs';
import {approveRecoveryDialog} from './recovery-commit-ui.mjs';

export async function runCoreInstalledRefund({browser,pages,parties,configs,controlled,control}) {
 const sources=[],contexts=[],targets=[],terms=parties.context.accept.payload.settlement;
 const firstChain=terms.first.chain_profile===parties.bitcoin_profile?'bitcoin':'purity';
 const locks={[firstChain]:terms.first.refund_locktime,[firstChain==='bitcoin'?'purity':'bitcoin']:terms.second.refund_locktime};
 const wall=(Math.max(...Object.values(locks).map(Number))+2)*1000;
 await controlled(async()=>{
  for(const kind of ['maker','taker']) {
   const actor=parties[kind],data=kind==='maker'?await fundedWorkspaceOrderSource(pages[kind],actor,true):await fundedWorkspaceTakerSource(pages[kind],actor);
   sources.push({...data,kind,id:actor.session.session_id,wallet_id:actor.id,role:actor.session.role,backup_hex:(kind==='maker'?'54':'57').repeat(32),sourcePage:pages[kind]});
  }
 });
 for(const p of Object.values(pages)) {
  await p.getByRole('button',{name:'Stop foreground monitoring of both chains',exact:true}).click();
  await expect(p.locator('#wallet-watch-status')).toContainText('Stopped');
  await p.getByRole('button',{name:'Lock wallet',exact:true}).click();
  await expect(p.locator('#wallet-status')).toContainText('Wallet locked');
 }
 const boundary=await control({op:'refund_clock',locks,mature:false}),refunds=[],rows=[],successors=[];
 let boundaryRejections=0;
 try {
  for(const d of sources) {
   const leg=d.role==='Initiator'?'first':'second',chain=terms[leg].chain_profile===parties.bitcoin_profile?'bitcoin':'purity',other=chain==='bitcoin'?'purity':'bitcoin';
   const ctx=await browser.newContext();contexts.push(ctx);
   await ctx.addInitScript(()=>{window.refundClockOffset=0;const clock=Date.now;Date.now=()=>clock()+window.refundClockOffset;});
   const p=await ctx.newPage(),settings={...d.settings,[other+'_chain']:'http://127.0.0.1:1/offline-counterparty'};
   await configureBackupUI(p,settings);
   for(const asset of ['bitcoin','purity'])await p.locator('#balance-'+asset+'-profile').fill(configs[asset].profile_json);
   await uploadBackupUI(p,d);
   const prefix=d.kind==='maker'?'':'taker-';
   await p.locator('#backup-restore-'+(d.kind==='maker'?'order':'taker')).selectOption({index:1});
   await p.locator('#backup-restore-'+prefix+'review').click();
   await expect(p.locator('#backup-restore-status')).toContainText('source review complete');
   await p.locator('#backup-restore-'+prefix+'migrate').click();
   await approveBackupUI(p,d.kind==='maker'?'Isolation of selected orders':'Queued recovery of selected single session');
   await expect(p.locator('#backup-restore-status')).toContainText(d.kind==='maker'?'Order group recovered in isolation':'Taker session recovered in isolation');
   await p.locator('#backup-restore-wallet-prepare').click();
   await waitBackupStep(p);
   await expect(p.locator('#backup-restore-status')).toContainText('Current full source prepared');
   await p.locator('#backup-restore-wallet-review').click();
   await expect(p.locator('#backup-restore-status')).toContainText('Wallet record review complete');
   await p.locator('#backup-restore-wallet-install').click();
   await approveBackupUI(p,'Installation of quarantine wallet records');
   await expect(p.locator('#backup-restore-status')).toContainText('Wallet records installed in isolation');
   const installation=JSON.parse(await p.locator('#backup-restore-result').textContent());
   expect(installation.status).toBe('completed');expect(installation.wallet_id).toBe(d.wallet_id);
   await p.locator('#backup-restore-wallet-view').click();await expect(p.locator('#backup-restore-wallet-public')).toContainText('Original sessions (');
   const metadata=JSON.parse(await p.locator('#backup-restore-wallet-view-details').textContent()).recovery.metadata;
   expect(metadata.source_id).toBe(installation.source_id);expect(metadata.archive_id).toBe(installation.archive_id);installation.installation_id=metadata.installation_id;
   expect(installation.installation_id).toMatch(/^[0-9a-f]{64}$/);
   await p.evaluate(target=>{window.refundClockOffset+=target-Date.now();},wall);
   await p.evaluate(async({d,chain,configs,installation})=>{
    const {BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js');
    const stage=L.prototype.stageInstalledRefund,send=L.prototype.sendInstalledRefund,fetcher=fetch,ready={};
    window.installedCoreReady={};
    const begin=operations=>{for(const operation of operations)window.installedCoreReady[operation]=new Promise(resolve=>ready[operation]=resolve);};
    window.installedCore={raw:[],approvals:[],noSecret:true,wrong_chain:0,stage_calls:0,send_calls:0,chain_reads:0};
    const bind=(callback,operation)=>(q,signal)=>{
     if(q.operation!==operation||q.source_id!==installation.source_id||q.installation_id!==installation.installation_id||q.wallet_id!==installation.wallet_id||q.session_id!==d.id)throw Error('installed Core approval identity changed');
     installedCore.approvals.push(operation);
     if(operation==='SIGN_RECOVERY_REFUND')installedCore.noSecret&&=!/"(?:secret_hex|preimage|private_key)"\s*:/.test(JSON.stringify(q));
     const result=callback(q,signal);ready[operation]();return result;
    };
    L.prototype.stageInstalledRefund=function(id,cfg,o){installedCore.stage_calls++;begin(['STAGE_EMERGENCY_REFUND','SIGN_RECOVERY_REFUND']);window.installedCoreStage=stage.call(this,id,cfg,{...o,approve_stage:bind(o.approve_stage,'STAGE_EMERGENCY_REFUND'),approve_sign:bind(o.approve_sign,'SIGN_RECOVERY_REFUND')});return window.installedCoreStage;};
    L.prototype.sendInstalledRefund=function(id,cfg,o){installedCore.send_calls++;begin(['DISCLOSE_RECOVERY_REFUND','BROADCAST_EMERGENCY_REFUND']);window.installedCoreSend=send.call(this,id,cfg,{...o,approve_disclose:bind(o.approve_disclose,'DISCLOSE_RECOVERY_REFUND'),approve_broadcast:bind(o.approve_broadcast,'BROADCAST_EMERGENCY_REFUND')});return window.installedCoreSend;};
    globalThis.fetch=async(url,init)=>{
     const other=chain==='bitcoin'?'purity':'bitcoin';
     if(url===configs[other].endpoint||url==='http://127.0.0.1:1/offline-counterparty'){installedCore.wrong_chain++;throw Error('unexpected counterparty-chain read');}
     if(url===configs[chain].endpoint){installedCore.chain_reads++;const q=JSON.parse(init.body);if(q.raw)installedCore.raw.push(q.op);}
     return fetcher(url,init);
    };
   },{d:{id:d.id},chain,configs,installation});
   await p.locator('#backup-refund-session').selectOption(d.id);
   await fillInstalledRefundForm(p);
   await p.locator('#backup-refund-history').click();await waitBackupStep(p);await expect(p.locator('#backup-refund-status')).toContainText('Refund history authenticated');
   expect(boundary[chain].mtp).toBe(locks[chain]);
   await p.locator('#backup-refund-stage').click();
   const refused=await p.evaluate(async()=>{try{await window.installedCoreStage;return false;}catch{return true;}});expect(refused).toBe(true);
   await expect(p.locator('#backup-refund-status')).toContainText('Refund not completed');await expect(p.getByRole('dialog')).toHaveCount(0);
   await p.locator('#backup-refund-history').click();await waitBackupStep(p);await expect(p.locator('#backup-refund-status')).toContainText('Refund history authenticated');
   const history=JSON.parse(await p.locator('#backup-refund-records').textContent()),trace=await p.evaluate(()=>installedCore);
   expect(history.signatures).toHaveLength(0);expect(history.sdk.candidates).toHaveLength(0);expect(trace.approvals).toEqual([]);expect(trace.raw).toEqual([]);expect(trace.wrong_chain).toBe(0);
   boundaryRejections++;targets.push({p,d,leg,chain,installation});
  }
  const mature=await control({op:'refund_clock',locks,mature:true});
  for(const chain of ['bitcoin','purity'])expect(BigInt(mature[chain].mtp)).toBeGreaterThan(BigInt(locks[chain]));
  for(const {p,d,leg,chain,installation} of targets) {
   await p.locator('#backup-refund-stage').click();
   for(const [operation,title] of [['STAGE_EMERGENCY_REFUND','Prepare to install the wallet for refund.'],['SIGN_RECOVERY_REFUND','Sign the original refund for installation of the wallet']]){await p.evaluate(async operation=>{await Promise.race([window.installedCoreReady[operation],window.installedCoreStage.then(()=>{throw Error('stage ended without expected approval');})]);},operation);await approveRecoveryDialog(p,title);}
   await p.evaluate(async()=>{await window.installedCoreStage;});await waitBackupStep(p);await expect(p.locator('#backup-refund-status')).toContainText('Original refund candidate saved');
   const candidate=JSON.parse(await p.locator('#backup-refund-result').textContent());expect(candidate.leg).toBe(leg);
   await expect(p.locator('#backup-refund-candidate')).toHaveValue('');await expect(p.locator('#backup-refund-send')).toBeDisabled();
   await p.locator('#backup-refund-candidate').selectOption(candidate.candidate_context);
   await p.locator('#backup-refund-send').click();for(const [operation,title] of [['DISCLOSE_RECOVERY_REFUND','Disclosure of original refunds for installation wallets'],['BROADCAST_EMERGENCY_REFUND','Original refund for broadcast installation wallet']]){await p.evaluate(async operation=>{await Promise.race([window.installedCoreReady[operation],window.installedCoreSend.then(()=>{throw Error('send ended without expected approval');})]);},operation);await approveRecoveryDialog(p,title);}
   await p.evaluate(async()=>{await window.installedCoreSend;});await expect(p.locator('#backup-refund-status')).toContainText('Service reported receipt');
   const confirmed=await control({op:'confirm_refund',chain,txid:candidate.txid});
   expect(confirmed.txid).toBe(candidate.txid);expect(confirmed.wtxid).toBe(candidate.wtxid);expect(confirmed.fee_sat).toBe(candidate.fee_sat);expect(confirmed.confirmations).toBe('1');refunds.push(confirmed);
   await p.locator('#backup-refund-history').click();await waitBackupStep(p);await expect(p.locator('#backup-refund-status')).toContainText('Refund history authenticated');
   const history=JSON.parse(await p.locator('#backup-refund-records').textContent()),trace=await p.evaluate(()=>installedCore);
   expect(history.signatures).toHaveLength(1);expect(history.signatures[0].status).toBe('staged');expect(history.signatures[0].txid).toBe(candidate.txid);
   expect(history.sends.at(-1).result.state).toBe('accepted');expect(trace.noSecret).toBe(true);expect(trace.wrong_chain).toBe(0);expect(trace.raw).toEqual(['funding_preflight','broadcast']);
   expect(trace.approvals).toEqual(['STAGE_EMERGENCY_REFUND','SIGN_RECOVERY_REFUND','DISCLOSE_RECOVERY_REFUND','BROADCAST_EMERGENCY_REFUND']);
   expect(history.recovery_reactivated).toBe(false);await expect(p.locator('#wallet-status')).toContainText('Wallet locked');
   await p.locator('#backup-restore-close').click();await expect(p.locator('#backup-refund-records')).toBeEmpty();
   await p.locator('#backup-restore-key').fill(d.backup_hex);await p.locator('#backup-restore-unlock').fill(d.unlock);await p.locator('#backup-restore-id').fill(installation.source_id);
   await p.locator('#backup-restore-kind').selectOption('lineage');await p.locator('#backup-restore-open').click();await waitBackupStep(p);await expect(p.locator('#backup-restore-status')).toContainText('Backup authenticated and isolated');
   await p.locator('#backup-refund-session').selectOption(d.id);await p.locator('#backup-refund-history').click();await waitBackupStep(p);await expect(p.locator('#backup-refund-status')).toContainText('Refund history authenticated');
   const cold=JSON.parse(await p.locator('#backup-refund-records').textContent()),coldTrace=await p.evaluate(()=>installedCore);
   expect(cold.signatures).toEqual(history.signatures);expect(cold.sends).toEqual(history.sends);expect(cold.sdk.epoch).toBe(history.sdk.epoch);expect(coldTrace).toEqual(trace);
   await expect(p.locator('#backup-refund-candidate')).toHaveValue('');await expect(p.locator('#backup-refund-send')).toBeDisabled();
   await expect(p.locator('#wallet-status')).toContainText('Wallet locked');await expect(d.sourcePage.locator('#wallet-status')).toContainText('Wallet locked');
   rows.push({role:d.role,leg,chain,archive_id:history.archive_id,session_id:d.id,candidate_context:candidate.candidate_context,txid:candidate.txid,wtxid:candidate.wtxid,fee_sat:candidate.fee_sat,fresh_signature_records:history.signatures.length,boundary_signature_records:0,source_locked:true,wallet_locked:true,cold_same:true,cold_no_signing:true,cold_no_raw:true,cold_no_epoch:true,counterparty_offline:true,raw_operations:trace.raw,recovery_reactivated:false,source_id:installation.source_id,installation_id:installation.installation_id,wallet_id:installation.wallet_id,workspace_restored:true,installation_completed:true,explicit_candidate_selected:true,approvals:trace.approvals});
   successors.push(await verifyInstalledRefundSuccessor({browser,page:p,data:d,original:rows.at(-1)}));
   await p.locator('#backup-restore-close').click();
  }
  return {refunds,rows,successors,boundaryRejections};
 } finally {for(const ctx of contexts)await ctx.close();}
}
