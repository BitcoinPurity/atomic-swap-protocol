import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../browser/wallet-public-receipt-intake.spec.mjs',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'');
const variants=['BUY','SELL'].flatMap(side=>['maker','taker'].flatMap(party=>['maker','taker'].map(recipient=>({side,party,recipient,mode:'normal'})))).concat(['intake-quota','low-confirmations'].map(mode=>({side:'SELL',party:'maker',recipient:'maker',mode})));

for(const variant of variants)test(`public receipt ${Object.values(variant).join('/')} records bounded transport facts before original assertions`,async()=>{
 const bodies=[],attachments=[],budgets=[],stop=Symbol('original assertions'),service={close(){}},register=(title,body)=>bodies.push({title,body});let before;
 register.beforeAll=fn=>before=fn;register.afterAll=()=>{};register.setTimeout=ms=>budgets.push(ms);register.info=()=>({attach:async(name,options)=>{attachments.push({name,...options});}});
 const result={peerPublicSend:{accepted:1,outcomes:[{status:'accepted',relay_url:'private-relay',ack_json:'private-ack'},{status:'unknown',code:'private-error'}]},intake:{outcomes:[{status:'snapshot',received:1,changed:1,rejected:0,relay_url:'private-relay'},{status:'snapshot',received:0,changed:0,rejected:0}]},peerIntake:{outcomes:[{status:'snapshot',received:1,changed:1,rejected:0},{status:'unknown',received:0,changed:0,rejected:0}]},publicHistory:{peer_receipts:[{secret:'private-secret'}],peer_sources:{'private-id':{}}},publicPackets:3,signed:4,private_key:'private-key'};
 const original=structuredClone(result),page={evaluate:async()=>result};
 new Function('test','expect','walletWatchServers','provisionFundingPair','provisionParticipantRedeemOwner','participantParameters',source)(register,()=>{throw stop;},async()=>service,()=>{},async()=>{},{});
 await before();assert.equal(bodies.length,11);const body=bodies.find(b=>b.title.includes(Object.values(variant).join('/'))).body;
 await assert.rejects(body({page}),error=>error===stop);assert.deepEqual(budgets,[240000]);assert.deepEqual(result,original);assert.equal(attachments.length,1);
 const attachment=attachments[0];assert.equal(attachment.name,'public-receipt-intake-summary');assert.equal(attachment.contentType,'application/json');assert(!attachment.body.includes('private-'));
 assert.deepEqual(JSON.parse(attachment.body),{format:'purity-public-receipt-intake-summary-v1',...variant,peer_send:{accepted:1,outcomes:['accepted','unknown']},intake:[{status:'snapshot',received:1,changed:1,rejected:0},{status:'snapshot',received:0,changed:0,rejected:0}],peer_intake:[{status:'snapshot',received:1,changed:1,rejected:0},{status:'unknown',received:0,changed:0,rejected:0}],peer_receipt_count:1,peer_source_count:1,public_packets:3,native_calls:4});
});
