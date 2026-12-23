import {installFundingSigningIntent} from './signet-funding-signing-intent.mjs';
export async function installUnknownTerminalSignature(page,{kind='ABORT',advance=650,funded=false,largePeer=false,...options}={}){
 const source=await installFundingSigningIntent(page,options);
 await page.evaluate(async({kind,advance,funded,largePeer})=>{
  const h=window.fundingHarness,id=h.wallet.id;h.restoreIntentWrites();if(funded)await h.stage();h.wallet.close();h.controlSigns=0;h.controlSeals=0;h.controlVerifies=0;h.controlVerifyHook=()=>{};
  h.controlVerifier={...h.verifier,sign_signet_swap_control(...args){h.controlSigns++;h.controlSeed=args[0];h.controlRaw=h.w.sign_signet_swap_control(...args);return h.controlRaw;},seal_signet_swap_control(...args){h.controlSeals++;h.controlOuter=h.w.seal_signet_swap_control(...args);throw Error('fixture original control sealing result unknown');},verify_signet_swap_control(...args){const r=h.w.verify_signet_swap_control(...args);h.controlVerifyHook(++h.controlVerifies);return r;}};
  h.wallet=await h.W.open(id,h.unlock,h.controlVerifier);h.wallets[h.party]=h.wallet;h.kind=kind;
  let peer=h.wallets[h.party==='maker'?'taker':'maker'];
  if(kind==='ABORT_ACK'){
   if(largePeer){const other=h.party==='maker'?'taker':'maker',peerId=peer.id;let copied,nonce,context;peer.close();peer=await h.W.open(peerId,h.unlock,{...h.w,prepare_signet_swap_control(...a){copied=new Uint8Array(a[0]);nonce=a[1];context=a[2];return h.w.prepare_signet_swap_control(...a);}});h.wallets[other]=peer;
    await peer.stageSwapAbort(h.trade,'USER_ABORT','300',()=>false).catch(()=>{});
    try{const draft=JSON.stringify({message_type:'ABORT',phase:'FUNDING',reason_code:'USER_ABORT',known_transactions:Array.from({length:64},(_,i)=>({leg:'first',kind:'funding',txid:(i+1).toString(16).padStart(64,'0')})),expires_at:String(Math.floor(Date.now()/1000)+300)}),event=h.w.sign_signet_swap_control(copied,nonce,context,draft,'9e'.repeat(32),new Uint8Array(32).fill(41));h.peerAbort={event_id:JSON.parse(event).event_id,event_json:event,outer_event_json:h.w.seal_signet_swap_control(copied,nonce,context,event,new Uint8Array(96).fill(42))};}finally{copied?.fill(0);}
   }else h.peerAbort=await peer.stageSwapAbort(h.trade,'USER_ABORT','300',()=>true);
   await h.wallet.recordSwapPeerControl(h.trade,h.peerAbort.outer_event_json);
  }
  const action=()=>kind==='ABORT'?h.wallet.stageSwapAbort(h.trade,'USER_ABORT','300',()=>true):h.wallet.stageSwapAbortAck(h.trade,h.peerAbort.event_id,'300',()=>true);
  if(!await action().then(()=>false,()=>true)||h.controlSigns!==1||h.controlSeals!==1)throw Error('fixture did not preserve a genuine unknown control');
  h.terminalSlot=(await h.intentAccess.rows()).find(([k])=>k.startsWith('swap-terminal/'))[0];h.originalTerminal=await h.wallet.getSwapTermination(h.trade);h.originalControl=h.originalTerminal[kind==='ABORT'?'local_abort':'local_ack'];
  h.pendingTerminalBytes=(await h.intentAccess.rows()).find(([k])=>k===h.terminalSlot)[1].ciphertext.byteLength;h.terminalPacket=await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
  const realNow=Date.now;let now=Math.floor(realNow()/1000)+advance;Date.now=()=>now*1000;h.controlNow=()=>now;h.setControlNow=x=>{now=x;};
  h.recoverControl=(approve=()=>true,signal)=>h.wallet.recoverSwapControlSignature(h.trade,h.kind,h.controlRaw,approve,signal);
  h.coldControl=async()=>{h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.controlVerifier);h.wallets[h.party]=h.wallet;};
  h.cleanupControl=()=>{Date.now=realNow;h.wallet.close();peer.close();h.intentAccess.close();};
 },{kind,advance,funded,largePeer});return source;
}
