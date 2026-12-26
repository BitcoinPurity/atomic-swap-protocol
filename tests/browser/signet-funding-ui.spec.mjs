import {test,expect} from '@playwright/test';
import {installSignetFundingUI} from '../helpers/signet-funding-ui.mjs';
import {installFundingSigningIntent} from '../helpers/signet-funding-signing-intent.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
test.setTimeout(60000);
const field=(p,n)=>p.locator('#signet-funding-'+n);
test.afterEach(async({page},info)=>{if(info.status===info.expectedStatus)return;const data=await page.evaluate(()=>{const n=document.getElementById('signet-funding-overview'),range=document.createRange();if(n)range.selectNodeContents(n);return {error:window.fundingHarness?.lastError??null,width:innerWidth,document_width:document.documentElement.scrollWidth,overview:n?{width:n.clientWidth,scroll_width:n.scrollWidth,text_right:range.getBoundingClientRect().right,wrap:getComputedStyle(n).overflowWrap}:null,overflow:Array.from(document.querySelectorAll('body *')).filter(n=>n.getBoundingClientRect().right>innerWidth+1).slice(0,20).map(n=>({tag:n.tagName,id:n.id,width:n.getBoundingClientRect().width}))};}).catch(()=>null);await info.attach('funding-ui-diagnostic',{body:Buffer.from(JSON.stringify(data)),contentType:'application/json'});});
async function attach(page,demo=false){await page.evaluate(async demo=>{const h=window.fundingHarness,[{mountSignetFundingUI},{staleTipHint}]=await Promise.all([import('/dist/signet-funding-ui.js'),import('/dist/signet-observation-ui.js')]);const root=document.getElementById('signet-funding-panel');if(!root)throw Error('missing product funding panel');root.replaceChildren();h.ui=mountSignetFundingUI({demo,wallet:()=>h.owner,busy:()=>!!h.active,cancel:()=>h.active?.abort(),withReaders:async(signal,use)=>use(h.readers,signal),run:async(out,pending,failure,task)=>{h.active=new AbortController();out.textContent=pending;h.ui.update();try{await task(h.active.signal);}catch(error){h.lastError=String(error);out.textContent=failure+(demo?'':staleTipHint(error));}finally{h.active=null;h.ui.update();}}});document.getElementById('signet-wallet-panel').open=true;},demo);}
async function mount(page,options){const source=await installSignetFundingUI(page,options);await attach(page);await field(page,'list').click();await field(page,'trades').selectOption(source.trade);await field(page,'read').click();await expect(field(page,'overview')).toContainText(source.role);return source;}
async function fill(page,s){for(const [k,v] of Object.entries({...s.fees,...s.inputPolicy,...s.policy}))await field(page,k).fill(v);if(s.peer_height)await field(page,'peer-height').fill(s.peer_height);await field(page,'locators').setInputFiles({name:'owned-input-locators.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(s.locators))});await field(page,'endpoint').fill('https://'+s.chain+'.example/query');await field(page,'blocks').fill('2');await field(page,'notice-lifetime').fill('120');await field(page,'relay').fill('ws://127.0.0.1:18877/ws');}
async function decide(page,title,yes=true){const d=page.getByRole('dialog',{name:title,exact:true});await expect(d).toBeVisible();await d.getByRole('button',{name:yes?'Approve '+title:'Decline',exact:true}).click();await expect(d).toHaveCount(0);}

test('Signet funding locator parser rejects ambiguous inputs unknown fields duplicates and bounds before chain reads',async({page})=>{
 await loadTradingPage(page);
 for(const name of ['endpoint','relay']) await expect(field(page,name)).toHaveAttribute('inputmode','url');
 const result=await page.evaluate(async()=>{
   const {parseSignetFundingLocators:parse}=await import('/dist/signet-funding-ui.js');
   const good={root_height:'327022',root_vout:'0',outpoint_txid:'31'.repeat(32),outpoint_vout:'0',ancestry:[]};
   const long=count=>({...good,ancestry:Array(count).fill({height:'327122',txid:'31'.repeat(32),next_vout:'0'})});
   const manyBlocks={...good,ancestry:long(129).ancestry.map((step,index)=>({...step,height:String(327122+index)}))};
   const bad=[[],[good,good],[{...good,extra:1}],[{...good,outpoint_vout:'01'}],
     [{...good,root_height:'4294967296'}],[long(1025)],[manyBlocks]];
   return {accepted:[good,long(615),long(1024)].map(row=>parse(JSON.stringify([row]))[0].ancestry.length),
     rejected:bad.map(rows=>{try{parse(JSON.stringify(rows));return false;}catch{return true;}})};
 });
 expect(result.accepted).toEqual([0,615,1024]);
 expect(result.rejected).toEqual(Array(7).fill(true));
});

test('Signet funding UI requires the local work minimum of several mainnet blocks for the second leg',async({page})=>{
 const s=await mount(page,{party:'taker'});await fill(page,s);
 await field(page,'min_first_chainwork_delta').fill(String(3n<<78n));
 const work=blocks=>page.evaluate(value=>{window.fundingHarness.mode.work=value;},(BigInt(blocks)<<78n).toString(16).padStart(64,'0'));
 await work(1);await field(page,'prepare').click();
 await expect(field(page,'status')).toContainText('Funding preparation did not complete.');
 expect(await page.evaluate(()=>window.fundingHarness.lastError)).toContain('insufficient Signet peer first funding risk evidence');
 await work(3);await field(page,'prepare').click();
 await expect(page.getByRole('dialog',{name:'Freezing Signet Funding',exact:true})).toBeVisible();
 await decide(page,'Freezing Signet Funding');
 await expect(page.getByRole('dialog',{name:'Sign Signet Funding',exact:true})).toContainText(String(3n<<78n));
});

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])test(`Signet funding UI ${side}/${initiator}/${party} freezes signs independently discloses and broadcasts original with native ownership`,async({page})=>{
 test.setTimeout(90000);
 const s=await mount(page,{side,initiator,party});await fill(page,s);await field(page,'prepare').click();await decide(page,'Freezing Signet Funding');await decide(page,'Sign Signet Funding');await expect(field(page,'overview')).toContainText('Signed');await expect(field(page,'prepare')).toBeDisabled();
 await page.evaluate(()=>{
   const wallet=window.fundingHarness.wallet, publish=wallet.publishSwapFundingNotice.bind(wallet);
   wallet.publishSwapFundingNotice=(trade,readers,relay,options)=>{
     if(options.timeout_ms!==60000)throw Error('Funding notice needs time for public dual-chain observation before relay transport');
     return publish(trade,readers,relay,options);
   };
 });
 await field(page,'notice-sign').click();await decide(page,'Sign Signet Funding Notifications');await expect(field(page,'notice')).toContainText('FUNDING_NOTICE');await field(page,'notice-send').click();await decide(page,'Send Signet Funding Notifications');await expect(field(page,'notice-delivery')).toContainText('accepted');
 const sentTransaction = JSON.parse(await field(page, 'record').textContent()).signed.template;
 await field(page,'notice-receive').click();
 const retained=await page.evaluate(()=>window.fundingHarness.wallet.getSwapPeerFundingNotice(window.fundingHarness.trade));
 await expect(field(page,'status')).toContainText(retained?/Verified and saved the counterparty’s funding notice\.|The counterparty’s original funding notice is already saved\./:'No funding notice has arrived from the counterparty.',{timeout:15000});
 if(retained) await expect(field(page,'peer-transaction')).toContainText(retained.txid);
 else await expect(field(page,'peer-transaction')).toBeHidden();
 await field(page,'preflight').click();const disclosure=page.getByRole('dialog',{name:'Disclosure of Signet funding for pre-screening',exact:true});
 await expect(disclosure).toContainText('can broadcast immediately');
 await expect(disclosure).toHaveAccessibleDescription(/The chain service can broadcast immediately after receiving the signed transaction\. The disclosure cannot be withdrawn/);
 await decide(page,'Disclosure of Signet funding for pre-screening',false);expect(await page.evaluate(()=>window.fundingHarness.calls.preflight)).toBe(0);
 await field(page,'preflight').click();await decide(page,'Disclosure of Signet funding for pre-screening');await expect(field(page,'disclosures')).toContainText('allowed');await expect(field(page,'broadcast')).toBeEnabled();await field(page,'broadcast').click();await decide(page,'Broadcast Signet Funding');await expect(field(page,'broadcasts')).toContainText('accepted');await expect(field(page,'broadcast')).toBeDisabled();
 const r=await page.evaluate(async()=>{const h=window.fundingHarness,signed=(await h.wallet.listSignedFunding()).filter(r=>r.template.trade_id===h.trade),frozen=(await h.wallet.listFrozenFunding()).filter(r=>r.template.trade_id===h.trade);return {signed,frozen,calls:h.calls,preflight:await h.wallet.getSwapFundingDisclosures(h.trade),broadcast:await h.wallet.getSwapFundingBroadcasts(h.trade)};});expect(r.signed).toHaveLength(1);expect(r.frozen).toHaveLength(1);expect(r.calls.preflight).toBe(1);expect(r.calls.broadcast).toBe(1);expect(r.preflight[0].txid).toBe(r.signed[0].template.txid);expect(r.broadcast[0].wtxid).toBe(r.signed[0].wtxid);expect(r.signed[0].funds_authorized).toBe(false);
 await field(page,'reconcile').click();await expect(field(page,'reconciliation')).toContainText('unknown');await expect(field(page,'broadcast')).toBeDisabled();
 await page.evaluate(()=>{const h=window.fundingHarness;h.owner=h.wallets[h.party==='maker'?'taker':'maker'];h.ui.update();});
 await field(page,'list').click();await field(page,'trades').selectOption(s.trade);await field(page,'read').click();
 await expect(field(page, 'overview')).toContainText(s.role === 'Initiator' ? 'Participant' : 'Initiator');
 await field(page, 'relay').fill('ws://127.0.0.1:18877/ws');
 if(side==='SELL'&&initiator==='maker'&&party==='maker') await page.evaluate(()=>{
   const NativeSocket=window.WebSocket;
   window.WebSocket=class extends NativeSocket {
     send(raw){
       if(JSON.parse(raw)[0]==='REQ'){
         window.WebSocket=NativeSocket;
         setTimeout(()=>{if(this.readyState===NativeSocket.OPEN) super.send(raw);},1250);
       }else super.send(raw);
     }
   };
 });
 await field(page, 'notice-receive').click();
 await expect(field(page, 'status')).toContainText('Verified and saved the counterparty’s funding notice.',{timeout:15000});
 const summary = field(page, 'peer-transaction');
 await expect(summary).toContainText(sentTransaction.leg === 'first' ? 'First leg.' : 'Second leg.');
 await expect(summary).toContainText(sentTransaction.chain === 'bitcoin' ? 'Bitcoin Core' : 'Bitcoin Purity');
 await expect(summary).toContainText(sentTransaction.txid);
 await expect(summary).toContainText('Output 0');
 const detail = await summary.textContent();
 await field(page, 'notice-receive').click();
 await expect(field(page, 'status')).toContainText('The counterparty’s original funding notice is already saved.',{timeout:15000});
 await field(page, 'read').click();
 await expect(summary).toHaveText(detail);
});

for(const noticeSigned of [true,false])test(`Signet funding UI names the chain tip age limit when it ${noticeSigned?'sends the notice and checks the status':'signs the notice'}`,async({page})=>{
 const s=await mount(page),hint='raise the maximum chain tip MTP age in the chain monitoring settings';await fill(page,s);
 await field(page,'prepare').click();await decide(page,'Freezing Signet Funding');await decide(page,'Sign Signet Funding');await expect(field(page,'overview')).toContainText('Signed');
 if(noticeSigned){await field(page,'notice-sign').click();await decide(page,'Sign Signet Funding Notifications');await expect(field(page,'notice')).toContainText('FUNDING_NOTICE');}
 await page.evaluate(()=>{
  const {readers}=window.fundingHarness;
  readers.purity.getVerifiedSnapshot=async()=>{throw Error('stale Signet tip');};
  readers.bitcoin.getVerifiedSnapshot=async()=>{await new Promise(resolve=>setTimeout(resolve,200));throw Error('Electrum headers unavailable');};
 });
 if(noticeSigned){
  await field(page,'notice-send').click();await decide(page,'Send Signet Funding Notifications');await expect(field(page,'status')).toContainText(hint);
  await field(page,'reconcile').click();await expect(field(page,'status')).toContainText('This check has been documented');await expect(field(page,'status')).toContainText(hint);
 }else{
  await field(page,'notice-sign').click();await decide(page,'Sign Signet Funding Notifications');await expect(field(page,'status')).toContainText(hint);
 }
});

test('Signet funding UI preserves frozen intent on refused signature and cancels an approval on edits or lock',async({page},info)=>{
 const s=await mount(page);await fill(page,s);await field(page,'prepare').click();await decide(page,'Freezing Signet Funding',false);expect(await page.evaluate(()=>window.fundingHarness.wallet.listFrozenFunding())).toEqual([]);
 await field(page,'prepare').click();await decide(page,'Freezing Signet Funding');await decide(page,'Sign Signet Funding',false);await expect(field(page,'overview')).toContainText('Frozen');expect(await page.evaluate(()=>window.fundingHarness.wallet.listSignedFunding())).toEqual([]);
 await field(page,'prepare').click();await expect(page.getByRole('dialog',{name:'Sign Signet Funding',exact:true})).toBeVisible();await field(page,'max_fee_sat').evaluate(n=>{n.value='1001';n.dispatchEvent(new Event('input',{bubbles:true}));});await expect(page.getByRole('dialog')).toHaveCount(0);expect(await page.evaluate(()=>window.fundingHarness.wallet.listSignedFunding())).toEqual([]);
 for(const width of [375,1280]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await field(page,'panel').screenshot({path:info.outputPath('funding-'+width+'.png')});}
 await field(page,'prepare').click();const d=page.getByRole('dialog',{name:'Sign Signet Funding',exact:true});await expect(d).toBeVisible();await expect(d.getByRole('heading')).toBeFocused();await page.keyboard.press('Tab');await expect(d.getByRole('button',{name:'Decline',exact:true})).toBeFocused();await page.keyboard.press('Escape');await expect(d).toHaveCount(0);await expect(field(page,'prepare')).toBeFocused();
 await field(page,'prepare').click();await expect(d).toBeVisible();await page.locator('#signet-bitcoin-endpoints').evaluate(n=>{n.value='https://changed.example/query';n.dispatchEvent(new Event('input',{bubbles:true}));});await expect(d).toHaveCount(0);expect(await page.evaluate(()=>window.fundingHarness.wallet.listSignedFunding())).toEqual([]);
 await field(page,'prepare').click();await expect(d).toBeVisible();await page.evaluate(()=>{const h=window.fundingHarness;h.owner=undefined;h.ui.update();});await expect(d).toHaveCount(0);await expect(field(page,'overview')).toBeEmpty();await expect(field(page,'fee_sat')).toHaveValue('');expect(await page.evaluate(()=>window.fundingHarness.wallet.listSignedFunding())).toEqual([]);
});

test('Signet funding UI obtains fresh verified evidence after completing the freeze',async({page})=>{
 const s=await mount(page);await fill(page,s);
 await page.evaluate(()=>{
   const {wallet,policy}=window.fundingHarness,freeze=wallet.freezeFunding.bind(wallet),now=Date.now;
   wallet.freezeFunding=async(...args)=>{
     const frozen=await freeze(...args);
     const elapsed=Number(policy.max_tip_age_seconds)*1000;
     Date.now=()=>now()+elapsed;
     return frozen;
   };
 });
 await field(page,'prepare').click();
 await decide(page,'Freezing Signet Funding');
 await expect.poll(async()=>{
   const signing=page.getByRole('dialog',{name:'Sign Signet Funding',exact:true});
   return await signing.isVisible()?'signing':await page.evaluate(()=>window.fundingHarness.lastError??'pending');
 }).toBe('signing');
 await decide(page,'Sign Signet Funding');
 await expect(field(page,'overview')).toContainText('Signed');
 const saved=JSON.parse(await field(page,'record').textContent());
 expect(saved.signed.template).toEqual(saved.frozen.template);
});

test('Signet demo automatically resumes a cold frozen Bitcoin Core proposal', async ({page}) => {
  const source = await mount(page, {party:'taker'});
  await fill(page, source);
  await field(page, 'prepare').click();
  await decide(page, 'Freezing Signet Funding');
  await decide(page, 'Sign Signet Funding', false);
  const original = await page.evaluate(async () => (await window.fundingHarness.wallet.listFrozenFunding())[0].template.txid);
  await page.evaluate(async () => {
    const h = window.fundingHarness, id = h.wallet.id;
    h.wallet.close();
    h.owner = h.wallet = await h.W.open(id, h.unlock, h.w);
  });
  await attach(page, true);
  await page.evaluate(() => {
    const h = window.fundingHarness;
    for (const reader of Object.values(h.readers)) {
      reader.demoTrustElectrum = true;
      reader.verifyIsolatedInput = () => {throw Error('demo must not verify ancestry');};
      reader.getIndexedTransactionPosition = async () => ({height:null, block_hash:null, mempool:false});
    }
    h.readers.bitcoin.getPublicWalletCoins = async () => [{txid:h.locator.outpoint_txid,
      vout:h.locator.outpoint_vout, height:h.locator.ancestry.at(-1).height, block_hash:'33'.repeat(32),
      amount_sat:String(BigInt(h.watch.ownership.second.amount_sat) + 101000n)}];
    h.ui.selectDemoTrade(h.trade, h.policy);
  });
  await expect(field(page, 'overview')).toContainText(original);
  await expect(field(page, 'prepare')).toBeEnabled();
  await field(page, 'prepare').click();
  await expect(page.getByRole('dialog', {name:'Sign Signet Funding'})).toContainText(original);
  await decide(page, 'Sign Signet Funding');
  await expect(field(page, 'overview')).toContainText('Signed ' + original);
});

test('Signet funding UI keeps the approval open for a deferred change event with the same field value',async({page})=>{
 const source=await mount(page);await fill(page,source);
 await field(page,'prepare').click();
 const dialog=page.getByRole('dialog',{name:'Freezing Signet Funding',exact:true});
 await expect(dialog).toBeVisible();
 await field(page,'relay').dispatchEvent('change');
 await expect(dialog).toBeVisible();
 await field(page,'max_fee_sat').evaluate(input=>{input.value='1001';input.dispatchEvent(new Event('change',{bubbles:true}));});
 await expect(dialog).toHaveCount(0);
 expect(await page.evaluate(()=>window.fundingHarness.wallet.listFrozenFunding())).toEqual([]);
});

test('Signet funding UI distinguishes an expired freeze approval from a refusal and allows retry',async({page})=>{
 const source=await mount(page);await fill(page,source);
 await page.clock.install();
 await field(page,'prepare').click();
 const dialog=page.getByRole('dialog',{name:'Freezing Signet Funding',exact:true});
 await expect(dialog).toBeVisible();
 await expect(dialog).toHaveAccessibleDescription(/Approve within \d+ seconds\./);
 await expect(dialog.getByText('Exact Txid')).toBeHidden();
 await dialog.getByText('Check for currency selection and chain verification details').click();
 await expect(dialog.getByText('Exact Txid')).toBeVisible();
 await page.clock.fastForward(30_000);
 await expect(dialog).toHaveCount(0);
 await expect(field(page,'status')).toContainText('Freezing approval timed out.');
 expect(await page.evaluate(()=>window.fundingHarness.wallet.listFrozenFunding())).toEqual([]);
 await field(page,'prepare').click();
 await decide(page,'Freezing Signet Funding',false);
 await expect(field(page,'status')).toContainText('Declined freezing');
 expect(await page.evaluate(()=>window.fundingHarness.wallet.listFrozenFunding())).toEqual([]);
});

test('Signet funding UI uses a current observation of the proved path after slow input reads',async({page})=>{
 const s=await mount(page);await fill(page,s);
 await field(page,'prepare').click();
 await decide(page,'Freezing Signet Funding');
 await decide(page,'Sign Signet Funding',false);
 await expect(field(page,'overview')).toContainText('Frozen');
 await page.evaluate(chain=>{
   const {readers,policy}=window.fundingHarness,reader=readers[chain];
   for(const chainReader of Object.values(readers)){
     const observe=chainReader.getVerifiedSnapshot.bind(chainReader);
     let mtp;
     chainReader.getVerifiedSnapshot=async(...args)=>{
       const snapshot=await observe(...args);
       mtp??=snapshot.mtp;
       snapshot.mtp=mtp;
       return snapshot;
     };
   }
   const getHints=reader.getOutpointStatusHints.bind(reader),now=Date.now;
   reader.getOutpointStatusHints=async(...args)=>{
     const hints=await getHints(...args);
     reader.getOutpointStatusHints=getHints;
     Date.now=()=>now()+Number(policy.max_tip_age_seconds)*1000;
     return hints;
   };
 },s.chain);
 await field(page,'prepare').click();
 await expect.poll(async()=>{
   const signing=page.getByRole('dialog',{name:'Sign Signet Funding',exact:true});
   return await signing.isVisible()?'signing':await page.evaluate(()=>window.fundingHarness.lastError??'pending');
 }).toBe('signing');
 await decide(page,'Sign Signet Funding');
 await expect(field(page,'overview')).toContainText('Signed');
});

test('Signet funding UI rejects path changes between input proof and renewed chain observation',async({page})=>{
 const s=await mount(page);await fill(page,s);
 await page.evaluate(chain=>{
   const reader=window.fundingHarness.readers[chain],snapshot=reader.getVerifiedSnapshot.bind(reader);
   let reads=0;
   reader.getVerifiedSnapshot=async(...args)=>{
     const tip=await snapshot(...args);
     if(++reads===2)tip.tip_hash='77'.repeat(32);
     return tip;
   };
 },s.chain);
 await field(page,'prepare').click();
 await expect(field(page,'status')).toContainText('Funding preparation did not complete.');
 const result=await page.evaluate(async()=>{
   const {wallet,lastError}=window.fundingHarness;
   return {error:lastError,frozen:await wallet.listFrozenFunding()};
 });
 expect(result).toEqual({error:'Error: Signet verified paths changed during funding input review',frozen:[]});
 await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Signet funding UI retains unknown broadcast disables duplicate dispatch and reads originals after cold open',async({page,browser})=>{
 const s=await mount(page);await fill(page,s);await field(page,'prepare').click();await decide(page,'Freezing Signet Funding');await decide(page,'Sign Signet Funding');await expect(field(page,'overview')).toContainText('Signed');await field(page,'preflight').click();await decide(page,'Disclosure of Signet funding for pre-screening');await expect(field(page,'broadcast')).toBeEnabled();await page.evaluate(()=>window.fundingHarness.mode.broadcast='unknown');await field(page,'broadcast').click();await decide(page,'Broadcast Signet Funding');await expect(field(page,'broadcasts')).toContainText('unknown');await expect(field(page,'broadcast')).toBeDisabled();
 const original=await field(page,'broadcasts').textContent();await page.evaluate(async()=>{const h=window.fundingHarness,id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.w);h.owner=h.wallet;h.ui.update();});await field(page,'list').click();await field(page,'trades').selectOption(s.trade);await field(page,'read').click();await expect(field(page,'broadcasts')).toHaveText(original);expect(await page.evaluate(()=>window.fundingHarness.calls.broadcast)).toBe(1);await expect(field(page,'prepare')).toBeDisabled();
 const packet=await page.evaluate(()=>window.fundingHarness.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53))),context=await browser.newContext();try{const target=await context.newPage();await loadTradingPage(target);await target.evaluate(async packet=>{const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();const wallet=await W.restoreRecoveryBackup(packet,new Uint8Array(32).fill(53),new Uint8Array(32).fill(63),w);window.fundingHarness={wallet,owner:wallet,active:null,readers:new Proxy({},{get(){throw Error('recovery chain read forbidden');}})};},packet);await attach(target);await field(target,'list').click();await field(target,'trades').selectOption(s.trade);await field(target,'read').click();await expect(field(target,'overview')).toContainText('Read-only restored copy');await expect(field(target,'broadcasts')).toHaveText(original);for(const name of ['prepare','preflight','broadcast','reconcile','notice-sign','notice-send','notice-receive'])await expect(field(target,name)).toBeDisabled();await expect(field(target,'locators')).toBeDisabled();}finally{await context.close();}
});

