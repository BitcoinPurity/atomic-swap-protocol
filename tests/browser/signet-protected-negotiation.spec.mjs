import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';
import {signetNegotiation} from '../helpers/signet-negotiation.mjs';

function proposal(side,initiator){
  const anchor=Math.floor(Date.now()/1000)-1,ref=signetFundingFixture(true,side,initiator==='taker',anchor);
  const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),market=JSON.parse(w.public_signet_market_profile());
  const constraints=structuredClone(ref.context.take.payload.constraints);
  for(const fee of constraints.fees)fee.min_net_amount=fee.chain_profile===market.context.quote_chain_profile?'49000':'49999000';
  const terms=ref.context.accept.payload.settlement;
  return {order:{side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:String(anchor+600)},
    take:{observed_revision:'0',fill_amount:'50000000',expires_at:String(anchor+300),constraints},
    accept:{expires_at:String(anchor+300),reservation_deadline:ref.context.accept.payload.reservation_deadline,
      first_locktime:terms.first.refund_locktime,second_locktime:terms.second.refund_locktime,...terms.deadlines}};
}

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`protected Signet ${side}/${initiator} atomically reserves two partial fills and preserves approved bindings in recovery`,async({page,browser})=>{
  const input=proposal(side,initiator);await loadTradingPage(page);
  const result=await page.evaluate(async({input,initiator})=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
    ]);await wasm.default();
    if(typeof Wallet.prototype.stageTakerTake!=='function')throw Error('missing protected Signet negotiation');
    const key=new Uint8Array(32).fill(51),maker=await Wallet.create(key,wasm),taker=await Wallet.create(key,wasm);
    const original='a1'.repeat(32),rows=[],approved=[],committed=[];
    const identity=await maker.getPublic(),tips=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{network:'signet',chain,
      activation_block_hash:identity[chain].activation_block_hash,height:'327030',tip_hash:(chain==='bitcoin'?'11':'22').repeat(32),funds_authorized:false}]));
    const readers=Object.fromEntries(Object.entries(tips).map(([chain,tip])=>[chain,{
      async getVerifiedSnapshot(){return tip;},assertCurrentSnapshot(t){if(t!==tip)throw Error('wrong tip');},
      async recheckVerifiedTip(t){this.assertCurrentSnapshot(t);},
      async discoverConfirmedScript(t,script,start){this.assertCurrentSnapshot(t);return {network:'signet',chain,tip_hash:t.tip_hash,tip_height:t.height,
        start_height:start,script_pubkey:script,matches:[],funds_authorized:false};},
    }]));
    const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
    for(const [method,fn] of [['add',add],['put',put]])IDBObjectStore.prototype[method]=function(value,slot){
      if(typeof slot==='string'&&/^(signet-take|signet-accept|signet-ledger)\//.test(slot)){
        if(!(value.ciphertext instanceof ArrayBuffer)||this.transaction.durability!=='strict')throw Error('unprotected journal');
        this.transaction.addEventListener('complete',()=>committed.push(slot));
      }return fn.call(this,value,slot);
    };
    const approve=(request,signal)=>{
      if(signal.aborted||request.funds_authorized!==false||request.broadcast_authorized!==false||!Object.isFrozen(request))throw Error('bad scope');
      approved.push(request.operation);return true;
    };
    try{
      const order=await maker.stageMakerOrder(original,initiator==='maker'?'Initiator':'Participant',input.order,()=>true);
      const empty=await maker.getMakerLedger(original);if(JSON.parse(empty.ledger_json).reserved_amount!=='0')throw Error('bad initial inventory');
      for(let index=1;index<=2;index++){
        const tn=('b'+index).repeat(32),mn=('a'+(index+1)).repeat(32);
        const take=await taker.stageTakerTake(tn,order.event_json,'[]',input.take,approve);
        const accept=await maker.stageMakerAccept(original,mn,take.event_json,input.accept,approve);
        const context=JSON.parse(accept.context_json),{maker_identity_nonce,...peer}=context;
        const paused=await taker.installSwapWatch(tn,peer,readers).then(()=>false,e=>/approved TAKE binding/.test(String(e)));
        if(!paused)throw Error('unapproved ACCEPT bypassed the wallet');
        const bound=await taker.bindTakerAccept(tn,accept.event_json,approve);
        await maker.installSwapWatch(mn,context,readers);
        await taker.installSwapWatch(tn,JSON.parse(bound.binding.context_json),readers);
        if(take.status!=='signed'||accept.status!=='signed'||!bound.binding||
          JSON.stringify(accept)!==JSON.stringify(await maker.getMakerAccept(mn))||
          JSON.stringify(bound)!==JSON.stringify(await taker.getTakerTake(tn)))throw Error('bad durable original');
        rows.push({tn,mn,take:bound,accept});
      }
      const ledger=await maker.getMakerLedger(original);
      if(ledger.pending_accept_nonce!==null||ledger.completed_accepts!==2||JSON.parse(ledger.ledger_json).reserved_amount!=='100000000')throw Error('bad completed inventory');
      const first=JSON.parse(rows[0].accept.context_json),second=JSON.parse(rows[1].accept.context_json);
      if(first.accept.payload.settlement.secret_hash===second.accept.payload.settlement.secret_hash)throw Error('secret reused');
      for(const [wallet,nonce] of [[maker,rows[0].mn],[taker,rows[0].tn]]){
        const stopped=await wallet.stageMakerOrder(nonce,'Initiator',input.order,()=>{throw Error('nonce repeat approval');}).then(()=>false,()=>true);
        if(!stopped)throw Error('nonce role reuse');
      }
      const packets={maker:await maker.exportRecoveryBackup(new Uint8Array(32).fill(52)),taker:await taker.exportRecoveryBackup(new Uint8Array(32).fill(52))};
      return {packets,rows,ledger,original,approved,commits:committed.length,
        watches:{maker:await maker.listSwapWatches(),taker:await taker.listSwapWatches()}};
    }finally{maker.close();taker.close();IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;}
  },{input,initiator});
  expect(result.approved).toEqual(['SIGN_SIGNET_TAKE','SIGN_SIGNET_ACCEPT','BIND_SIGNET_ACCEPT','SIGN_SIGNET_TAKE','SIGN_SIGNET_ACCEPT','BIND_SIGNET_ACCEPT']);
  expect(result.commits).toBeGreaterThanOrEqual(11);
  const clean=await browser.newContext();
  try{
    const target=await clean.newPage();await loadTradingPage(target);
    const restored=await target.evaluate(async r=>{
      const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
      const key=new Uint8Array(32).fill(52),unlock=new Uint8Array(32).fill(53);
      const maker=await Wallet.restoreRecoveryBackup(r.packets.maker,key,unlock,wasm),taker=await Wallet.restoreRecoveryBackup(r.packets.taker,key,unlock,wasm);
      try{
        const ledger=await maker.getMakerLedger(r.original),accepts=[],takes=[];
        for(const row of r.rows){accepts.push(await maker.getMakerAccept(row.mn));takes.push(await taker.getTakerTake(row.tn));}
        const blocked=await Promise.all([
          taker.stageTakerTake('c1'.repeat(32),'{}','[]',{},()=>true),
          maker.stageMakerAccept(r.original,'c2'.repeat(32),'{}',{},()=>true),
          taker.bindTakerAccept(r.rows[0].tn,r.rows[0].accept.event_json,()=>true),
        ].map(p=>p.then(()=>false,e=>/read-only recovery/.test(String(e)))));
        return {ledger,accepts,takes,blocked,watches:{maker:await maker.listSwapWatches(),taker:await taker.listSwapWatches()}};
      }finally{maker.close();taker.close();}
    },result);
    expect(restored).toEqual({ledger:result.ledger,accepts:result.rows.map(r=>r.accept),takes:result.rows.map(r=>r.take),blocked:[true,true,true],watches:result.watches});
  }finally{await clean.close();}
});

