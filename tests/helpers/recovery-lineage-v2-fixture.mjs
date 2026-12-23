export async function makeV2LineageFixture({ packet, id, backupBytes }) {
 const {canonicalJson}=await import('/dist/canonical.js');
 const {lineageAad}=await import('/dist/wallet-recovery-lineage.js');
 const predecessor=JSON.parse(packet);
 if(predecessor.format!=='purity-wallet-recovery-lineage-v1')throw Error('v2 fixture requires a v1 predecessor');
 const bytes=text=>Uint8Array.from(text.match(/../g),value=>parseInt(value,16));
 const hex=raw=>Array.from(new Uint8Array(raw),value=>value.toString(16).padStart(2,'0')).join('');
 const encoder=new TextEncoder(),backup=Uint8Array.from(backupBytes);
 let plain,encoded;
 try{
  const key=await crypto.subtle.importKey('raw',backup,'AES-GCM',false,['decrypt','encrypt']);
  if(hex(await crypto.subtle.digest('SHA-256',encoder.encode(packet)))!==id)throw Error('v1 predecessor digest differs');
  plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(predecessor.iv),
   additionalData:lineageAad(predecessor)},key,bytes(predecessor.ciphertext)));
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const envelope={...predecessor,format:'purity-wallet-recovery-lineage-v2',iv:hex(iv)};
  const body={...JSON.parse(new TextDecoder().decode(plain)),format:'purity-wallet-recovery-lineage-body-v2',prior_backups:[{
   key:'lineage/'+id,value:{format:'purity-wallet-recovery-lineage-quarantine-v1',id,backup:packet},
  }]};
  encoded=encoder.encode(canonicalJson(body));
  envelope.ciphertext=hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:lineageAad(envelope)},key,encoded));
  const v2=canonicalJson(envelope);
  return {kind:'legacy-v2',packet:v2,id:hex(await crypto.subtle.digest('SHA-256',encoder.encode(v2))),
   format:envelope.format,version:'2',prior:{id,packet}};
 }finally{plain?.fill(0);encoded?.fill(0);backup.fill(0);}
}
