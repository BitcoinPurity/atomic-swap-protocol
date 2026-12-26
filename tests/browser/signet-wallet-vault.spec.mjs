import {expect,test} from '@playwright/test';
import {createCipheriv,createDecipheriv,hkdfSync} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {captureBrowserDownload} from '../helpers/browser-download.mjs';
import {ownedSignetFundingFixture,signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {createRequire} from 'node:module';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {fetchPage,publish} from '../helpers/nostr.mjs';
import {independentlyOpen} from '../helpers/private-envelope.mjs';

async function verifyRedeemRecovery(browser,{packet,watch,candidate,history,attempt,originalAttempt},participant){
  const clean=await browser.newContext();
  try{
    const target=await clean.newPage();
    await loadTradingPage(target);
    await target.clock.setFixedTime(new Date(Math.max(Date.now(), Number(history.latest.observed_at_utc)*1000)));
    const checks=await target.evaluate(async({packet,watch,candidate,history,attempt,originalAttempt,participant})=>{
      const [{BrowserSignetWallet:Wallet},wasm,{canonicalJson},{BrowserSignetReader:Reader},{PUBLIC_SIGNET_MEMPOOL}]=await Promise.all([
        import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/canonical.js'),import('/dist/signet-reader.js'),
        import('/dist/signet-public-mempool.js'),
      ]);
      await wasm.default();
      if((await Wallet.list()).length)throw Error('redeem recovery target is not empty');
      const unlock=new Uint8Array(32).fill(63),key=new Uint8Array(32).fill(53);
      const installed=await Wallet.restoreRecoveryBackup(packet,key,unlock,wasm);
      installed.close();
      const wallet=await Wallet.open(packet.id,unlock,wasm);
      try{
        const trade=candidate.trade_id;
        const original=()=>participant?wallet.getSwapParticipantRedeemReconciliation(trade):wallet.getSwapFirstRedeemReconciliation(trade);
        const restored=participant?await wallet.getSwapParticipantRedeem(trade):await wallet.getSwapFirstRedeem(trade);
        const restoredAttempt=participant?await wallet.getSwapParticipantRedeemBroadcast(trade):await wallet.getSwapFirstRedeemBroadcast(trade);
        const activeReview=()=>participant?wallet.reconcileSwapParticipantRedeem(trade,{}):wallet.reconcileSwapFirstRedeem(trade,{});
        const blocked=await activeReview().then(()=>false,error=>/read-only recovery/.test(String(error)))&&
          (!originalAttempt||await wallet.preflightSwapParticipantRedeemContinuation(trade,{},attempt.scope.endpoint,originalAttempt.attempt_id,'6',()=>true)
            .then(()=>false,error=>/read-only recovery/.test(String(error))));
        const leg=participant?'first':'second',anchor=watch[leg],contract=watch.ownership[leg];
        let tip={network:'signet',chain:contract.chain,activation_block_hash:packet[contract.chain+'_anchor'],
          height:String(BigInt(history.latest.tip_height)+1n),tip_hash:'e4'.repeat(32),sources:[attempt.scope.endpoint],funds_authorized:false};
        let poolCalls=0,scanCalls=0,confirm=true;
        const reader={
          async getVerifiedSnapshot(){return tip;},
          async getWatchSnapshot(){return this.getVerifiedSnapshot();},
          assertCurrentSnapshot(snapshot){if(snapshot!==tip)throw Error('wrong recovery snapshot');},
          async recheckVerifiedTip(snapshot){this.assertCurrentSnapshot(snapshot);},
          getVerifiedBlockHash(snapshot,height){
            this.assertCurrentSnapshot(snapshot);
            return height===anchor.height?anchor.block_hash:height===tip.height?tip.tip_hash:'e5'.repeat(32);
          },
          async discoverConfirmedScript(snapshot,script,start){
            this.assertCurrentSnapshot(snapshot);
            if(script!==contract.script_pubkey||start!==anchor.height)throw Error('wrong recovery contract');
            scanCalls++;
            return {network:'signet',chain:contract.chain,tip_hash:tip.tip_hash,tip_height:tip.height,
              start_height:start,script_pubkey:script,funds_authorized:false,matches:[{
                txid:candidate.funding_txid,wtxid:candidate.funding_wtxid,vout:'0',amount_sat:contract.amount_sat,
                script_pubkey:script,is_coinbase:false,creation_height:anchor.height,creation_block_hash:anchor.block_hash,
                confirmations:String(BigInt(tip.height)-BigInt(anchor.height)+1n),chain_status:confirm?'spent':'no_confirmed_spend',
                spend:confirm?{txid:candidate.txid,wtxid:candidate.wtxid,height:tip.height,block_hash:tip.tip_hash,confirmations:'1'}:null,
              }]};
          },
          async getRedeemMempoolHint(snapshot,endpoint,txid){
            this.assertCurrentSnapshot(snapshot);
            if(confirm||endpoint!==attempt.scope.endpoint||txid!==candidate.txid)throw Error('unexpected recovery mempool query');
            poolCalls++;
            const publicSource=endpoint===PUBLIC_SIGNET_MEMPOOL[contract.chain];
            return {source:publicSource?'signet_public_redeem_mempool_hint':'signet_core_redeem_mempool_hint',
              endpoint,txid,wtxid:candidate.wtxid,tip_hash:tip.tip_hash,
              tip_height:tip.height,mempool_sequence:publicSource?null:'3',funds_authorized:false,broadcast_authorized:false};
          },
        };
        const review=(id)=>participant?wallet.reviewRecoveredParticipantRedeem(trade,reader,undefined,id):
          wallet.reviewRecoveredFirstRedeem(trade,reader,undefined,id);
        const observed=await review();
        const verifiedFresh=scanCalls===1&&poolCalls===0&&observed.latest.state==='redeem_confirmed'&&observed.latest.tip_hash===tip.tip_hash&&
          observed.first_confirmation.spend.block_hash===history.first_confirmation.spend.block_hash&&
          observed.first_confirmation_reorg.tip_hash===history.first_confirmation_reorg.tip_hash&&observed.mempool===null&&
          observed.funds_authorized===false&&observed.broadcast_authorized===false;
        confirm=false;
        tip={...tip,tip_hash:'e6'.repeat(32)};
        const reported=await review(attempt.attempt_id);
        const reopened=await Wallet.open(packet.id,unlock,wasm);
        try{
          const recovered=participant?await reopened.getRecoveredParticipantRedeemReview(trade):
            await reopened.getRecoveredFirstRedeemReview(trade);
          const reportedBound=scanCalls===2&&poolCalls===1&&reported.latest.state==='no_confirmed_spend'&&reported.mempool?.status==='match'&&
            reported.mempool.attempt_id===attempt.attempt_id&&reported.mempool.tip_hash===tip.tip_hash;
          Object.assign(Reader.prototype,reader);
          Object.defineProperty(Reader.prototype,'electrumEndpoint',{get:()=>undefined,configurable:true});
          window.signetRecoveryObservations=()=>({poolCalls,scanCalls});
          confirm=true;
          tip={...tip,height:String(BigInt(tip.height)+1n),tip_hash:'e7'.repeat(32)};
          return {readOnly:wallet.recoveryOnly,blocked,sameCandidate:canonicalJson(restored)===canonicalJson(candidate),
            sameAttempt:canonicalJson(restoredAttempt)===canonicalJson(attempt)&&(!originalAttempt||
              canonicalJson(await wallet.getSwapParticipantRedeemBroadcasts(trade))===canonicalJson([originalAttempt,attempt])),
            unchanged:canonicalJson(await original())===canonicalJson(history),
            observed:verifiedFresh,reported:reportedBound,
            reopened:canonicalJson(recovered)===canonicalJson(reported)};
        }finally{reopened.close();}
      }finally{wallet.close();unlock.fill(0);key.fill(0);}
    },{packet,watch,candidate,history,attempt,originalAttempt,participant});
    expect(checks).toEqual({readOnly:true,blocked:true,sameCandidate:true,sameAttempt:true,unchanged:true,observed:true,reported:true,reopened:true});
    await target.getByText('Public Signet chain monitoring',{exact:true}).click();
    await target.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
    await target.locator('#signet-wallet-panel > summary').click();
    const field=name=>target.locator('#signet-wallet-redeem-'+name);
    const original=field('observation'),review=field('recovery-observation');
    const loadRecoveryWallet=async()=>{
      await target.locator('#signet-wallet-key').fill('3f'.repeat(32));
      await target.locator('#signet-wallet-open').click();
      await field('list').click();
      await field('trade').selectOption(candidate.trade_id);
      await field('read').click();
    };
    await loadRecoveryWallet();
    await expect(field('history')).toContainText('Node reported receipt');
    if(originalAttempt)await expect(field('history')).toContainText('Broadcast · Result unknown · '+originalAttempt.attempt_id);
    const status=target.getByRole('status',{name:'Signet converter status',exact:true});
    await expect(status).toContainText('Attempted to disclose the exchange; the result is unknown');
    await expect(status).toContainText('Node reported receiving exchange.');
    await expect(status).toContainText('Please check the results on the chain.');
    expect((await status.ariaSnapshot()).includes('Attempted to disclose the exchange; the result is unknown')).toBe(true);
    expect(await target.evaluate(()=>window.signetRecoveryObservations())).toEqual({poolCalls:1,scanCalls:2});
    await expect(field('reconcile')).toBeEnabled({timeout:1500});
    await expect(field('reconcile')).toHaveText(participant?'Reconcile Signet Follow-up Exchange (restored copy)':'Reconcile Signet First Exchange (restored copy)');
    for(const action of ['sign','reveal','assemble','preflight','broadcast'])
      await expect(field(action)).toBeDisabled();
    await expect(original).toContainText('Imported historical observation');
    const preserved=await original.textContent();
    await expect(review).toContainText('Post-recovery chain observation');
    await expect(review).toContainText('Original node reported the exact redeem');
    await expect(field('attempt')).toHaveValue('');
    const nextHeight=String(BigInt(history.latest.tip_height)+2n);
    await field('reconcile').click();
    await expect(review).toContainText('Height '+nextHeight+' · Current verified path observed exchange confirmation');
    await expect(original).toHaveText(preserved);
    expect(await target.evaluate(()=>window.signetRecoveryObservations())).toEqual({poolCalls:1,scanCalls:3});
    await target.locator('#signet-wallet-lock').click();
    await expect(original).toBeEmpty();
    await expect(review).toBeEmpty();
    await loadRecoveryWallet();
    await expect(original).toHaveText(preserved);
    await expect(review).toContainText('Height '+nextHeight+' · Current verified path observed exchange confirmation');
    const successor = await target.evaluate(async ({id,trade,participant}) => {
      const [{BrowserSignetWallet:Wallet},wasm] = await Promise.all([
        import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js'),
      ]);
      await wasm.default();
      const unlock = new Uint8Array(32).fill(63), key = new Uint8Array(32).fill(64);
      const wallet = await Wallet.open(id,unlock,wasm);
      try {
        const review = participant ? await wallet.getRecoveredParticipantRedeemReview(trade)
          : await wallet.getRecoveredFirstRedeemReview(trade);
        return {review, packet:await wallet.exportRecoveryBackup(key)};
      } finally {
        wallet.close();
        unlock.fill(0);
        key.fill(0);
      }
    }, {id:packet.id, trade:candidate.trade_id, participant});
    expect(successor.review.latest.state).toBe('redeem_confirmed');
    expect(successor.review.latest.tip_height).toBe(nextHeight);
    const successorContext = await browser.newContext();
    try {
      const page = await successorContext.newPage();
      await loadTradingPage(page);
      const preserved = await page.evaluate(async ({successor,candidate,attempt,history,participant}) => {
        const [{BrowserSignetWallet:Wallet},wasm,{canonicalJson}] = await Promise.all([
          import('/dist/signet-wallet-vault.js'), import('/wasm/purity_wasm.js'), import('/dist/canonical.js'),
        ]);
        await wasm.default();
        const empty = (await Wallet.list()).length === 0;
        const unlock = new Uint8Array(32).fill(65), key = new Uint8Array(32).fill(64);
        let network = 0, signerCalls = 0, wallet;
        const fetcher = globalThis.fetch, send = WebSocket.prototype.send;
        const networkForbidden = () => { network++; throw Error('successor cold read contacted network'); };
        const signForbidden = () => { signerCalls++; throw Error('successor cold read invoked signer'); };
        const verifier = {...wasm, sign_signet_redeem:signForbidden, assemble_signet_first_redeem:signForbidden,
          assemble_signet_participant_redeem:signForbidden};
        globalThis.fetch = networkForbidden;
        WebSocket.prototype.send = networkForbidden;
        try {
          const imported = await Wallet.restoreRecoveryBackup(successor.packet,key,unlock,verifier);
          imported.close();
          wallet = await Wallet.open(successor.packet.id,unlock,verifier);
          const trade = candidate.trade_id;
          const saved = participant ? await wallet.getSwapParticipantRedeem(trade) : await wallet.getSwapFirstRedeem(trade);
          const sent = participant ? await wallet.getSwapParticipantRedeemBroadcast(trade) : await wallet.getSwapFirstRedeemBroadcast(trade);
          const original = participant ? await wallet.getSwapParticipantRedeemReconciliation(trade) : await wallet.getSwapFirstRedeemReconciliation(trade);
          const current = participant ? await wallet.getRecoveredParticipantRedeemReview(trade) : await wallet.getRecoveredFirstRedeemReview(trade);
          const ordinary = () => participant ? wallet.reconcileSwapParticipantRedeem(trade,{}) : wallet.reconcileSwapFirstRedeem(trade,{});
          const blocked = await ordinary().then(() => false, error => /read-only recovery/.test(String(error)));
          return {empty, readOnly:wallet.recoveryOnly, blocked, network, signerCalls,
            candidate:canonicalJson(saved)===canonicalJson(candidate), attempt:canonicalJson(sent)===canonicalJson(attempt),
            original:canonicalJson(original)===canonicalJson(history), review:canonicalJson(current)===canonicalJson(successor.review)};
        } finally {
          wallet?.close();
          globalThis.fetch = fetcher;
          WebSocket.prototype.send = send;
          unlock.fill(0);
          key.fill(0);
        }
      }, {successor,candidate,attempt,history,participant});
      expect(preserved).toEqual({empty:true,readOnly:true,blocked:true,network:0,signerCalls:0,
        candidate:true,attempt:true,original:true,review:true});
      return preserved;
    } finally { await successorContext.close(); }
  }finally{await clean.close();}
}

for(const sourceMode of ['workbench','public','demo'])test(sourceMode === 'demo' ? 'Signet demo Participant redeems from an unconfirmed witness and broadcasts after source eviction' : sourceMode === 'public' ?'public Signet Participant redeems after verifying the first redemption and restores its own history':
  'Signet wallet persists both owned contract watch anchors and rederives ownership after reopening',async({page,browser},testInfo)=>{
  const demoMempool = sourceMode === 'demo', publicSource = sourceMode !== 'workbench';
  const relayUrl='ws://127.0.0.1:18877/ws';
  let drop;
  try{
  drop=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(drop,'listening');
  const dropUrl=`ws://127.0.0.1:${drop.address().port}`;
  let dropped=0;
  drop.on('connection',socket=>socket.on('message',raw=>{
    if(JSON.parse(raw.toString())[0]==='EVENT'){dropped++;socket.close();}
  }));
  const anchor=Math.floor(Date.now()/1000)-2;
  const seed=Buffer.alloc(32,7),nonce='e8'.repeat(32),id='25'.repeat(32),format='purity-signet-wallet-backup-v1';
  const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
  const identity=JSON.parse(wasm.derive_browser_signet_wallet_public(seed));
  const {context,own,contact,initiator_ready,first_notice}=ownedSignetFundingFixture(seed,nonce,identity,
    {reverse:true,anchor,fundingConfirmations:demoMempool?{purity:'4',bitcoin:'1'}:undefined});
  const incoming=wasm.seal_event(JSON.stringify(initiator_ready),JSON.stringify(context.order),'02'.padStart(64,'0'),
    JSON.stringify({nonce:'b1'.repeat(32),entropy:'b2'.repeat(32),aux:'b3'.repeat(32)}),context.now_utc);
  const conflictingReady=signRiskEvent(initiator_ready,b=>{b.nonce='b4'.repeat(32);},2);
  const conflicting=wasm.seal_event(JSON.stringify(conflictingReady),JSON.stringify(context.order),'02'.padStart(64,'0'),
    JSON.stringify({nonce:'b5'.repeat(32),entropy:'b6'.repeat(32),aux:'b7'.repeat(32)}),context.now_utc);
  const unrelatedReady=signRiskEvent(initiator_ready,b=>{
    b.nonce='b8'.repeat(32);b.payload.trade_id='7a'.repeat(32);b.payload.agreement_id='7b'.repeat(32);
  },2);
  const unrelated=wasm.seal_event(JSON.stringify(unrelatedReady),JSON.stringify(context.order),'02'.padStart(64,'0'),
    JSON.stringify({nonce:'b9'.repeat(32),entropy:'ba'.repeat(32),aux:'bb'.repeat(32)}),context.now_utc);
  for(const raw of [unrelated,incoming])expect(await publish(relayUrl,JSON.parse(raw))).toBe(true);
  const bitcoin_anchor=identity.bitcoin.activation_block_hash,purity_anchor=identity.purity.activation_block_hash;
  const iv=Buffer.alloc(12,38),domain='Purity/SignetWallet/v1';
  const key=Buffer.from(hkdfSync('sha256',Buffer.alloc(32,39),Buffer.from(id,'hex'),domain+'/'+format,32));
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(JSON.stringify([domain,format,id,bitcoin_anchor,purity_anchor])));
  const ciphertext=Buffer.concat([cipher.update(seed),cipher.final(),cipher.getAuthTag()]).toString('hex');
  seed.fill(0);key.fill(0);
  await loadTradingPage(page);
  await page.clock.setFixedTime(new Date((anchor+1)*1000));
  const result=await page.evaluate(async ({context,nonce,backup,own,contact,incoming,conflicting,relayUrl,dropUrl,first_notice,publicSource,demoMempool})=>{
    const [{BrowserSignetWallet:Wallet},wasm,{PUBLIC_SIGNET_MEMPOOL}]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/signet-public-mempool.js'),
    ]);
    await wasm.default();
    const unlock=new Uint8Array(32).fill(40);
    const wallet=await Wallet.restore(backup,new Uint8Array(32).fill(39),unlock,wasm);
    const rejects=(action,reason)=>action().then(()=>false,error=>reason.test(String(error)));
    const tips=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{
      network:'signet',chain,tip_hash:(chain==='bitcoin'?'11':'22').repeat(32),height:'327023',
      activation_block_hash:backup[chain+'_anchor'],funds_authorized:false,
    }]));
    let reads=0,moved=false,monitoring=false,failPurity=false,replaced=false,decoy=false,publishDrift=false,publishTipReads=0;
    let firstFunding;
    const readers=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{
      async getVerifiedSnapshot(){
        reads++;
        if(monitoring&&failPurity&&chain==='purity')throw Error('test chain unavailable');
        if(publishDrift&&chain==='bitcoin'&&++publishTipReads===2)return {...tips[chain],tip_hash:'ad'.repeat(32)};
        return tips[chain];
      },
      assertCurrentSnapshot(tip){if(tip!==tips[chain])throw Error('wrong watch tip');},
      getVerifiedBlockHash(tip,height){
        this.assertCurrentSnapshot(tip);
        if(monitoring&&height==='327023')return (chain==='bitcoin'?'11':'22').repeat(32);
        if(height!==tip.height)throw Error('wrong watch height');
        return moved&&chain==='purity'?'33'.repeat(32):tip.tip_hash;
      },
      async recheckVerifiedTip(tip){this.assertCurrentSnapshot(tip);if(moved&&chain==='purity')throw Error('watch tip moved');},
      async discoverConfirmedScript(tip,script,start){
        this.assertCurrentSnapshot(tip);
        const matches=monitoring&&chain==='bitcoin'?[{txid:decoy?'42'.repeat(32):firstFunding.txid,wtxid:firstFunding.wtxid,vout:'0',
          amount_sat:context.accept.payload.settlement.first.amount,script_pubkey:script,
          creation_height:'327023',creation_block_hash:'11'.repeat(32),confirmations:'2',is_coinbase:false,
          chain_status:'spent',spend:{txid:(replaced?'52':'51').repeat(32),block_hash:tip.tip_hash,height:tip.height,confirmations:'1'}}]:[];
        return {network:'signet',chain,tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,script_pubkey:script,
          funds_authorized:false,mempool_status:'unknown',utxo_status:'unknown',matches};
      },
    }]));
    try{
      const publicKeys=await wallet.getSwapPublic(nonce);
      const badNonce=await rejects(()=>wallet.installSwapWatch('e9'.repeat(32),context,readers),/invalid/);
      const tradeId=context.accept.payload.trade_id;
      const noWatch=await rejects(()=>wallet.stageSwapReady(tradeId,readers,'300'),/durable watch/);
      const unqueried=reads===0;
      moved=true;
      const unstable=await rejects(()=>wallet.installSwapWatch(nonce,context,readers),/moved/);
      const rolledBack=(await wallet.listSwapWatches()).length===0;
      moved=false;
      const [watch,duplicate]=await Promise.all([wallet.installSwapWatch(nonce,context,readers),
        wallet.installSwapWatch(nonce,context,readers)]);
      moved=true;
      const anchorMoved=await rejects(()=>wallet.stageSwapReady(tradeId,readers,'300'),/outside the verified chain/);
      const noReady=(await wallet.getSwapReady(tradeId))===null;
      moved=false;
      const [ready,repeated]=await Promise.all([wallet.stageSwapReady(watch.ownership.trade_id,readers,'300'),
        wallet.stageSwapReady(watch.ownership.trade_id,readers,'600')]);
      const event=JSON.parse(ready.event_json);
      const readyBound=event.author_pubkey===own.identity_pubkey&&event.message_type==='READY'&&
        event.payload.sender_role==='Participant'&&event.payload.trade_id===watch.ownership.trade_id&&
        event.payload.observation_start.every(anchor=>['first','second'].some(leg=>
          anchor.chain_profile===watch.ownership[leg].chain_profile&&anchor.height===watch[leg].height&&
          anchor.block_hash===watch[leg].block_hash));
      const {canonicalJson}=await import('/dist/canonical.js');
      const contactSame=canonicalJson(await wallet.getSwapContact(nonce))===canonicalJson(contact);
      const [outgoing,retry]=await Promise.all([wallet.prepareSwapReadyPrivate(tradeId),wallet.prepareSwapReadyPrivate(tradeId)]);
      const privateReady=JSON.parse(outgoing.outer_event_json);
      const unknown=await wallet.publishSwapReady(tradeId,readers,dropUrl);
      const sent=await wallet.publishSwapReady(tradeId,readers,relayUrl);
      const acknowledged=await wallet.publishSwapReady(tradeId,readers,relayUrl);
      const beforeReceive=(await wallet.getSwapPeerReady(tradeId))===null;
      const missingPeerReady=await rejects(()=>wallet.receiveSwapPeerFundingNotice(tradeId,relayUrl),/durable peer READY/);
      const received=await wallet.receiveSwapPeerReady(tradeId,relayUrl,{timeout_ms:1500});
      const receivedAgain=await wallet.receiveSwapPeerReady(tradeId,relayUrl,{timeout_ms:1000});
      const peer=await wallet.getSwapPeerReady(tradeId);
      const peerRepeat=await wallet.recordSwapPeerReady(tradeId,incoming);
      const conflict=await rejects(()=>wallet.recordSwapPeerReady(tradeId,conflicting),/conflicting/);
      const rejectedOwn=await rejects(()=>wallet.recordSwapPeerReady(tradeId,outgoing.outer_event_json),/invalid/);
      const readsBeforeWatch=reads;
      const unsignedNotice=await rejects(()=>wallet.stageSwapFundingNotice(tradeId,'300'),/signed funding/);
      const localLeg=watch.ownership.local_leg,chain=watch.ownership[localLeg].chain;
      const walletKey=(await wallet.getPublic())[chain];
      const fundingRequest={leg:localLeg,inputs:[{txid:'4e'.repeat(32),vout:'0',amount:
        String(BigInt(watch.ownership[localLeg].amount_sat)+100000n),script_pubkey:walletKey.script_pubkey}],
        change_script:walletKey.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',
        initiator_ready:JSON.parse(peer.inner_event_json),participant_ready:event};
      const ctx=JSON.stringify(context),request=JSON.stringify(fundingRequest);
      const template=JSON.parse(wasm.build_signet_funding_template(chain,ctx,request,walletKey.pubkey));
      const signed=JSON.parse(wasm.sign_signet_funding_template(new Uint8Array(32).fill(7),chain,ctx,request,template.unsigned_tx_hex));
      const {signed_tx_hex,wtxid,vsize}=signed;
      const firstChain=watch.ownership.first.chain;
      const peerSeed=new Uint8Array(32).fill(8), peerKey=JSON.parse(wasm.derive_browser_signet_wallet_public(peerSeed))[firstChain];
      const firstRequest=JSON.stringify({...fundingRequest,leg:'first',change_script:peerKey.script_pubkey,
        inputs:[{txid:'4f'.repeat(32),vout:'0',amount:String(BigInt(watch.ownership.first.amount_sat)+100000n),script_pubkey:peerKey.script_pubkey}]});
      const firstTemplate=JSON.parse(wasm.build_signet_funding_template(firstChain,ctx,firstRequest,peerKey.pubkey));
      firstFunding=JSON.parse(wasm.sign_signet_funding_template(peerSeed,firstChain,ctx,firstRequest,firstTemplate.unsigned_tx_hex));
      peerSeed.fill(0);
      const format='purity-signet-wallet-frozen-funding-v1',domain='Purity/SignetWallet/v1';
      const fields={wallet_id:wallet.id,template,funds_authorized:false,signing_authorized:false,broadcast_authorized:false};
      const encode=value=>new TextEncoder().encode(value);
      const master=await crypto.subtle.importKey('raw',unlock,'HKDF',false,['deriveKey']);
      const journalKey=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',
        salt:Uint8Array.from(wallet.id.match(/../g),part=>parseInt(part,16)),info:encode(domain+'/'+format)},
        master,{name:'AES-GCM',length:256},false,['encrypt']);
      const toHex=bytes=>Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
      const digest=toHex(await crypto.subtle.digest('SHA-256',encode(canonicalJson([tradeId,localLeg]))));
      const suffix=wallet.id+'/'+digest;
      const fixtureRows=await Promise.all([
        ['record/'+suffix,{format,...fields}],
        ['signed/'+suffix,{metadata:{...fields,format:'purity-signet-wallet-signed-funding-v1',wtxid,vsize,signed_at_utc:context.now_utc},
          context_json:ctx,request_json:request,signed_tx_hex}],
      ].map(async([slot,value])=>{
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const additionalData=encode(JSON.stringify([domain,format,wallet.id,backup.bitcoin_anchor,backup.purity_anchor,slot]));
        return [slot,{iv:toHex(iv),ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},journalKey,encode(JSON.stringify(value)))}];
      }));
      await new Promise((resolve,reject)=>{
        const open=indexedDB.open('purity-signet-wallet-v1');
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
          const db=open.result,tx=db.transaction('funding','readwrite');
          for(const [slot,row] of fixtureRows)tx.objectStore('funding').add(row,slot);
          tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>{db.close();reject(tx.error);};
        };
      });
      const unobservedNotice=await rejects(()=>wallet.stageSwapFundingNotice(tradeId,'300'),/healthy.*observation/);
      await wallet.observeSwapWatch(tradeId,readers);
      const cancelledNotice=await rejects(()=>wallet.stageSwapFundingNotice(tradeId,'300',AbortSignal.abort(Error('notice cancelled'))),/notice cancelled/);
      const noticeAbsent=(await wallet.getSwapFundingNotice(tradeId))===null;
      const unstagedPublication=await rejects(()=>wallet.publishSwapFundingNotice(tradeId,readers,dropUrl),/staged/);
      const [stagedNotice,duplicateNotice]=await Promise.all([
        wallet.stageSwapFundingNotice(tradeId,'300'),wallet.stageSwapFundingNotice(tradeId,'600'),
      ]);
      const openedNotice=JSON.parse(wasm.open_browser_peer_funding_notice(ctx,context.take.author_pubkey,
        stagedNotice.outbox.outer_event_json,'16'.padStart(64,'0'),context.now_utc));
      publishDrift=true;
      const driftRejected=await rejects(()=>wallet.publishSwapFundingNotice(tradeId,readers,dropUrl),/observation tip changed/);
      publishDrift=false;
      const beforeTransport=(await wallet.getSwapFundingNoticeDeliveries(tradeId)).length===0;
      const unknownFunding=await wallet.publishSwapFundingNotice(tradeId,readers,dropUrl);
      const sentFunding=await wallet.publishSwapFundingNotice(tradeId,readers,relayUrl);
      const duplicateFunding=await wallet.publishSwapFundingNotice(tradeId,readers,relayUrl);
      monitoring=true;failPurity=true;
      tips.bitcoin={...tips.bitcoin,height:'327024',tip_hash:'31'.repeat(32)};
      const partial=await wallet.observeSwapWatch(tradeId,readers);
      failPurity=false;replaced=true;
      tips.bitcoin={...tips.bitcoin,tip_hash:'32'.repeat(32)};
      const next=await wallet.observeSwapWatch(tradeId,readers);
      const pausedPublication=await rejects(()=>wallet.publishSwapFundingNotice(tradeId,readers,dropUrl),/healthy.*observation/);
      const beforeNotice=(await wallet.getSwapPeerFundingNotice(tradeId))===null&&next.first.funding==null;
      const payload={...first_notice.payload,trade_id:tradeId,agreement_id:watch.ownership.agreement_id,
        txid:firstFunding.txid,amount:watch.ownership.first.amount_sat,script_hash:watch.ownership.first.script_pubkey.slice(4),
        ready_events:[JSON.parse(peer.inner_event_json),event]};
      const signNotice=(changes={})=>{
        const {event_id,signature,...body}=first_notice;
        return wasm.sign_event(JSON.stringify({...body,author_pubkey:peerAuthor,created_at:context.now_utc,
          expires_at:String(Number(context.now_utc)+200),payload:{...payload,...changes}}),'02'.padStart(64,'0'),'00'.repeat(32),context.now_utc);
      };
      const peerAuthor=JSON.parse(peer.inner_event_json).author_pubkey;
      const notice=signNotice();
      const forged=JSON.stringify({...JSON.parse(notice),payload:{...payload,txid:'42'.repeat(32)}});
      const forgedNotice=await rejects(()=>wallet.recordSwapPeerFundingNotice(tradeId,forged),/invalid/);
      const wrongLeg=await rejects(()=>wallet.recordSwapPeerFundingNotice(tradeId,signNotice({leg:'second'})),/invalid/);
      const {exchangePrivatePublication}=await import('/dist/private-relay.js');
      const publishNotice=async(raw,nonceByte)=>{
        const outer=JSON.parse(wasm.seal_event(raw,JSON.stringify(context.order),'02'.padStart(64,'0'),
          JSON.stringify({nonce:nonceByte.repeat(32),entropy:'e2'.repeat(32),aux:'e3'.repeat(32)}),context.now_utc));
        const publication=JSON.stringify({type:'PUBLISH',request_id:outer.event_id,event:outer});
        const result=await exchangePrivatePublication({url:relayUrl,nostr:wasm,deadline:performance.now()+3000,request:outer.event_id,
          eventId:outer.event_id,publication,check:()=>{},validate:wasm.validate_relay_control,
          beforePublish:async()=>{},beforeSend:()=>{}});
        if(result.status!=='accepted')throw Error('funding notice fixture relay did not accept');
        return outer.event_id;
      };
      await publishNotice(signNotice({trade_id:'c4'.repeat(32),agreement_id:'c5'.repeat(32)}),'e0');
      const outerNoticeId=await publishNotice(notice,'e1');
      const fundingReceived=await wallet.receiveSwapPeerFundingNotice(tradeId,relayUrl,{timeout_ms:1000});
      await publishNotice(notice,'e4');
      const fundingRepeat=await wallet.receiveSwapPeerFundingNotice(tradeId,relayUrl,{timeout_ms:1000});
      const bound=await wallet.getSwapPeerFundingNotice(tradeId);
      const sameNotice=await wallet.recordSwapPeerFundingNotice(tradeId,notice);
      const conflictingNotice=await rejects(()=>wallet.recordSwapPeerFundingNotice(tradeId,signNotice({txid:'42'.repeat(32)})),/conflicting/);
      const stillUnbound=(await wallet.getSwapWatchObservations(tradeId)).first.funding==null;
      decoy=true;
      const decoyScan=(await wallet.observeSwapWatch(tradeId,readers)).first;
      decoy=false;
      const controller=new AbortController();
      const stream=wallet.watchSwap(tradeId,readers,{interval_ms:1000,signal:controller.signal});
      const {value:streamed}=await stream.next();
      controller.abort();
      const stopped=(await stream.next()).done===true;
      const fees={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'};
      const secondTerms=context.accept.payload.settlement.second;
      const redeemRequest=JSON.stringify({leg:'second',branch:'redeem',funding_txid:signed.txid,funding_vout:'0',...fees});
      const redeemTemplate=JSON.parse(wasm.build_swap_spend(ctx,redeemRequest));
      const keyIndex=context.take.payload.keysets.findIndex(keys=>keys.chain_profile===secondTerms.chain_profile);
      const takerKey=(30+2*keyIndex).toString(16).padStart(64,'0');
      const secondSignature=JSON.parse(wasm.sign_swap_spend(ctx,redeemRequest,redeemTemplate.unsigned_tx_hex,takerKey)).signature_hex;
      const lock=new Uint8Array(4);
      new DataView(lock.buffer).setUint32(0,Number(secondTerms.refund_locktime),true);
      const script='6382012088a820'+context.accept.payload.settlement.secret_hash+'8821'+secondTerms.redeem_pubkey+
        'ac6704'+toHex(lock)+'b17521'+secondTerms.refund_pubkey+'ac68';
      const push=value=>(value.length/2).toString(16).padStart(2,'0')+value;
      const sourceRaw=redeemTemplate.unsigned_tx_hex.slice(0,8)+'0001'+redeemTemplate.unsigned_tx_hex.slice(8,-8)+
        '04'+push(secondSignature)+push('07'.repeat(32))+'0101'+push(script)+'00000000';
      const sourceWtxid=wasm.signet_funding_mempool_wtxid(sourceRaw,redeemTemplate.txid);
      const assemblyTips=Object.fromEntries(Object.entries(tips).map(([name,tip])=>[name,{...tip,height:'327025',
        tip_hash:(name===firstChain?'66':'77').repeat(32),mtp:context.now_utc,
        sources:[publicSource?PUBLIC_SIGNET_MEMPOOL[name]:'https://node.example/v1/query']}]));
      let spendVisible=false, mismatch=false, firstUnavailable=false, lostPreflight=false, sends=0;
      let lostBroadcast=false, delayPublicPreflight=false;
      let observedFirstSpend=null, poolWitness=null, poolQueries=0;
      const assemblyReaders=Object.fromEntries(Object.entries(assemblyTips).map(([name,tip])=>{
        const first=name===firstChain, funding=first?firstFunding:signed, terms=watch.ownership[first?'first':'second'];
        const creation=watch[first?'first':'second'].block_hash;
        let redeemTransportActive=false;
        return [name,{
          async getVerifiedSnapshot(){return tip;},assertCurrentSnapshot(snapshot){if(snapshot!==tip)throw Error('wrong assembly tip');},
          async recheckVerifiedTip(snapshot){this.assertCurrentSnapshot(snapshot);},
          getVerifiedBlockHash(snapshot,height){this.assertCurrentSnapshot(snapshot);return height==='327023'?creation:tip.tip_hash;},
          getVerifiedWorkFrom(snapshot){this.assertCurrentSnapshot(snapshot);return '01'.repeat(32);},
          async discoverConfirmedScript(snapshot,script,start){
            this.assertCurrentSnapshot(snapshot);
            const spend=first?observedFirstSpend:spendVisible?{txid:redeemTemplate.txid,wtxid:sourceWtxid,height:tip.height,
              block_hash:tip.tip_hash,confirmations:'1'}:null;
            return {network:'signet',chain:name,tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,script_pubkey:script,
              funds_authorized:false,matches:[{txid:funding.txid,wtxid:funding.wtxid,vout:'0',amount_sat:terms.amount_sat,
                script_pubkey:script,creation_height:'327023',creation_block_hash:creation,confirmations:String(Number(tip.height)-327023+1),is_coinbase:false,
                chain_status:spend?'spent':'no_confirmed_spend',spend}]};
          },
          async getVerifiedTransaction(snapshot,height,txid,wtxid){
            this.assertCurrentSnapshot(snapshot);
            if(txid!==(first?funding.txid:redeemTemplate.txid)||wtxid!==(first?funding.wtxid:sourceWtxid))
              throw Error('wrong assembly transaction query');
            return {network:'signet',chain:name,height,block_hash:this.getVerifiedBlockHash(tip,height),tip_hash:tip.tip_hash,
              tip_height:tip.height,txid,wtxid:!first&&mismatch?'ab'.repeat(32):wtxid,
              tx_hex:first?funding.signed_tx_hex:sourceRaw,funds_authorized:false};
          },
          async getOutpointStatusHints(snapshot,txid,vout){
            if(redeemTransportActive)throw Error('Signet reader unavailable');
            this.assertCurrentSnapshot(snapshot);
            const utxo={amount_sat:terms.amount_sat,script_pubkey:terms.script_pubkey,confirmations:String(Number(tip.height)-327023+1),coinbase:false};
            return [{source:publicSource?'signet_public_outpoint_hint':'signet_core_outpoint_hint',
              endpoint:tip.sources[0],txid,vout,tip_hash:tip.tip_hash,tip_height:tip.height,mempool_sequence:publicSource?null:'2',
              chain_utxo:utxo,mempool_utxo:firstUnavailable?null:utxo,spending_txid:null,funds_authorized:false,broadcast_authorized:false}];
          },
          async preflightRedeem(snapshot,endpoint,request,save,signal,live){
            this.assertCurrentSnapshot(snapshot);
            const {raw,blocks,...identity}=request;
            if(!first||wasm.signet_funding_mempool_wtxid(raw,identity.txid)!==identity.wtxid)throw Error('wrong preflight bytes');
            const scope={...identity,endpoint,tip_hash:tip.tip_hash,tip_height:tip.height};
            redeemTransportActive=true;
            try{await save({...scope,chain:name,blocks});}finally{redeemTransportActive=false;}
            if(publicSource)live();
            sends++;
            if(lostPreflight)throw Error('fixture lost participant preflight reply');
            if(delayPublicPreflight){const now=Date.now;Date.now=()=>now()+20_000;}
            return {...scope,requested_blocks:blocks,source:publicSource?'signet_public_redeem_policy_hint':'signet_core_redeem_policy_hint',estimate:null,
              mempool_acceptance:'allowed',funds_authorized:false,broadcast_authorized:false};
          },
          async broadcastRedeem(snapshot,endpoint,request,save,signal,live){
            this.assertCurrentSnapshot(snapshot);
            const {raw,...identity}=request;
            if(!first||wasm.signet_funding_mempool_wtxid(raw,identity.txid)!==identity.wtxid)throw Error('wrong broadcast bytes');
            const scope={...identity,endpoint,tip_hash:tip.tip_hash,tip_height:tip.height};
            redeemTransportActive=true;
            try{await save({...scope,chain:name});}finally{redeemTransportActive=false;}
            if(publicSource)live();
            const pending=await wallet.getSwapParticipantRedeemBroadcast(tradeId);
            if(pending?.status!=='unknown'||pending.scope.wtxid!==identity.wtxid)throw Error('missing durable broadcast before send');
            sends++;
            if(lostBroadcast)throw Error('fixture lost participant broadcast reply');
            return {...scope,source:demoMempool?'signet_electrum_redeem_submission':publicSource?'signet_public_redeem_submission':'signet_core_redeem_submission',
              state:'accepted',funds_authorized:false,broadcast_authorized:false};
          },
          async getRedeemMempoolHint(snapshot,endpoint,txid){
            this.assertCurrentSnapshot(snapshot);
            if(!first||endpoint!==tip.sources[0])throw Error('wrong Participant observation scope');
            poolQueries++;
            return {source:publicSource?'signet_public_redeem_mempool_hint':'signet_core_redeem_mempool_hint',
              endpoint,txid,wtxid:poolWitness,tip_hash:tip.tip_hash,tip_height:tip.height,
              mempool_sequence:publicSource?null:'2',funds_authorized:false,broadcast_authorized:false};
          },
        }];
      }));
      const staged=await wallet.stageSwapRedeemSignature(tradeId,assemblyReaders[firstChain],fees,()=>true);
      await wallet.stageSwapAbort(tradeId,"PROTECTIVE_ONLY","300",()=>true);
      if(!(await wallet.getSwapTermination(tradeId)).paused)throw Error("missing participant termination pause");
      const assemble=()=>wallet.stageSwapParticipantRedeem(tradeId,assemblyReaders,fees.fee_sat);
      if (demoMempool) {
        const {PUBLIC_SIGNET_ELECTRUM} = await import('/dist/signet-electrum.js');
        for (const [name, reader] of Object.entries(assemblyReaders)) {
          reader.demoTrustElectrum = true;
          reader.electrumEndpoint = PUBLIC_SIGNET_ELECTRUM[name];
          assemblyTips[name].sources = [reader.electrumEndpoint];
        }
        const second = assemblyReaders[chain];
        assemblyTips[firstChain].height = '327023';
        assemblyTips[firstChain].tip_hash = watch.first.block_hash;
        assemblyTips[chain].height = '327026';
        let raw = null;
        second.getDemoMempoolSpend = async (_tip, contract, txid, vout) => {
          if (contract !== watch.ownership.second.script_pubkey || txid !== signed.txid || vout !== '0') throw Error('wrong mempool outpoint');
          return raw && {txid: redeemTemplate.txid, wtxid: wasm.signet_funding_mempool_wtxid(raw, redeemTemplate.txid), tx_hex: raw};
        };
        const absent = await rejects(assemble, /preimage/);
        raw = sourceRaw.replace(push('07'.repeat(32)), push('08'.repeat(32)));
        const wrongSecret = await rejects(assemble, /./);
        if (await wallet.getSwapParticipantRedeem(tradeId)) throw Error('unexpected candidate');
        raw = sourceRaw;
        assemblyTips[chain].height = '327025';
        const shallowFunding = await rejects(assemble, /confirmation threshold/);
        assemblyTips[chain].height = '327026';
        const candidate = await assemble();
        raw = null;
        const afterEviction = await assemble();
        const reader = assemblyReaders[firstChain], endpoint = PUBLIC_SIGNET_ELECTRUM[firstChain];
        const broadcast = approve => wallet.broadcastSwapParticipantRedeem(tradeId, reader, endpoint, null, approve);
        const declined = await broadcast(() => false);
        if (declined !== null || sends) throw Error('unexpected broadcast');
        const sent = await broadcast(request => request.scope.txid === candidate.txid && request.review.observed_spend.height === null);
        const cold = await Wallet.open(wallet.id, unlock, wasm);
        try {
          return {absent, wrongSecret, shallowFunding, observation: candidate.observed_spend, sends, status: sent?.status,
            retained: canonicalJson(await cold.getSwapParticipantRedeem(tradeId)) === canonicalJson(afterEviction)};
        } finally {cold.close();}
      }
      const blockedNoSpend=await rejects(assemble,/confirmed second-leg spend/);
      spendVisible=true;
      mismatch=true;
      const blockedProof=await rejects(assemble,/proof mismatch/);
      mismatch=false;
      firstUnavailable=true;
      const blockedFirst=await rejects(assemble,/available/);
      firstUnavailable=false;
      assemblyTips[firstChain].mtp=context.accept.payload.settlement.first.refund_locktime;
      const blockedRefundWindow=await rejects(assemble,/refund window reached/);
      assemblyTips[firstChain].mtp=context.now_utc;
      const originalAdd=IDBObjectStore.prototype.add;
      let rollback;
      try{
        IDBObjectStore.prototype.add=function(value,slot){
          if(typeof slot==='string'&&slot.startsWith('participant-redeem/'))throw Error('fixture participant write failed');
          return originalAdd.call(this,value,slot);
        };
        rollback=await rejects(assemble,/participant write failed/)&&await wallet.getSwapParticipantRedeem(tradeId)===null;
      }finally{IDBObjectStore.prototype.add=originalAdd;}
      const [participantRedeem,repeatRedeem]=await Promise.all([assemble(),assemble()]);
      spendVisible=false;
      const retained=await assemble();
      const redeemEndpoint=assemblyTips[firstChain].sources[0];
      const preflight=(approve,url=redeemEndpoint)=>wallet.preflightSwapParticipantRedeem(tradeId,assemblyReaders[firstChain],url,'6',approve);
      const broadcast=(id,approve,url=redeemEndpoint)=>wallet.broadcastSwapParticipantRedeem(tradeId,assemblyReaders[firstChain],url,id,approve);
      const {PUBLIC_SIGNET_ELECTRUM}=await import('/dist/signet-electrum.js');
      const electrum=PUBLIC_SIGNET_ELECTRUM[firstChain];
      const declinedElectrum=await broadcast(null,request=>{
        if(request.preflight_attempt_id!==null||request.scope.endpoint!==electrum||request.scope.wtxid!==participantRedeem.wtxid)
          throw Error('invalid Electrum Participant approval');
        return false;
      },electrum);
      if(declinedElectrum!==null||sends!==0)throw Error('refused Electrum Participant approval dispatched the candidate');
      const declined=await preflight(()=>false)===null&&sends===0;
      const approved=request=>request.scope.wtxid===participantRedeem.wtxid&&request.scope.endpoint===redeemEndpoint&&
        !Object.hasOwn(request.scope,'raw')&&request.review.funding_txid===firstFunding.txid;
      assemblyTips[firstChain].mtp=String(Number(context.accept.payload.settlement.first.refund_locktime)-1);
      const blockedHeadroom=await rejects(()=>preflight(approved),/refund headroom/);
      assemblyTips[firstChain].mtp=context.now_utc;
      const drift=await rejects(()=>preflight(()=>{firstUnavailable=true;return true;}),/available/);
      firstUnavailable=false;
      lostPreflight=true;
      const unknownRedeem=await preflight(approved);
      const blockedUnknown=await rejects(()=>broadcast(unknownRedeem.attempt_id,approved),/allowed preflight/);
      const reconcile=(attempt)=>wallet.reconcileSwapParticipantRedeem(tradeId,assemblyReaders[firstChain],undefined,attempt);
      const wrongChain=await rejects(()=>wallet.reconcileSwapParticipantRedeem(tradeId,assemblyReaders[chain]),/chain identity mismatch/);
      const preflightObservation=await reconcile(unknownRedeem.attempt_id);
      lostPreflight=false;
      delayPublicPreflight=publicSource;
      const allowedRedeem=await preflight(approved);
      delayPublicPreflight=false;
      const wrongEndpoint=await rejects(()=>broadcast(allowedRedeem.attempt_id,approved,'https://other.example/v1/query'),/allowed preflight/);
      const now=Date.now;
      let expiredPreflight;
      try{
        Date.now=()=>now()+31_000;
        expiredPreflight=await rejects(()=>broadcast(allowedRedeem.attempt_id,approved),/current allowed preflight/);
      }finally{Date.now=now;}
      if(publicSource)Date.now=()=>(Number(allowedRedeem.approval_deadline_utc)+1)*1000;
      let broadcastRollback;
      try{
        IDBObjectStore.prototype.add=function(value,slot){
          if(typeof slot==='string'&&slot.startsWith('participant-redeem-broadcast/'))throw Error('fixture participant broadcast write failed');
          return originalAdd.call(this,value,slot);
        };
        broadcastRollback=await rejects(()=>broadcast(allowedRedeem.attempt_id,approved),/broadcast write failed/)&&sends===2;
      }finally{IDBObjectStore.prototype.add=originalAdd;}
      lostBroadcast=publicSource;
      const [originalSubmission,blockedDuplicate]=await Promise.all([broadcast(allowedRedeem.attempt_id,approved),
        rejects(()=>broadcast(allowedRedeem.attempt_id,approved),/broadcast already recorded/)]);
      let submittedRedeem=originalSubmission, continuationRetained=true;
      if(publicSource){
        const prior=originalSubmission.attempt_id;
        const retry=()=>wallet.preflightSwapParticipantRedeemContinuation(tradeId,assemblyReaders[firstChain],redeemEndpoint,prior,'6',approved);
        const blockedBeforeObservation=await rejects(retry,/reconciliation/);
        const originalObservation=await reconcile(prior);
        const wrongPreflight=await rejects(()=>wallet.broadcastSwapParticipantRedeemContinuation(tradeId,assemblyReaders[firstChain],redeemEndpoint,prior,allowedRedeem.attempt_id,approved),/continuation preflight/);
        lostBroadcast=false;
        const retryPreflight=await retry();
        submittedRedeem=await wallet.broadcastSwapParticipantRedeemContinuation(tradeId,assemblyReaders[firstChain],redeemEndpoint,prior,retryPreflight.attempt_id,approved);
        const after=await wallet.getSwapParticipantRedeemBroadcasts(tradeId);
        continuationRetained=blockedBeforeObservation&&wrongPreflight&&originalObservation.mempool.status==='not_reported'&&
          originalSubmission.status==='unknown'&&retryPreflight.continuation_of===prior&&submittedRedeem.continuation_of===prior&&
          canonicalJson(after)===canonicalJson([originalSubmission,submittedRedeem])&&
          await rejects(retry,/continuation already recorded/);
      }
      const badAttempt=await rejects(()=>reconcile('79'.repeat(32)),/known disclosure attempt/);
      poolWitness=participantRedeem.wtxid;
      const matched=await reconcile(submittedRedeem.attempt_id);
      const participantTip=assemblyTips[firstChain];
      observedFirstSpend={txid:participantRedeem.txid,wtxid:'73'.repeat(32),height:participantTip.height,
        block_hash:participantTip.tip_hash,confirmations:'1'};
      const wrongWitness=await reconcile(submittedRedeem.attempt_id);
      observedFirstSpend={...observedFirstSpend,wtxid:participantRedeem.wtxid};
      const confirmed=await reconcile();
      participantTip.tip_hash='74'.repeat(32);
      observedFirstSpend=null;
      const reorged=await reconcile();
      const cold=await Wallet.open(wallet.id,unlock,wasm);
      try{
        const [restored]=await cold.listSwapWatches();
        const coldReady=await cold.getSwapReady(watch.ownership.trade_id);
        const coldOutgoing=await cold.prepareSwapReadyPrivate(tradeId),coldPeer=await cold.getSwapPeerReady(tradeId);
        const deliveries=await cold.getSwapReadyDeliveries(tradeId);
        const coldWatch=await cold.getSwapWatchObservations(tradeId);
        const watchLegs=Object.values(partial),nowLegs=Object.values(next);
        const btc=nowLegs.find(leg=>leg.chain==='bitcoin'),pur=nowLegs.find(leg=>leg.chain==='purity');
        const monitor=watchLegs.some(leg=>leg.chain==='purity'&&leg.pause.reason==='read_failed'&&leg.latest?.tip_hash==='22'.repeat(32))&&
          watchLegs.some(leg=>leg.chain==='bitcoin'&&leg.latest.tip_hash==='31'.repeat(32)&&leg.pause===null)&&
          btc.pause.reason==='chain_reorg'&&btc.latest.matches[0].spend.txid==='52'.repeat(32)&&
          btc.history[0].first_spend.txid==='51'.repeat(32)&&btc.history[0].first_spend.observed_tip_hash==='31'.repeat(32)&&
          pur.latest!==null&&pur.pause.reason==='read_failed'&&stopped&&canonicalJson(streamed)===canonicalJson(coldWatch);
        const boundWatch=coldWatch.first.funding;
        const restoredNotice=await cold.getSwapFundingNotice(tradeId);
        const fundingDeliveries=await cold.getSwapFundingNoticeDeliveries(tradeId);
        const localFundingTransport=unstagedPublication&&driftRejected&&beforeTransport&&pausedPublication&&unknownFunding.status==='unknown'&&
          sentFunding.status==='accepted'&&duplicateFunding.status==='already_acknowledged'&&fundingDeliveries.length===2&&
          fundingDeliveries.some(row=>row.request_id===unknownFunding.request_id&&row.status==='unknown')&&
          fundingDeliveries.some(row=>row.request_id===sentFunding.request_id&&row.status==='accepted')&&
          fundingDeliveries.every(row=>row.event_id===stagedNotice.outbox.action_id);
        const localNotice=unsignedNotice&&unobservedNotice&&cancelledNotice&&noticeAbsent&&canonicalJson(stagedNotice)===canonicalJson(duplicateNotice)&&
          canonicalJson(stagedNotice)===canonicalJson(restoredNotice)&&openedNotice.txid===template.txid&&
          openedNotice.inner_event_json===stagedNotice.inner_event_json&&openedNotice.outer_event_id===stagedNotice.outbox.action_id&&
          canonicalJson(await cold.stageSwapFundingNotice(tradeId,'300'))===canonicalJson(restoredNotice)&&
          stagedNotice.broadcast_authorized===false&&!Object.hasOwn(stagedNotice,'signed_tx_hex');
        const fundingMailbox=missingPeerReady&&fundingReceived.snapshot_complete&&fundingReceived.changed===1&&fundingReceived.received>=4&&
          fundingRepeat.snapshot_complete&&fundingRepeat.changed===0&&fundingRepeat.received>fundingReceived.received&&
          bound.outer_event_id===outerNoticeId&&bound.source.relay_url===relayUrl&&
          /^[0-9]+:[0-9]+$/.test(bound.source.cursor)&&/^[0-9a-f]{64}$/.test(bound.source.subscription_id);
        const fundingBinding=beforeNotice&&forgedNotice&&wrongLeg&&conflictingNotice&&stillUnbound&&
          decoyScan.funding==null&&decoyScan.latest.matches[0].txid==='42'.repeat(32)&&
          canonicalJson(bound)===canonicalJson(sameNotice)&&canonicalJson(bound)===canonicalJson(await cold.getSwapPeerFundingNotice(tradeId))&&
          boundWatch?.notice_event_id===bound.event_id&&boundWatch.first_output.txid===payload.txid&&
          boundWatch.first_output.spend.txid==='52'.repeat(32)&&coldWatch.first.pause.reason==='chain_reorg';
        const participantAssembly=blockedNoSpend&&blockedProof&&blockedFirst&&blockedRefundWindow&&rollback&&participantRedeem.txid===staged.txid&&
          participantRedeem.observed_spend.wtxid===sourceWtxid&&participantRedeem.broadcast_authorized===false&&
          !Object.hasOwn(participantRedeem,'signed_tx_hex')&&canonicalJson(participantRedeem)===canonicalJson(repeatRedeem)&&
          canonicalJson(participantRedeem)===canonicalJson(retained)&&
          canonicalJson(participantRedeem)===canonicalJson(await cold.getSwapParticipantRedeem(tradeId));
        const participantDispatch=declined&&blockedHeadroom&&drift&&blockedUnknown&&wrongEndpoint&&expiredPreflight&&
          broadcastRollback&&blockedDuplicate&&continuationRetained&&sends===(publicSource?5:3)&&
          unknownRedeem.status==='unknown'&&allowedRedeem.status==='allowed'&&submittedRedeem.status==='accepted'&&
          (await cold.getSwapParticipantRedeemPreflights(tradeId)).length===(publicSource?3:2)&&
          canonicalJson(submittedRedeem)===canonicalJson(await cold.getSwapParticipantRedeemBroadcast(tradeId));
        const participantReconciliation=wrongChain&&badAttempt&&poolQueries===(publicSource?3:2)&&preflightObservation.mempool.status==='not_reported'&&
          preflightObservation.mempool.attempt_id===unknownRedeem.attempt_id&&matched.mempool.status==='match'&&
          matched.mempool.mempool_sequence===(publicSource?null:'2')&&
          matched.latest.state==='no_confirmed_spend'&&wrongWitness.latest.state==='redeem_witness_mismatch'&&
          confirmed.latest.state==='redeem_confirmed'&&confirmed.first_confirmation.spend.wtxid===participantRedeem.wtxid&&
          reorged.latest.state==='no_confirmed_spend'&&reorged.first_confirmation.spend.block_hash===confirmed.latest.spend.block_hash&&
          reorged.first_confirmation_reorg.tip_hash===participantTip.tip_hash&&reorged.broadcast_authorized===false&&
          canonicalJson(reorged)===canonicalJson(await cold.getSwapParticipantRedeemReconciliation(tradeId));
        const recovery={packet:await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),watch,
          candidate:participantRedeem,history:reorged,attempt:submittedRedeem,...(publicSource?{originalAttempt:originalSubmission}:{})};
        return {recovery,participantAssembly,participantDispatch,participantReconciliation,localNotice,localFundingTransport,fundingBinding,fundingMailbox,badNonce,noWatch,anchorMoved,noReady,unqueried,unstable,rolledBack,derived:canonicalJson(publicKeys)===canonicalJson(own),
          reads:readsBeforeWatch,watch,same:JSON.stringify(watch)===JSON.stringify(duplicate),monitor,
          cold:JSON.stringify(restored)===JSON.stringify(watch),readyBound,
          readySame:ready.event_json===repeated.event_json&&ready.event_json===coldReady.event_json,
          readyFlags:ready.funds_authorized===false&&ready.broadcast_authorized===false,contactSame,rejectedOwn,conflict,
          outgoingBound:privateReady.message_type==='PRIVATE'&&outgoing.inner_event_id===ready.event_id&&
            privateReady.payload.recipient_mailbox===context.take.payload.contact.recipient_mailbox,
          outgoingSame:outgoing.outer_event_json===retry.outer_event_json&&outgoing.outer_event_json===coldOutgoing.outer_event_json,
          localReadyId:ready.event_id,outerId:outgoing.outer_event_id,
          localFundingId:stagedNotice.inner_event_id,outerFundingId:stagedNotice.outbox.action_id,
          transport:unknown.status==='unknown'&&sent.status==='accepted'&&acknowledged.status==='already_acknowledged'&&
            sent.event_id===outgoing.outer_event_id&&beforeReceive&&deliveries.length===2&&
            deliveries.some(row=>row.status==='unknown')&&deliveries.some(row=>row.status==='accepted'),
          mailbox:received.snapshot_complete&&received.changed===1&&received.received>=2&&receivedAgain.changed===0&&
            peer.source.relay_url===relayUrl&&/^[0-9]+:[0-9]+$/.test(peer.source.cursor)&&
            /^[0-9a-f]{64}$/.test(peer.source.subscription_id)&&canonicalJson(peer.source)===canonicalJson(coldPeer.source),
          peerSame:peer.inner_event_json===coldPeer.inner_event_json&&peer.inner_event_json===peerRepeat.inner_event_json&&
            peer.outer_event_id===JSON.parse(incoming).event_id,peerAuthor:JSON.parse(peer.inner_event_json).author_pubkey};
      }finally{cold.close();}
    }finally{wallet.close();}
  },{context,nonce,backup:{format,id,bitcoin_anchor,purity_anchor,iv:iv.toString('hex'),ciphertext},own,contact,incoming,conflicting,relayUrl,dropUrl,first_notice,publicSource,demoMempool});
  if (demoMempool) {
    expect(result).toMatchObject({absent: true, wrongSecret: true, shallowFunding: true, sends: 1, status: 'accepted', retained: true,
      observation: {height: null, block_hash: null, confirmations: '0'}});
    return;
  }
  expect(result).toMatchObject({badNonce:true,noWatch:true,anchorMoved:true,noReady:true,unqueried:true,unstable:true,rolledBack:true,
    derived:true,reads:12,same:true,cold:true,transport:true,mailbox:true,monitor:true,fundingBinding:true,fundingMailbox:true,localNotice:true,
    localFundingTransport:true,participantAssembly:true,participantDispatch:true,participantReconciliation:true,
    readyBound:true,readySame:true,readyFlags:true,
    contactSame:true,rejectedOwn:true,conflict:true,outgoingBound:true,outgoingSame:true,peerSame:true,peerAuthor:initiator_ready.author_pubkey,
    watch:{format:'purity-signet-swap-watch-v1',ownership:{role:'Participant',trade_id:context.accept.payload.trade_id},
      first:{height:'327023'},second:{height:'327023'},funds_authorized:false,broadcast_authorized:false}});
  expect(dropped).toBe(2);
  const successor = await verifyRedeemRecovery(browser,result.recovery,true);
  await testInfo.attach('signet-redeem-recovery-successor',{
    body:JSON.stringify({role:'Participant',...successor}),
    contentType:'application/json',
  });
  {
    const snapshot=(await fetchPage(relayUrl,{message_types:['PRIVATE'],mailboxes:[context.take.payload.contact.recipient_mailbox]},{now:anchor+1})).events.map(v=>v.event);
    const delivery=snapshot.filter(event=>event.event_id===result.outerId);
    expect(delivery).toHaveLength(1);
    expect((await independentlyOpen(delivery[0],'16'.padStart(64,'0'))).event_id).toBe(result.localReadyId);
    const fundingDelivery=snapshot.filter(event=>event.event_id===result.outerFundingId);
    expect(fundingDelivery).toHaveLength(1);
    expect((await independentlyOpen(fundingDelivery[0],'16'.padStart(64,'0'))).event_id).toBe(result.localFundingId);
  }
  }finally{
    if(drop){for(const socket of drop.clients)socket.terminate();await new Promise(resolve=>drop.close(resolve));}
  }
});