test('protected Signet ACCEPT retains unknown signing intent and pauses inventory after a signer failure',async({page})=>{
  const input=proposal('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    if(typeof Wallet.prototype.stageMakerAccept!=='function')throw Error('missing protected Signet negotiation');
    let signs=0;const verifier={...wasm,sign_signet_accept(){signs++;throw Error('injected signer failure');}};
    const key=new Uint8Array(32).fill(61);let maker=await Wallet.create(key,verifier);const taker=await Wallet.create(key,wasm);
    const parent='a1'.repeat(32),child='a2'.repeat(32);
    try{
      const order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true);
      const take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true);
      const failed=await maker.stageMakerAccept(parent,child,take.event_json,input.accept,()=>true).then(()=>false,()=>true);
      const original=await maker.getMakerAccept(child),before=await maker.getMakerLedger(parent);
      maker.close();maker=await Wallet.open(maker.id,key,verifier);
      const cold=await maker.getMakerAccept(child),after=await maker.getMakerLedger(parent);
      let prompts=0;
      const stopped=await maker.stageMakerAccept(parent,'a3'.repeat(32),take.event_json,input.accept,()=>{prompts++;return true;}).then(()=>false,()=>true);
      return {failed,status:original.status,pending:before.pending_accept_nonce,cold:JSON.stringify(cold)===JSON.stringify(original),
        ledger:JSON.stringify(before)===JSON.stringify(after),reserved:JSON.parse(after.ledger_json).reserved_amount,stopped,prompts,signs};
    }finally{maker.close();taker.close();}
  },input);
  expect(result).toEqual({failed:true,status:'prepared',pending:'a2'.repeat(32),cold:true,ledger:true,reserved:'0',stopped:true,prompts:0,signs:1});
});

