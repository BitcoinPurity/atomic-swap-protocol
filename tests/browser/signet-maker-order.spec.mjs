import {test, expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';

test('Signet ORDER uses independent approval and durable owned signatures through cold encrypted recovery', async ({page, browser}) => {
  await loadTradingPage(page);
  const result = await page.evaluate(async () => {
    const [{BrowserSignetWallet:Wallet}, wasm] = await Promise.all([
      import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    if (typeof Wallet.prototype.stageMakerOrder !== 'function') throw Error('missing Signet ORDER API');
    let committed = 0, signatures = 0;
    const originalAdd = IDBObjectStore.prototype.add, originalPut = IDBObjectStore.prototype.put;
    for (const method of ['add', 'put']) {
      const original = method === 'add' ? originalAdd : originalPut;
      IDBObjectStore.prototype[method] = function(value, key) {
        if (typeof key === 'string' && key.startsWith('maker-order/')) {
          if (!(value.ciphertext instanceof ArrayBuffer) || this.transaction.durability !== 'strict')
            throw Error('ORDER journal must be encrypted and strict');
          this.transaction.addEventListener('complete', () => committed++);
        }
        return original.call(this, value, key);
      };
    }
    const verifier = {...wasm, sign_signet_maker_order(...args) {
      if (committed < signatures * 2 + 1) throw Error('signature before intent commit');
      signatures++;
      return wasm.sign_signet_maker_order(...args);
    }};
    const unlock = new Uint8Array(32).fill(41), backupKey = new Uint8Array(32).fill(42);
    let wallet = await Wallet.create(unlock, verifier);
    const id = wallet.id, expected = [], now = String(Math.floor(Date.now()/1000));
    try {
      let index = 1;
      for (const role of ['Initiator', 'Participant']) for (const side of ['BUY', 'SELL']) {
        const nonce = String(index++).padStart(64, '0');
        const draft = {side, price: {N:'100000', D:'1'}, amount:'100000000', min_fill:'10000000',
          expires_at:String(BigInt(now)+600n)};
        if (await wallet.getMakerOrder(nonce) !== null) throw Error('unexpected original');
        const own = await wallet.getSwapPublic(nonce), contact = await wallet.getSwapContact(nonce);
        let approvals = 0;
        const row = await wallet.stageMakerOrder(nonce, role, draft, (request, signal) => {
          approvals++;
          if (request.operation !== 'SIGN_SIGNET_ORDER' || request.session_nonce !== nonce ||
              request.wallet_id !== id || request.network !== 'signet' || signal.aborted ||
              request.funds_authorized !== false || request.broadcast_authorized !== false || !Object.isFrozen(request))
            throw Error('incorrect approval scope');
          const preview = JSON.parse(request.prepared_json);
          if (preview.body.author_pubkey !== own.identity_pubkey || preview.body.payload.side !== side ||
              JSON.stringify(preview.body.payload.contact) !== JSON.stringify(contact) ||
              preview.quote_amount !== '100000' || preview.fill_step !== '1000') throw Error('incorrect preview');
          return true;
        });
        if (approvals !== 1 || row.status !== 'signed' || committed !== signatures*2 || !Object.isFrozen(row) ||
            JSON.stringify(row) !== JSON.stringify(await wallet.getMakerOrder(nonce))) throw Error('incorrect original');
        const event = JSON.parse(row.event_json);
        if (event.payload.initiator_party !== (role === 'Initiator' ? 'maker' : 'taker') ||
            event.author_pubkey !== own.identity_pubkey || JSON.stringify(event).includes('secret_hash'))
          throw Error('incorrect owned event');
        const duplicate = await wallet.stageMakerOrder(nonce, role, draft, () => {throw Error('repeat approval');})
          .then(() => false, e => /already has an ORDER intent/.test(String(e)));
        if (!duplicate) throw Error('nonce reused');
        expected.push({nonce, row});
      }
      const packet = await wallet.exportRecoveryBackup(backupKey);
      wallet.close();
      wallet = await Wallet.open(id, unlock, verifier);
      for (const {nonce,row} of expected) if (JSON.stringify(await wallet.getMakerOrder(nonce)) !== JSON.stringify(row))
        throw Error('cold original changed');
      return {packet, expected, signatures, committed};
    } finally {
      wallet.close(); IDBObjectStore.prototype.add = originalAdd; IDBObjectStore.prototype.put = originalPut;
    }
  });
  expect(result.signatures).toBe(4); expect(result.committed).toBe(8);
  const clean = await browser.newContext();
  try {
    const target = await clean.newPage(); await loadTradingPage(target);
    const recovered = await target.evaluate(async ({packet, expected}) => {
      const [{BrowserSignetWallet:Wallet},wasm] = await Promise.all([
        import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
      ]); await wasm.default();
      const wallet = await Wallet.restoreRecoveryBackup(packet, new Uint8Array(32).fill(42), new Uint8Array(32).fill(43), wasm);
      try {
        const rows = [];
        for (const {nonce} of expected) rows.push(await wallet.getMakerOrder(nonce));
        const stopped = await wallet.stageMakerOrder('aa'.repeat(32),'Initiator',{},()=>true)
          .then(()=>false,e=>/read-only recovery/.test(String(e)));
        return {rows, stopped, recovery:wallet.recoveryOnly};
      } finally {wallet.close();}
    }, result);
    expect(recovered.rows).toEqual(result.expected.map(item=>item.row));
    expect(recovered.stopped).toBe(true); expect(recovered.recovery).toBe(true);
  } finally {await clean.close();}
});

test('Signet ORDER rejects declined, cancelled, expired and locked approval without signing', async ({page}) => {
  await loadTradingPage(page);
  const result = await page.evaluate(async () => {
    const [{BrowserSignetWallet:Wallet},wasm] = await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
    ]); await wasm.default();
    if (typeof Wallet.prototype.stageMakerOrder !== 'function') throw Error('missing Signet ORDER API');
    let signatures=0, approvals=0;
    const verifier={...wasm,sign_signet_maker_order(...args){signatures++;return wasm.sign_signet_maker_order(...args);}};
    const key=new Uint8Array(32).fill(51), wallet=await Wallet.create(key,verifier);
    const draft={side:'SELL',price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',
      expires_at:String(Math.floor(Date.now()/1000)+600)};
    const checks=[];
    try {
      for (const mode of ['decline','abort','elapsed','rollback','lock']) {
        const nonce=('a'+checks.length).repeat(32), controller=new AbortController(), originalNow=Date.now;
        let outcome;
        try {
          outcome=await wallet.stageMakerOrder(nonce,'Initiator',draft,()=>{
            approvals++;
            if(mode==='abort')controller.abort();
            if(mode==='elapsed')Date.now=()=>originalNow()+31_000;
            if(mode==='rollback')Date.now=()=>originalNow()-1_000;
            if(mode==='lock')wallet.close();
            return mode!=='decline';
          },controller.signal).then(()=>false,()=>true);
        } finally {Date.now=originalNow;}
        const current=mode==='lock'?await Wallet.open(wallet.id,key,verifier):wallet;
        const absent=await current.getMakerOrder(nonce)===null;
        checks.push(outcome&&absent);
        if(current!==wallet)current.close();
      }
    } finally {wallet.close();}
    return {checks,signatures,approvals};
  });
  expect(result).toEqual({checks:[true,true,true,true,true],signatures:0,approvals:5});
});

test('Signet ORDER retains prepared intent after signer or final commit failure and refuses automatic retry', async ({page}) => {
  await loadTradingPage(page);
  const result=await page.evaluate(async()=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
    ]);await wasm.default();
    if(typeof Wallet.prototype.stageMakerOrder!=='function')throw Error('missing Signet ORDER API');
    const key=new Uint8Array(32).fill(61), failures=[];
    let signatures=0, failure='signer';
    const original=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,slot){
      if(failure==='commit'&&typeof slot==='string'&&slot.startsWith('maker-order/'))throw Error('ORDER completion failure');
      return original.call(this,value,slot);
    };
    const verifier={...wasm,sign_signet_maker_order(...args){
      signatures++;if(failure==='signer')throw Error('ORDER signer failure');
      const signed=wasm.sign_signet_maker_order(...args);
      return failure==='result'?signed.replace('"SELL"','"BUY"'):signed;
    }};
    let wallet=await Wallet.create(key,verifier);
    try {
      for(const [index,mode] of ['signer','commit','result'].entries()){
        failure=mode;const nonce=('c'+(index+1)).repeat(32);
        const draft={side:'SELL',price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',
          expires_at:String(Math.floor(Date.now()/1000)+600)};
        const rejected=await wallet.stageMakerOrder(nonce,'Initiator',draft,()=>true).then(()=>false,()=>true);
        const before=await wallet.getMakerOrder(nonce);wallet.close();wallet=await Wallet.open(wallet.id,key,verifier);
        const after=await wallet.getMakerOrder(nonce);
        const retry=await wallet.stageMakerOrder(nonce,'Initiator',draft,()=>{throw Error('repeat approval');})
          .then(()=>false,e=>/already has an ORDER intent/.test(String(e)));
        failures.push(rejected&&retry&&before.status==='prepared'&&before.event_json===null&&
          JSON.stringify(before)===JSON.stringify(after));
      }
      return {failures,signatures};
    } finally {wallet.close();IDBObjectStore.prototype.put=original;}
  });
  expect(result).toEqual({failures:[true,true,true],signatures:3});
});