test('Signet vault commits an encrypted seed and reopens the same identity after reload',async({page})=>{
  await loadTradingPage(page);
  const created=await page.evaluate(async()=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const unlock=new Uint8Array(32).fill(17);
    const wallet=await Wallet.create(unlock,wasm);
    try{
      const identity=await wallet.getPublic();
      const wrong=await Wallet.open(wallet.id,new Uint8Array(32).fill(18),wasm).then(()=>false,()=>true);
      const row=await new Promise((resolve,reject)=>{
        const open=indexedDB.open('purity-signet-wallet-v1');
        open.onerror=reject;
        open.onsuccess=()=>{
          const db=open.result,tx=db.transaction('vaults'),q=tx.objectStore('vaults').get(wallet.id);
          tx.oncomplete=()=>{db.close();resolve(q.result);};
          tx.onabort=()=>{db.close();reject(tx.error);};
        };
      });
      const stored=JSON.stringify(row);
      const onlyCipher=Object.keys(row).sort().join()==='bitcoin_anchor,ciphertext,format,id,iv,purity_anchor'&&
        /^[0-9a-f]{96}$/.test(row.ciphertext)&&/^[0-9a-f]{24}$/.test(row.iv)&&
        row.bitcoin_anchor===identity.bitcoin.activation_block_hash&&row.purity_anchor===identity.purity.activation_block_hash&&
        !stored.includes(identity.bitcoin.pubkey)&&!stored.includes(identity.purity.pubkey)&&!stored.includes('11'.repeat(32));
      return {id:wallet.id,identity,wrong,onlyCipher,untouched:unlock.every(n=>n===17),list:await Wallet.list()};
    }finally{wallet.close();}
  });
  expect(created).toMatchObject({wrong:true,onlyCipher:true,untouched:true,list:[created.id]});
  expect(created.identity).toMatchObject({network:'signet',funds_authorized:false,signing_authorized:false,broadcast_authorized:false});
  await page.reload();
  const reopened=await page.evaluate(async id=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const wallet=await Wallet.open(id,new Uint8Array(32).fill(17),wasm);
    const identity=await wallet.getPublic();
    let release,locked;
    const ready=new Promise(resolve=>{locked=resolve;});
    const wait=new Promise(resolve=>{release=resolve;});
    const lock=navigator.locks.request('Purity/SignetWallet/v1/'+id,async()=>{locked();await wait;});
    await ready;
    const pending=wallet.getPublic().then(()=>false,()=>true);
    wallet.close();
    release();
    await lock;
    return {identity,blockedAfterClose:await pending};
  },created.id);
  expect(reopened).toEqual({identity:created.identity,blockedAfterClose:true});
});