test('public Signet funding independently approves broadcast with fresh same-path evidence after a slow preflight',async({page})=>{
 const s=await mount(page);await fill(page,s);
 const endpoint='https://mempool.bitcoinpurity.org/signet/api';
 await field(page,'endpoint').fill(endpoint);
 await page.evaluate(endpoint=>{
   const {readers,mode}=window.fundingHarness;mode.publicEndpoint=endpoint;
   for(const [chain,reader] of Object.entries(readers)){
     const snapshot=reader.getVerifiedSnapshot.bind(reader);let mtp;
     reader.getVerifiedSnapshot=async(...args)=>{
       const tip=await snapshot(...args);mtp??=tip.mtp;tip.mtp=mtp;
       if(chain==='purity')tip.sources.push(endpoint);
       return tip;
     };
   }
   const reader=readers.purity,preflight=reader.preflightFunding.bind(reader),now=Date.now;
   reader.preflightFunding=async(...args)=>{
     const result=await preflight(...args);Date.now=()=>now()+31_000;return result;
   };
 },endpoint);
 await field(page,'prepare').click();await decide(page,'Freezing Signet Funding');await decide(page,'Sign Signet Funding');
 await field(page,'preflight').click();await decide(page,'Disclosure of Signet funding for pre-screening');
 await expect(field(page,'disclosures')).toContainText('allowed');
 await expect(field(page,'broadcast')).toBeEnabled();
 await field(page,'broadcast').click();await decide(page,'Broadcast Signet Funding');
 await expect(field(page,'broadcasts')).toContainText('accepted');
 const result=await page.evaluate(async()=>{
   const {wallet,trade}=window.fundingHarness;
   return {preflight:(await wallet.getSwapFundingDisclosures(trade))[0],broadcast:(await wallet.getSwapFundingBroadcasts(trade))[0]};
 });
 expect(result.broadcast.preflight_attempt_id).toBe(result.preflight.attempt_id);
 expect(Number(result.broadcast.approved_at_utc)).toBeGreaterThanOrEqual(Number(result.preflight.approval_deadline_utc));
 expect(Number(result.broadcast.approval_deadline_utc)).toBeLessThanOrEqual(Number(result.preflight.observed_at_utc)+30);
});