test('protected Signet signatures follow committed intent and final ledger failure rolls back the signed original atomically',async({page})=>{
  const input=proposal('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    const commits=new Set(),add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
    let phase='normal',signs=0,previewSeed,produced;
    for(const [method,fn] of [['add',add],['put',put]])IDBObjectStore.prototype[method]=function(value,slot){
      if(typeof slot==='string'&&slot.startsWith('signet-')){
        if(this.transaction.durability!=='strict'||!(value.ciphertext instanceof ArrayBuffer))throw Error('not strict encrypted');
        if(phase==='completion'&&method==='put'&&slot.startsWith('signet-ledger/'))throw Error('injected final ledger write failure');
        this.transaction.addEventListener('complete',()=>commits.add(slot));
      }return fn.call(this,value,slot);
    };
    let makerId,takerId;
    const verifier={...wasm,
      prepare_signet_take(...args){previewSeed=args[0];return wasm.prepare_signet_take(...args);},
      prepare_signet_accept(...args){previewSeed=args[0];return wasm.prepare_signet_accept(...args);},
      sign_signet_take(...args){if(!commits.has('signet-take/'+takerId+'/'+args[1]))throw Error('TAKE before intent');signs++;return wasm.sign_signet_take(...args);},
      sign_signet_accept(...args){if(!commits.has('signet-accept/'+makerId+'/'+args[2]))throw Error('ACCEPT before intent');signs++;phase='completion';produced=wasm.sign_signet_accept(...args);return produced;},
    };
    const key=new Uint8Array(32).fill(71),maker=await Wallet.create(key,verifier),taker=await Wallet.create(key,verifier);makerId=maker.id;takerId=taker.id;
    const approve=()=>{if(previewSeed&&!previewSeed.every(b=>b===0))throw Error('seed retained during approval');return true;};
    try{
      const parent='a1'.repeat(32),child='a2'.repeat(32),order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true);
      const take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,approve);
      const rejected=await maker.stageMakerAccept(parent,child,take.event_json,input.accept,approve).then(()=>false,()=>true);
      phase='normal';
      const record=await maker.getMakerAccept(child),ledger=await maker.getMakerLedger(parent);
      const context={order:JSON.parse(order.event_json),take:JSON.parse(take.event_json),accept:JSON.parse(produced),
        asset_limits:JSON.parse(wasm.public_signet_market_profile()).asset_limits,maker_identity_nonce:parent};
      const blocked=await maker.installSwapWatch(child,context,{}).then(()=>false,e=>/completed ACCEPT binding/.test(String(e)));
      return {rejected,signs,status:record.status,event:record.event_json,pending:ledger.pending_accept_nonce,
        reserved:JSON.parse(ledger.ledger_json).reserved_amount,blocked};
    }finally{maker.close();taker.close();IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;}
  },input);
  expect(result).toEqual({rejected:true,signs:2,status:'prepared',event:null,pending:'a2'.repeat(32),reserved:'0',blocked:true});
});

