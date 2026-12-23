import {loadTradingPage} from './browser-load-navigation.mjs';
import {expect} from '@playwright/test';

export async function runWalletMarketUI(pages,fixture,existing){
 const {side,initiator}=fixture,profiles=Object.fromEntries(fixture.chains.map(c=>[c.chain,c.profile])),configs=Object.fromEntries(fixture.chains.map(c=>[c.chain,c])),relays=fixture.tls?.relays??['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'],limits=fixture.context.asset_limits,parties={};
 for(const name of ['maker','taker']){
  if(name==='maker'&&existing){parties.maker={id:existing.maker.id,session_id:existing.maker.parent_session_id,unlock:existing.maker.unlock};continue;}
  const p=pages[name],unlock=(name==='maker'?'47':'48').repeat(32);
  await loadTradingPage(p);await p.getByLabel('Relay URLs (one per line)').fill(relays.join('\n'));
  for(const chain of ['bitcoin','purity']){await p.getByLabel(chain==='bitcoin'?'Bitcoin Core chain data URL':'Bitcoin Purity chain data URL').fill(configs[chain].endpoint);await p.getByLabel(chain==='bitcoin'?'Bitcoin Core chain profile':'Bitcoin Purity chain profile').fill(configs[chain].profile_id);}
  await p.getByRole('button',{name:'Save public settings',exact:true}).click();await p.getByLabel('Wallet unlock key').fill(unlock);await p.getByLabel('I have stored the unlock key separately').check();await p.getByRole('button',{name:'Create Local Wallet',exact:true}).click();await expect(p.locator('#wallet-status')).toContainText('Wallet unlocked');
  await p.getByLabel('Newly Recorded Transaction Roles', {exact:true}).selectOption(name===initiator?'Initiator':'Participant');await p.getByRole('button',{name:'Prepare local trade keys',exact:true}).click();await expect(p.locator('#session-key-status')).toContainText('Trade key saved');
  const id=await p.locator('#wallet-id').inputValue(),session_id=await p.getByLabel('Local trade key record').inputValue();parties[name]={id,session_id,unlock};
  for(const chain of ['bitcoin','purity'])await p.locator('#balance-'+chain+'-profile').fill(JSON.stringify(profiles[chain]));await p.locator('#maker-limits').fill(JSON.stringify(limits));
 }
 const maker=pages.maker,taker=pages.taker,parent=parties.maker.session_id;
 if(existing){
  await expect(maker.locator('#wallet-id')).toHaveValue(existing.maker.id);await maker.getByLabel('Local trade key record').selectOption(parent);await maker.locator('#maker-read').click();await expect(maker.locator('#maker-order-status')).toContainText('Original order certified');await expect(maker.locator('#maker-order-id')).toHaveText(existing.market_ui.order_id);
 }else{
  await maker.locator('#maker-side').selectOption(side);await maker.locator('#maker-amount').fill(fixture.partial_fill?'2':'1');await maker.locator('#maker-min-fill').fill('0.1');await maker.locator('#maker-price').fill('100000');await maker.locator('#maker-expiry').fill('600');
  await maker.locator('#maker-create').click();await maker.getByRole('button',{name:'Sign and save order',exact:true}).click();await expect(maker.locator('#maker-order-status')).toContainText('The order was signed and saved');
  await maker.locator('#maker-publish').click();await maker.getByRole('button',{name:'Approval for public release',exact:true}).click();await expect(maker.locator('#maker-order-status')).toContainText('2/2');
 }
 const orderId=await maker.locator('#maker-order-id').textContent();
 await taker.locator('#discovery-start').click();await expect(taker.locator('#discovery-status')).toContainText('2/2');await taker.locator('#discovery-orders li').filter({hasText:orderId}).getByRole('button',{name:'Local selection order',exact:true}).click();
 await taker.getByText('Time frame for consultations and two-chain risk/cost constraints',{exact:true}).click();
 const constraints=fixture.context.take.payload.constraints,anchor=BigInt(fixture.context.now_utc);
 for(const [field,value] of Object.entries({fill_pur:'1',expires_seconds:'300',first_funding_seconds:String(BigInt(constraints.latest_first_funding_utc)-anchor),second_funding_seconds:String(BigInt(constraints.latest_second_funding_utc)-anchor),reveal_seconds:String(BigInt(constraints.latest_reveal_utc)-anchor),min_lock_gap:constraints.min_lock_gap,max_lock_gap:constraints.max_lock_gap,clock_uncertainty_seconds:'30'}))await taker.locator('#take-'+field).fill(value);
 for(const chain of ['bitcoin','purity']){
  const policy=constraints.risk.chains.find(c=>c.chain_profile===configs[chain].profile_id),fee=constraints.fees.find(c=>c.chain_profile===configs[chain].profile_id);
  for(const [field,value] of Object.entries({...policy,...fee})){if(field==='chain_profile')continue;const input=taker.locator('#take-'+chain+'-'+field);if(field==='require_replacement')await input.setChecked(value);else if(field==='required_observation')await input.selectOption(value);else await input.fill(value);}
 }
 if(fixture.checkKeyboardRefusal)await fixture.checkKeyboardRefusal(taker,'take-create','Signature TAKE Proposal','take-status','Declined signing');
 await taker.locator('#take-create').click();await taker.getByRole('button',{name:'Sign and encrypt save TAKE',exact:true}).click();await expect(taker.locator('#take-status')).toContainText('Signed and encrypted for storage');const takeId=await taker.locator('#take-id').textContent();
 if(fixture.checkKeyboardRefusal)await fixture.checkKeyboardRefusal(taker,'take-send','Send TAKE privately','take-status','Declined sending');
 await taker.locator('#take-send').click();await taker.getByRole('button',{name:'Permission to send confidentially',exact:true}).click();await expect(taker.locator('#take-status')).toContainText('2/2');
 await maker.locator('#maker-inbox-receive').click();await expect(maker.locator('#maker-inbox-status')).toContainText('2/2');await expect(maker.locator('#maker-inbox-list li').filter({hasText:takeId})).toHaveCount(1);
 await maker.locator('#maker-fill').click();await expect(maker.locator('#maker-order-status')).toContainText('The key is encrypted');parties.maker.session_id=await maker.getByLabel('Local trade key record').inputValue();expect(parties.maker.session_id).not.toBe(parent);
 await maker.locator('#accept-read').click();await expect(maker.locator('#accept-take-id option')).toHaveCount(existing?3:2);await maker.locator('#accept-take-id').selectOption(takeId);
 const take=await taker.evaluate(async party=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),wallet=await W.open(party.id,JSON.parse(localStorage.getItem('purity-trading-public-v1')),Uint8Array.from(party.unlock.match(/../g),x=>parseInt(x,16)),w);try{return JSON.parse((await wallet.getTake(party.session_id)).take_json);}finally{wallet.close();}
 },parties.taker),terms=fixture.context.accept.payload.settlement;
 for(const [field,value] of Object.entries({expires_seconds:'120',reservation_seconds:'60',first_locktime:String(BigInt(take.created_at)+BigInt(terms.first.refund_locktime)-anchor),second_locktime:String(BigInt(take.created_at)+BigInt(terms.second.refund_locktime)-anchor),first_funding_utc:take.payload.constraints.latest_first_funding_utc,second_funding_utc:take.payload.constraints.latest_second_funding_utc,latest_reveal_utc:take.payload.constraints.latest_reveal_utc}))await maker.locator('#accept-'+field).fill(value);
 if(fixture.checkKeyboardRefusal)await fixture.checkKeyboardRefusal(maker,'accept-create','Accept TAKE and make an appointment for inventory','accept-status','Declined the approval');
 await maker.locator('#accept-create').click();await maker.getByRole('button',{name:'Sign ACCEPT and make an appointment',exact:true}).click();await expect(maker.locator('#accept-status')).toContainText('Signed and booked');await expect(maker.locator('#accept-reserved')).toHaveText(existing?'200000000':'100000000');const acceptId=await maker.locator('#accept-event-id').textContent();
 if(fixture.checkKeyboardRefusal)await fixture.checkKeyboardRefusal(maker,'accept-send','Send ACCEPT privately','accept-status','Declined sending');
 await maker.locator('#accept-send').click();await maker.getByRole('button',{name:'Permission to send ACCEPT',exact:true}).click();await expect(maker.locator('#accept-status')).toContainText('2/2');
 await taker.locator('#reply-receive').click();await expect(taker.locator('#reply-status')).toContainText('2/2');await expect(taker.locator('#reply-list li')).toHaveCount(1);await expect(taker.locator('#reply-list li')).toContainText(acceptId);await taker.locator('#reply-bind').click();await taker.getByRole('button',{name:'Confirm the signing.',exact:true}).click();await expect(taker.locator('#reply-status')).toContainText('Binding independently approved');
 const records={};for(const name of ['maker','taker'])records[name]=await pages[name].evaluate(async({party,parent,name})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),wallet=await W.open(party.id,JSON.parse(localStorage.getItem('purity-trading-public-v1')),Uint8Array.from(party.unlock.match(/../g),x=>parseInt(x,16)),w);try{return {session:await wallet.getSession(party.session_id),binding:await wallet.getBinding(party.session_id),...(name==='maker'?{order:await wallet.getMakerOrder(parent),accept:await wallet.getAccept(party.session_id)}:{})};}finally{wallet.close();}
 },{party:parties[name],parent,name});
 const order=JSON.parse(records.maker.order.order_json),accept=JSON.parse(records.maker.accept.accept_json);expect(order.event_id).toBe(orderId);expect(take.payload.order_id).toBe(orderId);expect(accept.payload.take_id).toBe(takeId);expect(accept.event_id).toBe(acceptId);expect(records.maker.binding.agreement_id).toBe(records.taker.binding.agreement_id);
 await taker.locator('#discovery-stop').click();
 return {maker:{...parties.maker,session:records.maker.session,binding:records.maker.binding,parent_session_id:parent},taker:{...parties.taker,session:records.taker.session,binding:records.taker.binding},context:{order,take,accept,asset_limits:limits,now_utc:accept.created_at},bitcoin_profile:configs.bitcoin.profile_id,market_ui:{order_id:orderId,take_id:takeId,accept_id:acceptId,independent_contexts:maker.context()!==taker.context(),public_read_only_oracles:true}};
}