test('Signet funding journal upgrades the original seed vault in place',async({page})=>{
  await loadTradingPage(page);
  const result=await page.evaluate(async()=>{
    const [{BrowserSignetWallet:Wallet},{deriveSignetWalletPublic},wasm]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/dist/signet-wallet.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const seed=new Uint8Array(32).fill(61),unlock=new Uint8Array(32).fill(62);
    const identity=deriveSignetWalletPublic(seed,wasm);
    const domain='Purity/SignetWallet/v1',format='purity-signet-wallet-v1',id='3f'.repeat(32);
    const encode=value=>new TextEncoder().encode(value);
    const toHex=values=>Array.from(values,n=>n.toString(16).padStart(2,'0')).join('');
    const bitcoin_anchor=identity.bitcoin.activation_block_hash,purity_anchor=identity.purity.activation_block_hash;
    const iv=new Uint8Array(12).fill(64);
    const root=await crypto.subtle.importKey('raw',unlock,'HKDF',false,['deriveKey']);
    const key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:new Uint8Array(32).fill(63),
      info:encode(domain+'/'+format)},root,{name:'AES-GCM',length:256},false,['encrypt']);
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,
      additionalData:encode(JSON.stringify([domain,format,id,bitcoin_anchor,purity_anchor]))},key,seed);
    seed.fill(0);
    await new Promise((resolve,reject)=>{
      const open=indexedDB.open(format,1);
      open.onupgradeneeded=()=>open.result.createObjectStore('vaults').add(
        {format,id,bitcoin_anchor,purity_anchor,iv:toHex(iv),ciphertext:toHex(new Uint8Array(ciphertext))},id);
      open.onerror=()=>reject(open.error);
      open.onsuccess=()=>{open.result.close();resolve();};
    });
    const wallet=await Wallet.open(id,unlock,wasm);
    try{
      return {identity:JSON.stringify(await wallet.getPublic())===JSON.stringify(identity),
        records:await wallet.listFrozenFunding(),ids:await Wallet.list(),id};
    }finally{wallet.close();}
  });
  expect(result).toEqual({identity:true,records:[],ids:[result.id],id:'3f'.repeat(32)});
});

test('Signet backup restores the same identity in an empty browser context under a different unlock key',async({page,browser})=>{
  await loadTradingPage(page);
  const saved=await page.evaluate(async()=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const wallet=await Wallet.create(new Uint8Array(32).fill(21),wasm);
    try{
      const key=new Uint8Array(32).fill(37);
      const backup=await wallet.exportBackup(key);
      const next=await wallet.exportBackup(key);
      const distinct=backup.iv!==next.iv&&backup.ciphertext!==next.ciphertext;
      return {id:wallet.id,identity:await wallet.getPublic(),backup,distinct};
    }finally{wallet.close();}
  });
  expect(saved.distinct).toBe(true);
  expect(saved.backup.format).toBe('purity-signet-wallet-backup-v1');
  const {format,id,bitcoin_anchor,purity_anchor,iv,ciphertext}=saved.backup;
  const domain='Purity/SignetWallet/v1',raw=Buffer.from(ciphertext,'hex');
  const derived=hkdfSync('sha256',Buffer.alloc(32,37),Buffer.from(id,'hex'),domain+'/'+format,32);
  try{
    const decrypt=createDecipheriv('aes-256-gcm',Buffer.from(derived),Buffer.from(iv,'hex'));
    decrypt.setAAD(Buffer.from(JSON.stringify([domain,format,id,bitcoin_anchor,purity_anchor])));
    decrypt.setAuthTag(raw.subarray(-16));
    const plaintext=decrypt.update(raw.subarray(0,-16));
    try{expect(plaintext.length+decrypt.final().length).toBe(32);}
    finally{plaintext.fill(0);}
  }finally{new Uint8Array(derived).fill(0);}
  const other=await browser.newContext();
  try{
    const target=await other.newPage();
    await loadTradingPage(target);
    const restored=await target.evaluate(async ({id,backup})=>{
      const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
        import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
      ]);
      await wasm.default();
      const key=new Uint8Array(32).fill(37),unlock=new Uint8Array(32).fill(46);
      const rejected=promise=>promise.then(()=>false,()=>true);
      const empty=(await Wallet.list()).length===0;
      const wrong=await rejected(Wallet.restore(backup,new Uint8Array(32).fill(38),unlock,wasm));
      const flipped={...backup,ciphertext:(backup.ciphertext[0]==='0'?'1':'0')+backup.ciphertext.slice(1)};
      const modified=await rejected(Wallet.restore(flipped,key,unlock,wasm));
      const foreign=await rejected(Wallet.restore({...backup,format:'purity-local-wallet-v1'},key,unlock,wasm));
      const swapped=await rejected(Wallet.restore({...backup,bitcoin_anchor:backup.purity_anchor,purity_anchor:backup.bitcoin_anchor},key,unlock,wasm));
      const unwritten=(await Wallet.list()).length===0;
      const racers=await Promise.allSettled([Wallet.restore(backup,key,unlock,wasm),Wallet.restore(backup,key,unlock,wasm)]);
      const passed=racers.filter(result=>result.status==='fulfilled');
      const wallet=passed[0].value;
      const identity=await wallet.getPublic();
      wallet.close();
      const originalKey=await rejected(Wallet.open(id,new Uint8Array(32).fill(21),wasm));
      return {identity,empty,wrong,modified,foreign,swapped,unwritten,originalKey,one:passed.length===1,list:await Wallet.list()};
    },saved);
    expect(restored).toEqual({identity:saved.identity,empty:true,wrong:true,modified:true,foreign:true,swapped:true,
      unwritten:true,originalKey:true,one:true,list:[saved.id]});
    await target.reload();
    const cold=await target.evaluate(async id=>{
      const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
        import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
      ]);
      await wasm.default();
      const wallet=await Wallet.open(id,new Uint8Array(32).fill(46),wasm);
      try{return await wallet.getPublic();}finally{wallet.close();}
    },saved.id);
    expect(cold).toEqual(saved.identity);
  }finally{await other.close();}
});

test('Signet UI downloads an encrypted backup and restores it in an empty context',async({page,browser})=>{
  await loadTradingPage(page);
  const panel='Public Signet wallet';
  await page.getByText(panel,{exact:true}).click();
  const retained='I have stored these Signet keys separately';
  const unlock='Signet Unlock Key',backup='Signet Backup Key';
  const statusName='Signet Wallet Status';
  await page.getByLabel(unlock,{exact:true}).fill('31'.repeat(32));
  await page.getByLabel(retained).check();
  await page.getByRole('button',{name:'Create Signet Wallet',exact:true}).press('Enter');
  await expect(page.getByRole('status',{name:statusName,exact:true})).toContainText('Signet wallet unlocked');
  const ids=await Promise.all(['bitcoin','purity'].map(chain=>page.locator('#signet-wallet-'+chain+'-address').textContent()));
  await page.getByLabel(backup,{exact:true}).fill('62'.repeat(32));
  await page.getByLabel(retained).check();
  const file=await captureBrowserDownload(page,()=>page.getByRole('button',{name:'Download Signet Encrypted Backup',exact:true}).press('Enter'));
  expect(file.suggestedFilename).toMatch(/^purity-signet-wallet-[0-9a-f]{64}\.json$/);
  expect(JSON.parse(await readFile(file.path,'utf8')).format).toBe('purity-signet-wallet-backup-v1');
  await expect(page.getByLabel(backup,{exact:true})).toHaveValue('');
  const other=await browser.newContext();
  try{
    const target=await other.newPage();
    await loadTradingPage(target);
    await target.getByText(panel,{exact:true}).click();
    const status=target.getByRole('status',{name:statusName,exact:true});
    await expect(target.getByLabel('Local Signet Wallet',{exact:true}).locator('option')).toHaveCount(1);
    await target.getByLabel(unlock,{exact:true}).fill('53'.repeat(32));
    await target.getByLabel(backup,{exact:true}).fill('62'.repeat(32));
    await target.getByLabel('Encrypted Signet backup file',{exact:true}).setInputFiles(file.path);
    await target.getByLabel(retained).check();
    await target.getByRole('button',{name:'Restore Signet Wallet',exact:true}).press('Enter');
    await expect(status).toContainText('Signet wallet recovered and unlocked');
    await expect(target.getByLabel(unlock,{exact:true})).toHaveValue('');
    await expect(target.getByLabel(backup,{exact:true})).toHaveValue('');
    await target.reload();
    await target.getByText(panel,{exact:true}).click();
    await target.getByLabel(unlock,{exact:true}).fill('53'.repeat(32));
    const open=target.getByRole('button',{name:'Unlock Signet Wallet',exact:true});
    await expect(open).toBeEnabled();
    await open.press('Enter');
    await expect(status).toContainText('Signet wallet unlocked');
    for(const [i,chain] of ['bitcoin','purity'].entries())await expect(target.locator('#signet-wallet-'+chain+'-address')).toHaveText(ids[i]);
  }finally{await other.close();}
});