test('protected Signet serializes multiple takers and independently binds only one valid ACCEPT',async({page})=>{
  const input=proposal('BUY','taker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    let makerSeed;const verifier={...wasm,sign_signet_accept(...args){if(!makerSeed)makerSeed=args[0].slice();return wasm.sign_signet_accept(...args);}};
    const key=new Uint8Array(32).fill(81),maker=await Wallet.create(key,verifier),taker=await Wallet.create(key,wasm);
    try{
      const parent='a1'.repeat(32),order=await maker.stageMakerOrder(parent,'Participant',input.order,()=>true),baseline=await maker.getMakerLedger(parent);
      const takes=[];for(let n=1;n<=3;n++)takes.push(await taker.stageTakerTake(('b'+n).repeat(32),order.event_json,'[]',input.take,()=>true));
      let prompts=0;
      const outcomes=await Promise.allSettled(takes.map((take,n)=>maker.stageMakerAccept(parent,('a'+(n+2)).repeat(32),take.event_json,input.accept,async()=>{
        prompts++;await new Promise(resolve=>setTimeout(resolve,5));return true;
      })));
      const accepted=outcomes[0].value;
      const alternate=wasm.sign_signet_accept(makerSeed,parent,'a5'.repeat(32),baseline.ledger_json,takes[0].event_json,
        JSON.stringify(input.accept),JSON.stringify({nonce:'91'.repeat(32),aux:'92'.repeat(32)}),JSON.parse(accepted.event_json).created_at);
      let bindings=0;
      const attempts=await Promise.allSettled([accepted.event_json,alternate].map(raw=>taker.bindTakerAccept('b1'.repeat(32),raw,()=>{bindings++;return true;})));
      const bound=await taker.getTakerTake('b1'.repeat(32)),ledger=await maker.getMakerLedger(parent);
      const wrong=JSON.parse(bound.binding.context_json);wrong.accept=JSON.parse(alternate);
      const watchBlocked=await taker.installSwapWatch('b1'.repeat(32),wrong,{}).then(()=>false,e=>/approved TAKE binding/.test(String(e)));
      return {outcomes:outcomes.map(r=>r.status),prompts,bindings,bound:JSON.parse(bound.binding.context_json).accept.event_id,
        expected:accepted.event_id,attempts:attempts.map(r=>r.status),reserved:JSON.parse(ledger.ledger_json).reserved_amount,watchBlocked};
    }finally{maker.close();taker.close();makerSeed?.fill(0);}
  },input);
  expect(result.outcomes).toEqual(['fulfilled','fulfilled','rejected']);expect(result.prompts).toBe(2);
  expect(result.attempts).toEqual(['fulfilled','rejected']);expect(result.bindings).toBe(1);expect(result.bound).toBe(result.expected);
  expect(result.reserved).toBe('100000000');
  expect(result.watchBlocked).toBe(true);
});

test('protected Signet abort releases the wallet lock even if an approval callback never resolves',async({page})=>{
  const input=proposal('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    const key=new Uint8Array(32).fill(91),maker=await Wallet.create(key,wasm),taker=await Wallet.create(key,wasm),checks=[];
    try{
      const parent='a1'.repeat(32),order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true);
      const take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true);
      const accept=await maker.stageMakerAccept(parent,'a2'.repeat(32),take.event_json,input.accept,()=>true);
      const another=await taker.stageTakerTake('b2'.repeat(32),order.event_json,'[]',input.take,()=>true);
      const operations=[
        (approve,signal)=>maker.stageMakerOrder('c1'.repeat(32),'Initiator',input.order,approve,signal),
        (approve,signal)=>taker.stageTakerTake('c2'.repeat(32),order.event_json,'[]',input.take,approve,signal),
        (approve,signal)=>maker.stageMakerAccept(parent,'c3'.repeat(32),another.event_json,input.accept,approve,signal),
        (approve,signal)=>taker.bindTakerAccept('b1'.repeat(32),accept.event_json,approve,signal),
      ];
      for(const op of operations){
        let entered,release;const ready=new Promise(resolve=>{entered=resolve;}),waiting=new Promise(resolve=>{release=resolve;});
        const controller=new AbortController(),pending=op(()=>{entered();return waiting;},controller.signal).then(()=>false,()=>true);
        await ready;controller.abort();
        const bounded=await Promise.race([pending,new Promise(resolve=>setTimeout(()=>resolve(false),200))]);
        release(true);await pending;checks.push(bounded);
      }
      const bound=await taker.bindTakerAccept('b1'.repeat(32),accept.event_json,()=>true);
      return {checks,bound:!!bound.binding,absent:await maker.getMakerOrder('c1'.repeat(32))===null&&
        await maker.getMakerAccept('c3'.repeat(32))===null&&await taker.getTakerTake('c2'.repeat(32))===null};
    }finally{maker.close();taker.close();}
  },input);
  expect(result).toEqual({checks:[true,true,true,true],bound:true,absent:true});
});

