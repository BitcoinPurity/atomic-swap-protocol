// Read-only test helper: restores the real trade and action identifiers of a
// keyed runtime journal from its sealed name columns, checking each row key.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {decryptXChaCha} from './checkpoint_crypto.mjs';

let text='';
for await (const chunk of process.stdin) text+=chunk;
const {key_check,trades,outbox}=JSON.parse(text);
const open=(key,aad,hex)=>JSON.parse(decryptXChaCha(key,Buffer.from(aad),Buffer.from(hex,'hex')));
const key=[41,42,43,57,58,59].map(byte=>Buffer.alloc(32,byte)).find(candidate=>{
 try {return open(candidate,'purity-journal-key-v1',key_check)==='purity-journal-key-v2';} catch {return false;}
});
assert(key,'journal key is not a public regtest fixture key');
const subkey=createHmac('sha256',key).update('purity-journal-row-key-v1').digest();
const row=parts=>createHmac('sha256',subkey).update(JSON.stringify(parts)).digest('hex');
const realTrades=trades.map(([id,revision,state,name])=>{
 const real=open(key,JSON.stringify(['trade-name',id]),name);
 assert.equal(row(['trade',real]),id);
 return [real,revision,state];
}).sort(([a],[b])=>a<b?-1:a>b?1:0);
const realOutbox=outbox.map(([trade,id,payload,sent,name])=>{
 const [realTrade,real]=open(key,JSON.stringify(['action-name',trade,id]),name);
 assert.equal(row(['trade',realTrade]),trade);assert.equal(row(['action',realTrade,real]),id);
 return [realTrade,real,payload,sent];
}).sort(([a,b],[c,d])=>a<c?-1:a>c?1:b<d?-1:b>d?1:0);
console.log(JSON.stringify({trades:realTrades,outbox:realOutbox}));