test('Signet trading page downloads a journal recovery file and restores it read-only',async({page,browser})=>{
  await loadTradingPage(page);
  const panel='Public Signet wallet', unlock='Signet Unlock Key', backup='Signet Backup Key';
  const retained='I have stored these Signet keys separately';
  const downloadName='Download Signet trade recovery bundle', restoreName='Restore Signet transaction log';
  const exact={exact:true};
  await page.getByText(panel,exact).click();
  await expect(page.getByRole('button',{name:downloadName,...exact})).toHaveCount(1,{timeout:2000});
  await page.getByLabel(unlock,exact).fill('56'.repeat(32));
  await page.getByLabel(retained,exact).check();
  await page.getByRole('button',{name:'Create Signet Wallet',...exact}).press('Enter');
  const sourceStatus=page.getByRole('status',{name:'Signet Wallet Status',...exact});
  await expect(sourceStatus).toContainText('Signet wallet unlocked');
  const addresses=await Promise.all(['bitcoin','purity'].map(chain=>page.locator('#signet-wallet-'+chain+'-address').textContent()));
  await page.getByLabel(backup,exact).fill('57'.repeat(32));
  await page.getByLabel(retained,exact).check();
  const file=await captureBrowserDownload(page,()=>page.getByRole('button',{name:downloadName,...exact}).press('Enter'));
  expect(file.suggestedFilename).toMatch(/^purity-signet-recovery-[0-9a-f]{64}\.json$/);
  const packet=JSON.parse(await readFile(file.path,'utf8'));
  expect(packet.format).toBe('purity-signet-wallet-recovery-v1');
  await expect(page.getByLabel(backup,exact)).toHaveValue('');
  const clean=await browser.newContext();
  try{
    const target=await clean.newPage();
    await loadTradingPage(target);
    await target.getByText(panel,exact).click();
    const status=target.getByRole('status',{name:'Signet Wallet Status',...exact});
    const restore=target.getByRole('button',{name:restoreName,...exact});
    const fileInput=target.getByLabel('Signet trade recovery bundle',exact);
    const select=target.getByLabel('Local Signet Wallet',exact);
    const fillKeys=async(key)=>{
      await target.getByLabel(unlock,exact).fill('58'.repeat(32));
      await target.getByLabel(backup,exact).fill(key.repeat(32));
      await target.getByLabel(retained,exact).check();
    };
    await expect(select.locator('option')).toHaveCount(1);
    await fillKeys('57');
    await fileInput.evaluate(async input=>{
      const {maxSignetRecoveryFileBytes}=await import('/dist/signet-wallet-vault.js');
      const files=new DataTransfer();
      files.items.add(new File([new Uint8Array(maxSignetRecoveryFileBytes+1)],'oversized.json',{type:'application/json'}));
      input.files=files.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await expect(restore).toBeDisabled();
    await fileInput.setInputFiles(file.path);
    await fillKeys('59');
    await restore.press('Enter');
    await expect(status).toContainText('Could not recover Signet swap records');
    await expect(select.locator('option')).toHaveCount(1);
    await expect(target.getByLabel(unlock,exact)).toHaveValue('');
    await expect(target.getByLabel(backup,exact)).toHaveValue('');
    await expect(fileInput).toHaveValue('');
    await target.getByLabel('Encrypted Signet backup file',exact).setInputFiles(file.path);
    await fillKeys('57');
    await target.getByRole('button',{name:'Restore Signet Wallet',...exact}).press('Enter');
    await expect(status).toContainText('Could not restore Signet wallet');
    await expect(select.locator('option')).toHaveCount(1);
    await target.evaluate(()=>{
      const read=File.prototype.text;
      File.prototype.text=function(){
        File.prototype.text=read;
        return new Promise((resolve,reject)=>{
          window.finishSignetRecoveryRead=()=>read.call(this).then(resolve,reject);
        });
      };
    });
    await fileInput.setInputFiles(file.path);
    await fillKeys('57');
    await restore.press('Enter');
    await expect.poll(()=>target.evaluate(()=>typeof window.finishSignetRecoveryRead)).toBe('function');
    await target.getByRole('button',{name:'Lock Signet Wallet',...exact}).press('Enter');
    await target.evaluate(()=>window.finishSignetRecoveryRead());
    await expect(target.getByLabel(unlock,exact)).toBeFocused();
    await expect(select.locator('option')).toHaveCount(1);
    await fileInput.setInputFiles(file.path);
    await fillKeys('57');
    await restore.press('Enter');
    await expect(status).toContainText('Signet transaction log restored. This recovery copy can read records and check on-chain status. ');
    for(const [index,chain] of ['bitcoin','purity'].entries())
      await expect(target.locator('#signet-wallet-'+chain+'-address')).toHaveText(addresses[index]);
    await target.reload();
    await target.getByText(panel,exact).click();
    await target.getByLabel(unlock,exact).fill('58'.repeat(32));
    const unlockButton=target.getByRole('button',{name:'Unlock Signet Wallet',...exact});
    await expect(unlockButton).toBeEnabled();
    await unlockButton.press('Enter');
    await expect(status).toContainText('This recovery copy can read records and check on-chain status');
    await target.getByRole('button',{name:'Read Signet Refund Transactions',...exact}).press('Enter');
    await expect(target.getByRole('status',{name:'Signet Refund Status',...exact})).toContainText('no signed funds');
    await expect(target.getByRole('button',{name:'Reconcile Signet Refund (restored copy)',...exact})).toBeDisabled();
    await target.getByLabel(backup,exact).fill('57'.repeat(32));
    await target.getByLabel(retained,exact).check();
    await expect(target.getByRole('button',{name:'Download Signet Encrypted Backup',...exact})).toBeDisabled();
    await expect(target.getByRole('button',{name:downloadName,...exact})).toBeEnabled();
    const trade='6a'.repeat(32),endpoint='https://purity.example/v1/query';
    await target.evaluate(async ({trade,endpoint})=>{
      const {BrowserSignetWallet:Wallet}=await import('/dist/signet-wallet-vault.js');
      const {BrowserSignetReader:Reader}=await import('/dist/signet-reader.js');
      let review=null, imported=false;
      const candidate={trade_id:trade,chain:'purity',funding_txid:'a1'.repeat(32),txid:'a2'.repeat(32),wtxid:'a3'.repeat(32),
        refund_script:'0014'+'a4'.repeat(20),net_amount_sat:'38800',fee_sat:'1200',mtp:'1700000001',refund_locktime:'1700000000',
        tip_hash:'a5'.repeat(32),funds_authorized:false,broadcast_authorized:false};
      const preflightId='a6'.repeat(32), broadcastId='a7'.repeat(32),retryPreflightId='a9'.repeat(32),rows=[];
      const approveRefund=(approve,signal,operation)=>approve({...candidate,operation,endpoint,recovery_only:true,
        approval_deadline_utc:String(Math.floor(Date.now()/1000)+25)},signal);
      window.setImportedRefundHistory=()=>{imported=true;};
      Wallet.prototype.listSwapWatches=async()=>[{ownership:{trade_id:trade,local_leg:'first',first:{chain:'purity'}}}];
      Wallet.prototype.listSignedFunding=async()=>[{template:{trade_id:trade,leg:'first',chain:'purity'}}];
      Wallet.prototype.getSwapRefundCandidate=async(id,fee)=>id===trade&&fee==='1200'?candidate:null;
      Wallet.prototype.getSwapRefundSubmissions=async()=>imported?
        [{...candidate,endpoint,kind:'preflight',status:'allowed',attempt_id:'a8'.repeat(32)}]:[];
      Wallet.prototype.getRecoveredRefundSubmissions=async()=>rows;
      Wallet.prototype.preflightRecoveredRefund=async function(id,reader,height,fee,url,blocks,approve,signal){
        if(!this.recoveryOnly||id!==trade||!(reader instanceof Reader)||height!=='327125'||fee!=='1200'||url!==endpoint||
            blocks!=='6'||signal.aborted||!imported)throw Error('wrong recovered preflight scope');
        if(!await approveRefund(approve,signal,'PREFLIGHT_SIGNET_REFUND'))return null;
        const row={...candidate,endpoint,kind:'preflight',status:'allowed',attempt_id:preflightId,recovery_only:true};
        rows.push(row);
        return row;
      };
      Wallet.prototype.broadcastRecoveredRefund=async function(id,reader,height,fee,url,parent,approve,signal){
        if(!this.recoveryOnly||id!==trade||!(reader instanceof Reader)||height!=='327125'||fee!=='1200'||url!==endpoint||
            parent!==preflightId||signal.aborted||!imported)throw Error('wrong recovered broadcast scope');
        if(!await approveRefund(approve,signal,'BROADCAST_SIGNET_REFUND'))return null;
        const row={...candidate,endpoint,kind:'broadcast',status:'unknown',attempt_id:broadcastId,recovery_only:true};
        rows.push(row);
        return row;
      };
      Wallet.prototype.preflightRecoveredRefundRetry=async function(id,reader,parent,blocks,approve,signal){
        if(!this.recoveryOnly||id!==trade||!(reader instanceof Reader)||parent!==broadcastId||blocks!=='6'||signal.aborted)
          throw Error('wrong recovered retry preflight scope');
        if(!await approveRefund(approve,signal,'PREFLIGHT_SIGNET_REFUND'))return null;
        const row={...candidate,endpoint,kind:'preflight',status:'allowed',attempt_id:retryPreflightId,
          retry_of:parent,recovery_only:true};
        rows.push(row);
        return row;
      };
      Wallet.prototype.broadcastRecoveredRefundRetry=async function(id,reader,parent,preflight,approve,signal){
        if(!this.recoveryOnly||id!==trade||!(reader instanceof Reader)||parent!==broadcastId||preflight!==retryPreflightId||signal.aborted)
          throw Error('wrong recovered retry broadcast scope');
        if(!await approveRefund(approve,signal,'BROADCAST_SIGNET_REFUND'))return null;
        const row={...candidate,endpoint,kind:'broadcast',status:'accepted',attempt_id:'aa'.repeat(32),retry_of:parent,recovery_only:true};
        rows.push(row);
        return row;
      };
      Wallet.prototype.getSwapRefundReconciliation=async()=>({latest:{state:'unknown',tip_height:'327124'}});
      Wallet.prototype.getRecoveredRefundReview=async()=>review;
      Wallet.prototype.reviewRecoveredRefund=async function(id,reader,signal,attempt){
        if(!this.recoveryOnly||id!==trade||!(reader instanceof Reader)||signal.aborted)
          throw Error('wrong recovered refund review scope');
        if(attempt){
          if(attempt!==broadcastId)throw Error('wrong recovered refund attempt selected');
          return review={latest:{state:'unknown',tip_height:'327126'},mempool:{latest:{status:'not_reported',attempt_id:attempt}}};
        }
        return review={latest:{state:'refund_confirmed',tip_height:'327126'},funds_authorized:false,broadcast_authorized:false};
      };
    },{trade,endpoint});
    await target.getByText('Public Signet chain monitoring',exact).click();
    await target.getByRole('button',{name:'Save Signet monitoring settings',...exact}).click();
    await target.getByRole('button',{name:'Read Signet Refund Transactions',...exact}).press('Enter');
    await target.locator('#signet-wallet-refund-trade').selectOption(trade);
    const refundButton=name=>target.getByRole('button',{name,...exact});
    const refundStatus=target.getByRole('status',{name:'Signet Refund Status',...exact});
    for(const [key,value] of Object.entries({height:'327125',fee:'1200',endpoint}))
      await target.locator('#signet-wallet-refund-'+key).fill(value);
    await target.evaluate(()=>window.setImportedRefundHistory());
    await refundButton('Read Signet Refund Record').press('Enter');
    const observed=target.locator('#signet-wallet-refund-observation');
    await expect(observed).toContainText('Imported historical observation · Height 327124');
    await expect(target.locator('#signet-wallet-refund-preflight-id option')).toHaveCount(1);
    const preflight=refundButton('Preflight Signet Refund'),send=refundButton('Broadcast Signet Refund');
    await expect(refundButton('Sign Signet Refund')).toBeDisabled();
    await expect(send).toBeDisabled();
    const decide=async(title,approved)=>{
      const modal=target.getByRole('dialog',{name:title,...exact});
      await expect(modal).toContainText('Restored copy');
      await modal.getByRole('button',{name:approved?'Approve '+title:'Decline',...exact}).click();
    };
    await expect(preflight).toBeEnabled();
    await preflight.press('Enter');
    await decide('Disclosure of Signet refunds for pre-screening',false);
    await expect(refundStatus).toContainText('Declined or cancelled');
    await expect(preflight).toBeFocused();
    await expect(send).toBeDisabled();
    await preflight.press('Enter');
    await decide('Disclosure of Signet refunds for pre-screening',true);
    await expect(refundStatus).toContainText('Preflight passed');
    await send.press('Enter');
    await decide('Broadcast Signet Refund',false);
    await expect(refundStatus).toContainText('Declined or cancelled');
    await expect(send).toBeFocused();
    await send.press('Enter');
    await decide('Broadcast Signet Refund',true);
    await expect(refundStatus).toContainText('Sending outcome unknown');
    const history=target.locator('#signet-wallet-refund-history');
    await expect(history).toContainText('Restored copy · Broadcast · Result unknown');
    await expect(send).toBeDisabled();
    await expect(preflight).toBeDisabled();
    await refundButton('Read Signet Refund Record').press('Enter');
    await expect(history).toContainText('Imported history · Preflight · Preflight passed');
    await expect(target.locator('#signet-wallet-refund-preflight-id option')).toHaveCount(2);
    await expect(preflight).toBeDisabled();
    const reviewButton=refundButton('Reconcile Signet Refund (restored copy)');
    const retryPreflight=refundButton('Preflight Signet Refund Retry'),retryBroadcast=refundButton('Broadcast Signet Refund Retry');
    const attempt=target.locator('#signet-wallet-refund-attempt');
    await expect(attempt).toBeEnabled();
    await attempt.selectOption('a7'.repeat(32));
    await expect(retryPreflight).toBeDisabled();
    await reviewButton.press('Enter');
    await expect(observed).toContainText('Original node has not reported the refund');
    await expect(retryPreflight).toBeEnabled();
    await expect(retryBroadcast).toBeDisabled();
    await retryPreflight.press('Enter');
    await decide('Disclosure of Signet refunds for pre-screening',false);
    await expect(refundStatus).toContainText('Declined or cancelled');
    await expect(retryPreflight).toBeFocused();
    await retryPreflight.press('Enter');
    await decide('Disclosure of Signet refunds for pre-screening',true);
    await expect(retryBroadcast).toBeEnabled();
    await retryBroadcast.press('Enter');
    await decide('Broadcast Signet Refund',false);
    await expect(refundStatus).toContainText('Declined or cancelled');
    await expect(retryBroadcast).toBeFocused();
    await retryBroadcast.press('Enter');
    await decide('Broadcast Signet Refund',true);
    await expect(history).toContainText('Restored copy · Broadcast · Node reported receipt');
    await expect(retryPreflight).toBeDisabled();
    await expect(retryBroadcast).toBeDisabled();
    await attempt.selectOption('');
    await reviewButton.press('Enter');
    await expect(observed).toContainText('Post-recovery chain observation · Height 327126');
    await expect(send).toBeDisabled();
  }finally{await clean.close();}
});

for(const participant of [false,true])test(participant?'Signet trading page routes Participant redemption and restores its own observations':
  'Signet trading page separates first redeem approvals and shows verified confirmation',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await loadTradingPage(page);
  const initiatorId='a9'.repeat(32),participantId='ff'.repeat(32),trade=participant?participantId:initiatorId;
  const bitcoinEndpoint='https://bitcoin.example/v1/query',purityEndpoint='https://purity.example/v1/query';
  const chain=participant?'purity':'bitcoin',endpoint=participant?purityEndpoint:bitcoinEndpoint;
  const policy={first:{},second:{},second_fee_budget:'1000'};
  await page.evaluate(async({trade,chain,endpoint,policy,participant,initiatorId,participantId})=>{
    const {BrowserSignetWallet:Wallet}=await import('/dist/signet-wallet-vault.js');
    const {BrowserSignetReader:Reader}=await import('/dist/signet-reader.js');
    const common={trade_id:trade,chain,leg:participant?'first':'second',funding_txid:'a1'.repeat(32),fee_sat:'1000',net_amount_sat:'9000',
      payout_script:'0014'+'a2'.repeat(20),txid:'a3'.repeat(32),wtxid:'a4'.repeat(32),tip_hash:'a5'.repeat(32),
      funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false};
    const review={...common,redeem_txid:common.txid,risk:{first:{tip_hash:'a6'.repeat(32)},second:{tip_hash:common.tip_hash}}};
    const participantReview={...common,confirmations:'3',mtp:'1800000000',refund_locktime:'1800007200',
      required_headroom_seconds:'252',observed_spend:{txid:'a7'.repeat(32),height:'327125'}};
    let signed=null,boundary=null,assembled=null,broadcast=null,observation=null,selectedReader=null;
    const preflights=[],calls=[];
    window.signetRedeemUiCalls=calls;
    Wallet.prototype.listSwapWatches=async()=>[
      {ownership:{trade_id:initiatorId,role:'Initiator',first:{chain:'purity'},second:{chain:'bitcoin'}}},
      {ownership:{trade_id:participantId,role:'Participant',first:{chain:'purity'},second:{chain:'bitcoin'}}},
    ];
    Wallet.prototype.getSwapRedeemSignature=async(id,fee)=>id===trade&&fee==='1000'?signed:null;
    Wallet.prototype.getSwapRevealBoundary=async()=>boundary;
    Wallet.prototype.getSwapFirstRedeem=async()=>assembled;
    Wallet.prototype.getSwapFirstRedeemPreflights=async()=>preflights.slice();
    Wallet.prototype.getSwapFirstRedeemBroadcast=async()=>broadcast;
    Wallet.prototype.getSwapFirstRedeemReconciliation=async()=>observation;
    Wallet.prototype.getSwapParticipantRedeem=async(id)=>id===trade?assembled:null;
    Wallet.prototype.getSwapParticipantRedeemPreflights=async(id)=>id===trade?preflights.slice():[];
    Wallet.prototype.getSwapParticipantRedeemBroadcast=async(id)=>id===trade?broadcast:null;
    Wallet.prototype.getSwapParticipantRedeemReconciliation=async(id)=>id===trade?observation:null;
    const check=(id,reader,signal)=>{
      if(id!==trade||!(reader instanceof Reader)||signal.aborted)throw Error('wrong redeem scope');
    };
    const decide=async(approve,signal,request)=>{
      const yes=await approve({...request,approval_deadline_utc:String(Math.floor(Date.now()/1000)+25)},signal);
      if(yes&&!signal.aborted)calls.push(request.operation);
      return yes&&!signal.aborted;
    };
    Wallet.prototype.stageSwapRedeemSignature=async(id,reader,fees,approve,signal)=>{
      check(id,reader,signal);
      if(fees.fee_sat!=='1000'||fees.local_fee_cap!=='1100'||fees.local_min_net_amount!=='546')throw Error('wrong fees');
      if(!await decide(approve,signal,{...common,operation:'SIGN_SIGNET_REDEEM'}))return null;
      selectedReader=reader;
      return signed=common;
    };
    Wallet.prototype.commitSwapRevealBoundary=async(id,readers,fee,terms,approve,signal)=>{
      check(id,readers.bitcoin,signal);
      if(participant||!signed||fee!=='1000'||JSON.stringify(terms)!==JSON.stringify(policy))throw Error('wrong policy');
      return await decide(approve,signal,{operation:'APPROVE_SIGNET_SECRET_EXPOSURE',review})?
        (boundary={secret_exposure_possible:true,final_review:review}):null;
    };
    Wallet.prototype.stageSwapFirstRedeem=async(id,signal)=>{
      if(participant||id!==trade||!boundary||signal.aborted)throw Error('wrong assembly');
      return assembled=common;
    };
    Wallet.prototype.stageSwapParticipantRedeem=async(id,readers,fee,signal)=>{
      check(id,readers.purity,signal);
      if(!participant||readers.purity!==selectedReader||!(readers.bitcoin instanceof Reader)||!signed||fee!=='1000')
        throw Error('wrong Participant assembly scope');
      return assembled={...common,observed_spend:participantReview.observed_spend};
    };
    const preflight=async(id,reader,url,blocks,approve,signal,isParticipant)=>{
      check(id,reader,signal);
      if(isParticipant!==participant||reader!==selectedReader)throw Error('wrong preflight role or chain');
      if(!assembled||url!==endpoint||blocks!=='6')throw Error('wrong preflight scope');
      const scope={...common,endpoint,blocks};
      const request=isParticipant?{operation:'PREFLIGHT_SIGNET_PARTICIPANT_REDEEM',scope,review:participantReview}:
        {operation:'PREFLIGHT_SIGNET_FIRST_REDEEM',scope,review,discloses_secret:true};
      if(!await decide(approve,signal,request))return null;
      const row={scope,attempt_id:'ab'.repeat(32),status:'allowed',approval_deadline_utc:String(Math.floor(Date.now()/1000)+25)};
      preflights.push(row);
      return row;
    };
    Wallet.prototype.preflightSwapFirstRedeem=(id,readers,...args)=>preflight(id,readers.bitcoin,...args,false);
    Wallet.prototype.preflightSwapParticipantRedeem=(id,reader,...args)=>preflight(id,reader,...args,true);
    const send=async(id,reader,url,attempt,approve,signal,isParticipant)=>{
      check(id,reader,signal);
      if(isParticipant!==participant||reader!==selectedReader)throw Error('wrong broadcast role or chain');
      if(url!==endpoint||attempt!==preflights[0]?.attempt_id)throw Error('wrong broadcast scope');
      const scope={...common,endpoint};
      const request=isParticipant?{operation:'BROADCAST_SIGNET_PARTICIPANT_REDEEM',scope,review:participantReview,preflight_attempt_id:attempt}:
        {operation:'BROADCAST_SIGNET_FIRST_REDEEM',scope,review,discloses_secret:true,preflight_attempt_id:attempt};
      return await decide(approve,signal,request)?(broadcast={scope,attempt_id:'ac'.repeat(32),status:'accepted'}):null;
    };
    Wallet.prototype.broadcastSwapFirstRedeem=(id,readers,...args)=>send(id,readers.bitcoin,...args,false);
    Wallet.prototype.broadcastSwapParticipantRedeem=(id,reader,...args)=>send(id,reader,...args,true);
    const reconcile=async(id,reader,signal,attempt,isParticipant)=>{
      check(id,reader,signal);
      if(isParticipant!==participant||reader!==selectedReader)throw Error('wrong reconciliation role or chain');
      if(attempt!==broadcast?.attempt_id)throw Error('wrong observation scope');
      return observation={latest:{state:'redeem_confirmed',tip_height:'327126'},mempool:{status:'match'}};
    };
    Wallet.prototype.reconcileSwapFirstRedeem=(...args)=>reconcile(...args,false);
    Wallet.prototype.reconcileSwapParticipantRedeem=(...args)=>reconcile(...args,true);
  },{trade,chain,endpoint,policy,participant,initiatorId,participantId});
  const field=name=>page.locator('#signet-wallet-redeem-'+name);
  await expect(field('list')).toHaveCount(1,{timeout:1500});
  await expect(field('list')).toBeDisabled();
  await page.getByText('Public Signet chain monitoring',{exact:true}).click();
  await page.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
  await page.locator('#signet-wallet-panel > summary').click();
  await page.getByLabel('Signet Unlock Key',{exact:true}).fill('35'.repeat(32));
  await page.getByLabel('I have stored these Signet keys separately').check();
  await page.getByRole('button',{name:'Create Signet Wallet',exact:true}).click();
  await field('list').click();
  await expect(field('trade').locator('option')).toHaveCount(3);
  await field('trade').selectOption(trade);
  for(const [name,value] of Object.entries({fee:'1000',cap:'1100',minimum:'546',endpoint,...(!participant&&{policy:JSON.stringify(policy)})}))
    await field(name).fill(value);
  const decide=async(title,yes=true)=>{
    const dialog=page.getByRole('dialog',{name:title,exact:true});
    await expect(dialog).toBeVisible();
    if(title.includes('Pre-screening'))await expect(dialog).toContainText('preimage');
    await dialog.getByRole('button',{name:yes?'Approve '+title:'Decline',exact:true}).click();
  };
  await expect(field('reveal')).toBeDisabled();
  const signTitle=participant?'Sign Signet Follow-up Exchange':'Sign Signet First Exchange';
  await field('sign').press('Enter');
  await decide(signTitle,false);
  await expect(field('sign')).toBeFocused();
  await field('sign').press('Enter');
  await decide(signTitle);
  if(participant){
    await expect(field('policy')).toBeHidden();
    await expect(field('reveal')).toBeHidden();
    await expect(field('assemble')).toBeEnabled();
  }else{
  await field('reveal').press('Enter');
  await decide('Grant Signet Exposure Borders',false);
  await expect(field('reveal')).toBeFocused();
  await expect(field('assemble')).toBeDisabled();
  await field('reveal').click();
  const pendingApproval=page.getByRole('dialog',{name:'Grant Signet Exposure Borders',exact:true});
  await expect(pendingApproval).toBeVisible();
  await page.locator('#signet-purity-endpoints').evaluate(input=>input.dispatchEvent(new Event('input',{bubbles:true})));
  await expect(pendingApproval).toHaveCount(0);
  await expect(field('status')).toContainText('Signet source modified');
  await expect(field('assemble')).toBeDisabled();
  await page.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
  await field('reveal').click();
  await decide('Grant Signet Exposure Borders');
  }
  await field('assemble').click();
  if(participant){
    await expect(field('candidate')).toContainText('The height of the blocks seen in the second leg 327125');
    await field('preflight').press('Enter');
    await decide('Disclosure of Signet’s subsequent conversion for pre-screening',false);
    await expect(field('preflight')).toBeFocused();
    await expect(field('broadcast')).toBeDisabled();
  }
  await field('preflight').click();
  await decide(participant?'Disclosure of Signet’s subsequent conversion for pre-screening':'Disclosure of Signet’s first exchange for pre-screening');
  if(participant){
    await field('endpoint').fill(bitcoinEndpoint);
    await expect(field('broadcast')).toBeDisabled();
    await field('endpoint').fill(purityEndpoint);
  }
  await field('broadcast').click();
  await decide(participant?'Broadcast Signet Follow-up Exchange':'Broadcast Signet First Exchange');
  await expect(field('history')).toContainText('Node reported receipt');
  expect(await field('history').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await expect(field('observation')).not.toContainText('observed exchange confirmation');
  await field('attempt').selectOption('ac'.repeat(32));
  await field('reconcile').click();
  await expect(field('observation')).toContainText('observed exchange confirmation');
  await expect(field('observation')).toContainText('Original node reported the exact redeem');
  expect(await page.evaluate(()=>window.signetRedeemUiCalls)).toEqual(participant?
    ['SIGN_SIGNET_REDEEM','PREFLIGHT_SIGNET_PARTICIPANT_REDEEM','BROADCAST_SIGNET_PARTICIPANT_REDEEM']:
    ['SIGN_SIGNET_REDEEM','APPROVE_SIGNET_SECRET_EXPOSURE','PREFLIGHT_SIGNET_FIRST_REDEEM','BROADCAST_SIGNET_FIRST_REDEEM']);
  if(participant){
    await field('trade').selectOption(initiatorId);
    await expect(field('history')).toBeEmpty();
    await expect(field('reveal')).toBeVisible();
    await expect(field('broadcast')).toBeDisabled();
    await field('trade').selectOption(participantId);
    await field('read').click();
    await expect(field('observation')).toContainText('First leg · Height');
    await expect(field('history')).toContainText('Node reported receipt');
  }
  await page.locator('#signet-wallet-lock').click();
  await expect(field('history')).toBeEmpty();
  await expect(field('observation')).toBeEmpty();
});

test('Signet trading page separates refund approvals, reconciles the attempt and cancels retry on lock',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await loadTradingPage(page);
  const trade='91'.repeat(32),endpoint='https://purity.example/v1/query';
  await page.evaluate(async ({trade,endpoint})=>{
    const {BrowserSignetWallet:Wallet}=await import('/dist/signet-wallet-vault.js');
    const {BrowserSignetReader:Reader}=await import('/dist/signet-reader.js');
    const common={trade_id:trade,chain:'purity',leg:'first',funding_txid:'72'.repeat(32),refund_script:'0014'+'44'.repeat(20),
      fee_sat:'1200',net_amount_sat:'38800',refund_locktime:'1800000001',mtp:'1800000002',txid:'60'.repeat(32),
      wtxid:'61'.repeat(32),tip_hash:'76'.repeat(32),funds_authorized:false,broadcast_authorized:false};
    const ids={preflight:'80'.repeat(32),broadcast:'81'.repeat(32),retryPreflight:'82'.repeat(32),retryBroadcast:'83'.repeat(32)};
    let candidate=null,reconciliation=null;
    const rows=[],calls=[];
    window.signetRefundUiCalls=calls;
    Wallet.prototype.listSwapWatches=async()=>[{ownership:{trade_id:trade,local_leg:'first',first:{chain:'purity'}}}];
    Wallet.prototype.listSignedFunding=async()=>[{template:{trade_id:trade,leg:'first',chain:'purity',txid:common.funding_txid}}];
    Wallet.prototype.getSwapRefundCandidate=async(id,fee)=>id===trade&&fee===common.fee_sat?candidate:null;
    Wallet.prototype.getSwapRefundSubmissions=async()=>rows.slice();
    Wallet.prototype.getSwapRefundReconciliation=async()=>reconciliation;
    const check=(id,reader)=>{if(id!==trade||!(reader instanceof Reader))throw Error('incorrect refund reader');};
    const action=async (approve,signal,operation,extra={})=>{
      const approved=await approve({...common,operation,approval_deadline_utc:String(Math.floor(Date.now()/1000)+25),...extra},signal);
      if(approved&&!signal.aborted)calls.push(operation+(extra.retry_of?':retry':''));
      return approved&&!signal.aborted;
    };
    Wallet.prototype.stageSwapRefund=async(id,reader,height,fees,approve,signal)=>{
      check(id,reader);
      if(height!=='327125'||fees.fee_sat!=='1200'||fees.local_fee_cap!=='1500'||fees.local_min_net_amount!=='546')
        throw Error('incorrect refund inputs');
      return await action(approve,signal,'SIGN_SIGNET_REFUND')?(candidate=common):null;
    };
    const record=(kind,status,attempt_id,extra={})=>{
      const row={...common,kind,status,attempt_id,endpoint,...extra};
      rows.push(row);
      return row;
    };
    Wallet.prototype.preflightSwapRefund=async(id,reader,height,fee,url,blocks,approve,signal)=>{
      check(id,reader);
      if(height!=='327125'||fee!=='1200'||url!==endpoint||blocks!=='6')throw Error('incorrect preflight inputs');
      return await action(approve,signal,'PREFLIGHT_SIGNET_REFUND',{endpoint,blocks})
        ?record('preflight','allowed',ids.preflight):null;
    };
    Wallet.prototype.broadcastSwapRefund=async(id,reader,height,fee,url,parent,approve,signal)=>{
      check(id,reader);
      if(height!=='327125'||fee!=='1200'||url!==endpoint||parent!==ids.preflight)throw Error('incorrect broadcast inputs');
      return await action(approve,signal,'BROADCAST_SIGNET_REFUND',{endpoint,preflight_attempt_id:parent})
        ?record('broadcast','unknown',ids.broadcast):null;
    };
    Wallet.prototype.reconcileSwapRefund=async(id,reader,signal,attempt)=>{
      check(id,reader);
      if(signal.aborted||attempt!==ids.broadcast)throw Error('incorrect reconciliation inputs');
      calls.push('reconcile');
      return reconciliation={latest:{state:'unknown',tip_height:'327125'},mempool:{latest:{status:'not_reported',attempt_id:attempt}}};
    };
    Wallet.prototype.preflightSwapRefundRetry=async(id,reader,parent,blocks,approve,signal)=>{
      check(id,reader);
      if(parent!==ids.broadcast||blocks!=='6')throw Error('incorrect retry preflight');
      return await action(approve,signal,'PREFLIGHT_SIGNET_REFUND',{endpoint,blocks,retry_of:parent})
        ?record('preflight','allowed',ids.retryPreflight,{retry_of:parent}):null;
    };
    Wallet.prototype.broadcastSwapRefundRetry=async(id,reader,parent,preflight,approve,signal)=>{
      check(id,reader);
      if(parent!==ids.broadcast||preflight!==ids.retryPreflight)throw Error('incorrect retry broadcast');
      return await action(approve,signal,'BROADCAST_SIGNET_REFUND',{endpoint,retry_of:parent,preflight_attempt_id:preflight})
        ?record('broadcast','accepted',ids.retryBroadcast,{retry_of:parent}):null;
    };
  },{trade,endpoint});
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  await page.getByText('Public Signet chain monitoring',{exact:true}).click();
  await click('Save Signet monitoring settings');
  await page.locator('#signet-wallet-panel > summary').click();
  const status=page.getByRole('status',{name:'Signet Refund Status',exact:true});
  const button=name=>page.getByRole('button',{name,exact:true});
  await expect(button('Read Signet Refund Transactions')).toHaveCount(1,{timeout:2000});
  await expect(button('Read Signet Refund Transactions')).toBeDisabled();
  await page.getByLabel('Signet Unlock Key',{exact:true}).fill('35'.repeat(32));
  await page.getByLabel('I have stored these Signet keys separately').check();
  await click('Create Signet Wallet');
  await click('Read Signet Refund Transactions');
  await page.locator('#signet-wallet-refund-trade').selectOption(trade);
  for(const [key,value] of Object.entries({height:'327125',fee:'1200',cap:'1500',minimum:'546',endpoint}))
    await page.locator('#signet-wallet-refund-'+key).fill(value);
  await button('Sign Signet Refund').press('Enter');
  const dialog=title=>page.getByRole('dialog',{name:title,exact:true});
  const decide=async(title,approved)=>{
    const modal=dialog(title);
    await expect(modal).toBeVisible();
    await modal.getByRole('button',{name:approved?'Approve '+title:'Decline',exact:true}).click();
  };
  await decide('Sign Signet Refund',false);
  await expect(status).toContainText('Declined or cancelled');
  await expect(button('Sign Signet Refund')).toBeFocused();
  await click('Sign Signet Refund');
  await expect(dialog('Sign Signet Refund')).toContainText('38800');
  await decide('Sign Signet Refund',true);
  await expect(status).toContainText('Refund candidate encrypted pending');
  expect(await page.locator('#signet-wallet-refund-candidate').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await button('Preflight Signet Refund').press('Enter');
  await decide('Disclosure of Signet refunds for pre-screening',false);
  await expect(status).toContainText('Declined or cancelled');
  await expect(button('Preflight Signet Refund')).toBeFocused();
  await button('Preflight Signet Refund').press('Enter');
  await expect(dialog('Disclosure of Signet refunds for pre-screening')).toContainText('can broadcast immediately');
  await expect(dialog('Disclosure of Signet refunds for pre-screening')).toContainText(endpoint);
  await decide('Disclosure of Signet refunds for pre-screening',true);
  await expect(status).toContainText('Preflight passed');
  await button('Broadcast Signet Refund').press('Enter');
  await decide('Broadcast Signet Refund',false);
  await expect(status).toContainText('Declined or cancelled');
  await expect(button('Broadcast Signet Refund')).toBeFocused();
  await button('Broadcast Signet Refund').press('Enter');
  await decide('Broadcast Signet Refund',true);
  await expect(status).toContainText('Sending outcome unknown');
  await page.locator('#signet-wallet-refund-attempt').selectOption('81'.repeat(32));
  await click('Reconcile Signet Refund');
  await expect(page.locator('#signet-wallet-refund-observation')).toContainText('Original node has not reported the refund');
  await button('Preflight Signet Refund Retry').press('Enter');
  await decide('Disclosure of Signet refunds for pre-screening',false);
  await expect(status).toContainText('Declined or cancelled');
  await expect(button('Preflight Signet Refund Retry')).toBeFocused();
  await button('Preflight Signet Refund Retry').press('Enter');
  await decide('Disclosure of Signet refunds for pre-screening',true);
  await button('Broadcast Signet Refund Retry').press('Enter');
  await decide('Broadcast Signet Refund',false);
  await expect(status).toContainText('Declined or cancelled');
  await expect(button('Broadcast Signet Refund Retry')).toBeFocused();
  await button('Broadcast Signet Refund Retry').press('Enter');
  await expect(dialog('Broadcast Signet Refund')).toBeVisible();
  await page.locator('#signet-wallet-lock').evaluate(button=>button.click());
  await expect(dialog('Broadcast Signet Refund')).toHaveCount(0);
  await expect(page.locator('#signet-wallet-refund-history')).toBeEmpty();
  await expect(page.locator('#signet-wallet-key')).toBeFocused();
  expect(await page.evaluate(()=>window.signetRefundUiCalls)).toEqual([
    'SIGN_SIGNET_REFUND','PREFLIGHT_SIGNET_REFUND','BROADCAST_SIGNET_REFUND','reconcile','PREFLIGHT_SIGNET_REFUND:retry',
  ]);
  await page.getByLabel('Signet Unlock Key',{exact:true}).fill('35'.repeat(32));
  await click('Unlock Signet Wallet');
  await click('Read Signet Refund Transactions');
  await page.locator('#signet-wallet-refund-trade').selectOption(trade);
  await click('Read Signet Refund Record');
  await expect(page.locator('#signet-wallet-refund-history')).toContainText('Result unknown');
  await expect(status).toContainText('Attempted to broadcast the refund; the result is unknown.');
  await expect(status).toContainText('Please check the results on the chain.');
  expect((await status.ariaSnapshot()).includes('Attempted to broadcast the refund; the result is unknown.')).toBe(true);
  await page.locator('#signet-wallet-refund-attempt').selectOption('81'.repeat(32));
  await page.locator('#signet-wallet-refund-preflight-id').selectOption('82'.repeat(32));
  await click('Broadcast Signet Refund Retry');
  await decide('Broadcast Signet Refund',true);
  await expect(status).toContainText('Node reported receipt. Please check the results on the chain. ');
  expect(await page.evaluate(()=>window.signetRefundUiCalls)).toEqual([
    'SIGN_SIGNET_REFUND','PREFLIGHT_SIGNET_REFUND','BROADCAST_SIGNET_REFUND','reconcile','PREFLIGHT_SIGNET_REFUND:retry',
    'BROADCAST_SIGNET_REFUND:retry',
  ]);
});

test('Signet wallet reviews the exact owned output and rejects spent or stale evidence',async({page,browser})=>{
  await loadTradingPage(page);
  const result=await page.evaluate(async()=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    let builtRequest,signCalls=0,refundCalls=0;
    const refundLocktime='1800000900';
    const created=String(Math.floor(Date.now()/1000));
    const readyEvent=(eventId,author)=>({event_id:eventId.repeat(32),author_pubkey:author.repeat(32),created_at:created,
      expires_at:String(Number(created)+300)});
    const ownReady=readyEvent('a6','90'),peerReady=readyEvent('a7','a8');
    const verifier={...wasm,sign_signet_local_ready(){return JSON.stringify(ownReady);},
      verify_signet_local_ready(){return ownReady.event_id;},
      open_signet_peer_ready(){
        return JSON.stringify({trade_id:'91'.repeat(32),agreement_id:'93'.repeat(32),local_author_pubkey:'90'.repeat(32),
          funds_authorized:false,secret_exposure_authorized:false,inner_event_id:peerReady.event_id,
          inner_event_json:JSON.stringify(peerReady),outer_event_id:'a9'.repeat(32)});
      },
      verify_signet_swap_ownership(_seed,_nonce,context){
      const {now_utc}=JSON.parse(context);
      return JSON.stringify({format:'purity-signet-swap-ownership-v1',trade_id:'91'.repeat(32),agreement_id:'93'.repeat(32),
        local_author_pubkey:'90'.repeat(32),party:'maker',role:'Initiator',local_leg:'first',local_refund_pubkey:identity.purity.pubkey,
        first:{chain:'purity',chain_profile:'94'.repeat(32),asset_profile:'95'.repeat(32),amount_sat:'40000',script_pubkey:'0020'+'a1'.repeat(32)},
        second:{chain:'bitcoin',chain_profile:'96'.repeat(32),asset_profile:'97'.repeat(32),amount_sat:'25000',script_pubkey:'0020'+'a2'.repeat(32)},
        first_funding_utc:String(Number(now_utc)+600),second_funding_utc:String(Number(now_utc)+900),
        funds_authorized:false,signing_authorized:false,broadcast_authorized:false});
    },verify_signet_signed_funding(chain,_context,_request,pubkey,raw){
      if(chain!=='purity'||pubkey!==identity.purity.pubkey||raw!=='0001')throw Error('incorrect signed funding verification');
      return JSON.stringify({txid:'77'.repeat(32),wtxid:'89'.repeat(32),vsize:'121',vout:'0',amount_sat:'40000',script_pubkey:'0020'+'a1'.repeat(32)});
    },build_signet_funding_template(chain,context,request,owner){
      const order=JSON.parse(context).order;
      if(chain!=='purity'||owner!==identity.purity.pubkey||!['fixture','other-fixture'].includes(order))throw Error('bad build context');
      builtRequest=JSON.parse(request);
      return JSON.stringify({network:'signet',chain,leg:builtRequest.leg,unsigned_tx_hex:'00',txid:(builtRequest.fee_sat==='1000'?'77':'78').repeat(32),
        trade_id:(order==='fixture'?'91':'92').repeat(32),agreement_id:'93'.repeat(32),
        chain_profile:'94'.repeat(32),asset_profile:'95'.repeat(32),
        htlc_vout:'0',change_vout:'1',htlc_amount:'40000',change_amount:'9000',fee_sat:builtRequest.fee_sat,
        funds_authorized:false,signing_authorized:false,broadcast_authorized:false});
    },check_signet_funding_risk(chain,ctx,body,pubkey,evidence){
      const template=JSON.parse(verifier.build_signet_funding_template(chain,ctx,body,pubkey));
      const limits=JSON.parse(evidence);
      if(limits.bitcoin_mtp!=='1800000001'||limits.purity_mtp!=='1800000002'||limits.min_refund_headroom_seconds!=='300')
        throw Error('incorrect native risk inputs');
      const {trade_id,agreement_id,leg,txid}=template;
      return JSON.stringify({trade_id,agreement_id,leg,txid,peer_watch_script:'0020'+'a2'.repeat(32)});
    },sign_signet_funding_template(seed,chain,ctx,request,unsigned){
      if(seed.length!==32||chain!=='purity'||unsigned!=='00')throw Error('incorrect signer arguments');
      signCalls++;
      const template=JSON.parse(verifier.build_signet_funding_template(chain,ctx,request,identity.purity.pubkey));
      return JSON.stringify({...template,signed_tx_hex:'0001',wtxid:'89'.repeat(32),vsize:'121'});
    },sign_signet_refund(seed,nonce,ctx,request,funding,fees){
      const {fee_sat}=JSON.parse(fees);
      if(seed.length!==32||nonce!=='88'.repeat(32)||JSON.parse(ctx).order!=='fixture'||
          JSON.parse(request).leg!=='first'||funding!=='0001'||fee_sat!=='1200')throw Error('incorrect refund signer arguments');
      refundCalls++;
      return JSON.stringify({format:'purity-signet-refund-candidate-v1',network:'signet',chain:'purity',leg:'first',
        branch:'refund',trade_id:'91'.repeat(32),agreement_id:'93'.repeat(32),fee_sat,refund_locktime:refundLocktime,
        funding_txid:'77'.repeat(32),funding_vout:'0',funding_wtxid:'89'.repeat(32),
        txid:'60'.repeat(32),wtxid:'61'.repeat(32),signed_tx_hex:'00aabb',vsize:'117',
        funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false});
    },verify_signet_first_funding_notice(ctx,body){
      if(JSON.parse(ctx).order!=='fixture'||JSON.parse(body).first_notice!=='peer-notice')throw Error('invalid peer notice');
      return JSON.stringify({format:'purity-signet-first-funding-notice-v1',chain:'bitcoin',chain_profile:'96'.repeat(32),
        trade_id:'91'.repeat(32),agreement_id:'93'.repeat(32),notice_event_id:'a3'.repeat(32),txid:'a4'.repeat(32),vout:'0',
        amount_sat:'25000',script_pubkey:'0020'+'a2'.repeat(32),min_confirmations:'1',min_chainwork_delta:'1',
        second_funding_utc:'1800000800',funds_authorized:false});
    }};
    const wallet=await Wallet.create(new Uint8Array(32).fill(45),verifier);
    const identity=await wallet.getPublic();
    const txid='33'.repeat(32),nextTxid='66'.repeat(32),creation='44'.repeat(32),script=identity.purity.script_pubkey;
    const locator={root_height:'327023',root_vout:'0',outpoint_txid:txid,outpoint_vout:'1',
      ancestry:[{height:'327123',txid,next_vout:'1'}]};
    const policy={intended_min_depth:'100',opposite_min_depth:'5',min_input_depth:'2'};
    const tips=Object.fromEntries(['purity','bitcoin'].map(chain=>[chain,{
      network:'signet',chain,tip_hash:(chain==='purity'?'11':'22').repeat(32),height:'327124',
      activation_block_hash:identity[chain].activation_block_hash,funds_authorized:false,
      observed_at_utc:String(Math.floor(Date.now()/1000)),mtp:chain==='bitcoin'?'1800000001':'1800000002',
      sources:['https://one.example/'+chain,'https://two.example/'+chain],
    }]));
    let mode='stable',scanCalls=0,hintCalls=0,tipCalls=0,peerHints=0,closeObserved=false,notify,watchPoint=null,uploads=0,failUpload=false,broadcasts=0;
    let watchWitness='89'.repeat(32),watchSpender=null;
    let mempoolWitness=null,mempoolReads=0;
    let refundDisclosures=0,refundBroadcasts=0,refundMempoolReads=0,refundPoolWitness=null;
    const rejected=async(fn,pattern)=>{try{await fn();return false;}catch(error){return pattern.test(String(error));}};
    const readers=Object.fromEntries(['purity','bitcoin'].map(chain=>[chain,{
      async getVerifiedSnapshot(){tipCalls++;return tips[chain];},
      assertCurrentSnapshot(snapshot){
        if(snapshot!==tips[chain]||mode==='stale')throw Error('current Signet snapshot required');
      },
      async recheckVerifiedTip(snapshot){
        this.assertCurrentSnapshot(snapshot);
        if((mode==='tip-moved'&&chain==='bitcoin')||(mode==='refund-tip-moved'&&chain==='purity'))throw Error('Signet tip moved');
      },
      async preflightFunding(snapshot,endpoint,request,beforeDisclosure){
        this.assertCurrentSnapshot(snapshot);
        const {raw,blocks,txid,wtxid,vsize,fee_sat}=request;
        if(raw!=='0001')throw Error('incorrect preflight transaction');
        await beforeDisclosure({endpoint,chain,txid,wtxid,vsize,fee_sat,blocks,tip_hash:snapshot.tip_hash,tip_height:snapshot.height});
        const pending=(await wallet.getSwapFundingDisclosures('91'.repeat(32))).filter(row=>row.status==='unknown');
        if(pending.length!==uploads+1)throw Error('preflight attempt was not durable before upload');
        uploads++;
        if(failUpload)throw Error('test transport disconnect');
        return {source:'signet_core_policy_hint',endpoint,txid,wtxid,vsize,fee_sat,tip_hash:snapshot.tip_hash,
          tip_height:snapshot.height,requested_blocks:blocks,estimate:null,mempool_acceptance:'allowed',
          funds_authorized:false,broadcast_authorized:false};
      },
      async broadcastFunding(snapshot,endpoint,request,beforeBroadcast){
        this.assertCurrentSnapshot(snapshot);
        const {raw,txid,wtxid,vsize,fee_sat}=request;
        if(raw!=='0001')throw Error('incorrect broadcast transaction');
        await beforeBroadcast({endpoint,chain,txid,wtxid,vsize,fee_sat,tip_hash:snapshot.tip_hash,tip_height:snapshot.height});
        const pending=(await wallet.getSwapFundingBroadcasts('91'.repeat(32))).filter(row=>row.status==='unknown');
        if(pending.length!==1)throw Error('broadcast attempt was not durable before upload');
        broadcasts++;
        if(broadcasts===2)throw Error('broadcast response lost');
        return {source:'signet_core_funding_submission',endpoint,txid,wtxid,vsize,fee_sat,tip_hash:snapshot.tip_hash,
          tip_height:snapshot.height,state:'rejected',reason:'policy',funds_authorized:false,broadcast_authorized:false};
      },
      async preflightRefund(snapshot,endpoint,request,beforeDisclosure){
        this.assertCurrentSnapshot(snapshot);
        const {raw,blocks,...candidate}=request;
        if(raw!=='00aabb'||chain!=='purity')throw Error('incorrect refund transaction');
        const scope={endpoint,chain,...candidate,tip_hash:snapshot.tip_hash,tip_height:snapshot.height};
        await beforeDisclosure({...scope,blocks});
        const journal=await wallet.getSwapRefundSubmissions('91'.repeat(32));
        if(journal.filter(row=>row.kind==='preflight').length!==refundDisclosures+1||
            !journal.some(row=>row.kind==='preflight'&&row.status==='unknown'&&row.txid===scope.txid))
          throw Error('refund disclosure was not durable before upload');
        refundDisclosures++;
        if(mode==='refund-preflight-lost')throw Error('test transport disconnect');
        const {txid,wtxid,vsize,fee_sat,tip_hash,tip_height}=scope;
        return {source:'signet_core_refund_policy_hint',endpoint,txid,wtxid,vsize,fee_sat,tip_hash,tip_height,
          requested_blocks:blocks,estimate:null,mempool_acceptance:'allowed',funds_authorized:false,broadcast_authorized:false};
      },
      async broadcastRefund(snapshot,endpoint,request,beforeBroadcast){
        this.assertCurrentSnapshot(snapshot);
        const {raw,...candidate}=request;
        if(raw!=='00aabb'||chain!=='purity')throw Error('incorrect refund transaction');
        const scope={endpoint,chain,...candidate,tip_hash:snapshot.tip_hash,tip_height:snapshot.height};
        await beforeBroadcast(scope);
        const journal=await wallet.getSwapRefundSubmissions('91'.repeat(32));
        if(journal.filter(row=>row.kind==='broadcast').length!==refundBroadcasts+1||
            !journal.some(row=>row.kind==='broadcast'&&row.status==='unknown'&&row.txid===scope.txid))
          throw Error('refund broadcast was not durable before upload');
        refundBroadcasts++;
        if(mode==='refund-broadcast-lost')throw Error('test transport disconnect');
        const {txid,wtxid,vsize,fee_sat,tip_hash,tip_height}=scope;
        return {source:'signet_core_refund_submission',endpoint,txid,wtxid,vsize,fee_sat,tip_hash,tip_height,
          state:'rejected',reason:'policy',funds_authorized:false,broadcast_authorized:false};
      },
      async getFundingMempoolHint(snapshot,endpoint,txid){
        this.assertCurrentSnapshot(snapshot);
        mempoolReads++;
        return {source:'signet_core_funding_mempool_hint',endpoint,txid,wtxid:mempoolWitness,tip_hash:snapshot.tip_hash,
          tip_height:snapshot.height,mempool_sequence:String(mempoolReads),funds_authorized:false,broadcast_authorized:false};
      },
      async getRefundMempoolHint(snapshot,endpoint,txid){
        this.assertCurrentSnapshot(snapshot);
        if(endpoint!==snapshot.sources[0]||txid!=='60'.repeat(32))throw Error('unexpected refund pool query');
        refundMempoolReads++;
        if(mode==='refund-pool-unavailable')throw Error('refund pool source disconnected');
        return {source:'signet_core_refund_mempool_hint',endpoint,txid,wtxid:refundPoolWitness,
          tip_hash:snapshot.tip_hash,tip_height:snapshot.height,mempool_sequence:String(refundMempoolReads),
          funds_authorized:false,broadcast_authorized:false};
      },
      getVerifiedBlockHash(snapshot,height){
        if(snapshot!==tips[chain])throw Error('incorrect watch snapshot');
        if(chain==='purity'&&height==='327124'&&snapshot.height==='327125')return '11'.repeat(32);
        if(height!==snapshot.height)throw Error('incorrect watch height');
        return snapshot.tip_hash;
      },
      async discoverConfirmedScript(snapshot,key,height){
        if(snapshot!==tips[chain]||key!=='0020'+(chain==='bitcoin'?'a2':'a1').repeat(32)||height!=='327124')
          throw Error('incorrect peer watch probe');
        const matches=chain==='purity'&&watchPoint?[{txid:watchPoint,wtxid:watchWitness,vout:'0',amount_sat:'40000',script_pubkey:key,
          creation_height:snapshot.height,creation_block_hash:snapshot.tip_hash,is_coinbase:false,confirmations:'1',
          chain_status:watchSpender?'spent':'no_confirmed_spend',spend:watchSpender&&{...watchSpender,height:snapshot.height,
            block_hash:snapshot.tip_hash,confirmations:'1'}}]:[];
        return {network:'signet',chain,tip_hash:snapshot.tip_hash,tip_height:snapshot.height,script_pubkey:key,start_height:height,
          funds_authorized:false,utxo_status:'unknown',mempool_status:'unknown',matches};
      },
      async verifyIsolatedInput(snapshot,opposite,other,request,limits,signal){
        if(snapshot!==tips.purity||opposite!==readers.bitcoin||other!==tips.bitcoin||signal.aborted||
          ![txid,nextTxid].includes(request.outpoint_txid)||limits.intended_min_depth!=='100'||limits.opposite_min_depth!=='5')
          throw Error('bad fixture invocation');
        return {format:'purity-signet-input-isolation-v1',network:'signet',intended_chain:'purity',
          opposite_chain:'bitcoin',intended_tip:snapshot.tip_hash,opposite_tip:other.tip_hash,
          root_height:request.root_height,intended_root_block:'aa'.repeat(32),opposite_root_block:'bb'.repeat(32),
          root_txid:'cc'.repeat(32),opposite_coinbase_txid:'dd'.repeat(32),
          outpoint_txid:request.outpoint_txid,outpoint_vout:'1',creation_height:'327123',creation_block:creation,
          amount_sat:'25000',script_pubkey:mode==='wrong-owner'?identity.bitcoin.script_pubkey:script,
          utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false};
      },
      async getConfirmedOutpoint(snapshot,expected,height,outpoint,vout,signal){
        scanCalls++;
        if(chain==='purity'&&outpoint===watchPoint&&vout==='0'){
          const scan=await this.discoverConfirmedScript(snapshot,expected,'327124');
          const [output]=scan.matches;
          if(output.creation_height!==height)throw Error('incorrect refund height');
          return {...scan,output};
        }
        if(chain==='bitcoin'&&snapshot===tips.bitcoin&&expected==='0020'+'a2'.repeat(32)&&
          height==='327123'&&outpoint==='a4'.repeat(32)&&vout==='0'){
          return {network:'signet',chain,tip_hash:snapshot.tip_hash,tip_height:snapshot.height,funds_authorized:false,
            output:{txid:outpoint,vout,script_pubkey:expected,amount_sat:'25000',creation_height:height,
              creation_block_hash:creation,is_coinbase:false,confirmations:'2',chain_status:'no_confirmed_spend',spend:null}};
        }
        if(snapshot!==tips.purity||expected!==script||height!=='327123'||![txid,nextTxid].includes(outpoint)||vout!=='1')
          throw Error('bad fixture scan');
        if(mode==='close')await new Promise((_,reject)=>{
          signal.addEventListener('abort',()=>{closeObserved=true;reject(Error('cancelled'));},{once:true});
          notify();
        });
        const spent=mode==='spent';
        return {network:'signet',chain,tip_hash:snapshot.tip_hash,tip_height:snapshot.height,
          output:{txid:outpoint,vout,script_pubkey:script,amount_sat:mode==='wrong-amount'?'24000':'25000',
            creation_height:height,creation_block_hash:creation,is_coinbase:false,
            confirmations:mode==='shallow'?'1':'2',chain_status:spent?'spent':'no_confirmed_spend',
            spend:spent?{txid:'ee'.repeat(32),block_hash:'ff'.repeat(32),height:'327124',confirmations:'1'}:null},
          utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false};
      },
      async getOutpointStatusHints(snapshot,outpoint,vout,signal){
        hintCalls++;
        if(chain==='purity'&&outpoint===watchPoint&&vout==='0'){
          const utxo={amount_sat:'40000',script_pubkey:'0020'+'a1'.repeat(32),confirmations:'1',coinbase:false};
          return snapshot.sources.map(endpoint=>({source:'signet_core_outpoint_hint',endpoint,txid:outpoint,vout,
            tip_hash:snapshot.tip_hash,tip_height:snapshot.height,chain_utxo:utxo,
            mempool_utxo:mode==='refund-spent'?null:utxo,spending_txid:mode==='refund-spent'?'63'.repeat(32):null,
            mempool_sequence:'8',funds_authorized:false,broadcast_authorized:false}));
        }
        if(chain==='bitcoin'&&snapshot===tips.bitcoin&&outpoint==='a4'.repeat(32)&&vout==='0'&&!signal.aborted){
          peerHints++;
          const utxo={amount_sat:'25000',script_pubkey:'0020'+'a2'.repeat(32),confirmations:'2',coinbase:false};
          return snapshot.sources.map(endpoint=>({source:'signet_core_outpoint_hint',endpoint,txid:outpoint,vout,
            tip_hash:snapshot.tip_hash,tip_height:snapshot.height,chain_utxo:utxo,mempool_utxo:utxo,
            spending_txid:null,mempool_sequence:mode==='peer-hints-moved'?String(peerHints):'8',
            funds_authorized:false,broadcast_authorized:false}));
        }
        if(snapshot!==tips.purity||![txid,nextTxid].includes(outpoint)||vout!=='1'||signal.aborted)throw Error('bad fixture hints');
        return snapshot.sources.map((endpoint,index)=>{
          const utxo={amount_sat:mode==='node-disagrees'&&index===1?'1':'25000',script_pubkey:script,confirmations:'2',coinbase:false};
          return {source:'signet_core_outpoint_hint',endpoint,txid:outpoint,vout,tip_hash:snapshot.tip_hash,
            tip_height:snapshot.height,mempool_sequence:mode==='moved-pool'&&outpoint===nextTxid?'8':'7',chain_utxo:utxo,
            mempool_utxo:mode==='node-spend'&&index===1?null:utxo,
            spending_txid:mode==='node-spend'&&index===1?'11'.repeat(32):null,
            funds_authorized:false,broadcast_authorized:false};
        }).slice(0,mode==='node-missing'?1:2);
      },
      getVerifiedWorkFrom(snapshot,height){
        if(chain!=='bitcoin'||snapshot!==tips.bitcoin||height!=='327123')throw Error('incorrect work range');
        return '8'.padStart(64,'0');
      },
    }]));
    const review=()=>wallet.reviewFundingInput('purity',readers,locator,policy);
    try{
      const ready=await review();
      const draft={leg:'first',fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'1000',
        initiator_ready:ownReady,participant_ready:peerReady,
        context:{order:'fixture',accept:{payload:{settlement:{first:{refund_locktime:refundLocktime,refund_script:script}}}}}};
      const second={...locator,outpoint_txid:nextTxid,ancestry:[{height:'327123',txid:nextTxid,next_vout:'1'}]};
      const beforeTips=tipCalls;
      const preview=await wallet.prepareFunding('purity',readers,[locator,second],policy,draft);
      const prepared=tipCalls===beforeTips+4&&preview.input_reviews.length===2&&preview.template.unsigned_tx_hex==='00'&&
        preview.funds_authorized===false&&preview.signing_authorized===false&&preview.broadcast_authorized===false&&
        JSON.stringify(builtRequest.inputs)===JSON.stringify([txid,nextTxid].map(txid=>({txid,vout:'1',amount:'25000',script_pubkey:script})))&&
        builtRequest.change_script===script&&builtRequest.initiator_ready.event_id===ownReady.event_id;
      const forged=await rejected(()=>wallet.freezeFunding({...preview}),/preview/);
      const risk={max_own_amount:'40000',min_root_depth:'100',min_first_confirmations:'1',
        min_first_chainwork_delta:'1',max_fee_sat:'1000',max_tip_age_seconds:'30',min_refund_headroom_seconds:'300'};
      const unfrozen=await rejected(()=>wallet.stageFundingSignature(preview,risk,()=>{throw Error('approval called');}),/exact frozen/);
      const timing=await wallet.reviewFundingRisk(preview,risk);
      const riskBound=timing.template.txid===preview.template.txid&&timing.tips.purity.tip_hash===tips.purity.tip_hash&&
        timing.tips.bitcoin.tip_hash===tips.bitcoin.tip_hash&&timing.peer_first===null&&timing.signing_authorized===false;
      const rootFloor=await rejected(()=>wallet.reviewFundingRisk(preview,{...risk,min_root_depth:'101'}),/risk/);
      const alienRisk=await rejected(()=>wallet.reviewFundingRisk({...preview},risk),/preview/);
      mode='tip-moved';const movedTip=await rejected(()=>wallet.reviewFundingRisk(preview,risk),/moved/);
      mode='stable';
      const secondPreview=await wallet.prepareFunding('purity',readers,[locator,second],policy,{...draft,leg:'second'});
      const peer={first_notice:'peer-notice',creation_height:'327123'},beforePeer=tipCalls;
      const secondTiming=await wallet.reviewFundingRisk(secondPreview,risk,peer);
      const secondBound=secondTiming.peer_first.notice.txid==='a4'.repeat(32)&&
        secondTiming.peer_first.snapshot===tips.bitcoin&&tipCalls===beforePeer;
      const missingPeer=await rejected(()=>wallet.reviewFundingRisk(secondPreview,risk,null),/missing peer/);
      const mainnetWork=value=>()=>wallet.reviewFundingRisk(secondPreview,{...risk,min_first_chainwork_delta:String(value)},peer);
      const severalBlocks=await rejected(mainnetWork(3n<<78n),/insufficient .* risk evidence/)&&
        await rejected(mainnetWork(1n<<128n),/invalid .* risk policy/);
      mode='peer-hints-moved';
      const movedPeerHints=await rejected(()=>wallet.reviewFundingRisk(secondPreview,risk,peer),/peer first funding node hints changed/);
      mode='stale';
      const staleFreeze=await rejected(()=>wallet.freezeFunding(preview),/snapshot/);
      mode='node-spend';
      const changedHints=await rejected(()=>wallet.freezeFunding(preview),/node hints changed/);
      mode='stable';
      const frozenPair=await Promise.all([wallet.freezeFunding(preview),wallet.freezeFunding(preview)]);
      const [frozen]=frozenPair;
      const trade=frozen.template.trade_id;
      await wallet.installSwapWatch('88'.repeat(32),draft.context,readers);
      {const enc=new TextEncoder(),hex=v=>Array.from(new Uint8Array(v),n=>n.toString(16).padStart(2,'0')).join(''),unhex=v=>Uint8Array.from(v.match(/../g),n=>parseInt(n,16)),domain='Purity/SignetWallet/v1',format='purity-signet-wallet-frozen-funding-v1',material=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(45),'HKDF',false,['deriveKey']),key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:unhex(wallet.id),info:enc.encode(domain+'/'+format)},material,{name:'AES-GCM',length:256},false,['encrypt']),slot='ready/'+wallet.id+'/'+hex(await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify([trade])))),plain=enc.encode(JSON.stringify({format:'purity-signet-local-ready-v1',wallet_id:wallet.id,trade_id:trade,event_id:ownReady.event_id,event_json:JSON.stringify(ownReady),funds_authorized:false,broadcast_authorized:false})),iv=crypto.getRandomValues(new Uint8Array(12));let row;try{row={iv:hex(iv),ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(JSON.stringify([domain,format,wallet.id,identity.bitcoin.activation_block_hash,identity.purity.activation_block_hash,slot]))},key,plain)};}finally{plain.fill(0);}const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('purity-signet-wallet-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});try{await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'});tx.objectStore('funding').add(row,slot);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}if(await wallet.getSwapReadySigningIntent(trade)!==null||JSON.stringify(await wallet.getSwapReady(trade))!==JSON.stringify({format:'purity-signet-local-ready-v1',wallet_id:wallet.id,trade_id:trade,event_id:ownReady.event_id,event_json:JSON.stringify(ownReady),funds_authorized:false,broadcast_authorized:false}))throw Error('legacy mock READY was changed or assigned synthetic WAL');}
      await wallet.recordSwapPeerReady(trade,'fixture-private-ready');
      watchPoint='7a'.repeat(32);
      const frozenOnly=(await wallet.observeSwapWatch(trade,readers)).first.funding==null;
      const durable=frozen.format==='purity-signet-wallet-frozen-funding-v1'&&frozen.wallet_id===wallet.id&&
        frozen.template.txid===preview.template.txid&&frozen.funds_authorized===false&&frozen.signing_authorized===false&&
        frozen.broadcast_authorized===false&&JSON.stringify(frozen)===JSON.stringify(frozenPair[1]);
      const declined=(await wallet.stageFundingSignature(preview,risk,()=>false))===null&&signCalls===0&&
        (await wallet.listSignedFunding()).length===0;
      const revoked=await rejected(()=>wallet.stageFundingSignature(preview,risk,()=>{
        mode='tip-moved';
        return true;
      }),/moved/);
      const unsignedAfterRevocation=signCalls===0&&(await wallet.listSignedFunding()).length===0;
      mode='stable';
      const controller=new AbortController();
      const approvalCancelled=await rejected(()=>wallet.stageFundingSignature(preview,risk,()=>{
        controller.abort(Error('approval cancelled'));
        return new Promise(()=>{});
      },undefined,controller.signal),/approval cancelled/);
      let approvals=0;
      const approve=request=>{
        approvals++;
        if(request.operation!=='SIGN_SIGNET_FUNDING'||request.review.template.txid!==frozen.template.txid||
           request.funds_authorized!==false||request.broadcast_authorized!==false||!Object.isFrozen(request))
          throw Error('incorrect approval request');
        return true;
      };
      const signedPair=await Promise.all([wallet.stageFundingSignature(preview,risk,approve),
        wallet.stageFundingSignature(preview,risk,approve)]);
      const [signed]=signedPair;
      const endpoint=tips.purity.sources[0];
      const disclose=approve=>wallet.preflightSwapFunding(trade,readers,endpoint,'6',risk,approve);
      const denied=(await disclose(()=>false))===null&&uploads===0&&(await wallet.getSwapFundingDisclosures(trade)).length===0;
      const changedBeforeUpload=await rejected(()=>disclose(()=>{mode='tip-moved';return true;}),/moved/);
      mode='stable';
      const add=IDBObjectStore.prototype.add;
      let failedWrite;
      try{
        IDBObjectStore.prototype.add=function(value,key){
          if(typeof key==='string'&&key.startsWith('funding-preflight/'))throw Error('fixture disclosure write failed');
          return add.call(this,value,key);
        };
        failedWrite=await rejected(()=>disclose(()=>true),/fixture disclosure write failed/);
      }finally{IDBObjectStore.prototype.add=add;}
      const failedWriteClosed=failedWrite&&uploads===0&&(await wallet.getSwapFundingDisclosures(trade)).length===0;
      failUpload=true;
      const unknownPreflight=await disclose(()=>true);
      failUpload=false;
      const goodPreflight=await disclose(approval=>{
        if(approval.operation!=='PREFLIGHT_SIGNET_FUNDING'||approval.endpoint!==endpoint||approval.txid!==signed.template.txid||
          Object.hasOwn(approval,'raw')||approval.broadcast_authorized!==false)throw Error('incorrect preflight approval');
        return true;
      });
      const preflight=denied&&changedBeforeUpload&&failedWriteClosed&&uploads===2&&unknownPreflight.status==='unknown'&&goodPreflight.status==='allowed';
      const submit=(id,approve)=>wallet.broadcastSwapFunding(trade,readers,endpoint,id,risk,approve);
      const unknownNotAuthorized=await rejected(()=>submit(unknownPreflight.attempt_id,()=>{throw Error('approval called');}),/allowed preflight/);
      const broadcastDenied=(await submit(goodPreflight.attempt_id,()=>false))===null&&broadcasts===0;
      let broadcastWriteFailed;
      try{
        IDBObjectStore.prototype.add=function(value,key){
          if(typeof key==='string'&&key.startsWith('funding-broadcast/'))throw Error('fixture broadcast write failed');
          return add.call(this,value,key);
        };
        broadcastWriteFailed=await rejected(()=>submit(goodPreflight.attempt_id,()=>true),/fixture broadcast write failed/)&&
          broadcasts===0&&(await wallet.getSwapFundingBroadcasts(trade)).length===0;
      }finally{IDBObjectStore.prototype.add=add;}
      const policyRejected=await submit(goodPreflight.attempt_id,approval=>{
        if(approval.operation!=='BROADCAST_SIGNET_FUNDING'||approval.preflight_attempt_id!==goodPreflight.attempt_id||
            approval.txid!==signed.template.txid||Object.hasOwn(approval,'raw'))throw Error('incorrect broadcast approval');
        return true;
      });
      const lostBroadcast=await submit(goodPreflight.attempt_id,()=>true);
      const noResend=await rejected(()=>submit(goodPreflight.attempt_id,()=>{throw Error('approval called');}),/reconciliation/);
      const unseen=(await wallet.reconcileSwapFundingBroadcast(trade,readers)).state==='unknown';
      const foreignMempool=await rejected(()=>wallet.reconcileSwapFundingBroadcast(trade,readers,undefined,tips.purity.sources[1]),
        /prior broadcast endpoint/);
      const mempool=()=>wallet.reconcileSwapFundingBroadcast(trade,readers,undefined,endpoint);
      mempoolWitness=signed.wtxid;
      const mempoolMatch=await mempool();
      mempoolWitness='a9'.repeat(32);
      const mempoolMismatch=await mempool();
      mempoolWitness=null;
      const mempoolMissing=await mempool();
      const mempoolGate=foreignMempool&&mempoolMatch.state==='mempool_observed'&&mempoolMatch.mempool_status==='match'&&
        mempoolMismatch.state==='unknown'&&mempoolMismatch.mempool_status==='mismatch'&&
        mempoolMissing.state==='unknown'&&mempoolMissing.mempool_status==='unknown'&&mempoolReads===3;
      const broadcastGate=unknownNotAuthorized&&broadcastDenied&&broadcastWriteFailed&&policyRejected.status==='rejected'&&
        lostBroadcast.status==='unknown'&&noResend&&unseen&&broadcasts===2;
      const beforeBinding=(await wallet.getSwapWatchObservations(trade)).first.funding==null;
      watchPoint='7a'.repeat(32);
      const decoyOnly=(await wallet.observeSwapWatch(trade,readers)).first.funding==null;
      watchPoint=frozen.template.txid;
      const priorPurityTip=tips.purity;
      tips.purity={...priorPurityTip,height:'327125',tip_hash:'ab'.repeat(32)};
      const bound=(await wallet.observeSwapWatch(trade,readers)).first.funding;
      const localBinding=frozenOnly&&beforeBinding&&decoyOnly&&bound?.local_wtxid===signed.wtxid&&
        bound.first_output.txid===signed.template.txid&&bound.first_output.vout==='0'&&bound.first_tip_hash===tips.purity.tip_hash;
      const staged=approvals===1&&signCalls===1&&signed.wtxid==='89'.repeat(32)&&signed.template.txid===frozen.template.txid&&
        signed.broadcast_authorized===false&&!Object.hasOwn(signed,'signed_tx_hex')&&JSON.stringify(signed)===JSON.stringify(signedPair[1]);
      const ciphertextOnly=await new Promise((resolve,reject)=>{
        const open=indexedDB.open('purity-signet-wallet-v1');
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
          const db=open.result,tx=db.transaction('funding');
          const prefix='signed/'+wallet.id+'/';
          const read=tx.objectStore('funding').getAll(IDBKeyRange.bound(prefix,prefix+'~'));
          tx.onabort=()=>{db.close();reject(tx.error);};
          tx.oncomplete=()=>{
            db.close();
            resolve(read.result.length===1&&Object.keys(read.result[0]).sort().join()==='ciphertext,iv'&&
              read.result[0].ciphertext instanceof ArrayBuffer&&read.result[0].ciphertext.byteLength>16);
          };
        };
      });
      const other=await Wallet.open(wallet.id,new Uint8Array(32).fill(45),verifier);
      let cold,coldSigned,coldBound,foreignPreview,coldDisclosures,coldBroadcast,witnessReconciled,recovery;
      try{
        const records=await other.listFrozenFunding();
        cold=records.length===1&&JSON.stringify(records[0])===JSON.stringify(frozen);
        const signedRecords=await other.listSignedFunding();
        coldSigned=signedRecords.length===1&&JSON.stringify(signedRecords[0])===JSON.stringify(signed);
        coldBound=JSON.stringify((await other.getSwapWatchObservations(trade)).first.funding)===JSON.stringify(bound);
        const disclosures=await other.getSwapFundingDisclosures(trade);
        coldDisclosures=disclosures.length===2&&disclosures.some(row=>row.attempt_id===unknownPreflight.attempt_id&&row.status==='unknown')&&
          disclosures.some(row=>row.attempt_id===goodPreflight.attempt_id&&row.status==='allowed')&&
          disclosures.every(row=>row.txid===signed.template.txid&&!Object.hasOwn(row,'raw'));
        const submissions=await other.getSwapFundingBroadcasts(trade);
        const reconciled=await other.reconcileSwapFundingBroadcast(trade,readers);
        coldBroadcast=submissions.length===2&&submissions.some(row=>row.attempt_id===lostBroadcast.attempt_id&&row.status==='unknown')&&
          reconciled.state==='outpoint_confirmed'&&reconciled.confirmed.txid===signed.template.txid&&
          reconciled.confirmed.vout==='0'&&reconciled.broadcast_authorized===false&&broadcasts===2;
        const fees={fee_sat:'1200',local_fee_cap:'1500',local_min_net_amount:'546'};
        const stage=approve=>wallet.stageSwapRefund(trade,readers.purity,'327125',fees,approve);
        const currentTip=tips.purity;
        const forbidden=()=>{throw Error('approval must not run');};
        tips.purity={...currentTip,mtp:refundLocktime};
        if(!await rejected(()=>stage(forbidden),/MTP/))throw Error('equal MTP allowed');
        tips.purity={...currentTip,mtp:String(Number(refundLocktime)+1)};
        watchWitness='9a'.repeat(32);
        if(!await rejected(()=>stage(forbidden),/outpoint/))throw Error('wrong funding witness allowed');
        watchWitness=signed.wtxid;
        mode='refund-spent';
        if(!await rejected(()=>stage(forbidden),/available/))throw Error('spent refund allowed');
        mode='stable';
        if(await stage(()=>false)!==null)throw Error('refund denial ignored');
        if(!await rejected(()=>stage(()=>{mode='refund-tip-moved';return true;}),/tip moved/))throw Error('stale approval allowed');
        mode='stable';
        if(refundCalls!==0||await other.getSwapRefundCandidate(trade,fees.fee_sat)!==null)throw Error('refund persisted before approval');
        try{
          IDBObjectStore.prototype.add=function(value,key){
            if(typeof key==='string'&&key.startsWith('refund-candidate/'))throw Error('fixture refund write failed');
            return add.call(this,value,key);
          };
          if(!await rejected(()=>stage(()=>true),/refund write failed/))throw Error('refund write failure ignored');
        }finally{IDBObjectStore.prototype.add=add;}
        if(refundCalls!==1||await other.getSwapRefundCandidate(trade,fees.fee_sat)!==null)throw Error('failed refund write was not atomic');
        const refund=await stage(request=>{
          if(request.operation!=='SIGN_SIGNET_REFUND'||request.funding_txid!==signed.template.txid||
              request.net_amount_sat!=='38800'||request.refund_script!==script||Object.hasOwn(request,'signed_tx_hex'))
            throw Error('incorrect refund approval request');
          return true;
        });
        const stored=await other.getSwapRefundCandidate(trade,fees.fee_sat);
        const duplicateRefund=await stage(forbidden);
        if(refundCalls!==2||JSON.stringify(refund)!==JSON.stringify(stored)||JSON.stringify(refund)!==JSON.stringify(duplicateRefund)||
            refund.broadcast_authorized!==false||
            Object.hasOwn(stored,'signed_tx_hex')||broadcasts!==2)throw Error('incorrect persisted refund');
        const beforeRefundDispatch=await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
        const preflightRefund=(approve,url=endpoint)=>wallet.preflightSwapRefund(trade,readers.purity,'327125',fees.fee_sat,url,'6',approve);
        const broadcastRefund=(attempt,approve,url=endpoint,client=wallet)=>
          client.broadcastSwapRefund(trade,readers.purity,'327125',fees.fee_sat,url,attempt,approve);
        const {PUBLIC_SIGNET_ELECTRUM}=await import('/dist/signet-electrum.js');
        const electrum=PUBLIC_SIGNET_ELECTRUM.purity;
        const refundDeclined=await broadcastRefund(null,request=>{
          if(request.preflight_attempt_id!==null||request.endpoint!==electrum||request.wtxid!==refund.wtxid)
            throw Error('invalid Electrum refund approval');
          return false;
        },electrum);
        if(refundDeclined!==null||refundBroadcasts!==0)throw Error('refused Electrum refund approval dispatched the candidate');
        if(await preflightRefund(()=>false)!==null)throw Error('refund disclosure denial ignored');
        if(!await rejected(()=>preflightRefund(forbidden,'https://another.invalid/v1/query'),/verified endpoint/))
          throw Error('foreign refund endpoint allowed');
        if(!await rejected(()=>preflightRefund(()=>{mode='refund-spent';return true;}),/available/))
          throw Error('refund disclosure proceeded after mempool spend');
        mode='stable';
        try{
          IDBObjectStore.prototype.add=function(value,key){
            if(typeof key==='string'&&key.startsWith('refund-preflight/'))throw Error('fixture refund disclosure write failed');
            return add.call(this,value,key);
          };
          if(!await rejected(()=>preflightRefund(()=>true),/refund disclosure write failed/))throw Error('refund attempt write failure ignored');
        }finally{IDBObjectStore.prototype.add=add;}
        if(refundDisclosures!==0||(await other.getSwapRefundSubmissions(trade)).length!==0)
          throw Error('refund disclosed before durable approval');
        mode='refund-preflight-lost';
        const lostPreflight=await preflightRefund(()=>true);
        mode='stable';
        if(lostPreflight.status!=='unknown'||!await rejected(()=>broadcastRefund(lostPreflight.attempt_id,forbidden),/allowed preflight/))
          throw Error('unknown refund preflight authorized publication');
        const allowed=await preflightRefund(request=>{
          if(request.operation!=='PREFLIGHT_SIGNET_REFUND'||request.txid!==refund.txid||request.funding_txid!==signed.template.txid||
              request.blocks!=='6'||Object.hasOwn(request,'raw'))throw Error('incorrect refund disclosure approval');
          return true;
        });
        if(allowed.status!=='allowed'||!await rejected(()=>broadcastRefund(allowed.attempt_id,forbidden,tips.purity.sources[1]),/allowed preflight/))
          throw Error('refund preflight not bound to endpoint');
        const beforeRefundBroadcast=await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
        if(await broadcastRefund(allowed.attempt_id,()=>false)!==null)throw Error('refund publication denial ignored');
        if(!await rejected(()=>broadcastRefund(allowed.attempt_id,()=>{mode='refund-tip-moved';return true;}),/tip moved/))
          throw Error('refund published with stale approval');
        mode='stable';
        const rejectedRefund=await broadcastRefund(allowed.attempt_id,request=>{
          if(request.operation!=='BROADCAST_SIGNET_REFUND'||request.preflight_attempt_id!==allowed.attempt_id||
              request.refund_locktime!==refundLocktime||Object.hasOwn(request,'raw'))throw Error('incorrect refund publication approval');
          return true;
        });
        mode='refund-broadcast-lost';
        const lostRefund=await broadcastRefund(allowed.attempt_id,()=>true);
        mode='stable';
        const durableRefunds=await other.getSwapRefundSubmissions(trade);
        if(rejectedRefund.status!=='rejected'||lostRefund.status!=='unknown'||refundDisclosures!==2||refundBroadcasts!==2||
            durableRefunds.length!==4||!durableRefunds.some(row=>row.attempt_id===lostRefund.attempt_id&&row.status==='unknown')||
            durableRefunds.some(row=>Object.hasOwn(row,'raw')||Object.hasOwn(row,'signed_tx_hex'))||
            !await rejected(()=>broadcastRefund(allowed.attempt_id,forbidden,endpoint,other),/reconciliation/)||
            !await rejected(()=>preflightRefund(forbidden),/reconciliation/))
          throw Error('refund publication could not be reconciled safely after reopening');
        const observeRefund=()=>wallet.reconcileSwapRefund(trade,readers.purity);
        const unconfirmed=await observeRefund();
        if(unconfirmed.latest.state!=='unknown'||unconfirmed.first_confirmation!==null)
          throw Error('node response treated as confirmation');
        let poolAttempt=lostRefund.attempt_id;
        const observePool=()=>wallet.reconcileSwapRefund(trade,readers.purity,undefined,poolAttempt);
        if(!await rejected(()=>wallet.reconcileSwapRefund(trade,readers.purity,undefined,allowed.attempt_id),/prior broadcast/)||
            !await rejected(()=>wallet.reconcileSwapRefund(trade,readers.purity,undefined,rejectedRefund.attempt_id),/prior broadcast/)||
            refundMempoolReads!==0)throw Error('unsubmitted refund queried');
        refundPoolWitness=refund.wtxid;
        const seenPool=await observePool();
        const retryPreflight=(approve,id=poolAttempt)=>other.preflightSwapRefundRetry(trade,readers.purity,id,'6',approve);
        const retryBroadcast=(preflight,approve,id=poolAttempt,client=other)=>
          client.broadcastSwapRefundRetry(trade,readers.purity,id,preflight,approve);
        if(!await rejected(()=>retryPreflight(forbidden),/reconciled absence/))
          throw Error('refund already in the pool was offered for retry');
        refundPoolWitness=null;
        await observePool();
        if(!await rejected(()=>retryPreflight(()=>{refundPoolWitness=refund.wtxid;return true;}),/mempool changed/))
          throw Error('mempool change after retry approval ignored');
        refundPoolWitness=null;
        const retryDry=await retryPreflight(request=>{
          if(request.retry_of!==lostRefund.attempt_id||request.txid!==refund.txid||
              request.endpoint!==endpoint||request.fee_sat!==fees.fee_sat||Object.hasOwn(request,'raw'))
            throw Error('retry preflight was not pinned');
          return true;
        });
        if(retryDry.status!=='allowed'||retryDry.retry_of!==lostRefund.attempt_id||
            !await rejected(()=>retryBroadcast(allowed.attempt_id,forbidden),/allowed preflight/)||
            !await rejected(()=>broadcastRefund(retryDry.attempt_id,forbidden),/reconciliation/))
          throw Error('refund retry accepted a preflight from the wrong lineage');
        mode='refund-broadcast-lost';
        const raced=await Promise.allSettled([retryBroadcast(retryDry.attempt_id,request=>{
          if(request.retry_of!==lostRefund.attempt_id||request.preflight_attempt_id!==retryDry.attempt_id||
              request.txid!==refund.txid||request.wtxid!==refund.wtxid||request.endpoint!==endpoint)
            throw Error('retry broadcast was not pinned');
          return true;
        }),retryBroadcast(retryDry.attempt_id,forbidden,poolAttempt,wallet)]);
        mode='stable';
        const retried=raced.find(result=>result.status==='fulfilled')?.value;
        if(raced.filter(result=>result.status==='fulfilled').length!==1||
            !raced.some(result=>result.status==='rejected'&&/latest broadcast/.test(String(result.reason)))||
            retried?.status!=='unknown'||retried.retry_of!==lostRefund.attempt_id||
            refundDisclosures!==3||refundBroadcasts!==3)
          throw Error('refund retry did not serialize one exact attempt');
        poolAttempt=retried.attempt_id;
        const beforeRecoveryRetry=await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
        const beforePoolChanges=refundMempoolReads;
        refundPoolWitness='67'.repeat(32);
        const mismatchedPool=await observePool();
        refundPoolWitness=null;
        const missingPool=await observePool();
        mode='refund-pool-unavailable';
        const unavailablePool=await observePool();
        mode='stable';
        const poolTip=tips.purity;
        tips.purity={...poolTip,sources:poolTip.sources.slice(1)};
        if(!await rejected(observePool,/verified broadcast endpoint/))throw Error('unverified prior refund endpoint queried');
        tips.purity=poolTip;
        if(seenPool.mempool.latest.status!=='match'||mismatchedPool.mempool.latest.status!=='mismatch'||
            missingPool.mempool.latest.status!=='not_reported'||missingPool.mempool.first_seen.wtxid!==refund.wtxid||
            missingPool.mempool.first_mismatch.wtxid!=='67'.repeat(32)||missingPool.latest.state!=='unknown'||
            unavailablePool.mempool.latest.status!=='unavailable'||unavailablePool.mempool.latest.mempool_sequence!==null||
            refundMempoolReads!==beforePoolChanges+3||Object.hasOwn(missingPool.mempool.latest,'raw')||
            !await rejected(()=>broadcastRefund(allowed.attempt_id,forbidden),/reconciliation/))
          throw Error('refund pool attribution altered authorization or history');
        await observePool();
        if(!await rejected(()=>retryPreflight(forbidden),/witness mismatch/))
          throw Error('historical witness mismatch was cleared by an empty pool');
        const expectedPoolReads=refundMempoolReads;
        const fundedPoint=watchPoint;
        watchPoint=null;
        if((await observeRefund()).latest.state!=='funding_not_observed')throw Error('missing funding mistaken for unspent');
        watchPoint=fundedPoint;
        watchWitness='9a'.repeat(32);
        if((await observeRefund()).latest.state!=='funding_witness_mismatch')throw Error('funding witness mismatch ignored');
        watchWitness=signed.wtxid;
        const refundTip=tips.purity;
        tips.purity={...refundTip,tip_hash:'e1'.repeat(32)};
        watchSpender={txid:refund.txid,wtxid:'64'.repeat(32)};
        const mismatched=await observeRefund();
        if(mismatched.latest.state!=='refund_witness_mismatch'||mismatched.first_confirmation!==null)
          throw Error('txid-only refund accepted');
        tips.purity={...refundTip,tip_hash:'e2'.repeat(32)};
        watchSpender={txid:'65'.repeat(32),wtxid:'66'.repeat(32)};
        if((await observeRefund()).latest.state!=='other_spend')throw Error('competing spend treated as refund');
        tips.purity={...refundTip,tip_hash:'e3'.repeat(32)};
        watchSpender={txid:refund.txid,wtxid:refund.wtxid};
        const confirmedRefund=await observePool();
        if(confirmedRefund.latest.state!=='refund_confirmed'||confirmedRefund.latest.spend.wtxid!==refund.wtxid||
            confirmedRefund.first_confirmation.spend.block_hash!==tips.purity.tip_hash||
            ![lostRefund.attempt_id,retried.attempt_id].includes(confirmedRefund.latest.matched_attempt_id)||
            confirmedRefund.broadcast_authorized!==false||refundMempoolReads!==expectedPoolReads)
          throw Error('confirmed refund not proven');
        tips.purity={...refundTip,tip_hash:'e4'.repeat(32)};
        watchSpender=null;
        const reorged=await observeRefund();
        const coldRefund=await other.getSwapRefundReconciliation(trade);
        const originalBroadcast=await other.getSwapRefundSubmissions(trade);
        if(reorged.latest.state!=='unknown'||reorged.first_confirmation.spend.wtxid!==refund.wtxid||
            reorged.mempool.first_mismatch.wtxid!=='67'.repeat(32)||
            reorged.first_confirmation_reorg.tip_hash!==tips.purity.tip_hash||JSON.stringify(coldRefund)!==JSON.stringify(reorged)||
            !originalBroadcast.some(row=>row.attempt_id===lostRefund.attempt_id&&row.status==='unknown')||
            !originalBroadcast.some(row=>row.attempt_id===retried.attempt_id&&row.retry_of===lostRefund.attempt_id)||
            refundBroadcasts!==3||!await rejected(()=>retryPreflight(forbidden),/prior chain confirmation/))
          throw Error('refund reorg lost confirmation history or rewrote submission');
        mode='refund-tip-moved';
        if(!await rejected(observeRefund,/tip moved/)||
            JSON.stringify(await other.getSwapRefundReconciliation(trade))!==JSON.stringify(reorged))
          throw Error('failed refund scan replaced durable reconciliation');
        mode='stable';
        const recoveryKey=new Uint8Array(32).fill(53);
        if(!await rejected(()=>wallet.reviewRecoveredRefund(trade,readers.purity),/requires a read-only recovery wallet/))
          throw Error('active wallet used isolated refund review');
        const packet=await wallet.exportRecoveryBackup(recoveryKey);
        const anotherPacket=await wallet.exportRecoveryBackup(recoveryKey);
        if(packet.iv===anotherPacket.iv||packet.ciphertext===anotherPacket.ciphertext)
          throw Error('Signet recovery reused ciphertext');
        const [{ownership}]=await wallet.listSwapWatches();
        recovery={packet,beforeRefundDispatch,beforeRefundBroadcast,disclosureSource:allowed,beforeRecoveryRetry,retrySource:retried,
          ownership,refund,history:originalBroadcast,reorged,
          publicIdentity:await wallet.getPublic(),funding:JSON.parse(verifier.verify_signet_signed_funding(
            'purity',null,null,identity.purity.pubkey,'0001'))};
        tips.purity=currentTip;
        watchWitness='9a'.repeat(32);
        tips.purity={...tips.purity,tip_hash:'ac'.repeat(32)};
        const mismatch=await other.reconcileSwapFundingBroadcast(trade,readers);
        watchWitness=signed.wtxid;
        tips.purity={...tips.purity,tip_hash:'ad'.repeat(32)};
        const recovered=await other.reconcileSwapFundingBroadcast(trade,readers);
        const durableWitness=(await wallet.getSwapWatchObservations(trade)).first.funding;
        const durableMempool=(await other.getSwapWatchObservations(trade)).first;
        witnessReconciled=reconciled.witness_status==='match'&&mismatch.witness_status==='mismatch'&&
          mismatch.observation.outcome==='witness_mismatch'&&recovered.witness_status==='match'&&
          durableWitness.first_witness.wtxid===signed.wtxid&&durableWitness.first_witness_mismatch.wtxid==='9a'.repeat(32)&&
          durableMempool.mempool.first_seen.wtxid===signed.wtxid&&durableMempool.mempool.first_mismatch.wtxid==='a9'.repeat(32)&&
          durableMempool.pause.reason==='mempool_witness_mismatch'&&
          (await wallet.getSwapFundingBroadcasts(trade)).some(row=>row.status==='unknown')&&broadcasts===2;
        foreignPreview=await rejected(()=>other.freezeFunding(preview),/preview/);
      }finally{tips.purity=priorPurityTip;other.close();}
      const conflictPreview=await wallet.prepareFunding('purity',readers,[locator,second],policy,{...draft,fee_sat:'1001'});
      const conflict=await rejected(()=>wallet.freezeFunding(conflictPreview),/conflict/);
      const reused=await wallet.prepareFunding('purity',readers,[locator],policy,{...draft,context:{order:'other-fixture'}});
      const reserved=await rejected(()=>wallet.freezeFunding(reused),/reserved/);
      const rolledBack=(await wallet.listFrozenFunding()).length===1;
      const duplicate=await rejected(()=>wallet.prepareFunding('purity',readers,[locator,locator],policy,draft),/duplicate/);
      mode='moved-pool';
      const movedPool=await rejected(()=>wallet.prepareFunding('purity',readers,[locator,second],policy,draft),/mempool/);
      mode='stable';
      const before=scanCalls;
      const beforeHints=hintCalls;
      mode='wrong-owner';
      const foreign=await rejected(review,/wallet script/);
      const foreignNoScan=before===scanCalls;
      mode='spent';
      const spent=await rejected(review,/confirmed spend/);
      const spentNoHints=hintCalls===beforeHints;
      mode='wrong-amount';
      const altered=await rejected(review,/binding/);
      mode='shallow';
      const shallow=await rejected(review,/depth|binding/);
      mode='node-spend';
      const nodeSpend=await rejected(review,/not report/);
      mode='node-disagrees';
      const nodeDisagrees=await rejected(review,/not report/);
      mode='node-missing';
      const nodeMissing=await rejected(review,/not report/);
      mode='stale';
      const stale=await rejected(review,/snapshot/);
      mode='close';
      const entered=new Promise(resolve=>{notify=resolve;});
      const pending=rejected(review,/cancelled|unlocked/);
      await entered;
      wallet.close();
      const cancelled=await pending;
      return {ready:ready.wallet_id===wallet.id&&ready.chain==='purity'&&ready.confirmed.output.txid===txid&&
        ready.confirmed.output.script_pubkey===script&&ready.funds_authorized===false&&
        ready.signing_authorized===false&&ready.broadcast_authorized===false&&ready.node_hints.length===2,
        prepared,forged,riskBound,rootFloor,alienRisk,movedTip,secondBound,missingPeer,severalBlocks,movedPeerHints,
        staleFreeze,changedHints,durable,unfrozen,declined,revoked,unsignedAfterRevocation,approvalCancelled,staged,ciphertextOnly,
        cold,coldSigned,coldBound,localBinding,preflight,coldDisclosures,broadcastGate,coldBroadcast,witnessReconciled,mempoolGate,foreignPreview,conflict,reserved,rolledBack,
        duplicate,movedPool,foreign,foreignNoScan,spent,spentNoHints,altered,shallow,nodeSpend,nodeDisagrees,nodeMissing,stale,cancelled,closeObserved,recovery};
    }finally{wallet.close();}
  });
  const {recovery,...checks}=result;
  expect(checks).toEqual({ready:true,prepared:true,forged:true,riskBound:true,rootFloor:true,alienRisk:true,movedTip:true,
    secondBound:true,missingPeer:true,severalBlocks:true,movedPeerHints:true,staleFreeze:true,changedHints:true,durable:true,
    unfrozen:true,declined:true,revoked:true,unsignedAfterRevocation:true,approvalCancelled:true,staged:true,ciphertextOnly:true,
    cold:true,coldSigned:true,coldBound:true,localBinding:true,preflight:true,coldDisclosures:true,broadcastGate:true,coldBroadcast:true,witnessReconciled:true,mempoolGate:true,foreignPreview:true,
    conflict:true,reserved:true,rolledBack:true,duplicate:true,movedPool:true,foreign:true,foreignNoScan:true,spent:true,spentNoHints:true,altered:true,
    shallow:true,nodeSpend:true,nodeDisagrees:true,nodeMissing:true,stale:true,cancelled:true,closeObserved:true});
  expect(recovery.packet.format).toBe('purity-signet-wallet-recovery-v1');
  expect(Object.keys(recovery.packet).sort()).toEqual(['bitcoin_anchor','ciphertext','format','id','iv','purity_anchor']);
  expect(JSON.stringify(recovery.packet)).not.toContain(recovery.ownership.trade_id);
  const clean=await browser.newContext();
  const dispatchContext=await browser.newContext();
  try{
    const target=await clean.newPage();
    await loadTradingPage(target);
    const restored=await target.evaluate(async ({packet,ownership,funding})=>{
      const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
        import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
      ]);
      await wasm.default();
      const verifier={...wasm,verify_signet_swap_ownership:()=>JSON.stringify(ownership),
        verify_signet_signed_funding:()=>JSON.stringify(funding)};
      const key=new Uint8Array(32).fill(53),unlock=new Uint8Array(32).fill(54);
      const rejects=(work,pattern)=>work().then(()=>false,error=>pattern.test(String(error)));
      if((await Wallet.list()).length!==0)throw Error('target browser is not empty');
      const bad={...packet,ciphertext:(packet.ciphertext[0]==='0'?'1':'0')+packet.ciphertext.slice(1)};
      const wrong=await rejects(()=>Wallet.restoreRecoveryBackup(packet,new Uint8Array(32).fill(55),unlock,verifier),/could not be unlocked/);
      const tampered=await rejects(()=>Wallet.restoreRecoveryBackup(bad,key,unlock,verifier),/could not be unlocked/);
      const add=IDBObjectStore.prototype.add;
      let rollback;
      try{
        IDBObjectStore.prototype.add=function(value,key){
          if(this.name==='funding'&&String(key).startsWith('refund-broadcast/'))throw Error('fixture recovery write failure');
          return add.call(this,value,key);
        };
        rollback=await rejects(()=>Wallet.restoreRecoveryBackup(packet,key,unlock,verifier),/fixture recovery write failure/);
      }finally{IDBObjectStore.prototype.add=add;}
      const cancel=new AbortController();
      let cancelled;
      try{
        IDBObjectStore.prototype.add=function(value,key){
          const request=add.call(this,value,key);
          if(this.name==='funding'&&String(key).startsWith('refund-broadcast/'))
            cancel.abort(Error('fixture recovery cancelled before commit'));
          return request;
        };
        cancelled=await rejects(()=>Wallet.restoreRecoveryBackup(packet,key,unlock,verifier,cancel.signal),/fixture recovery cancelled/);
      }finally{IDBObjectStore.prototype.add=add;}
      const empty=(await Wallet.list()).length===0;
      const racers=await Promise.allSettled([Wallet.restoreRecoveryBackup(packet,key,unlock,verifier),
        Wallet.restoreRecoveryBackup(packet,key,unlock,verifier)]);
      const [opened,...duplicates]=racers.filter(row=>row.status==='fulfilled');
      if(!opened||duplicates.length)throw Error('recovery did not install atomically');
      const wallet=opened.value;
      wallet.close();
      return {wrong,tampered,rollback,cancelled,empty,ids:await Wallet.list()};
    },recovery);
    expect(restored).toEqual({wrong:true,tampered:true,rollback:true,cancelled:true,empty:true,ids:[recovery.packet.id]});
    await target.reload();
    const inspectRecovery=async ({packet,ownership,funding,refund,reorged,publicIdentity,initialDispatch,retry,disclosed,useElectrum})=>{
      const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
        import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
      ]);
      await wasm.default();
      let verifierMismatch=false,verifiedCalls=0;
      const verifier={...wasm,verify_signet_swap_ownership:()=>JSON.stringify(ownership),
        verify_signet_signed_funding:()=>JSON.stringify(funding),
        verify_signet_refund_candidate(chain,context,request,pubkey,original,raw,fee){
          if(chain!=='purity'||JSON.parse(context).order!=='fixture'||JSON.parse(request).leg!=='first'||
              pubkey!==publicIdentity.purity.pubkey||original!=='0001'||raw!=='00aabb'||fee!=='1200')
            throw Error('wrong recovered candidate verification input');
          verifiedCalls++;
          return JSON.stringify({...refund,format:'purity-signet-verified-refund-v1',network:'signet',
            wtxid:verifierMismatch?'71'.repeat(32):refund.wtxid,secret_exposure_authorized:false});
        }};
      const unlock=new Uint8Array(32).fill(54);
      const wallet=initialDispatch
        ?await Wallet.restoreRecoveryBackup(packet,new Uint8Array(32).fill(53),unlock,verifier)
        :await Wallet.open(packet.id,unlock,verifier);
      const trade=ownership.trade_id;
      const blocked=work=>work().then(()=>false,error=>/read-only recovery/.test(String(error)));
      const unusedReader=new Proxy({},{get(){throw Error('read-only wallet touched chain reader');}});
      let result;
      try{
        const [watch]=await wallet.listSwapWatches();
        const anchor=watch[ownership.local_leg], tip={network:'signet',chain:'purity',height:'327126',
          tip_hash:'e5'.repeat(32),activation_block_hash:packet.purity_anchor,funds_authorized:false,
          mtp:String(BigInt(refund.refund_locktime)+1n),sources:['https://proof.example/v1/query']};
        const prior=retry??disclosed;
        let creationBlock=prior?.creation_block_hash??reorged.latest.funding_block_hash;
        if(prior)tip.sources=[prior.endpoint];
        if(useElectrum)tip.sources=[(await import('/dist/signet-electrum.js')).PUBLIC_SIGNET_ELECTRUM.purity];
        let stale=false,scans=0,spent=true,poolSpent=false,tipReads=0;
        const chainReader={
          async getVerifiedSnapshot(){tipReads++;return tip;},
          getVerifiedBlockHash(snapshot,height){
            if(snapshot!==tip)throw Error('unexpected recovery tip');
            if(height===anchor.height)return anchor.block_hash;
            if(height==='327125')return creationBlock;
            if(height===tip.height)return tip.tip_hash;
            throw Error('unexpected recovery block height');
          },
          async discoverConfirmedScript(snapshot,script,start){
            if(snapshot!==tip||script!==funding.script_pubkey||start!==anchor.height)throw Error('unexpected recovery scan scope');
            scans++;
            return {network:'signet',chain:'purity',tip_height:tip.height,tip_hash:tip.tip_hash,
              start_height:start,script_pubkey:script,funds_authorized:false,utxo_status:'unknown',mempool_status:'unknown',
              matches:[{txid:funding.txid,wtxid:funding.wtxid,vout:'0',script_pubkey:script,amount_sat:funding.amount_sat,
                is_coinbase:false,creation_height:'327125',creation_block_hash:creationBlock,
                confirmations:'2',chain_status:spent?'spent':'no_confirmed_spend',spend:spent?{txid:refund.txid,wtxid:refund.wtxid,height:tip.height,
                  block_hash:tip.tip_hash,confirmations:'1'}:null}]};
          },
          async getConfirmedOutpoint(snapshot,script,height,txid,vout){
            if(height!=='327125'||txid!==funding.txid||vout!=='0')throw Error('wrong outpoint');
            const scan=await this.discoverConfirmedScript(snapshot,script,anchor.height);
            return {...scan,output:scan.matches[0]};
          },
          async getOutpointStatusHints(snapshot,txid,vout){
            if(snapshot!==tip||txid!==funding.txid||vout!=='0')throw Error('wrong node hint scope');
            const utxo={amount_sat:funding.amount_sat,script_pubkey:funding.script_pubkey,confirmations:'2',coinbase:false};
            return [{source:useElectrum?'signet_public_outpoint_hint':'signet_core_outpoint_hint',endpoint:tip.sources[0],txid,vout,tip_hash:tip.tip_hash,tip_height:tip.height,
              chain_utxo:utxo,mempool_utxo:poolSpent?null:utxo,spending_txid:poolSpent?refund.txid:null,
              mempool_sequence:useElectrum?null:'7',funds_authorized:false,broadcast_authorized:false}];
          },
          async recheckVerifiedTip(snapshot){this.assertCurrentSnapshot(snapshot);},
          assertCurrentSnapshot(snapshot){if(stale||snapshot!==tip)throw Error('recovery tip moved');},
        };
        if(initialDispatch){
          spent=false;
          const endpoint=tip.sources[0];
          let disclosures=0,broadcasts=0;
          const checkWire=(snapshot,recipient,tx)=>{
            if(snapshot!==tip||recipient!==endpoint||tx.raw!=='00aabb'||tx.txid!==refund.txid||tx.wtxid!==refund.wtxid||
                tx.fee_sat!=='1200'||tx.vsize!==refund.vsize||tx.refund_locktime!==refund.refund_locktime)
              throw Error('wrong recovered refund disclosed');
            return {endpoint,chain:'purity',txid:tx.txid,wtxid:tx.wtxid,vsize:tx.vsize,fee_sat:tx.fee_sat,
              refund_locktime:tx.refund_locktime,tip_hash:tip.tip_hash,tip_height:tip.height};
          };
          chainReader.preflightRefund=async (snapshot,recipient,tx,save)=>{
            const wire=checkWire(snapshot,recipient,tx);
            await save({...wire,blocks:tx.blocks});
            disclosures++;
            return {...wire,source:'signet_core_refund_policy_hint',requested_blocks:tx.blocks,mempool_acceptance:'allowed',
              funds_authorized:false,broadcast_authorized:false};
          };
          chainReader.broadcastRefund=async (snapshot,recipient,tx,save)=>{
            const wire=checkWire(snapshot,recipient,tx);
            await save(wire);
            const other=await Wallet.open(packet.id,unlock,verifier);
            try{
              const rows=await other.getRecoveredRefundSubmissions(trade);
              if(!rows.some(row=>row.kind==='broadcast'&&row.status==='unknown'&&row.wtxid===refund.wtxid))
                throw Error('recovered refund broadcast was not recorded before dispatch');
            }finally{other.close();}
            broadcasts++;
            throw Error('fixture recovered refund response lost');
          };
          const rejects=(work,pattern)=>work().then(()=>false,error=>pattern.test(String(error)));
          const preflight=(approve,url=endpoint)=>retry
            ?wallet.preflightRecoveredRefundRetry(trade,chainReader,retry.attempt_id,'6',approve)
            :wallet.preflightRecoveredRefund(trade,chainReader,'327125','1200',url,'6',approve);
          const broadcast=(id,approve)=>retry
            ?wallet.broadcastRecoveredRefundRetry(trade,chainReader,retry.attempt_id,id,approve)
            :wallet.broadcastRecoveredRefund(trade,chainReader,'327125','1200',endpoint,id,approve);
          const forbidden=()=>{throw Error('unexpected recovery dispatch approval');};
          const importedHistory=JSON.stringify(await wallet.getSwapRefundSubmissions(trade));
          const importedReview=JSON.stringify(await wallet.getSwapRefundReconciliation(trade));
          let witness=refund.wtxid;
          if(prior){
            chainReader.getRefundMempoolHint=async(snapshot,url,id)=>{
              if(snapshot!==tip||url!==endpoint||id!==refund.txid)throw Error('wrong recovery retry mempool request');
              return {source:useElectrum?'signet_public_refund_mempool_hint':'signet_core_refund_mempool_hint',endpoint,txid:id,wtxid:witness,tip_hash:tip.tip_hash,
                tip_height:tip.height,mempool_sequence:useElectrum?null:'9',funds_authorized:false,broadcast_authorized:false};
            };
          }
          if(disclosed&&!useElectrum){
            if(!await rejects(()=>broadcast(disclosed.attempt_id,forbidden),/allowed preflight/)||
                !await rejects(()=>preflight(forbidden),/mempool/)||
                disclosures!==0||broadcasts!==0)throw Error('imported disclosure authorized sending');
            witness=null;
            creationBlock='79'.repeat(32);
            if(!await rejects(()=>preflight(forbidden),/prior disclosure/))throw Error('disconnected disclosure was reused');
            creationBlock=disclosed.creation_block_hash;
            if(!await rejects(()=>preflight(()=>{witness=refund.wtxid;return true;}),/mempool/))
              throw Error('node reported the prior disclosure after approval');
            witness=null;
          }
          if(retry){
            const observe=()=>wallet.reviewRecoveredRefund(trade,chainReader,undefined,retry.attempt_id);
            if(!await rejects(()=>preflight(forbidden),/reconciled absence/)||
                (await observe()).mempool?.latest.status!=='match'||
                !await rejects(()=>preflight(forbidden),/reconciled absence/))
              throw Error('recovery retry accepted without fresh absence');
            witness=null;
            if((await observe()).mempool?.latest.status!=='not_reported'||
                !await rejects(()=>wallet.preflightRecoveredRefundRetry(trade,chainReader,retry.retry_of,'6',forbidden),/latest broadcast/)||
                !await rejects(()=>preflight(()=>{witness=refund.wtxid;return true;}),/mempool changed/))
              throw Error('recovery retry accepted stale lineage or evidence');
            witness=null;
          }
          const approval=(operation,request)=>{
            if(request.operation!==operation||request.recovery_only!==true||request.txid!==refund.txid||
                request.wtxid!==refund.wtxid||request.endpoint!==endpoint||request.retry_of!==retry?.attempt_id||
                Object.hasOwn(request,'raw')||Object.hasOwn(request,'signed_tx_hex'))throw Error('wrong recovery approval');
            return true;
          };
          if(useElectrum){
            if(disclosed&&!await rejects(()=>broadcast(null,forbidden),/mempool changed/))
              throw Error('recovered Electrum refund ignored the previously disclosed transaction');
            witness=null;
            if(await broadcast(null,()=>false)!==null||disclosures!==0||broadcasts!==0)
              throw Error('refused recovered Electrum refund uploaded a transaction');
            const sent=await broadcast(null,request=>{
              if(request.preflight_attempt_id!==null)throw Error('unexpected recovered Electrum preflight');
              return approval('BROADCAST_SIGNET_REFUND',request);
            });
            const reopened=await Wallet.open(packet.id,unlock,verifier);
            try{
              const [record]=await reopened.getRecoveredRefundSubmissions(trade);
              if(sent?.status!=='unknown'||record?.attempt_id!==sent.attempt_id||record.recovery_only!==true||
                  record.preflight_attempt_id!==null||record.wtxid!==refund.wtxid||disclosures!==0||broadcasts!==1||
                  !await rejects(()=>broadcast(null,forbidden),/prior broadcast/))
                throw Error('recovered Electrum refund did not preserve the original attempt');
              return {recoveredDispatch:true};
            }finally{reopened.close();}
          }
          if(!await rejects(()=>broadcast('90'.repeat(32),forbidden),/allowed preflight/)||
              await preflight(()=>false)!==null||
              (!retry&&!await rejects(()=>preflight(forbidden,'https://other.invalid/v1/query'),/verified endpoint/))||
              !await rejects(()=>preflight(()=>{poolSpent=true;return true;}),/report the verified input available/)||
              disclosures!==0||broadcasts!==0)throw Error('recovered refund bypassed disclosure gates');
          poolSpent=false;
          const dry=await preflight(request=>approval('PREFLIGHT_SIGNET_REFUND',request));
          if(dry?.status!=='allowed'||await broadcast(dry.attempt_id,()=>false)!==null||
              !await rejects(()=>broadcast(dry.attempt_id,()=>{stale=true;return true;}),/tip moved/)||
              broadcasts!==0)throw Error('recovered refund bypassed broadcast gates');
          stale=false;
          const sent=await broadcast(dry.attempt_id,request=>approval('BROADCAST_SIGNET_REFUND',request));
          const other=await Wallet.open(packet.id,unlock,verifier);
          try{
            const rows=await other.getRecoveredRefundSubmissions(trade);
            if(sent?.status!=='unknown'||sent.recovery_only!==true||
                !rows.some(row=>row.attempt_id===sent.attempt_id&&row.status==='unknown')||
                rows.some(row=>Object.hasOwn(row,'raw')||Object.hasOwn(row,'signed_tx_hex'))||
                JSON.stringify(await other.getSwapRefundSubmissions(trade))!==importedHistory||
                JSON.stringify(await other.getSwapRefundReconciliation(trade))!==importedReview||
                !await rejects(()=>broadcast(dry.attempt_id,forbidden),retry?/latest broadcast/:/prior broadcast/)||
                !await rejects(()=>preflight(forbidden),retry?/latest broadcast/:/prior broadcast/)||disclosures!==1||broadcasts!==1)
              throw Error('recovered refund dispatch did not retain isolated history');
            if(retry){
              const review=await other.reviewRecoveredRefund(trade,chainReader,undefined,sent.attempt_id);
              if(review.mempool?.latest.attempt_id!==sent.attempt_id||
                  await other.preflightRecoveredRefundRetry(trade,chainReader,sent.attempt_id,'6',request=>{
                    if(request.retry_of!==sent.attempt_id||request.wtxid!==refund.wtxid)throw Error('wrong recovery retry successor');
                    return false;
                  })!==null)throw Error('recovery retry lineage did not advance after reopening');
            }
            spent=true;
            const observed=await other.reviewRecoveredRefund(trade,chainReader);
            if(observed.latest.state!=='refund_confirmed'||observed.latest.matched_attempt_id!==sent.attempt_id)
              throw Error('recovered broadcast was not matched to the exact confirmed witness');
            return {recoveredDispatch:true};
          }finally{other.close();}
        }
        const before=await wallet.getRecoveredRefundReview(trade);
        const observed=await wallet.reviewRecoveredRefund(trade,chainReader);
        stale=true;
        const staleBlocked=await wallet.reviewRecoveredRefund(trade,chainReader)
          .then(()=>false,error=>/recovery tip moved/.test(String(error)));
        const separate=before===null&&scans===2&&observed.latest.state==='refund_confirmed'&&observed.latest.tip_hash===tip.tip_hash&&
          observed.latest.spend.wtxid===refund.wtxid&&observed.funds_authorized===false&&observed.broadcast_authorized===false&&
          observed.mempool===undefined&&JSON.stringify(observed.first_confirmation_reorg)===JSON.stringify(reorged.first_confirmation_reorg)&&
          JSON.stringify(await wallet.getRecoveredRefundReview(trade))===JSON.stringify(observed);
        stale=false;
        const assess=()=>wallet.assessRecoveredRefund(trade,chainReader,'327125','1200');
        const rejects=(work,pattern)=>work().then(()=>false,error=>pattern.test(String(error)));
        const spentBlocked=await rejects(assess,/confirmed, unspent funding/);
        spent=false;
        tip.mtp=refund.refund_locktime;
        const mtpBlocked=await rejects(assess,/MTP strictly above/);
        tip.mtp=String(BigInt(refund.refund_locktime)+1n);
        poolSpent=true;
        const poolBlocked=await rejects(assess,/report the verified input available/);
        poolSpent=false;
        const importedDispatchBlocked=await rejects(()=>wallet.preflightRecoveredRefund(trade,chainReader,'327125','1200',
          tip.sources[0],'6',()=>{throw Error('unexpected recovery dispatch approval');}),/prior broadcast/);
        const readsBeforeMismatch=tipReads;
        verifierMismatch=true;
        const mismatchBlocked=await rejects(assess,/candidate verification mismatch/)&&tipReads===readsBeforeMismatch;
        verifierMismatch=false;
        const assessment=await assess();
        const verifiedCandidate=assessment.candidate.txid===refund.txid&&assessment.candidate.wtxid===refund.wtxid&&
          assessment.tip_hash===tip.tip_hash&&assessment.creation_height==='327125'&&assessment.mtp===tip.mtp&&
          assessment.funds_authorized===false&&assessment.broadcast_authorized===false&&
          !Object.hasOwn(assessment.candidate,'signed_tx_hex')&&verifiedCalls===5&&
          JSON.stringify(await wallet.getRecoveredRefundReview(trade))===JSON.stringify(observed);
        result={readOnly:wallet.recoveryOnly,publicIdentity:await wallet.getPublic(),
        refund:await wallet.getSwapRefundCandidate(trade,'1200'),history:await wallet.getSwapRefundSubmissions(trade),
        reorged:await wallet.getSwapRefundReconciliation(trade),signed:(await wallet.listSignedFunding()).length,
        stageBlocked:await blocked(()=>wallet.stageSwapRefund(trade,unusedReader,'327125',
          {fee_sat:'1200',local_fee_cap:'1500',local_min_net_amount:'546'},()=>{throw Error('unexpected approval');})),
        retryBlocked:await blocked(()=>wallet.preflightSwapRefundRetry(trade,unusedReader,'a1'.repeat(32),'6',
          ()=>{throw Error('unexpected approval');})),
        observationBlocked:await blocked(()=>wallet.reconcileSwapRefund(trade,unusedReader)),
        fundingBlocked:await blocked(()=>wallet.stageFundingSignature(null,null,()=>{throw Error('unexpected approval');})),
        seedExportBlocked:await blocked(()=>wallet.exportBackup(new Uint8Array(32).fill(53))),
        staleBlocked,separate,observed,spentBlocked,mtpBlocked,poolBlocked,mismatchBlocked,verifiedCandidate,importedDispatchBlocked,
      };}finally{wallet.close();}
      const reopened=await Wallet.open(packet.id,new Uint8Array(32).fill(54),verifier);
      const coldReview=JSON.stringify(await reopened.getRecoveredRefundReview(trade))===JSON.stringify(result.observed);
      reopened.close();
      await new Promise((resolve,reject)=>{
        const open=indexedDB.open('purity-signet-wallet-v1');
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
          const db=open.result,tx=db.transaction('vaults','readwrite'),store=tx.objectStore('vaults');
          const read=store.get(packet.id);
          read.onsuccess=()=>{
            const {recovery_only,...withoutFence}=read.result;
            if(recovery_only!==true){tx.abort();return;}
            store.put(withoutFence,packet.id);
          };
          tx.onabort=()=>{db.close();reject(tx.error??Error('recovery marker missing'));};
          tx.oncomplete=()=>{db.close();resolve();};
        };
      });
      const fenceAuthenticated=await Wallet.open(packet.id,new Uint8Array(32).fill(54),verifier)
        .then(reopened=>{reopened.close();return false;},()=>true);
      const {observed,...checks}=result;
      return {...checks,coldReview,fenceAuthenticated};
    };
    const dispatchTarget=await dispatchContext.newPage();
    await loadTradingPage(dispatchTarget);
    const initial=await dispatchTarget.evaluate(inspectRecovery,{...recovery,packet:recovery.beforeRefundDispatch,initialDispatch:true});
    expect(initial).toEqual({recoveredDispatch:true});
    const electrumContext=await browser.newContext();
    try{
      const electrumTarget=await electrumContext.newPage();
      await loadTradingPage(electrumTarget);
      const electrum=await electrumTarget.evaluate(inspectRecovery,{...recovery,packet:recovery.beforeRefundBroadcast,
        initialDispatch:true,useElectrum:true,disclosed:recovery.disclosureSource});
      expect(electrum).toEqual({recoveredDispatch:true});
    }finally{await electrumContext.close();}
    const disclosureContext=await browser.newContext();
    try{
      const disclosureTarget=await disclosureContext.newPage();
      await loadTradingPage(disclosureTarget);
      const disclosed=await disclosureTarget.evaluate(inspectRecovery,{...recovery,packet:recovery.beforeRefundBroadcast,
        initialDispatch:true,disclosed:recovery.disclosureSource});
      expect(disclosed).toEqual({recoveredDispatch:true});
    }finally{await disclosureContext.close();}
    const retryContext=await browser.newContext();
    try{
      const retryTarget=await retryContext.newPage();
      await loadTradingPage(retryTarget);
      const retried=await retryTarget.evaluate(inspectRecovery,{...recovery,packet:recovery.beforeRecoveryRetry,
        initialDispatch:true,retry:recovery.retrySource});
      expect(retried).toEqual({recoveredDispatch:true});
    }finally{await retryContext.close();}
    const cold=await target.evaluate(inspectRecovery,recovery);
    expect(cold).toEqual({readOnly:true,publicIdentity:recovery.publicIdentity,refund:recovery.refund,
      history:recovery.history,reorged:recovery.reorged,signed:1,stageBlocked:true,retryBlocked:true,
      observationBlocked:true,fundingBlocked:true,seedExportBlocked:true,staleBlocked:true,separate:true,coldReview:true,fenceAuthenticated:true,
      spentBlocked:true,mtpBlocked:true,poolBlocked:true,mismatchBlocked:true,verifiedCandidate:true,importedDispatchBlocked:true});
  }finally{await dispatchContext.close();await clean.close();}
});