test('protected Signet rejects nonce roles already used by a legacy watch or its maker identity',async({page})=>{
  const input=proposal('SELL','maker'),fixture=signetNegotiation('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async({input,f})=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    const wallet=await Wallet.restore(f.backups.maker,new Uint8Array(32).fill(41),new Uint8Array(32).fill(42),wasm);
    const tips=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{network:'signet',chain,activation_block_hash:f.identities.maker[chain].activation_block_hash,
      height:'327030',tip_hash:(chain==='bitcoin'?'11':'22').repeat(32),funds_authorized:false}]));
    const readers=Object.fromEntries(Object.entries(tips).map(([chain,tip])=>[chain,{
      async getVerifiedSnapshot(){return tip;},assertCurrentSnapshot(t){if(t!==tip)throw Error('wrong tip');},
      async recheckVerifiedTip(t){this.assertCurrentSnapshot(t);},
      async discoverConfirmedScript(t,script,start){this.assertCurrentSnapshot(t);return {network:'signet',chain,tip_hash:t.tip_hash,tip_height:t.height,
        start_height:start,script_pubkey:script,matches:[],funds_authorized:false};},
    }]));
    try{
      await wallet.installSwapWatch(f.nonces.maker,f.contexts.maker,readers);
      let prompts=0;const stopped=[];
      for(const nonce of [f.nonces.maker,f.contexts.maker.maker_identity_nonce])stopped.push(await wallet.stageMakerOrder(nonce,'Initiator',input.order,()=>{prompts++;return true;}).then(()=>false,e=>/nonce already in use/.test(String(e))));
      return {stopped,prompts,watches:(await wallet.listSwapWatches()).length};
    }finally{wallet.close();}
  },{input,f:fixture});
  expect(result).toEqual({stopped:[true,true],prompts:0,watches:1});
});

test('protected Signet validates original ACCEPT bytes before converting them into a binding context',async({page})=>{
  const input=proposal('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    const key=new Uint8Array(32).fill(101),maker=await Wallet.create(key,wasm),taker=await Wallet.create(key,wasm);
    try{
      const order=await maker.stageMakerOrder('a1'.repeat(32),'Initiator',input.order,()=>true);
      const take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true);
      const accept=await maker.stageMakerAccept('a1'.repeat(32),'a2'.repeat(32),take.event_json,input.accept,()=>true);
      const raw=accept.event_json,ambiguous=raw.slice(0,-1)+',"nonce":"'+JSON.parse(raw).nonce+'"}';
      let prompts=0;
      const rejected=await taker.bindTakerAccept('b1'.repeat(32),ambiguous,()=>{prompts++;return true;}).then(()=>false,()=>true);
      const unbound=(await taker.getTakerTake('b1'.repeat(32))).binding===null;
      const valid=await taker.bindTakerAccept('b1'.repeat(32),raw,()=>true).then(row=>!!row.binding,()=>false);
      return {rejected,prompts,unbound,valid};
    }finally{maker.close();taker.close();}
  },input);
  expect(result).toEqual({rejected:true,prompts:0,unbound:true,valid:true});
});