for (const demo of [false,true]) test(`Electrum ${demo ? 'demo ' : ''}funding approves the frozen signed transaction without a preflight and retains unknown`,async({page})=>{
 const source=await mount(page);await fill(page,source);
 await field(page,'prepare').click();await decide(page,'Freezing Signet Funding');await decide(page,'Sign Signet Funding');
 await expect(field(page,'overview')).toContainText('Signed');
 const result=await page.evaluate(async({chain,policy,demo})=>{
   const {PUBLIC_SIGNET_ELECTRUM}=await import('/dist/signet-electrum.js');
   const {wallet,trade,readers,locator}=window.fundingHarness, endpoint=PUBLIC_SIGNET_ELECTRUM[chain];
   if(demo){
     for(const reader of Object.values(readers)){
       reader.demoTrustElectrum=true;
       reader.verifyIsolatedInput=()=>{throw Error('demo must not verify ancestry before broadcast');};
       reader.getIndexedTransactionPosition=async()=>({height:null,block_hash:null,mempool:false});
     }
     readers[chain].getPublicWalletCoins=async(tip,identity,signal)=>{
       const height=locator.ancestry.at(-1).height;
       const {output}=await readers[chain].getConfirmedOutpoint(tip,identity.script_pubkey,height,locator.outpoint_txid,locator.outpoint_vout,signal);
       return [{txid:output.txid,vout:output.vout,height,amount_sat:output.amount_sat,block_hash:output.creation_block_hash}];
     };
   }
   const calls=[];
   readers[chain].broadcastFunding=async(tip,url,request,save)=>{
     const {raw:_raw,...identity}=request;
     const scope={endpoint:url,chain,tip_hash:tip.tip_hash,tip_height:tip.height,...identity};
     await save(scope);
     calls.push(scope.txid);
     const {chain:_chain,...outcome}=scope;
     return {...outcome,source:'signet_electrum_funding_submission',state:'unknown',funds_authorized:false,broadcast_authorized:false};
   };
   const decisions=[];
   const approve=allowed=>async request=>{
     decisions.push({id:request.txid,endpoint:request.endpoint,preflight:request.preflight_attempt_id,
       approvalSeconds:Number(request.approval_deadline_utc)-Math.floor(Date.now()/1000)});
     return allowed;
   };
   const timeout=AbortSignal.timeout;
   const preparation=new AbortController();
   AbortSignal.timeout=ms=>{
     AbortSignal.timeout=timeout;
     // Model a chain observation that exceeds the old 30-second preparation budget.
     if(ms<=35_000)preparation.abort(new DOMException('Slow Electrum preparation timed out','TimeoutError'));
     return preparation.signal;
   };
   let refused;
   try{refused=await wallet.broadcastSwapFunding(trade,readers,endpoint,null,policy,approve(false));}
   finally{AbortSignal.timeout=timeout;}
   const unknown=await wallet.broadcastSwapFunding(trade,readers,endpoint,null,policy,approve(true));
   let blocked=false;
   try{await wallet.broadcastSwapFunding(trade,readers,endpoint,null,policy,approve(true));}catch(error){blocked=String(error).includes('prior attempt');}
   return {refused,unknown,blocked,decisions,calls,history:await wallet.getSwapFundingBroadcasts(trade),
     preflights:await wallet.getSwapFundingDisclosures(trade)};
 },{...source,demo});
 expect(result.refused).toBeNull();
 expect(result.decisions).toHaveLength(2);
 expect(result.decisions.every(({approvalSeconds})=>approvalSeconds>0&&approvalSeconds<=30)).toBe(true);
 expect(result.calls).toEqual([result.decisions[1].id]);
 expect(result.decisions[1].preflight).toBeNull();
 expect(result.unknown.status).toBe('unknown');
 expect(result.history).toEqual([result.unknown]);
 expect(result.preflights).toEqual([]);
 expect(result.blocked).toBe(true);
});

