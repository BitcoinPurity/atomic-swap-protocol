import {installFundingSigningIntent} from './signet-funding-signing-intent.mjs';
export async function installUnknownFundingSignature(page,options={}){
 const source=await installFundingSigningIntent(page,options);
 await page.evaluate(async({advance=650})=>{
  const h=window.fundingHarness,id=h.wallet.id;h.wallet.close();h.verifyReads=0;h.onVerify=()=>{};
  h.recoveryVerifier={...h.verifier,verify_signet_signed_funding(...args){const r=h.w.verify_signet_signed_funding(...args);h.onVerify(++h.verifyReads);return r;}};
  h.wallet=await h.W.open(id,h.unlock,h.recoveryVerifier);h.wallets[h.party]=h.wallet;await h.prepare();h.signingMode='throw';
  if(!await h.stage().then(()=>false,()=>true)||!h.lastSigned)throw Error('fixture did not retain original unknown funding signature');
  h.restoreIntentWrites();h.rawFunding=JSON.parse(h.lastSigned).signed_tx_hex;h.leg=h.watch.ownership.local_leg;
  const entry=(await h.intentAccess.rows()).find(([k])=>k.startsWith('signed/'));h.signingSlot=entry[0];h.originalFundingIntent=await h.intentAccess.decode(...entry);
  h.pendingFundingPacket=await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
  const realNow=Date.now;let now=Math.floor(realNow()/1000)+advance;Date.now=()=>now*1000;h.recoveryNow=()=>now;h.setRecoveryNow=x=>{now=x;};
  h.recoverFunding=(approve=()=>true,signal)=>h.wallet.recoverFundingSignature(h.trade,h.leg,h.rawFunding,approve,signal);
  h.fundingFingerprint=async()=>{const rows=await h.intentAccess.rows(),raw=JSON.stringify(rows.map(([k,v])=>[k,v===true?true:[v.iv,Array.from(new Uint8Array(v.ciphertext))]]));return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))),n=>n.toString(16).padStart(2,'0')).join('');};
  h.coldFunding=async()=>{h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.recoveryVerifier);h.wallets[h.party]=h.wallet;};
  h.cleanupFunding=()=>{Date.now=realNow;h.wallet.close();h.wallets[h.party==='maker'?'taker':'maker'].close();h.intentAccess.close();};
 },options);return source;
}