test('Signet ORDER serializes concurrent approval and rejects changed vault sources before intent',async({page})=>{
  await loadTradingPage(page);
  const result=await page.evaluate(async()=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
    ]);await wasm.default();
    const key=new Uint8Array(32).fill(71),wallet=await Wallet.create(key,wasm);
    const draft={side:'SELL',price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',
      expires_at:String(Math.floor(Date.now()/1000)+600)};
    try{
      let release,entered;
      const pending=new Promise(resolve=>{release=resolve;}),approved=new Promise(resolve=>{entered=resolve;});
      const first=wallet.stageMakerOrder('d1'.repeat(32),'Initiator',draft,()=>{entered();return pending;});
      await approved;
      let secondApprovals=0;
      const second=wallet.stageMakerOrder('d1'.repeat(32),'Initiator',draft,()=>{secondApprovals++;return true;})
        .then(()=>false,error=>/already has an ORDER intent/.test(String(error)));
      release(true);const signed=await first,duplicate=await second;
      const databases=await indexedDB.databases();
      let db;
      for(const {name} of databases){
        const candidate=await new Promise((resolve,reject)=>{const open=indexedDB.open(name);open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);});
        if(candidate.objectStoreNames.contains('vaults')&&candidate.objectStoreNames.contains('funding')){db=candidate;break;}
        candidate.close();
      }
      if(!db)throw Error('missing Signet vault database');
      const original=await new Promise((resolve,reject)=>{const tx=db.transaction('vaults','readonly'),read=tx.objectStore('vaults').get(wallet.id);tx.oncomplete=()=>resolve(read.result);tx.onabort=()=>reject(tx.error);});
      const write=value=>new Promise((resolve,reject)=>{const tx=db.transaction('vaults','readwrite',{durability:'strict'});tx.objectStore('vaults').put(value,wallet.id);tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});
      let changed;
      try{
        changed=await wallet.stageMakerOrder('d2'.repeat(32),'Initiator',draft,async()=>{
          const next={...original,ciphertext:(original.ciphertext[0]==='0'?'1':'0')+original.ciphertext.slice(1)};
          await write(next);return true;
        }).then(()=>false,error=>/source changed/.test(String(error)));
      }finally{await write(original);db.close();}
      const absent=await wallet.getMakerOrder('d2'.repeat(32))===null;
      return {signed:signed.status,duplicate,secondApprovals,changed,absent};
    }finally{wallet.close();}
  });
  expect(result).toEqual({signed:'signed',duplicate:true,secondApprovals:0,changed:true,absent:true});
});