test('Signet funding UI refuses unproved inputs and shallow or insufficient-work first legs before freezing',async({page})=>{
 const s=await mount(page,{side:'SELL',initiator:'maker',party:'taker'});await fill(page,s);
 await page.evaluate(()=>window.fundingHarness.mode.proof='bad');await field(page,'prepare').click();await expect(field(page,'status')).toContainText('Funding preparation did not complete.');expect(await page.evaluate(()=>window.fundingHarness.wallet.listFrozenFunding())).toEqual([]);
 await page.evaluate(()=>{const h=window.fundingHarness;h.mode.proof='good';const point=Object.values(h.funds)[0];h.originalPoint={...point};point.creation_height='327132';point.creation_block_hash=(point.chain==='bitcoin'?'55':'66').repeat(32);});await field(page,'peer-height').fill('327132');await field(page,'prepare').click();await expect(field(page,'status')).toContainText('Funding preparation did not complete.');expect(await page.evaluate(()=>window.fundingHarness.wallet.listFrozenFunding())).toEqual([]);
 await page.evaluate(()=>{const h=window.fundingHarness;Object.assign(Object.values(h.funds)[0],h.originalPoint);h.mode.work='0'.repeat(64);});await field(page,'peer-height').fill(s.peer_height);await field(page,'prepare').click();await expect(field(page,'status')).toContainText('Funding preparation did not complete.');expect(await page.evaluate(()=>window.fundingHarness.wallet.listFrozenFunding())).toEqual([]);expect(await page.evaluate(()=>window.fundingHarness.calls.broadcast)).toBe(0);
 await field(page,'max_own_amount').fill('18446744073709551616');await expect(field(page,'prepare')).toBeDisabled();
});

