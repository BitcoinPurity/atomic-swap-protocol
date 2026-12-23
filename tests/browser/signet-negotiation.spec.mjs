import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetNegotiation} from '../helpers/signet-negotiation.mjs';

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Signet negotiated ${side}/${initiator} preserves maker child ownership through cold READY, two relays and recovery`,async({page,browser})=>{
  const fixture=signetNegotiation(side,initiator);
  await loadTradingPage(page);
  const result=await page.evaluate(async f=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
    ]);await wasm.default();
    const unlock=new Uint8Array(32).fill(42),backupKey=new Uint8Array(32).fill(41);
    let maker=await Wallet.restore(f.backups.maker,backupKey,unlock,wasm),taker=await Wallet.restore(f.backups.taker,backupKey,unlock,wasm);
    const wallets={maker,taker},trade=f.contexts.maker.accept.payload.trade_id;
    const tips=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{network:'signet',chain,
      activation_block_hash:f.identities.maker[chain].activation_block_hash,height:'327030',tip_hash:(chain==='bitcoin'?'11':'22').repeat(32),funds_authorized:false}]));
    const readers=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{
      async getVerifiedSnapshot(){return tips[chain];},
      assertCurrentSnapshot(tip){if(tip!==tips[chain])throw Error('wrong snapshot');},
      async recheckVerifiedTip(tip){this.assertCurrentSnapshot(tip);},
      getVerifiedBlockHash(tip,height){this.assertCurrentSnapshot(tip);if(height!==tip.height)throw Error('wrong anchor');return tip.tip_hash;},
      async discoverConfirmedScript(tip,script,start){this.assertCurrentSnapshot(tip);return {network:'signet',chain,
        tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,script_pubkey:script,matches:[],
        utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false};},
    }]));
    try{
      const watches={},ready={};
      for(const party of ['maker','taker']){
        watches[party]=await wallets[party].installSwapWatch(f.nonces[party],f.contexts[party],readers);
        ready[party]=await wallets[party].stageSwapReady(trade,readers,'120');
        if(ready[party].event_json.includes('maker_identity_nonce'))throw Error('local derivation leaked into READY');
      }
      maker.close();taker.close();
      maker=await Wallet.open(maker.id,unlock,wasm);taker=await Wallet.open(taker.id,unlock,wasm);
      const deliveryA=await maker.publishSwapReady(trade,readers,'ws://127.0.0.1:18877/ws');
      const inboxA=await taker.receiveSwapPeerReady(trade,'ws://127.0.0.1:18877/ws');
      const deliveryB=await taker.publishSwapReady(trade,readers,'ws://127.0.0.1:18878/ws');
      const inboxB=await maker.receiveSwapPeerReady(trade,'ws://127.0.0.1:18878/ws');
      const peerA=await taker.getSwapPeerReady(trade),peerB=await maker.getSwapPeerReady(trade);
      if(peerA.inner_event_id!==ready.maker.event_id||peerB.inner_event_id!==ready.taker.event_id)throw Error('wrong original peer READY');
      const packet=await maker.exportRecoveryBackup(new Uint8Array(32).fill(43));
      return {watches,ready,deliveryA,deliveryB,inboxA,inboxB,packet,trade,
        current:await maker.listSwapWatches(),peer:peerB,deliveries:await maker.getSwapReadyDeliveries(trade)};
    }finally{maker.close();taker.close();}
  },fixture);
  expect(result.deliveryA.status).toBe('accepted');expect(result.deliveryB.status).toBe('accepted');
  expect(result.inboxA).toEqual({snapshot_complete:true,received:1,changed:1});
  expect(result.inboxB).toEqual({snapshot_complete:true,received:1,changed:1});
  expect(result.current).toEqual([result.watches.maker]);
  const clean=await browser.newContext();
  try{
    const target=await clean.newPage();await loadTradingPage(target);
    const restored=await target.evaluate(async({packet,trade})=>{
      const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
        import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
      ]);await wasm.default();
      const wallet=await Wallet.restoreRecoveryBackup(packet,new Uint8Array(32).fill(43),new Uint8Array(32).fill(44),wasm);
      try{
        const watches=await wallet.listSwapWatches(),ready=await wallet.getSwapReady(trade),peer=await wallet.getSwapPeerReady(trade);
        const deliveries=await wallet.getSwapReadyDeliveries(trade);
        const blocked=await wallet.stageSwapReady(trade,{},'120').then(()=>false,e=>/read-only recovery/.test(String(e)));
        return {watches,ready,peer,deliveries,blocked};
      }finally{wallet.close();}
    },result);
    expect(restored).toEqual({watches:result.current,ready:result.ready.maker,peer:result.peer,deliveries:result.deliveries,blocked:true});
  }finally{await clean.close();}
});
