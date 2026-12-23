import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {riskBranch,riskFixture} from '../helpers/reveal-risk.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const cases=['SELL','BUY'].flatMap(side=>['maker','taker'].map(role=>riskFixture(side,role))),servers=[],endpoints={},calls=[];
let selected,rate='1234';
test.beforeAll(async()=>{
  for(const name of ['first','second']){
    const server=createServer(async(req,res)=>{
      res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-headers','content-type');if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
      let raw='';for await(const c of req)raw+=c;const q=JSON.parse(raw);calls.push(q);const b=riskBranch(selected.legs[name]);
      const value=recoveryIndex(wasm,b,selected.context.now_utc,[],q);
      if(q.op==='electrum_fee'&&rate!==null)value.result.estimate={blocks:q.blocks,sat_per_kvb:rate};
      res.setHeader('content-type','application/json');res.end(JSON.stringify(value));
    });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;
  }
});
test.afterAll(async()=>{for(const s of servers)await new Promise(resolve=>s.close(resolve));});
test.beforeEach(()=>{calls.length=0;rate='1234';});
function args(c,mode='ok'){
  const terms=c.context.accept.payload.settlement;let key;
  for(let n=1;n<=40;n++){const k=new Uint8Array(32);k[31]=n;if(Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===terms.second.redeem_pubkey){key=Buffer.from(k).toString('hex');break;}}
  return {context:c.context,risk:c.request,key,mode,actor:terms.initiator_party==='maker'?c.context.order.author_pubkey:c.context.take.author_pubkey,
    configs:Object.fromEntries(['first','second'].map(name=>{const l=c.legs[name];return [name,readerConfig({profile:l.profile},{endpoint:endpoints[name]})];})),
    spend:{leg:'second',branch:'redeem',funding_txid:c.legs.second.request.txid,funding_vout:'0',fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'}};
}
async function run({context,risk,key,mode,actor,configs,spend}){
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');let now=context.now_utc,signed=0;
  const fetcher=async(url,options)=>{const response=await fetch(url,options);if(mode==='window'&&JSON.parse(options.body).op==='electrum_fee')now='1800000003';return response;};
  const [a,b]=['first','second'].map(name=>new BrowserChainBackend(configs[name],wasm,fetcher,()=>now)),sa=await a.getVerifiedSnapshot(),sb=await b.getVerifiedSnapshot();
  try{
    const result=await a.prepareCheckedSwapReveal(sa,b,sb,JSON.stringify(context),actor,JSON.stringify(risk),JSON.stringify(spend),{first:'2',second:'2'},
      {target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:mode==='estimate'},async(plan,preview)=>{
        signed++;if(!Object.isFrozen(preview)||preview.secret_exposure_authorized!==false||'secret_hex' in plan||'signed_tx_hex' in plan)throw Error('unsafe signer preview');
        if(mode==='spike')await window.raiseRevealFee();
        return JSON.parse(wasm.sign_swap_spend(JSON.stringify(context),plan.spend_request_json,plan.template.unsigned_tx_hex,key)).signature_hex;
      });
    return {result,signed,frozen:[result,result.signature,result.fee_policy,result.final_node_hint].every(Object.isFrozen)};
  }catch(e){return {signed,error:String(e)};}
}
test('Chrome gates all four first-reveal signatures on raw-free fee reads and freezes the exact preview',async({page})=>{
  await page.goto('/');for(const c of cases){selected=c;const r=await page.evaluate(run,args(c));expect(r.error).toBeUndefined();expect(r.signed).toBe(1);expect(r.frozen).toBe(true);expect(r.result.effective_sat_per_kvb).toBe('1234');expect(r.result.secret_exposure_authorized).toBe(false);expect(r.result.signature).not.toHaveProperty('signed_tx_hex');}
  expect(calls.filter(q=>q.op==='electrum_fee')).toHaveLength(8);expect(calls.every(q=>!('raw' in q))).toBe(true);
});
test('Chrome refuses a post-sign fee spike without uploading a redeem',async({page})=>{
  selected=cases[0];await page.exposeFunction('raiseRevealFee',()=>{rate='1000000';});await page.goto('/');const r=await page.evaluate(run,args(selected,'spike'));expect(r.error).toMatch(/fee/);expect(r.signed).toBe(1);expect(calls.every(q=>!('raw' in q))).toBe(true);
});
for(const mode of ['window','estimate'])test(`Chrome ${mode} refusal prevents calling the external signer`,async({page})=>{
  selected=cases[0];if(mode==='estimate')rate=null;await page.goto('/');const r=await page.evaluate(run,args(selected,mode));expect(r.error).toMatch(/UTC|window|estimate|reveal/);expect(r.signed).toBe(0);
});