test('mounted product Signet funding controls follow actual wallet unlock selection and lock',async({page})=>{
 const s=await installSignetFundingUI(page);await expect(field(page,'list')).toBeDisabled();await page.locator('#signet-wallet-panel').evaluate(n=>n.open=true);await page.locator('#signet-wallet-select').selectOption(s.wallet_id);await page.getByLabel('Signet Unlock Key',{exact:true}).fill('2a'.repeat(32));await page.getByRole('button',{name:'Unlock Signet Wallet',exact:true}).click();await expect(page.locator('#signet-wallet-status')).toContainText('Signet wallet unlocked.');await field(page,'list').click();await field(page,'trades').selectOption(s.trade);await field(page,'read').click();await expect(field(page,'overview')).toContainText(s.role);await fill(page,s);await expect(field(page,'prepare')).toBeEnabled();await page.getByRole('button',{name:'Lock Signet Wallet',exact:true}).click();await expect(field(page,'overview')).toBeEmpty();await expect(field(page,'fee_sat')).toHaveValue('');await expect(field(page,'prepare')).toBeDisabled();
});

test('mounted product Signet funding reports the failed operation without hiding the original-record warning',async({page})=>{
 const s=await installSignetFundingUI(page);await page.locator('#signet-wallet-panel').evaluate(n=>n.open=true);await page.locator('#signet-wallet-select').selectOption(s.wallet_id);await page.getByLabel('Signet Unlock Key',{exact:true}).fill('2a'.repeat(32));await page.getByRole('button',{name:'Unlock Signet Wallet',exact:true}).click();await expect(page.locator('#signet-wallet-status')).toContainText('Signet wallet unlocked.');await field(page,'list').click();await field(page,'trades').selectOption(s.trade);
 await page.evaluate(async()=>{const {BrowserSignetWallet}=await import('/dist/signet-wallet-vault.js');BrowserSignetWallet.prototype.listFrozenFunding=async()=>{throw Error('Signet original funding authentication failed');};});
 await field(page,'read').click();await expect(field(page,'status')).toContainText('Signet original funding authentication failed');await expect(field(page,'status')).toContainText('A disclosed transaction may still be mined.');await expect(field(page,'read')).toBeEnabled();await expect(field(page,'prepare')).toBeDisabled();expect(await page.evaluate(()=>window.fundingHarness.calls.broadcast)).toBe(0);
});

async function installAutomaticIsolationModel(page, {anchor = true, unknown = false, legacy = false} = {}) {
  await page.evaluate(async ({anchor, unknown, legacy}) => {
    const h = window.fundingHarness;
    const {PUBLIC_SIGNET_MEMPOOL} = await import('/dist/signet-public-mempool.js');
    const {PUBLIC_SIGNET_ELECTRUM} = await import('/dist/signet-electrum.js');
    const chain = h.watch.ownership[h.watch.ownership.local_leg].chain;
    const otherChain = chain === 'purity' ? 'bitcoin' : 'purity';
    const identity = await h.wallet.getPublic(), reader = h.readers[chain], opposite = h.readers[otherChain];
    const endpoint = legacy ? PUBLIC_SIGNET_MEMPOOL[chain] : PUBLIC_SIGNET_ELECTRUM[chain];
    if (!legacy) {
      reader.electrumEndpoint = endpoint;
      opposite.electrumEndpoint = PUBLIC_SIGNET_ELECTRUM[otherChain];
      const snapshot = opposite.getVerifiedSnapshot.bind(opposite);
      opposite.getVerifiedSnapshot = async signal => Object.assign(await snapshot(signal), {sources: [opposite.electrumEndpoint]});
    }
    const script = identity[chain].script_pubkey, fixedHeight = '327130';
    const root = '91'.repeat(32), isolated = '92'.repeat(32), ordinary = '93'.repeat(32), beforeFork = '94'.repeat(32);
    const coins = new Map(), history = new Map();
    const state = {sent: null, confirms: false, posts: 0, beforeSend: 0, indexed: []};
    function add(txid, amount_sat, height, wtxid = '95'.repeat(32)) {
      coins.set(txid, {txid, wtxid, vout: '0', amount_sat, height, block_hash: '33'.repeat(32)});
    }
    add(isolated, '750', '327124');
    add(ordinary, String(BigInt(h.watch.ownership[h.watch.ownership.local_leg].amount_sat) + 100_000n), '327125');
    history.set(isolated, {height: '327124', block_hash: '33'.repeat(32), coinbase: false, inputs: [{txid: anchor ? root : beforeFork, vout: '0'}]});
    history.set(root, {height: '327023', block_hash: '33'.repeat(32), coinbase: true, inputs: []});
    history.set(ordinary, {height: '327125', block_hash: '33'.repeat(32), coinbase: false, inputs: [{txid: beforeFork, vout: '0'}]});
    history.set(beforeFork, null);

    let tip;
    reader.getVerifiedSnapshot = async () => tip = {network: 'signet', chain, activation_block_hash: identity[chain].activation_block_hash,
      height: fixedHeight, tip_hash: '31'.repeat(32), mtp: String(Math.floor(Date.now() / 1000) - 100),
      observed_at_utc: String(Math.floor(Date.now() / 1000)), sources: [endpoint], funds_authorized: false};
    for (const [name, source] of Object.entries(h.readers)) source.getIndexedSnapshot = async signal => {
      state.indexed.push(name);
      return source.getVerifiedSnapshot(signal);
    };
    reader.assertCurrentSnapshot = snapshot => {if (snapshot !== tip) throw Error('automatic isolation model tip changed');};
    reader.getPublicWalletCoins = async (snapshot, wallet) => {
      reader.assertCurrentSnapshot(snapshot);
      if (wallet.address !== identity[chain].address || wallet.script_pubkey !== script) throw Error('unexpected discovery identity');
      return [...coins.values()];
    };
    reader.getPublicAncestryHint = async (snapshot, txid) => {reader.assertCurrentSnapshot(snapshot); return history.get(txid) ?? null;};
    reader.getIndexedTransactionPosition = async (snapshot, ownerScript, txid) => {
      reader.assertCurrentSnapshot(snapshot);
      if (ownerScript !== script) throw Error('unexpected script position query');
      const coin = coins.get(txid);
      return {height: coin?.height ?? null, block_hash: coin?.block_hash ?? null, mempool: false, available: !!coin};
    };
    reader.getPublicIsolationFeeRate = async () => 1n;
    reader.verifyIsolatedInput = async (snapshot, opposite, other, path) => {
      reader.assertCurrentSnapshot(snapshot); opposite.assertCurrentSnapshot(other);
      const coin = coins.get(path.outpoint_txid);
      if (!coin || path.root_height !== '327023' || path.ancestry[0]?.txid !== isolated ||
          (coin.txid !== isolated && (!state.confirms || path.ancestry.at(-1).txid !== state.sent.txid)))
        throw Error('model isolation not proved');
      return {format: 'purity-signet-input-isolation-v1', network: 'signet', intended_chain: chain, opposite_chain: other.chain,
        intended_tip: snapshot.tip_hash, opposite_tip: other.tip_hash, root_height: path.root_height,
        outpoint_txid: coin.txid, outpoint_vout: coin.vout, creation_height: coin.height, creation_block: coin.block_hash,
        amount_sat: coin.amount_sat, script_pubkey: script, utxo_status: 'unknown', mempool_status: 'unknown', funds_authorized: false};
    };
    reader.getConfirmedOutpoint = async (snapshot, ownerScript, height, txid, vout) => {
      reader.assertCurrentSnapshot(snapshot);
      const coin = coins.get(txid);
      if (!coin || ownerScript !== script || height !== coin.height || vout !== coin.vout) throw Error('model output mismatch');
      const spend = state.conflict && txid === isolated ? state.conflict : null;
      return {network: 'signet', chain, tip_hash: snapshot.tip_hash, tip_height: snapshot.height, funds_authorized: false,
        utxo_status: 'unknown', mempool_status: 'unknown', output: {...coin, creation_height: height, creation_block_hash: coin.block_hash,
          script_pubkey: script, confirmations: String(BigInt(snapshot.height) - BigInt(height) + 1n), is_coinbase: false,
          chain_status: spend ? 'confirmed_spend' : 'no_confirmed_spend', spend}};
    };
    reader.getOutpointStatusHints = async (snapshot, txid, vout) => {
      const {output} = await reader.getConfirmedOutpoint(snapshot, script, coins.get(txid).height, txid, vout);
      const utxo = {amount_sat: output.amount_sat, script_pubkey: script, coinbase: false, confirmations: output.confirmations};
      return [{endpoint, txid, vout, tip_hash: snapshot.tip_hash, tip_height: snapshot.height, source: 'signet_public_outpoint_hint',
        chain_utxo: utxo, mempool_utxo: utxo, spending_txid: null, mempool_sequence: null,
        funds_authorized: false, broadcast_authorized: false}];
    };
    reader.broadcastFunding = async (snapshot, url, signed, before) => {
      reader.assertCurrentSnapshot(snapshot);
      if (url !== endpoint) throw Error('unexpected automatic broadcast endpoint');
      await before();
      state.beforeSend++;
      state.sent = signed;
      state.posts++;
      if (unknown) throw Error('lost submission response');
      return {state: 'accepted'};
    };
    state.confirm = () => {
      state.confirms = true;
      coins.clear();
      add(state.sent.txid, state.sent.amount_sat, '327128', state.sent.wtxid);
    };
    h.automatic = state;
  }, {anchor, unknown, legacy});
}