test('protected Signet reserves portable recovery capacity before signing a new ACCEPT',async({page})=>{
  const input=proposal('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    let signs=0;const verifier={...wasm,sign_signet_accept(...args){signs++;return wasm.sign_signet_accept(...args);}};
    const key=new Uint8Array(32).fill(111),maker=await Wallet.create(key,verifier),taker=await Wallet.create(key,wasm);
    let db;
    try{
      const order=await maker.stageMakerOrder('a1'.repeat(32),'Initiator',input.order,()=>true);
      const take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true);
      db=await new Promise((resolve,reject)=>{const open=indexedDB.open('purity-signet-wallet-v1');open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);});
      await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'}),store=tx.objectStore('funding');
        for(let n=1;n<=4094;n++)store.add(true,'input/'+maker.id+'/'+n.toString(16).padStart(64,'0'));
        tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
      });
      const rejected=await maker.stageMakerAccept('a1'.repeat(32),'a2'.repeat(32),take.event_json,input.accept,()=>true).then(()=>false,()=>true);
      const present=await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readonly'),store=tx.objectStore('funding');
        const accept=store.getKey('signet-accept/'+maker.id+'/'+'a2'.repeat(32)),ledger=store.getKey('signet-ledger/'+maker.id+'/'+'a1'.repeat(32));
        tx.oncomplete=()=>resolve([accept.result!==undefined,ledger.result!==undefined]);tx.onabort=()=>reject(tx.error);
      });
      return {rejected,signs,present};
    }finally{maker.close();taker.close();db?.close();}
  },input);
  expect(result).toEqual({rejected:true,signs:0,present:[false,false]});
});

test('protected Signet refuses an authenticated old ledger, omitted ACCEPT and an added source during approval',async({page})=>{
  const input=proposal('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    let initial,signs=0;const original=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(value,slot){if(typeof slot==='string'&&slot.startsWith('signet-ledger/'))initial=structuredClone(value);return original.call(this,value,slot);};
    const verifier={...wasm,sign_signet_accept(...args){signs++;return wasm.sign_signet_accept(...args);}};
    const key=new Uint8Array(32).fill(121),maker=await Wallet.create(key,verifier),taker=await Wallet.create(key,wasm);
    let db;
    try{
      const parent='a1'.repeat(32),child='a2'.repeat(32),order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true);
      const take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true);
      await maker.stageMakerAccept(parent,child,take.event_json,input.accept,()=>true);
      db=await new Promise((resolve,reject)=>{const open=indexedDB.open('purity-signet-wallet-v1');open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);});
      const ledgerSlot='signet-ledger/'+maker.id+'/'+parent,acceptSlot='signet-accept/'+maker.id+'/'+child;
      const read=slot=>new Promise((resolve,reject)=>{const tx=db.transaction('funding','readonly'),r=tx.objectStore('funding').get(slot);tx.oncomplete=()=>resolve(r.result);tx.onabort=()=>reject(tx.error);});
      const write=(slot,value)=>new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'});if(value===undefined)tx.objectStore('funding').delete(slot);else tx.objectStore('funding').put(value,slot);tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});
      const saved=await read(ledgerSlot),accepted=await read(acceptSlot),checks=[];let prompts=0;
      for(const mode of ['old-ledger','missing-accept']){
        if(mode==='old-ledger')await write(ledgerSlot,initial);else await write(acceptSlot,undefined);
        try{
          checks.push(await maker.getMakerLedger(parent).then(()=>false,()=>true));
          checks.push(await maker.stageMakerAccept(parent,'a3'.repeat(32),take.event_json,input.accept,()=>{prompts++;return true;}).then(()=>false,()=>true));
        }finally{await write(ledgerSlot,saved);await write(acceptSlot,accepted);}
      }
      const second=await taker.stageTakerTake('b2'.repeat(32),order.event_json,'[]',input.take,()=>true),extra='signet-take/'+maker.id+'/'+'f1'.repeat(32);
      let changed;
      try{changed=await maker.stageMakerAccept(parent,'a3'.repeat(32),second.event_json,input.accept,async()=>{
        await write(extra,accepted);return true;
      }).then(()=>false,e=>/source changed/.test(String(e)));}finally{await write(extra,undefined);}
      const ledger=await maker.getMakerLedger(parent);
      return {checks,prompts,changed,signs,reserved:JSON.parse(ledger.ledger_json).reserved_amount,pending:ledger.pending_accept_nonce};
    }finally{maker.close();taker.close();db?.close();IDBObjectStore.prototype.add=original;}
  },input);
  expect(result).toEqual({checks:[true,true,true,true],prompts:0,changed:true,signs:1,reserved:'50000000',pending:null});
});
