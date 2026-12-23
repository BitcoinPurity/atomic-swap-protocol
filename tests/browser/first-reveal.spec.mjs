import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {firstRevealInputs} from '../helpers/first-reveal.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),servers=[],endpoints={},calls=[];
let selected;
test.beforeAll(async()=>{
  for(const name of ['first','second']){
    const server=createServer(async(req,res)=>{
      res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-headers','content-type');if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
      let raw='';for await(const part of req)raw+=part;const q=JSON.parse(raw);calls.push({name,q});let envelope;
      envelope=recoveryIndex(wasm,selected.legs[name],selected.now,[],q);
      res.setHeader('content-type','application/json');res.end(JSON.stringify(envelope));
    });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;
  }
});
test.afterAll(async()=>{for(const s of servers)await new Promise(resolve=>s.close(resolve));});
test.beforeEach(()=>{calls.length=0;});
async function runCase(page,side,role,mode,index){
  selected=fundingReviewFixture(side,role);const {built,final,...request}=selected.candidates.first,terms=selected.context.accept.payload.settlement;let key;
  for(let n=1;n<=40;n++){const k=new Uint8Array(32);k[31]=n;if(Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===terms.second.redeem_pubkey){key=Buffer.from(k).toString('hex');break;}}
  const data={context:JSON.stringify(selected.context),actor:selected.actor('first'),raw:JSON.stringify(request),now:selected.now,namespace:(0x80+index).toString(16).repeat(32),mode,key,
    configs:Object.fromEntries(['first','second'].map(name=>[name,readerConfig(selected.legs[name],{endpoint:endpoints[name]})])),locator:{root_height:'1',root_vout:'0',outpoint_txid:selected.legs.first.rootTxid,outpoint_vout:'0',steps:[]}};
  await page.goto('/');
  const before=await page.evaluate(async data=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js');
    const state=new wasm.BrowserSwapState(data.context,data.actor),meta=JSON.parse(state.snapshot());state.free();
    const secretHash=JSON.parse(data.context).accept.payload.settlement.secret_hash,journal=await BrowserSwapJournal.create(data.namespace,new Uint8Array(32).fill(11),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:data.context,local_author_pubkey:data.actor,local_secret:{secret_hash:secretHash,secret_hex:'07'.repeat(32)}},runtime:{},outbox:[]});
    let signed=0,grants=0,round=0,markerSeen=false,failed=false;const stop=new AbortController(),fees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false};
    const policy={first_fee:fees,second_fee:fees,first_node_version:null,second_node_version:null,require_full_rbf:false};
    const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,'0')).join('');
    try{return await journal.withWriter(async realWriter=>{
      const writer={...realWriter,commit:async(r,next)=>{
        const marker=next.private_material.first_reveal_exposure,queued=next.private_material.queued_first_redeem;
        if(marker&&!queued){if(data.mode==='marker-fail')throw Error('storage injected');if(next.state.secret_exposure_possible!==true||next.outbox.some(a=>a.kind==='BROADCAST_REDEEM'))throw Error('early witness');}
        if(queued){if(!markerSeen||!(await realWriter.read()).snapshot.state.secret_exposure_possible)throw Error('missing committed marker');if(data.mode==='queue-fail')throw Error('storage injected');}
        const revision=await realWriter.commit(r,next);if(marker)markerSeen=true;if(data.mode==='marker-cancel'&&marker||data.mode==='queue-cancel'&&queued)stop.abort();return revision;
      }};
      let changed=false,signing=false;
      const changeRevision=async()=>{const current=await realWriter.read();await realWriter.commit(current.revision,current.snapshot);changed=true;};
      const query=async(url,options)=>{if(signing&&data.mode==='writer-before-sign'&&!changed&&JSON.parse(options.body).op==='electrum_outpoint')await changeRevision();return fetch(url,options);};
      const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,query,()=>data.now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:1,clock:()=>data.now});
      await watcher.run(async()=>{
        if(++round===1){const pair=[JSON.parse(data.raw).funding.initiator_ready,JSON.parse(data.raw).funding.participant_ready];await watcher.queueLocalReady(JSON.stringify(pair.find(e=>e.author_pubkey===data.actor)));await watcher.recordPeerReady(JSON.stringify(pair.find(e=>e.author_pubkey!==data.actor)));await watcher.freezeFunding(data.raw,[data.locator]);return;}
        const input=await window.firstRevealFixtureMine();
        if(round===2)return;
        signing=true;try{await watcher.queueFirstRedeem(JSON.stringify(input.risk),JSON.stringify(input.spend),policy,async(plan,assessment)=>{
          signed++;if('secret_hex' in plan||'signed_tx_hex' in plan||assessment.secret_exposure_authorized!==false||(await realWriter.read()).snapshot.state.secret_exposure_possible)throw Error('unsafe signer');if(data.mode==='writer-after-sign')await changeRevision();return JSON.parse(wasm.sign_swap_spend(data.context,plan.spend_request_json,plan.template.unsigned_tx_hex,data.key)).signature_hex;
        },async approval=>{grants++;if(approval.operation!=='REVEAL_SECRET'||!Object.isFrozen(approval)||!Object.isFrozen(approval.preparation.signature))throw Error('unbound approval');if(data.mode==='writer-after-approval')await changeRevision();return true;});}catch(e){failed=true;if(data.mode==='ok')throw e;}
        stop.abort();
      },stop.signal);
      const saved=(await realWriter.read()).snapshot,redeem=saved.private_material.queued_first_redeem;
      const stored=await new Promise((resolve,reject)=>{const r=indexedDB.open(BROWSER_JOURNAL_DB);r.onerror=reject;r.onsuccess=()=>{const db=r.result,q=db.transaction('journals').objectStore('journals').get(data.namespace);q.onerror=reject;q.onsuccess=()=>{db.close();resolve(JSON.stringify(q.result));};};});
      if(stored.includes('07'.repeat(32))||stored.includes('first_reveal_exposure')||redeem&&stored.includes(redeem.record.signed_tx_hex))throw Error('plaintext exposure journal');
      if(redeem&&(!redeem.record.signed_tx_hex.includes('07'.repeat(32))||saved.outbox.at(-1).payload.raw_hex!==redeem.record.signed_tx_hex))throw Error('wrong actual witness');
      return {signed,grants,failed,changed,exposed:saved.state.secret_exposure_possible,queued:Boolean(redeem),settled:saved.state.settled,private_digest:await digest(saved.private_material),outbox_digest:await digest(saved.outbox)};
    });}finally{journal.close();}
  },data);
  await page.reload();
  const cold=await page.evaluate(async data=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
    const journal=await BrowserSwapJournal.open(data.namespace,new Uint8Array(32).fill(11)),stop=new AbortController();
    const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,'0')).join('');
    try{return await journal.withWriter(async writer=>{
      const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>data.now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:1,clock:()=>data.now});let denied=false;
      await watcher.run(async status=>{if(!status.recovery_only||!status.paused)throw Error('exposure reactivated');try{await watcher.queueFirstRedeem('{}','{}',{},()=>{throw Error('recovery signer');},()=>true);}catch{denied=true;}stop.abort();},stop.signal);
      const s=(await writer.read()).snapshot,privateMaterial={...s.private_material};delete privateMaterial.recovery_origin;return {denied,exposed:s.state.secret_exposure_possible,queued:Boolean(s.private_material.queued_first_redeem),private_digest:await digest(privateMaterial),outbox_digest:await digest(s.outbox)};
    });}finally{journal.close();}
  },data);
  expect(cold.denied).toBe(true);expect(cold.exposed).toBe(before.exposed);expect(cold.queued).toBe(before.queued);expect(cold.private_digest).toBe(before.private_digest);expect(cold.outbox_digest).toBe(before.outbox_digest);expect(calls.every(c=>(c.q.op==='tip'||c.q.op.startsWith('electrum_'))&&!('raw' in c.q))).toBe(true);
  return before;
}
test('Chrome encrypts exposure before actual redeem outbox and reloads observation-only in all four configurations',async({page})=>{
  let mined=false;await page.exposeFunction('firstRevealFixtureMine',()=>{if(!mined){mineFundingObservation(selected,'first');mineFundingObservation(selected,'second');mined=true;}const {risk,spend}=firstRevealInputs(selected);return {risk,spend};});
  let index=0;for(const side of ['BUY','SELL'])for(const role of ['maker','taker']){mined=false;calls.length=0;const r=await runCase(page,side,role,'ok',++index);expect(r.signed).toBe(1);expect(r.grants).toBe(1);expect(r.failed).toBe(false);expect(r.exposed).toBe(true);expect(r.queued).toBe(true);expect(r.settled).toBe(false);}
});
for(const [index,mode] of ['marker-fail','marker-cancel','queue-fail','queue-cancel'].entries())test(`Chrome ${mode} preserves durable exposure boundary without a raw network request`,async({page})=>{
  let mined=false;await page.exposeFunction('firstRevealFixtureMine',()=>{if(!mined){mineFundingObservation(selected,'first');mineFundingObservation(selected,'second');mined=true;}const {risk,spend}=firstRevealInputs(selected);return {risk,spend};});
  const r=await runCase(page,'SELL','maker',mode,index+10);expect(r.failed).toBe(true);expect(r.exposed).toBe(mode!=='marker-fail');expect(r.queued).toBe(mode==='queue-cancel');
});
for(const [index,mode] of ['writer-before-sign','writer-after-sign','writer-after-approval'].entries())test(`Chrome ${mode} rejects stale encrypted journal authority before exposure`,async({page})=>{
  let mined=false;await page.exposeFunction('firstRevealFixtureMine',()=>{if(!mined){mineFundingObservation(selected,'first');mineFundingObservation(selected,'second');mined=true;}const {risk,spend}=firstRevealInputs(selected);return {risk,spend};});
  const r=await runCase(page,'SELL','maker',mode,index+20);expect(r.changed).toBe(true);expect(r.failed).toBe(true);expect(r.exposed).toBe(false);expect(r.queued).toBe(false);expect(r.signed).toBe(mode==='writer-before-sign'?0:1);expect(r.grants).toBe(mode==='writer-after-approval'?1:0);
});