test('Signet demo automatic selection uses direct indexed outputs without reading ancestors', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page, {anchor:false});
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    for (const reader of Object.values(h.readers)) {
      reader.demoTrustElectrum = true;
      reader.getPublicAncestryHint = () => {throw Error('demo must not discover ancestry');};
      reader.verifyIsolatedInput = () => {throw Error('demo must not verify ancestry');};
    }
    let otherVisible = true, checkingOther = false;
    const walletScript = (await h.wallet.getPublic()).purity.script_pubkey;
    const overlap = new Set();
    h.readers.bitcoin.getIndexedTransactionPosition = async () => {
      checkingOther = true;
      await Promise.resolve();
      checkingOther = false;
      return {height:null, block_hash:null, mempool:otherVisible};
    };
    for (const method of ['getOutpointStatusHints','getConfirmedOutpoint']) {
      const read = h.readers.purity[method].bind(h.readers.purity);
      h.readers.purity[method] = (...args) => {
        if (checkingOther && !otherVisible) {
          if (method === 'getOutpointStatusHints' && args[4] !== walletScript) throw Error('missing candidate wallet script');
          overlap.add(method);
        }
        return read(...args);
      };
    }
    const prepare = () => h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees, h.policy,
      () => {throw Error('no self-transfer is needed');});
    const blocked = await prepare();
    otherVisible = false;
    const accepted = await prepare();
    const [own,peer] = await Promise.all([h.wallet.getSwapReady(h.trade),h.wallet.getSwapPeerReady(h.trade)]);
    const preview = await h.wallet.prepareFunding('purity',h.readers,accepted.locators,h.inputPolicy,{
      ...h.fees, leg:'first', context:h.contexts.maker, initiator_ready:JSON.parse(own.event_json),
      participant_ready:JSON.parse(peer.inner_event_json),
    });
    const frozen = await h.wallet.freezeFunding(preview);
    const signed = await h.wallet.stageFundingSignature(preview,h.policy,()=>true);
    const stored = await h.wallet.getFrozenFundingInputs(h.trade,'first');
    return {blocked, accepted, overlap:[...overlap], posts:h.automatic.posts, stored:stored.locators, sameTransaction:signed.template.txid===frozen.template.txid};
  });
  const locators = [{source:'electrum',outpoint_txid:'93'.repeat(32),outpoint_vout:'0'}];
  expect(result).toEqual({blocked:{kind:'insufficient'},accepted:{kind:'funding',locators},overlap:['getOutpointStatusHints','getConfirmedOutpoint'],posts:0,stored:locators,sameTransaction:true});
});

test('Signet automatic isolation refuses legacy services before a balance transfer can be submitted', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page, {legacy: true});
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    let approvals = 0;
    const error = await h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees, h.policy, () => {
      approvals++;
      return true;
    })
      .then(() => '', error => error.message);
    return {error, approvals, posts: h.automatic.posts};
  });
  expect(result.error).toContain('Electrum');
  expect(result.approvals).toBe(0);
  expect(result.posts).toBe(0);
});

for (const side of ['BUY', 'SELL']) test(`Signet automatic isolation ${side} continues to funding approval without a second click after its own output is proved`, async ({page}) => {
  await page.clock.install();
  const s = await mount(page, {side});
  await fill(page, s);
  await field(page, 'locators').setInputFiles([]);
  await installAutomaticIsolationModel(page);
  await field(page, 'prepare').click();
  await decide(page, 'Collapse Signet Wallet Balance');
  await expect(field(page, 'status')).toContainText('Waiting for the isolation transaction to reach the required confirmations.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.evaluate(() => {
    const reader = window.fundingHarness.readers.purity, read = reader.getIndexedSnapshot;
    reader.getIndexedSnapshot = async () => {
      reader.getIndexedSnapshot = read;
      throw Error('stale Signet tip');
    };
  });
  await page.clock.fastForward(15_000);
  await expect(field(page, 'status')).toHaveText(/Waiting for the isolation transaction.*raise the maximum chain tip MTP age/);
  await page.evaluate(() => window.fundingHarness.automatic.confirm());
  await page.clock.fastForward(15_000);
  await decide(page, 'Freezing Signet Funding', false);
  const {posts, indexed} = await page.evaluate(() => window.fundingHarness.automatic);
  expect(posts).toBe(1);
  expect(indexed.filter(chain => chain === 'bitcoin').length).toBeGreaterThanOrEqual(3);
  expect(indexed.filter(chain => chain === 'purity').length).toBeGreaterThanOrEqual(3);
});

test('Signet automatic isolation never resubmits a response lost after persisting, including after cold open', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page, {unknown: true});
  const results = await page.evaluate(async () => {
    const h = window.fundingHarness;
    let approvals = 0;
    const advance = () => h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees, h.policy, () => {
      approvals++;
      return true;
    });
    const first = await advance();
    const id = h.wallet.id;
    h.wallet.close();
    h.wallet = await h.W.open(id, h.unlock, h.w);
    const pending = await advance();
    h.automatic.confirm();
    const confirmed = await advance();
    return {first, pending, confirmed, approvals, posts: h.automatic.posts};
  });
  expect(results.first.kind).toBe('pending');
  expect(results.pending).toEqual(results.first);
  expect(results.approvals).toBe(1);
  expect(results.posts).toBe(1);
  expect(results.confirmed.kind).toBe('funding');
  expect(results.confirmed.locators[0].outpoint_txid).toBe(results.first.txid);
});

test('Signet isolation can resend the exact saved transfer with independent approval', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page, {unknown: true});
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const first = await h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees, h.policy, () => true);
    const original = h.automatic.sent;
    const reconcile = approve => h.wallet.reconcileAutomaticIsolation(h.trade, h.readers, approve);
    const declined = await reconcile(() => false);
    const retried = await reconcile(request => request.operation === 'RETRY_SIGNET_ISOLATION_TRANSFER');
    return {first, declined, retried, identical: original.raw === h.automatic.sent.raw, posts: h.automatic.posts};
  });
  expect(result.first.kind).toBe('pending');
  expect(result.declined).toEqual({kind: 'declined', txid: result.first.txid});
  expect(result.retried).toEqual({kind: 'unknown', txid: result.first.txid});
  expect(result.identical).toBe(true);
  expect(result.posts).toBe(2);
});

test('Signet isolation releases reservations after a confirmed conflict and keeps the original record', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page);
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    await h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees, h.policy, () => true);
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('purity-signet-wallet-v1');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const records = () => new Promise((resolve, reject) => {
      const query = db.transaction('funding', 'readonly').objectStore('funding').getAllKeys();
      query.onsuccess = () => resolve(query.result.filter(key => key.includes('/' + h.wallet.id + '/')));
      query.onerror = () => reject(query.error);
    });
    try {
      const before = await records();
      await h.wallet.reconcileAutomaticIsolation(h.trade, h.readers, () => false);
      const unknown = await records();
      h.automatic.conflict = {txid: '75'.repeat(32), height: '327125'};
      const reconcile = () => h.wallet.reconcileAutomaticIsolation(h.trade, h.readers, () => {
        throw Error('a confirmed conflict does not need a broadcast');
      });
      const status = await reconcile();
      const after = await records();
      const repeated = await reconcile();
      return {before, unknown, after, status, repeated, posts: h.automatic.posts};
    } finally { db.close(); }
  });
  expect(result.before.filter(key => key.startsWith('input/'))).toHaveLength(2);
  expect(result.unknown).toEqual(result.before);
  expect(result.status).toMatchObject({kind: 'conflict'});
  expect(result.repeated).toEqual(result.status);
  expect(result.after).toEqual(result.before.filter(key => !key.startsWith('input/')));
  expect(result.after.some(key => key.startsWith('auto-isolation/'))).toBe(true);
  expect(result.posts).toBe(1);
});