for(const publicSource of [false,true])test(publicSource?'public Signet wallet redeems with separate disclosure and recovered reconciliation':
  'Signet wallet stages an encrypted secret-free redeem from the durable peer notice',async({page,browser},testInfo)=>{
  const seed=new Uint8Array(32).fill(7),nonce='e8'.repeat(32),anchor=Math.floor(Date.now()/1000)-2;
  const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
  const identity=JSON.parse(native.derive_browser_signet_wallet_public(seed));
  const fixture=ownedSignetFundingFixture(seed,nonce,identity,{anchor});
  const id='8d'.repeat(32),iv=Buffer.alloc(12,55),domain='Purity/SignetWallet/v1',format='purity-signet-wallet-backup-v1';
  const bitcoin_anchor=identity.bitcoin.activation_block_hash,purity_anchor=identity.purity.activation_block_hash;
  const backupKey=Buffer.from(hkdfSync('sha256',Buffer.alloc(32,52),Buffer.from(id,'hex'),domain+'/'+format,32));
  const cipher=createCipheriv('aes-256-gcm',backupKey,iv);
  cipher.setAAD(Buffer.from(JSON.stringify([domain,format,id,bitcoin_anchor,purity_anchor])));
  const backup={format,id,bitcoin_anchor,purity_anchor,iv:iv.toString('hex'),
    ciphertext:Buffer.concat([cipher.update(seed),cipher.final(),cipher.getAuthTag()]).toString('hex')};
  backupKey.fill(0);seed.fill(0);
  await loadTradingPage(page);
  await page.clock.setFixedTime(new Date((anchor+1)*1000));
  const result=await page.evaluate(async ({fixture,nonce,backup,publicSource})=>{
    const [{BrowserSignetWallet:Wallet},wasm,{PUBLIC_SIGNET_MEMPOOL}]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/signet-public-mempool.js'),
    ]);
    await wasm.default();
    const {context,participant_ready,first_notice}=fixture;
    const seed=new Uint8Array(32).fill(7),unlock=new Uint8Array(32).fill(51),peerSeed=new Uint8Array(32).fill(8);
    const trade=context.accept.payload.trade_id,chain='bitcoin';
    const endpoint=publicSource?PUBLIC_SIGNET_MEMPOOL[chain]:'https://node.example/v1/query';
    const fees={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'};
    const reports=JSON.parse(wasm.derive_browser_signet_wallet_public(seed));
    const tips=Object.fromEntries(['bitcoin','purity'].map((name,index)=>[name,{
      network:'signet',chain:name,height:'327024',tip_hash:String(index+5).repeat(64),
      activation_block_hash:reports[name].activation_block_hash,
      sources:[publicSource?PUBLIC_SIGNET_MEMPOOL[name]:endpoint],funds_authorized:false,
    }]));
    let output,localOutput,raw,available=true,wrongProof=false,wrongRisk=false,movedRisk=false,signs=0,assemblies=0;
    let disclosures=0, broadcasts=0, loseReply=false, redeemPoolCalls=0, redeemPoolWitness=null, confirmedSpend=null;
    let redeemPoolUnavailable=false;
    let redeemTransportReader=null;
    const originalBitcoinTip=tips.bitcoin.tip_hash;
    const verifier={...wasm,sign_signet_redeem(...args){signs++;return wasm.sign_signet_redeem(...args);},
      assemble_signet_first_redeem(...args){assemblies++;return wasm.assemble_signet_first_redeem(...args);}};
    const readers=Object.fromEntries(['bitcoin','purity'].map(name=>[name,{
      async getVerifiedSnapshot(){return tips[name];},
      assertCurrentSnapshot(tip){if(tip!==tips[name])throw Error('tip moved');},
      getVerifiedBlockHash(tip,height){
        this.assertCurrentSnapshot(tip);
        if(name==='bitcoin'&&height==='327024')return originalBitcoinTip;
        if(height!==tip.height)throw Error('wrong height');
        return tip.tip_hash;
      },
      async recheckVerifiedTip(tip){
        if(redeemTransportReader===name)throw Error('Signet reader unavailable');
        this.assertCurrentSnapshot(tip);
      },
      async preflightRedeem(tip,url,request,beforeUpload){
        this.assertCurrentSnapshot(tip);
        const {raw:signedRaw,...metadata}=request;
        const scope={...metadata,endpoint:url,chain:name,tip_hash:tip.tip_hash,tip_height:tip.height};
        redeemTransportReader=name;
        try{await beforeUpload(scope);}finally{redeemTransportReader=null;}
        const history=await wallet.getSwapFirstRedeemPreflights(trade);
        if(history.filter(entry=>entry.status==='unknown'&&entry.scope.wtxid===metadata.wtxid&&entry.hint===null).length!==1)
          throw Error('attempt was not durable before upload');
        if(wasm.signet_funding_mempool_wtxid(signedRaw,metadata.txid)!==metadata.wtxid)throw Error('wrong redeem bytes');
        disclosures++;
        if(loseReply)throw Error('fixture reply lost');
        const {blocks,chain:_,...response}=scope;
        return {...response,requested_blocks:blocks,source:publicSource?'signet_public_redeem_policy_hint':'signet_core_redeem_policy_hint',estimate:null,
          mempool_acceptance:'allowed',funds_authorized:false,broadcast_authorized:false};
      },
      async broadcastRedeem(tip,url,request,beforeUpload){
        this.assertCurrentSnapshot(tip);
        const {raw:signedRaw,...metadata}=request;
        const scope={...metadata,endpoint:url,chain:name,tip_hash:tip.tip_hash,tip_height:tip.height};
        redeemTransportReader=name;
        try{await beforeUpload(scope);}finally{redeemTransportReader=null;}
        const pending=await wallet.getSwapFirstRedeemBroadcast(trade);
        if(pending?.status!=='unknown'||pending.scope.wtxid!==metadata.wtxid||pending.outcome!==null)
          throw Error('broadcast attempt was not durable before upload');
        if(wasm.signet_funding_mempool_wtxid(signedRaw,metadata.txid)!==metadata.wtxid)throw Error('wrong broadcast bytes');
        broadcasts++;
        const {chain:_,...response}=scope;
        return {...response,source:publicSource?'signet_public_redeem_submission':'signet_core_redeem_submission',
          state:'accepted',funds_authorized:false,broadcast_authorized:false};
      },
      async getRedeemMempoolHint(tip,url,txid){
        this.assertCurrentSnapshot(tip);
        if(name!==chain||url!==endpoint)throw Error('wrong redeem mempool target');
        redeemPoolCalls++;
        if(redeemPoolUnavailable)throw Error('fixture node unavailable');
        return {source:publicSource?'signet_public_redeem_mempool_hint':'signet_core_redeem_mempool_hint',
          endpoint:url,txid,wtxid:redeemPoolWitness,tip_hash:tip.tip_hash,
          tip_height:tip.height,mempool_sequence:publicSource?null:'7',funds_authorized:false,broadcast_authorized:false};
      },
      async discoverConfirmedScript(tip,script,start){
        this.assertCurrentSnapshot(tip);
        const funding=name===chain?output:localOutput;
        const matches=funding?[name===chain&&tip.height!=='327024'?{...funding,confirmations:'2',
          spend:confirmedSpend,chain_status:confirmedSpend?'spent':'no_confirmed_spend'}:funding]:[];
        return {network:'signet',chain:name,tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,
          script_pubkey:script,matches,
          funds_authorized:false,mempool_status:'unknown',utxo_status:'unknown'};
      },
      async getVerifiedTransaction(tip,height,txid,wtxid){
        this.assertCurrentSnapshot(tip);
        if(name!==chain||height!==tip.height||txid!==output.txid||wtxid!==output.wtxid)throw Error('wrong transaction lookup');
        return {network:'signet',chain:name,height,txid,wtxid:wrongProof?'23'.repeat(32):wtxid,
          block_hash:tip.tip_hash,tip_hash:tip.tip_hash,tip_height:tip.height,tx_hex:raw,funds_authorized:false};
      },
      async getOutpointStatusHints(tip,txid,vout){
        this.assertCurrentSnapshot(tip);
        const expected=name===chain?output:localOutput;
        if(expected.txid!==txid||vout!=='0')throw Error('wrong reveal outpoint');
        const utxo={amount_sat:expected.amount_sat,script_pubkey:expected.script_pubkey,confirmations:'1',coinbase:false};
        return [{source:publicSource?'signet_public_outpoint_hint':'signet_core_outpoint_hint',endpoint:tip.sources[0],txid,vout,
          tip_hash:tip.tip_hash,tip_height:tip.height,mempool_sequence:publicSource?null:'7',
          chain_utxo:utxo,mempool_utxo:available?utxo:null,spending_txid:available?null:'44'.repeat(32),
          funds_authorized:false,broadcast_authorized:false}];
      },
      async assessSwapReveal(tip,second,other,ctx,request,heights){
        this.assertCurrentSnapshot(tip);
        const input=JSON.parse(request),review=input.review,first=review.first_notice,secondNotice=review.second_notice;
        if(name!=='purity'||second!==readers.bitcoin||other!==tips.bitcoin||JSON.parse(ctx).accept.event_id!==context.accept.event_id||
            first.payload.txid!==localOutput.txid||secondNotice.payload.txid!==output.txid||input.first_funding_wtxid!==localOutput.wtxid||
            input.second_funding_wtxid!==output.wtxid||heights.first!=='327024'||heights.second!=='327024')
          throw Error('wrong reveal input');
        const leg=(notice,out,snapshot)=>({notice_event_id:notice.event_id,chain_profile:context.accept.payload.settlement[notice.payload.leg].chain_profile,
          funding_txid:out.txid,funding_wtxid:out.wtxid,funding_vout:'0',funding_height:out.creation_height,
          funding_block:out.creation_block_hash,tip_hash:snapshot.tip_hash,tip_height:snapshot.height,script_pubkey:out.script_pubkey,
          amount_sat:out.amount_sat,confirmations:'1'});
        return {format:'purity-signet-reveal-review-v1',network:'signet',trade_id:trade,agreement_id:context.accept.payload.agreement_id,
          accept_event_id:context.accept.event_id,policy:review.policy,
          first:leg(first,movedRisk?{...localOutput,creation_block_hash:'72'.repeat(32)}:localOutput,tip),
          second:leg(secondNotice,wrongRisk?{...output,wtxid:'28'.repeat(32)}:output,other),
          utc_lower:review.utc_lower,utc_upper:review.utc_upper,expires_at_utc:review.utc_upper,
          funds_authorized:false,secret_exposure_authorized:false};
      },
    }]));
    const wallet=await Wallet.restore(backup,new Uint8Array(32).fill(52),unlock,verifier);
    const rejected=(work,reason)=>work().then(()=>false,error=>reason.test(String(error)));
    try{
      const watch=await wallet.installSwapWatch(nonce,context,readers);
      const ready=await wallet.stageSwapReady(trade,readers,'300');
      const refuse=()=>{throw Error('unexpected redeem approval');};
      const stage=approve=>wallet.stageSwapRedeemSignature(trade,readers[chain],fees,approve);
      if(!await rejected(()=>stage(refuse),/durable peer funding notice/))throw Error('staging without peer notice');
      const seal=(event,byte)=>wasm.seal_event(event,JSON.stringify(context.order),'02'.padStart(64,'0'),
        JSON.stringify({nonce:byte.repeat(32),entropy:'c5'.repeat(32),aux:'c6'.repeat(32)}),context.now_utc);
      await wallet.recordSwapPeerReady(trade,seal(JSON.stringify(participant_ready),'c3'));
      const owner=JSON.parse(wasm.derive_browser_signet_wallet_public(peerSeed))[chain];
      const leg=watch.ownership.second;
      const request=JSON.stringify({leg:'second',inputs:[{txid:'42'.repeat(32),vout:'1',
        amount:String(BigInt(leg.amount_sat)+20000n),script_pubkey:owner.script_pubkey}],
        change_script:owner.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',
        initiator_ready:JSON.parse(ready.event_json),participant_ready});
      const ctx=JSON.stringify(context),template=JSON.parse(wasm.build_signet_funding_template(chain,ctx,request,owner.pubkey));
      const signed=JSON.parse(wasm.sign_signet_funding_template(peerSeed,chain,ctx,request,template.unsigned_tx_hex));
      raw=signed.signed_tx_hex;
      const {event_id,signature,...body}=first_notice;
      const event=wasm.sign_event(JSON.stringify({...body,author_pubkey:participant_ready.author_pubkey,created_at:context.now_utc,
        expires_at:String(Number(context.now_utc)+60),payload:{...body.payload,leg:'second',trade_id:trade,
          agreement_id:watch.ownership.agreement_id,txid:signed.txid,amount:leg.amount_sat,script_hash:leg.script_pubkey.slice(4),
          ready_events:[JSON.parse(ready.event_json),participant_ready]}}),'02'.padStart(64,'0'),'00'.repeat(32),context.now_utc);
      const notice=await wallet.recordSwapPeerFundingNotice(trade,event);
      output={txid:signed.txid,wtxid:signed.wtxid,vout:'0',amount_sat:leg.amount_sat,script_pubkey:leg.script_pubkey,
        creation_height:'327024',creation_block_hash:tips[chain].tip_hash,confirmations:'1',is_coinbase:false,
        chain_status:'no_confirmed_spend',spend:null};
      wrongProof=true;
      const mismatched=await rejected(()=>stage(refuse),/proof/);
      wrongProof=false;
      const denied=await stage(()=>false)===null;
      const poolChanged=await rejected(()=>stage(()=>{available=false;return true;}),/available/);
      available=true;
      const empty=await wallet.getSwapRedeemSignature(trade,'1000')===null&&signs===0;
      const approve=request=>request.operation==='SIGN_SIGNET_REDEEM'&&request.funding_wtxid===signed.wtxid&&
        request.funding_notice_id===notice.event_id&&!Object.hasOwn(request,'tx_hex')&&!Object.hasOwn(request,'secret');
      const [first,duplicate]=await Promise.all([stage(approve),stage(refuse)]);
      const policy={max_clock_uncertainty:'2',second_fee_budget:'1000'};
      const review=(fee=fees.fee_sat,p=policy)=>wallet.reviewSwapReveal(trade,readers,fee,p);
      if(!await rejected(()=>review(),/local funding notice/))throw Error('reveal reviewed without the local notice');
      const localKey=reports.purity;
      const localRequest=JSON.stringify({...JSON.parse(request),leg:'first',change_script:localKey.script_pubkey,
        inputs:[{txid:'43'.repeat(32),vout:'0',amount:String(BigInt(watch.ownership.first.amount_sat)+20000n),script_pubkey:localKey.script_pubkey}]});
      const localTemplate=JSON.parse(wasm.build_signet_funding_template('purity',ctx,localRequest,localKey.pubkey));
      const local=JSON.parse(wasm.sign_signet_funding_template(seed,'purity',ctx,localRequest,localTemplate.unsigned_tx_hex));
      const {canonicalJson}=await import('/dist/canonical.js');
      const domain='Purity/SignetWallet/v1',format='purity-signet-wallet-frozen-funding-v1',encode=value=>new TextEncoder().encode(value);
      const hex=bytes=>Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
      const master=await crypto.subtle.importKey('raw',unlock,'HKDF',false,['deriveKey']);
      const key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:Uint8Array.from(wallet.id.match(/../g),b=>parseInt(b,16)),
        info:encode(domain+'/'+format)},master,{name:'AES-GCM',length:256},false,['encrypt']);
      const suffix=wallet.id+'/'+hex(await crypto.subtle.digest('SHA-256',encode(canonicalJson([trade,'first']))));
      const info={wallet_id:wallet.id,template:localTemplate,funds_authorized:false,signing_authorized:false,broadcast_authorized:false};
      const journal=await Promise.all([
        ['record/'+suffix,{format,...info}],
        ['signed/'+suffix,{metadata:{...info,format:'purity-signet-wallet-signed-funding-v1',wtxid:local.wtxid,vsize:local.vsize,
          signed_at_utc:context.now_utc},context_json:ctx,request_json:localRequest,signed_tx_hex:local.signed_tx_hex}],
      ].map(async([slot,value])=>{
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const additionalData=encode(JSON.stringify([domain,format,wallet.id,backup.bitcoin_anchor,backup.purity_anchor,slot]));
        return [slot,{iv:hex(iv),ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,encode(JSON.stringify(value)))}];
      }));
      await new Promise((resolve,reject)=>{
        const open=indexedDB.open('purity-signet-wallet-v1');
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
          const db=open.result,tx=db.transaction('funding','readwrite');
          for(const [slot,row] of journal)tx.objectStore('funding').add(row,slot);
          tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>{db.close();reject(tx.error);};
        };
      });
      localOutput={...output,txid:local.txid,wtxid:local.wtxid,amount_sat:watch.ownership.first.amount_sat,
        script_pubkey:watch.ownership.first.script_pubkey,creation_block_hash:tips.purity.tip_hash};
      await wallet.observeSwapWatch(trade,readers);
      const ownNotice=await wallet.stageSwapFundingNotice(trade,'300');
      const noSignature=await rejected(()=>review('1001',{...policy,second_fee_budget:'1001'}),/staged redeem signature/);
      wrongRisk=true;
      const wrongWitness=await rejected(()=>review(),/reveal.*binding/);
      wrongRisk=false;
      available=false;
      const unavailable=await rejected(()=>review(),/available/);
      available=true;
      const risk=await review();
      const mark=approve=>wallet.commitSwapRevealBoundary(trade,readers,fees.fee_sat,policy,approve);
      const deniedBoundary=await mark(()=>false)===null;
      const changedBoundary=await rejected(()=>mark(()=>{available=false;return true;}),/available/);
      available=true;
      const movedBoundary=await rejected(()=>mark(()=>{movedRisk=true;return true;}),/scope changed/);
      movedRisk=false;
      const boundaryAbsent=await wallet.getSwapRevealBoundary(trade)===null;
      const assemblyBlocked=await rejected(()=>wallet.stageSwapFirstRedeem(trade),/durable reveal boundary/)&&assemblies===0;
      let approvals=0;
      const approveBoundary=request=>{
        approvals++;
        if(request.operation!=='APPROVE_SIGNET_SECRET_EXPOSURE'||request.review.redeem_txid!==first.txid||
            request.review.risk.first.funding_wtxid!==local.wtxid||request.review.risk.second.funding_wtxid!==signed.wtxid||
            Object.hasOwn(request,'secret')||Object.hasOwn(request,'signed_tx_hex'))throw Error('invalid approval scope');
        return true;
      };
      const add=IDBObjectStore.prototype.add;
      let writeRejected=false;
      try{
        IDBObjectStore.prototype.add=function(value,slot){
          if(typeof slot==='string'&&slot.startsWith('reveal-boundary/'))throw Error('fixture reveal marker write failed');
          return add.call(this,value,slot);
        };
        writeRejected=await rejected(()=>mark(()=>true),/marker write failed/)&&await wallet.getSwapRevealBoundary(trade)===null;
      }finally{IDBObjectStore.prototype.add=add;}
      const [committed,duplicateBoundary]=await Promise.all([mark(approveBoundary),
        rejected(()=>mark(refuse),/boundary already recorded/)]);
      await wallet.stageSwapAbort(trade,"PROTECTIVE_ONLY","300",()=>true);
      if(!(await wallet.getSwapTermination(trade)).paused)throw Error("missing exposed termination pause");
      let assemblyRollback=false;
      try{
        IDBObjectStore.prototype.add=function(value,slot){
          if(typeof slot==='string'&&slot.startsWith('first-redeem/'))throw Error('fixture first redeem write failed');
          return add.call(this,value,slot);
        };
        assemblyRollback=await rejected(()=>wallet.stageSwapFirstRedeem(trade),/first redeem write failed/)&&
          await wallet.getSwapFirstRedeem(trade)===null&&await wallet.getSwapRevealBoundary(trade)!==null;
      }finally{IDBObjectStore.prototype.add=add;}
      const [assembled,repeatedAssembly]=await Promise.all([wallet.stageSwapFirstRedeem(trade),wallet.stageSwapFirstRedeem(trade)]);
      const preflight=(approve,url=endpoint)=>wallet.preflightSwapFirstRedeem(trade,readers,url,'6',approve);
      const wrongEndpoint=await rejected(()=>preflight(refuse,'https://other.invalid/v1/query'),/verified source/);
      const declinedDisclosure=await preflight(()=>false)===null;
      const movedDisclosure=await rejected(()=>preflight(request=>{
        request.review.risk.first.funding_block='72'.repeat(32);
        movedRisk=true;
        return true;
      }),/scope changed/);
      movedRisk=false;
      let disclosureRollback=false;
      try{
        IDBObjectStore.prototype.add=function(value,slot){
          if(typeof slot==='string'&&slot.startsWith('first-redeem-preflight/'))throw Error('fixture disclosure write failed');
          return add.call(this,value,slot);
        };
        disclosureRollback=await rejected(()=>preflight(()=>true),/disclosure write failed/)&&disclosures===0&&
          (await wallet.getSwapFirstRedeemPreflights(trade)).length===0;
      }finally{IDBObjectStore.prototype.add=add;}
      const now=Date.now;
      const accepted=await preflight(request=>{
        if(request.operation!=='PREFLIGHT_SIGNET_FIRST_REDEEM'||request.scope.endpoint!==endpoint||
            request.scope.wtxid!==assembled.wtxid||request.discloses_secret!==true||
            Object.hasOwn(request.scope,'raw'))throw Error('invalid disclosure approval');
        if(publicSource)Date.now=()=>now()+20_000;
        return true;
      }).finally(()=>{Date.now=now;});
      loseReply=true;
      const unknown=await preflight(()=>true);
      const reconcile=(id)=>wallet.reconcileSwapFirstRedeem(trade,readers.bitcoin,undefined,id);
      const disclosedOnly=await reconcile(unknown.attempt_id);
      const badObservationAttempt=await rejected(()=>reconcile('dc'.repeat(32)),/disclosure attempt/);
      const broadcast=(approve,id=accepted.attempt_id,url=endpoint)=>wallet.broadcastSwapFirstRedeem(trade,readers,url,id,approve);
      const unknownCannotBroadcast=await rejected(()=>broadcast(refuse,unknown.attempt_id),/allowed preflight/);
      const wrongBroadcastEndpoint=await rejected(()=>broadcast(refuse,accepted.attempt_id,'https://other.invalid/v1/query'),
        /verified source|allowed preflight/);
      let expiredPreflight;
      try{
        const cutoff=publicSource?Number(accepted.observed_at_utc)+30:Number(accepted.approval_deadline_utc);
        Date.now=()=>cutoff*1000;
        expiredPreflight=await rejected(()=>broadcast(refuse),/current allowed preflight/);
      }finally{Date.now=now;}
      if(publicSource)Date.now=()=>Number(accepted.approval_deadline_utc)*1000;
      const declinedBroadcast=await broadcast(()=>false)===null;
      const {PUBLIC_SIGNET_ELECTRUM}=await import('/dist/signet-electrum.js');
      const electrum=PUBLIC_SIGNET_ELECTRUM[assembled.chain];
      const declinedElectrum=await wallet.broadcastSwapFirstRedeem(trade,readers,electrum,null,request=>{
        if(request.preflight_attempt_id!==null||request.scope.endpoint!==electrum||request.scope.wtxid!==assembled.wtxid||
            request.discloses_secret!==true||Object.hasOwn(request.scope,'raw'))throw Error('invalid direct Electrum approval');
        return false;
      });
      if(declinedElectrum!==null||broadcasts!==0)throw Error('refused Electrum approval dispatched the candidate');
      const changedBroadcast=await rejected(()=>broadcast(()=>{available=false;return true;}),/available/);
      available=true;
      let broadcastRollback=false;
      try{
        IDBObjectStore.prototype.add=function(value,slot){
          if(typeof slot==='string'&&slot.startsWith('first-redeem-broadcast/'))throw Error('fixture broadcast write failed');
          return add.call(this,value,slot);
        };
        broadcastRollback=await rejected(()=>broadcast(()=>true),/broadcast write failed/)&&broadcasts===0&&
          await wallet.getSwapFirstRedeemBroadcast(trade)===null;
      }finally{IDBObjectStore.prototype.add=add;}
      const [submitted,duplicateBroadcast]=await Promise.all([broadcast(request=>{
        if(request.operation!=='BROADCAST_SIGNET_FIRST_REDEEM'||request.preflight_attempt_id!==accepted.attempt_id||
            request.scope.endpoint!==endpoint||request.scope.wtxid!==assembled.wtxid||
            Object.hasOwn(request.scope,'raw')||request.discloses_secret!==true)throw Error('invalid broadcast approval');
        return true;
      }),rejected(()=>broadcast(refuse),/broadcast already recorded/)]);
      redeemPoolUnavailable=true;
      const poolUnavailable=await reconcile(submitted.attempt_id);
      redeemPoolUnavailable=false;
      redeemPoolWitness='ab'.repeat(32);
      const wrongPoolWitness=await reconcile(submitted.attempt_id);
      redeemPoolWitness=assembled.wtxid;
      const pooled=await reconcile(submitted.attempt_id);
      tips.bitcoin={...tips.bitcoin,height:'327025',tip_hash:'cd'.repeat(32)};
      const originalFunding=output;
      output=null;
      const fundingNotObserved=await reconcile();
      output={...originalFunding,wtxid:'bb'.repeat(32)};
      const fundingWitnessMismatch=await reconcile();
      output=originalFunding;
      confirmedSpend={txid:assembled.txid,wtxid:'ab'.repeat(32),height:tips.bitcoin.height,block_hash:tips.bitcoin.tip_hash,confirmations:'1'};
      const wrongChainWitness=await reconcile();
      confirmedSpend={...confirmedSpend,block_hash:'cc'.repeat(32)};
      const invalidSpend=await rejected(()=>reconcile(),/confirmation evidence/)&&
        canonicalJson(await wallet.getSwapFirstRedeemReconciliation(trade))===canonicalJson(wrongChainWitness);
      confirmedSpend={...confirmedSpend,txid:'aa'.repeat(32),block_hash:tips.bitcoin.tip_hash};
      const otherSpend=await reconcile();
      confirmedSpend={...confirmedSpend,txid:assembled.txid,wtxid:assembled.wtxid};
      const confirmed=await reconcile();
      tips.bitcoin={...tips.bitcoin,tip_hash:'ce'.repeat(32)};
      confirmedSpend=null;
      const reorged=await reconcile();
      const cold=await Wallet.open(wallet.id,unlock,verifier);
      try{
        const saved=await cold.getSwapRedeemSignature(trade,'1000');
        const boundary=await cold.getSwapRevealBoundary(trade);
        const disclosureHistory=await cold.getSwapFirstRedeemPreflights(trade);
        const recovery={packet:await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),watch,
          candidate:assembled,history:reorged,attempt:submitted};
        return {recovery,mismatched,denied,poolChanged,empty,noSignature,wrongWitness,unavailable,
          deniedBoundary,changedBoundary,movedBoundary,boundaryAbsent,writeRejected,duplicateBoundary,assemblyBlocked,assemblyRollback,
          wrongEndpoint,declinedDisclosure,movedDisclosure,disclosureRollback,
          unknownCannotBroadcast,wrongBroadcastEndpoint,expiredPreflight,declinedBroadcast,changedBroadcast,broadcastRollback,duplicateBroadcast,
          badObservationAttempt,
          exactReconciliation:disclosedOnly.latest.state==='no_confirmed_spend'&&disclosedOnly.mempool.status==='not_reported'&&
            disclosedOnly.mempool.attempt_id===unknown.attempt_id&&poolUnavailable.mempool.status==='unavailable'&&
            wrongPoolWitness.mempool.status==='mismatch'&&invalidSpend&&otherSpend.latest.state==='other_spend'&&
            fundingNotObserved.latest.state==='funding_not_observed'&&fundingWitnessMismatch.latest.state==='funding_witness_mismatch'&&
            pooled.latest.state==='no_confirmed_spend'&&pooled.mempool.status==='match'&&
            pooled.mempool.mempool_sequence===(publicSource?null:'7')&&wrongChainWitness.latest.state==='redeem_witness_mismatch'&&
            confirmed.latest.state==='redeem_confirmed'&&confirmed.first_confirmation.spend.wtxid===assembled.wtxid&&
            reorged.latest.state==='no_confirmed_spend'&&reorged.first_confirmation.spend.block_hash===confirmed.latest.spend.block_hash&&
            reorged.first_confirmation_reorg.tip_hash===tips.bitcoin.tip_hash&&reorged.broadcast_authorized===false&&redeemPoolCalls===4&&
            canonicalJson(reorged)===canonicalJson(await cold.getSwapFirstRedeemReconciliation(trade)),
          exactBroadcast:broadcasts===1&&submitted.status==='accepted'&&submitted.outcome.broadcast_authorized===false&&
            submitted.preflight_attempt_id===accepted.attempt_id&&
            canonicalJson(submitted)===canonicalJson(await cold.getSwapFirstRedeemBroadcast(trade)),
          exactDisclosure:disclosures===2&&accepted.status==='allowed'&&accepted.observed_at_utc!==null&&
            unknown.status==='unknown'&&unknown.hint===null&&unknown.observed_at_utc===null&&
            disclosureHistory.length===2&&disclosureHistory.every(entry=>
              canonicalJson(entry)===canonicalJson(entry.attempt_id===accepted.attempt_id?accepted:unknown)),
          exactAssembly:assemblies===2&&assembled.txid===first.txid&&assembled.wtxid!==assembled.txid&&
            assembled.broadcast_authorized===false&&!Object.hasOwn(assembled,'signed_tx_hex')&&
            canonicalJson(assembled)===canonicalJson(repeatedAssembly)&&canonicalJson(assembled)===canonicalJson(await cold.getSwapFirstRedeem(trade)),
          durableBoundary:approvals===1&&committed.secret_exposure_possible===true&&committed.secret_exposure_authorized===false&&
            committed.broadcast_authorized===false&&committed.final_review.redeem_txid===first.txid&&
            canonicalJson(committed)===canonicalJson(boundary),
          risk:risk.redeem_txid===first.txid&&risk.risk.first.notice_event_id===ownNotice.inner_event_id&&
            risk.risk.second.funding_wtxid===first.funding_wtxid&&risk.secret_exposure_authorized===false&&risk.broadcast_authorized===false,
          exact:first?.funding_txid===signed.txid&&first?.funding_wtxid===signed.wtxid&&
          first?.secret_exposure_authorized===false&&first?.broadcast_authorized===false&&signs===1&&
          !Object.hasOwn(first,'unsigned_tx_hex')&&!Object.hasOwn(first,'signature_hex'),
          repeat:JSON.stringify(first)===JSON.stringify(duplicate)&&JSON.stringify(first)===JSON.stringify(saved)};
      }finally{cold.close();}
    }finally{wallet.close();seed.fill(0);peerSeed.fill(0);}
  },{fixture,nonce,backup,publicSource});
  const {recovery,...checks}=result;
  expect(checks).toEqual({mismatched:true,denied:true,poolChanged:true,empty:true,noSignature:true,wrongWitness:true,
    unavailable:true,risk:true,exact:true,repeat:true,deniedBoundary:true,changedBoundary:true,boundaryAbsent:true,
    movedBoundary:true,writeRejected:true,duplicateBoundary:true,durableBoundary:true,assemblyBlocked:true,assemblyRollback:true,exactAssembly:true,
    wrongEndpoint:true,declinedDisclosure:true,movedDisclosure:true,disclosureRollback:true,exactDisclosure:true,
    unknownCannotBroadcast:true,wrongBroadcastEndpoint:true,expiredPreflight:true,declinedBroadcast:true,changedBroadcast:true,
    broadcastRollback:true,duplicateBroadcast:true,exactBroadcast:true,badObservationAttempt:true,exactReconciliation:true});
  const successor = await verifyRedeemRecovery(browser,recovery,false);
  await testInfo.attach('signet-redeem-recovery-successor',{
    body:JSON.stringify({role:'Initiator',...successor}),
    contentType:'application/json',
  });
});