test('Signet automatic isolation checks refund headroom before asking to self-transfer', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page);
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    let asked = false;
    const error = await h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees,
      {...h.policy, min_refund_headroom_seconds: '604800'}, () => {asked = true; return false;}).catch(error => String(error));
    return {asked, error, posts: h.automatic.posts};
  });
  expect(result).toMatchObject({asked: false, error: expect.stringContaining('insufficient Signet funding UTC headroom'), posts: 0});
});

test('Signet automatic isolation holds ordinary coins when it cannot prove an anchor', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page, {anchor: false});
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    return {plan: await h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees, h.policy, () => true), posts: h.automatic.posts};
  });
  expect(result).toEqual({plan: {kind: 'no-anchor'}, posts: 0});
});

test('Signet automatic isolation retries when a proof read spans an Electrum tip change', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page);
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const {SignetTipMovedError} = await import('/dist/signet-reader.js');
    const reader = h.readers.purity, opposite = h.readers.bitcoin;
    const verify = reader.verifyIsolatedInput.bind(reader), recheck = opposite.recheckVerifiedTip.bind(opposite);
    let moved = false, proofUnavailable = true, approvals = 0;
    reader.verifyIsolatedInput = (...args) => {
      if (proofUnavailable) throw Error('invalid Electrum transaction observation');
      return verify(...args);
    };
    opposite.recheckVerifiedTip = (...args) => {
      if (moved) throw new SignetTipMovedError();
      return recheck(...args);
    };
    const prepare = () => h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees, h.policy,
      () => {approvals++; return false;});
    const stable = await prepare();
    moved = true;
    const stale = await prepare();
    const approvalsWhileStale = approvals;
    moved = false;
    proofUnavailable = false;
    const recovered = await prepare();
    return {stable, stale, recovered, approvalsWhileStale, approvals, posts: h.automatic.posts};
  });
  expect(result).toEqual({stable: {kind: 'no-anchor'}, stale: {kind: 'retry'}, recovered: {kind: 'declined'},
    approvalsWhileStale: 0, approvals: 1, posts: 0});
});

test('Signet automatic isolation resumes after the first indexed read returns a newer tip', async ({page}) => {
  await page.clock.install();
  const source = await mount(page);
  await fill(page, source);
  await field(page, 'locators').setInputFiles([]);
  await installAutomaticIsolationModel(page);
  await page.evaluate(async () => {
    const h = window.fundingHarness, reader = h.readers.purity;
    const {readElectrumIndexedTransaction} = await import('/dist/signet-electrum.js');
    const lookup = reader.getPublicAncestryHint.bind(reader);
    let first = true;
    reader.getPublicAncestryHint = async (tip, txid, signal, ...args) => {
      if (first) {
        first = false;
        const point = {height: '327125', txid};
        await readElectrumIndexedTransaction(tip.chain, point, tip, signal, async () => Response.json({
          chain:tip.chain, activation_block_hash:tip.activation_block_hash, txid, height:Number(point.height),
          tip_height:Number(tip.height) + 1, tip_hash:'aa'.repeat(32), block_hash:'33'.repeat(32), position:1, tx_hex:'11'.repeat(10),
        }));
      }
      return lookup(tip, txid, signal, ...args);
    };
  });
  await field(page, 'prepare').click();
  await expect(field(page, 'status')).toContainText('The chain tip or original record changed. Retrying coin selection…');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.clock.fastForward(15_000);
  await decide(page, 'Collapse Signet Wallet Balance', false);
  await expect(field(page, 'status')).toContainText('Balance consolidation was declined.');
  expect(await page.evaluate(() => window.fundingHarness.automatic.posts)).toBe(0);
});

test('Signet automatic isolation tries other inputs after an ancestry lookup fails and reports unresolved evidence', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page);
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const reader = h.readers[h.watch.ownership[h.watch.ownership.local_leg].chain];
    const lookup = reader.getPublicAncestryHint.bind(reader);
    let blockEveryInput = false;
    reader.getPublicAncestryHint = (tip, txid, ...args) => blockEveryInput || txid === '93'.repeat(32)
      ? Promise.resolve('unavailable') : lookup(tip, txid, ...args);
    let approvals = 0;
    const prepare = () => h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees, h.policy,
      () => {approvals++; return false;});
    const otherInputProved = await prepare();
    blockEveryInput = true;
    const noInputProved = await prepare();
    return {otherInputProved, noInputProved, approvals, posts: h.automatic.posts};
  });
  expect(result).toEqual({otherInputProved: {kind:'declined'}, noInputProved: {kind:'ancestry-unavailable'}, approvals: 1, posts: 0});
});

test('Signet automatic isolation requires separate consent before signing or sending', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page);
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    let approval;
    const declined = await h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees, h.policy, value => {
      approval = value;
      return false;
    });
    return {declined, approval, posts: h.automatic.posts};
  });
  expect(result.declined).toEqual({kind: 'declined'});
  expect(result.approval).toMatchObject({operation: 'SEND_SIGNET_ISOLATION_TRANSFER', chain: 'purity', fee_sat: '180',
    endpoint: 'ssl://electrum.bitcoinpurity.org:60002'});
  expect(result.posts).toBe(0);
});

test('Signet automatic isolation does not submit when the quoted fee exceeds the funding cap', async ({page}) => {
  await installSignetFundingUI(page);
  await installAutomaticIsolationModel(page);
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const chain = h.watch.ownership[h.watch.ownership.local_leg].chain;
    h.readers[chain].getPublicIsolationFeeRate = async () => 1_000n;
    let approvals = 0;
    const plan = await h.wallet.prepareAutomaticFundingInputs(h.trade, h.readers, h.inputPolicy, h.fees, h.policy, () => {
      approvals++;
      return true;
    });
    return {plan, approvals, posts: h.automatic.posts};
  });
  expect(result).toEqual({plan: {kind: 'insufficient'}, approvals: 0, posts: 0});
});

test('demo signing timeout offers a retry only before the durable intent', async ({page}) => {
  await installFundingSigningIntent(page);
  await page.evaluate(() => {
    const h = window.fundingHarness;
    h.owner = h.wallet;
    const stage = h.wallet.stageFundingSignature.bind(h.wallet);
    h.wallet.stageFundingSignature = (preview, policy, approve, ...rest) =>
      stage(preview, policy, async (...args) => {
        const allowed = await approve(...args);
        h.failSigningRead = allowed && !h.failInSigner;
        return allowed;
      }, ...rest);
    const reader = h.readers.purity, recheck = reader.recheckVerifiedTip.bind(reader);
    reader.recheckVerifiedTip = (...args) => {
      if (h.failSigningRead) {
        h.failSigningRead = false;
        throw new DOMException('signal timed out', 'TimeoutError');
      }
      return recheck(...args);
    };
    h.onSign = () => {if (h.failInSigner) throw new DOMException('signal timed out', 'TimeoutError');};
  });
  await attach(page, true);
  await page.evaluate(() => {
    const h = window.fundingHarness;
    h.ui.selectDemoTrade(h.trade, h.policy);
  });
  await field(page, 'prepare').click();
  await decide(page, 'Sign Signet Funding');
  await expect(field(page, 'status')).toContainText('The original funding is still frozen.');
  await expect(field(page, 'prepare')).toBeEnabled();
  await page.evaluate(() => {window.fundingHarness.failInSigner = true;});
  await field(page, 'prepare').click();
  await decide(page, 'Sign Signet Funding');
  await expect(field(page, 'status')).toContainText('Signing timeout');
  await expect(field(page, 'overview')).toContainText('Signing outcome unknown');
  for (const name of ['prepare', 'preflight', 'broadcast']) await expect(field(page, name)).toBeDisabled();
  expect(await page.evaluate(() => {
    const h = window.fundingHarness;
    h.restoreIntentWrites();
    return [h.signs, h.calls.preflight, h.calls.broadcast];
  })).toEqual([1, 0, 0]);
});