test('Signet Web WASM builds the exact unsigned funding from signed READY and settlement terms',async({page})=>{
  await loadTradingPage(page);
  const seed=new Uint8Array(32).fill(7),nonce='e8'.repeat(32);
  const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
  const identity=JSON.parse(native.derive_browser_signet_wallet_public(seed));
  const fixture=ownedSignetFundingFixture(seed,nonce,identity);
  const ctx=JSON.stringify(fixture.context),peerSeed=new Uint8Array(32).fill(8);
  const peer=JSON.parse(native.derive_browser_signet_wallet_public(peerSeed)).bitcoin;
  const peerRequest=JSON.stringify({leg:'second',inputs:[{txid:'43'.repeat(32),vout:'1',amount:'100101000',script_pubkey:peer.script_pubkey}],
    change_script:peer.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',
    initiator_ready:fixture.initiator_ready,participant_ready:fixture.participant_ready});
  const peerTemplate=JSON.parse(native.build_signet_funding_template('bitcoin',ctx,peerRequest,peer.pubkey));
  const funding=JSON.parse(native.sign_signet_funding_template(peerSeed,'bitcoin',ctx,peerRequest,peerTemplate.unsigned_tx_hex));
  const own=JSON.parse(native.verify_signet_swap_ownership(seed,nonce,ctx));
  const peerNotice=signRiskEvent(fixture.first_notice,body=>{
    body.author_pubkey=fixture.context.take.author_pubkey;
    body.created_at=fixture.context.now_utc;
    body.expires_at=String(Number(body.created_at)+60);
    Object.assign(body.payload,{leg:'second',txid:funding.txid,vout:'0',amount:own.second.amount_sat,
      trade_id:own.trade_id,agreement_id:own.agreement_id,script_hash:own.second.script_pubkey.slice(4),
      ready_events:[fixture.initiator_ready,fixture.participant_ready]});
  },2);
  const peerFunding={funding_notice:peerNotice,funding_tx_hex:funding.signed_tx_hex,funding_wtxid:funding.wtxid,
    fees:{fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'}};
  const result=await page.evaluate(async ({context,initiator_ready,participant_ready,nonce,peerFunding})=>{
    const wasm=await import('/wasm/purity_wasm.js');
    await wasm.default();
    const {deriveSignetWalletPublic}=await import('/dist/signet-wallet.js');
    const seed=new Uint8Array(32).fill(7);
    const key=deriveSignetWalletPublic(seed,wasm).purity;
    const request={leg:'first',inputs:[{txid:'42'.repeat(32),vout:'1',amount:'100101000',script_pubkey:key.script_pubkey}],
      change_script:key.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',
      initiator_ready,participant_ready};
    const ctx=JSON.stringify(context),body=JSON.stringify(request);
    try{
      const template=JSON.parse(wasm.build_signet_funding_template('purity',ctx,body,key.pubkey));
      const {signed_tx_hex,wtxid,vsize,...signedTemplate}=JSON.parse(
        wasm.sign_signet_funding_template(seed,'purity',ctx,body,template.unsigned_tx_hex));
      const refund=JSON.parse(wasm.sign_signet_refund(seed,nonce,ctx,body,signed_tx_hex,
        JSON.stringify({fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'})));
      const verifiedRefund=JSON.parse(wasm.verify_signet_refund_candidate('purity',ctx,body,key.pubkey,
        signed_tx_hex,refund.signed_tx_hex,'1000'));
      const notice=JSON.parse(wasm.prepare_signet_funding_notice(seed,nonce,ctx,body,signed_tx_hex,'300',
        new Uint8Array(160).fill(15)));
      const opened=JSON.parse(wasm.open_browser_peer_funding_notice(ctx,context.take.author_pubkey,
        notice.outer_event_json,'16'.padStart(64,'0'),context.now_utc));
      const redeem=JSON.parse(wasm.sign_signet_redeem(seed,nonce,ctx,JSON.stringify(peerFunding)));
      const checked=JSON.parse(wasm.verify_swap_spend_signature(ctx,JSON.stringify({
        leg:'second',branch:'redeem',funding_txid:peerFunding.funding_notice.payload.txid,funding_vout:'0',...peerFunding.fees,
      }),redeem.unsigned_tx_hex,redeem.signature_hex));
      return {...template,sameTemplate:JSON.stringify(signedTemplate)===JSON.stringify(template),wtxid,vsize,
        refundBound:refund.funding_txid===template.txid&&refund.funding_wtxid===wtxid&&refund.funding_vout==='0',
        refundCandidate:refund.chain==='purity'&&refund.leg==='first'&&refund.branch==='refund'&&
          refund.signed_tx_hex!==refund.unsigned_tx_hex&&refund.broadcast_authorized===false,
        refundVerified:verifiedRefund.txid===refund.txid&&verifiedRefund.wtxid===refund.wtxid&&
          verifiedRefund.funding_wtxid===wtxid&&!Object.hasOwn(verifiedRefund,'signed_tx_hex'),
        noticeBound:opened.inner_event_json===notice.inner_event_json&&opened.txid===template.txid&&opened.vout===template.htlc_vout,
        redeemBound:redeem.chain==='bitcoin'&&redeem.funding_notice_id===peerFunding.funding_notice.event_id&&
          redeem.funding_wtxid===peerFunding.funding_wtxid&&checked.txid===redeem.txid&&
          redeem.secret_exposure_authorized===false&&!Object.hasOwn(redeem,'signed_tx_hex'),
        witnessAdded:signed_tx_hex.startsWith('02000000000101')&&signed_tx_hex!==template.unsigned_tx_hex};
    }finally{seed.fill(0);}
  },{...fixture,nonce,peerFunding});
  expect(result).toMatchObject({network:'signet',chain:'purity',leg:'first',htlc_amount:'100000000',
    htlc_vout:'0',change_vout:'1',change_amount:'100000',fee_sat:'1000',
    refundBound:true,refundCandidate:true,refundVerified:true,redeemBound:true,
    funds_authorized:false,signing_authorized:false,broadcast_authorized:false,sameTemplate:true,witnessAdded:true,noticeBound:true});
  expect(result.chain_profile).toBe(fixture.identities.profiles.purity.id);
  expect(result.unsigned_tx_hex).toMatch(/^0200000001/);
  expect(result.wtxid).toMatch(/^[0-9a-f]{64}$/);
  expect(result.wtxid).not.toBe(result.txid);
  expect(Number(result.vsize)).toBeGreaterThan(result.unsigned_tx_hex.length/2);
});

test('Signet peer first funding review binds the confirmed output, work and node reports to the signed notice',async({page})=>{
  const f=signetFundingFixture(true),{order,take,accept,asset_limits}=f.context;
  const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
  const script=JSON.parse(native.validate_swap_agreement(JSON.stringify(order),JSON.stringify(take),
    JSON.stringify(accept),JSON.stringify(asset_limits),f.context.now_utc)).first.script_pubkey;
  const notice=signRiskEvent(f.first_notice,b=>{b.payload.script_hash=script.slice(4);});
  await loadTradingPage(page);
  await page.clock.setFixedTime(new Date(1800000401000));
  const result=await page.evaluate(async ({f,notice,script})=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const wallet=await Wallet.create(new Uint8Array(32).fill(19),wasm);
    try{
      const keys=await wallet.getPublic(),tip='ab'.repeat(32),block='bc'.repeat(32),txid=notice.payload.txid;
      const snapshot={chain:'purity',network:'signet',height:'327025',tip_hash:tip,observed_at_utc:'1800000400',
        activation_block_hash:keys.purity.activation_block_hash,sources:['first','second'],funds_authorized:false};
      let mode='ok',scans=0;
      const reader={
        async getVerifiedSnapshot(){return snapshot;},
        assertCurrentSnapshot(s){if(s!==snapshot||mode==='reorg')throw Error('current Signet snapshot required');},
        async getConfirmedOutpoint(s,key,height,id,vout){
          scans++;
          if(s!==snapshot||key!==script||height!=='327023'||id!==txid||vout!=='0')throw Error('unexpected outpoint');
          return {network:'signet',chain:'purity',tip_hash:tip,tip_height:'327025',funds_authorized:false,
            output:{script_pubkey:script,amount_sat:mode==='wrong'?'1':notice.payload.amount,txid,vout,creation_height:height,
              creation_block_hash:block,confirmations:'3',is_coinbase:false,chain_status:'no_confirmed_spend',spend:null}};
        },
        getVerifiedWorkFrom(s,height){
          if(s!==snapshot||height!=='327023')throw Error('unexpected work range');
          return (mode==='low-work'?'5':mode==='mainnet-block'?(1n<<78n).toString(16):'64').padStart(64,'0');
        },
        async getOutpointStatusHints(s,id,vout){
          if(s!==snapshot||id!==txid||vout!=='0')throw Error('unexpected status query');
          const utxo={amount_sat:notice.payload.amount,script_pubkey:script,confirmations:'3',coinbase:false};
          const hints=snapshot.sources.map(endpoint=>({source:'signet_core_outpoint_hint',endpoint,txid,vout,tip_hash:tip,
            tip_height:'327025',chain_utxo:utxo,mempool_utxo:mode==='spent'?null:utxo,spending_txid:mode==='spent'?'cd'.repeat(32):null,
            mempool_sequence:'8',funds_authorized:false,broadcast_authorized:false}));
          if(mode==='new-tip')mode='reorg';
          return hints;
        },
      };
      const draft={leg:'second',context:f.context,initiator_ready:f.initiator_ready,participant_ready:f.participant_ready};
      const policy={min_confirmations:'3',min_chainwork_delta:'6',max_observation_age_seconds:'30'};
      const review=(p=policy,d=draft,n=notice)=>wallet.reviewPeerFirstFunding({purity:reader},d,n,'327023',p);
      const record=await review();
      const rejected=(action,reason)=>action().then(()=>false,e=>reason.test(String(e)));
      const depth=await rejected(()=>review({...policy,min_confirmations:'4'}),/risk/);
      mode='low-work';const work=await rejected(review,/risk/);
      mode='mainnet-block';
      const minimum=value=>()=>review({...policy,min_chainwork_delta:String(value)});
      const oneBlock=(await minimum(1n<<78n)()).chainwork_delta===(1n<<78n).toString(16).padStart(64,'0');
      const severalBlocks=await rejected(minimum(3n<<78n),/insufficient .* risk evidence/);
      const unboundedWork=await rejected(minimum(1n<<128n),/invalid .* risk policy/);
      mode='wrong';const amount=await rejected(review,/outpoint/);
      mode='spent';const spent=await rejected(review,/available/);
      mode='new-tip';const reorg=await rejected(review,/snapshot/);
      mode='ok';const before=scans;
      const forged=await rejected(()=>review(policy,draft,{...notice,payload:{...notice.payload,txid:'de'.repeat(32)}}),/invalid/);
      const invalidPolicy=await rejected(()=>review({...policy,max_observation_age_seconds:'0'}),/risk/);
      const unqueried=scans===before;
      const expired=await rejected(()=>review({...policy,max_observation_age_seconds:'1'}),/expired/);
      return {record,depth,work,oneBlock,severalBlocks,unboundedWork,amount,spent,reorg,forged,invalidPolicy,expired,unqueried};
    }finally{wallet.close();}
  },{f,notice,script});
  expect(result).toMatchObject({depth:true,work:true,oneBlock:true,severalBlocks:true,unboundedWork:true,amount:true,spent:true,reorg:true,forged:true,invalidPolicy:true,expired:true,unqueried:true,
    record:{format:'purity-signet-peer-first-funding-review-v1',notice:{notice_event_id:notice.event_id,txid:notice.payload.txid},
      chainwork_delta:'64'.padStart(64,'0'),funds_authorized:false,signing_authorized:false,broadcast_authorized:false}});
});