async function openDemoFunding(page, party) {
  const settings = await installSignetFundingUI(page, {party, demoElectrum: true});
  await attach(page, true);
  await page.evaluate(settings => {
    const h = window.fundingHarness, build = h.wallet.prepareFunding.bind(h.wallet);
    h.previews = 0;
    h.wallet.prepareFunding = (...args) => {h.previews++; return build(...args);};
    h.demoSettings = {...settings.policy, ...settings.inputPolicy, ...settings.fees,
      peerHeight: settings.peer_height, endpoint: h.readers[settings.chain].electrumEndpoint};
    h.ui.selectDemoTrade(h.trade, h.demoSettings);
  }, settings);
  await expect(field(page, 'prepare')).toHaveText('Confirm funding');
}

test.describe('funding approval language', () => {
  test.use({locale: 'zh-CN', timezoneId: 'America/Los_Angeles'});

  for (const party of ['maker', 'taker']) test('demo single confirmation funds the original ' + party, async ({page}) => {
    await openDemoFunding(page, party);
    await field(page, 'prepare').click();
    const dialog = page.getByRole('dialog', {name: 'Sign and broadcast this funding transaction'});
    await expect(dialog).toContainText(party === 'maker' ? 'First leg' : 'Second leg');
    for (const label of ['Amount to lock', 'Fee', 'Change', 'Refund timelock (UTC)', 'Transaction ID', 'Broadcast via Electrum']) await expect(dialog).toContainText(label);
    const refundTime = dialog.getByText('Refund timelock (UTC)', {exact: true}).locator('+ dd');
    await expect(refundTime).toHaveText(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4}(,| at) \d{1,2}:\d{2}:\d{2} [AP]M$/);
    await decide(page, 'Sign and broadcast this funding transaction', false);
    expect(await page.evaluate(async () => {
      const h = window.fundingHarness;
      return [(await h.wallet.listSignedFunding()).length, (await h.wallet.listFrozenFunding()).length, h.calls.broadcast];
    })).toEqual([0, 0, 0]);
    await field(page, 'prepare').click();
    await expect(dialog).toBeVisible();
    await page.evaluate(() => {
      const h = window.fundingHarness;
      h.afterApproval = {inputs: 0, confirmedOutputs: 0, tips: 0};
      for (const reader of Object.values(h.readers)) {
        for (const [method, count] of [['getOutpointStatusHints', 'inputs'], ['getConfirmedOutpoint', 'confirmedOutputs'], ['recheckVerifiedTip', 'tips']]) {
          const read = reader[method].bind(reader);
          reader[method] = (...args) => {h.afterApproval[count]++; return read(...args);};
        }
      }
    });
    await decide(page, 'Sign and broadcast this funding transaction');
    await expect(field(page, 'overview')).toContainText('Node reported receiving funding.');
    expect(await page.evaluate(() => window.fundingHarness.afterApproval)).toEqual({
      inputs: party === 'maker' ? 1 : 2, confirmedOutputs: 0, tips: 2,
    });
    const result = await page.evaluate(async () => {
      const h = window.fundingHarness, [attempt] = await h.wallet.getSwapFundingBroadcasts(h.trade);
      const [signed] = await h.wallet.listSignedFunding();
      return {previews: h.previews, submitted: h.calls.broadcast,
        same: signed.template.txid === attempt.txid && signed.wtxid === attempt.wtxid};
    });
    expect(result).toEqual({previews: 2, submitted: 1, same: true});
  });
});

test('demo funding signs and broadcasts with 1500 historical reservations without serial journal scans after approval', async ({page}) => {
  test.setTimeout(120000);
  await openDemoFunding(page, 'taker');
  await page.evaluate(async () => {
    const h = window.fundingHarness;
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('purity-signet-wallet-v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('funding', 'readwrite');
        const journal = tx.objectStore('funding');
        for (let i = 0; i < 1500; i++) {
          journal.add(true, 'input/' + h.wallet.id + '/' + i.toString(16).padStart(64, '0'));
        }
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  });
  await field(page, 'prepare').click();
  const dialog = page.getByRole('dialog', {name: 'Sign and broadcast this funding transaction'});
  await expect(dialog).toBeVisible({timeout: 60000});
  await page.evaluate(() => {
    const next = IDBCursor.prototype.continue;
    window.fundingHarness.journalContinues = 0;
    IDBCursor.prototype.continue = function(...args) {
      if (this.source.name === 'funding') window.fundingHarness.journalContinues++;
      return next.apply(this, args);
    };
  });
  await decide(page, 'Sign and broadcast this funding transaction');
  await expect(field(page, 'overview')).toContainText('Node reported receiving funding.', {timeout: 60000});
  const result = await page.evaluate(async () => {
    const h = window.fundingHarness;
    return {continued: h.journalContinues, broadcast: h.calls.broadcast, signed: (await h.wallet.listSignedFunding()).length};
  });
  expect(result).toEqual({continued: 0, broadcast: 1, signed: 1});
});

test('demo single confirmation retains unknown broadcast across cold reopen without resending', async ({page}) => {
  await openDemoFunding(page, 'maker');
  await page.evaluate(() => {window.fundingHarness.mode.broadcast = 'unknown';});
  await field(page, 'prepare').click();
  await decide(page, 'Sign and broadcast this funding transaction');
  await expect(field(page, 'overview')).toContainText('Broadcast was attempted and the result is unknown.');
  const state = await page.evaluate(async () => {
    const h = window.fundingHarness;
    const [attempt] = await h.wallet.getSwapFundingBroadcasts(h.trade);
    const id = h.wallet.id;
    h.wallet.close();
    h.wallet = h.owner = await h.W.open(id, h.unlock, h.w);
    h.ui.update(); h.ui.selectDemoTrade(h.trade, h.demoSettings);
    return {attempt, recovered: (await h.wallet.getSwapFundingBroadcasts(h.trade))[0]};
  });
  expect(state.attempt.status).toBe('unknown');
  expect(state.recovered).toEqual(state.attempt);
  await expect(field(page, 'overview')).toContainText(state.attempt.txid);
  await expect(field(page, 'broadcast')).toBeDisabled();
  await field(page, 'reconcile').click();
  await expect(field(page, 'reconciliation')).toContainText(state.attempt.txid);
  expect(await page.evaluate(() => window.fundingHarness.calls.broadcast)).toBe(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const party of ['maker', 'taker']) test('demo single confirmation stops before broadcast if ' +
  (party === 'maker' ? 'own input changes' : 'first leg becomes spent'), async ({page}) => {
  await openDemoFunding(page, party);
  await field(page, 'prepare').click();
  await expect(page.getByRole('dialog', {name: 'Sign and broadcast this funding transaction'})).toBeVisible();
  await page.evaluate(async party => {
    const h = window.fundingHarness;
    const chain = h.watch.ownership.first.chain, reader = h.readers[chain];
    const txid = party === 'maker' ? h.locator.outpoint_txid : (await h.wallet.getSwapPeerFundingNotice(h.trade)).txid;
    const hints = reader.getOutpointStatusHints.bind(reader);
    reader.getOutpointStatusHints = async (tip, id, ...args) => {
      const rows = await hints(tip, id, ...args);
      return txid === id ? rows.map(row => ({...row, mempool_utxo: null, spending_txid: '99'.repeat(32)})) : rows;
    };
  }, party);
  await decide(page, 'Sign and broadcast this funding transaction');
  await expect.poll(() => page.evaluate(() => window.fundingHarness.lastError)).toMatch(/hints changed/);
  expect(await page.evaluate(async () => {
    const h = window.fundingHarness;
    return [h.calls.broadcast, (await h.wallet.getSwapFundingBroadcasts(h.trade)).length];
  })).toEqual([0, 0]);
});
