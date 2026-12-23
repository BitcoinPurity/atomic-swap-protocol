import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import canonicalize from 'canonicalize';
import {pathToFileURL} from 'node:url';
const hex=v=>{assert.equal(v.length,32);assert(v.every(n=>Number.isInteger(n)&&n>=0&&n<=255));return Buffer.from(v).toString('hex');};
export function checkNativeInventory(p,{dual=false}={}) {
 const i=p.inventory_resolution;assert(i,'native inventory lifecycle evidence required');
 assert(p.native_secret&&p.funding_preparation&&p.settlement,'native signed/funded/settled lifecycle required');
 const terms=p.accept.payload.settlement,trade=p.trade_id;
 assert.equal(i.maker_party,0);assert.equal(i.maker_role,p.reverse?'Participant':'Initiator');
 const before=i.before,approved=i.approved,record=approved.resolution;
 assert.equal(before.order_id,p.order.event_id);assert.equal(before.accepted_event_id,p.accept.event_id);
 assert.equal(before.resolution,null);assert.equal(before.inventory.closed,false);
 const fill=Number(p.take.payload.fill_amount);
 assert.equal(before.inventory.reserved,fill*(dual?2:1));
 assert.equal(approved.order_id,before.order_id);assert.equal(approved.accepted_event_id,before.accepted_event_id);
 assert.equal(approved.revision,before.revision+1);assert.equal(approved.pending_accepts,0);
 assert.equal(approved.inventory.remaining,before.inventory.remaining-fill);assert.equal(approved.inventory.reserved,before.inventory.reserved-fill);
 assert.deepEqual(approved.inventory,{...before.inventory,remaining:before.inventory.remaining-fill,reserved:before.inventory.reserved-fill,
  trades:{...before.inventory.trades,[trade]:{...before.inventory.trades[trade],resolution:'Settled'}}});
 assert.deepEqual(Object.keys(record).sort(),['accept_event_id','agreement_id','kind','order_id','resolution','review','swap_revision','take_id','trade_id']);
 assert.equal(record.kind,'regtest-maker-inventory-resolution-v1');assert.equal(record.order_id,p.order.event_id);
 assert.equal(record.trade_id,trade);assert.equal(record.take_id,p.take.event_id);assert.equal(record.accept_event_id,p.accept.event_id);
 assert.equal(record.agreement_id,p.accept.payload.agreement_id);assert.equal(record.resolution,'Settled');assert.match(record.swap_revision,/^[1-9][0-9]*$/);
 const r=record.review;assert.equal(r.outcome,'Redeemed');assert.deepEqual(r.policy,i.policy.settlement);
 assert.equal(i.policy.clock_uncertainty_seconds,0);assert.equal(r.utc_lower,r.utc_upper);assert.equal(r.policy.max_clock_uncertainty,0);
 for(const leg of ['first','second']) {
  const v=r[leg],policy=r.policy[leg],chain=i.chain_snapshots[leg],raw=p.settlement[`${leg}_redeem`];
  const signed=terms.risk.chains.find(c=>c.chain_profile===terms[leg].chain_profile);assert(signed);
  assert.equal(policy.min_confirmations,3);assert.equal(policy.min_chainwork_delta,6);assert.equal(policy.max_age,30);assert.equal(policy.max_recent_reorg_depth,0);
  assert(policy.min_confirmations>=Number(signed.min_confirmations));assert(policy.min_chainwork_delta>=Number(signed.min_chainwork_delta));
  assert.equal(hex(v.profile),terms[leg].chain_profile);assert.equal(hex(v.tip),chain.tip.bestblockhash);
  assert.equal(hex(v.funding_txid),p.funding_preparation[leg].frozen_funding.txid);assert.equal(v.funding_vout,0);
  assert.equal(hex(v.spending_txid),raw.txid);assert.equal(hex(v.spending_block),chain.redeem.blockhash);
  assert.equal(chain.redeem.txid,raw.txid);assert.equal(chain.redeem.hex,raw.hex);assert.equal(chain.redeem.confirmations,v.confirmations);
  assert(v.confirmations>=policy.min_confirmations);assert(BigInt('0x'+hex(v.chainwork_delta))>=BigInt(policy.min_chainwork_delta));
  assert.equal(v.refund,false);assert.equal(v.recent_reorg_depth,0);assert(v.observed_utc<=r.utc_upper&&r.utc_upper-v.observed_utc<=policy.max_age);
 }
 const stages=['inventory-no-authorization','inventory-insufficient-depth','inventory-authorization-withdrawn','inventory-post-decision-reorg','inventory-reconfirmed-still-closed'];
 assert.deepEqual(i.stages.map(s=>s.stage),stages);
 for(const stage of i.stages)for(let party=0;party<2;party++)for(const row of stage.cycles[party]) {
  assert.equal(row.backend_errors,0);
  for(const field of ['funding_preparations','funding_queues','first_redeem_preparations',
    'second_redeem_preparations','refund_dispatches','cancel_dispatches','cpfp_dispatches'])assert.deepEqual(row[field],[]);
  for(const item of row.funding_dispatches)assert.equal(item.status,'no_local_policy');
  for(const item of row.second_redeem_dispatches)assert.equal(item.status,'no_local_policy');
  for(const item of row.first_redeem_dispatches)assert(['confirmed','in_mempool','reorg_pending'].includes(item.status));
  if(stage.stage==='inventory-insufficient-depth'&&party===0)assert.deepEqual(row.maker_inventory,[{trade_id:trade,status:'resolution_rejected'}]);
  else assert.deepEqual(row.maker_inventory,[]);
  if(party===0&&stages.slice(3).includes(stage.stage)) {
   assert(row.safety_paused_trades>=1);assert(row.protected_maker_orders.includes(p.order.event_id));
  }
 }
 const s=i.supervised;assert.equal(s.automatic_restarts,1);assert.equal(s.child_reaped_on_stop,true);
 assert.deepEqual(s.events,s.records.filter(row=>Object.hasOwn(row,'event')));
 assert.deepEqual(s.events.map(row=>row.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 assert.equal(s.events[1].exit_code,-9);assert.equal(s.events[1].pid,s.events[0].pid);assert.notEqual(s.events[0].pid,s.events[3].pid);
 assert.equal(s.events[3].restarts,1);assert.equal(s.events[4].pid,s.events[3].pid);
 for(let n=0;n<2;n++) {
  const row=s.cycles[n];assert.deepEqual(row.maker_inventory,[{trade_id:trade,status:{resolution:'Settled',already_recorded:!!n}}]);
  assert.equal(row.backend_errors,0);assert.equal(row.safety_paused_trades,0);
  const start=s.records.findIndex(v=>v.event==='agent_started'&&v.pid===s.events[n?3:0].pid);
  const index=s.records.findIndex((v,index)=>index>start&&canonicalize(v)===canonicalize(row));assert(index>start);
  if(n===0)assert(index<s.records.findIndex(v=>v.event==='agent_exited'));else assert(index<s.records.findIndex(v=>v.event==='stopped'));
 }
 assert.deepEqual(i.quotes_after,i.quotes_before);assert.deepEqual(i.broadcasts_before,{bitcoin:2,purity:2});assert.deepEqual(i.broadcasts_after,i.broadcasts_before);
 assert.equal(i.old_accept_requeue.exit_code,1);assert.equal(i.old_accept_requeue.within_signed_window,true);assert.equal(i.old_accept_requeue.state_unchanged,true);
 assert(i.old_accept_requeue.attempted_at_utc<Math.min(Number(p.accept.expires_at),Number(p.accept.payload.reservation_deadline)));
 assert.equal(i.old_accept_recreation.accepted_before_resolution,true);assert.equal(i.old_accept_recreation.exit_code,1);assert.equal(i.old_accept_recreation.state_unchanged,true);
 assert(i.old_accept_recreation.attempted_at_utc<Math.min(Number(p.accept.expires_at),Number(p.accept.payload.reservation_deadline)));
 assert(['first','second'].includes(i.reorg.leg));assert.equal(i.reorg.chain,(i.reorg.leg==='first')!==(p.reverse)?'purity':'bitcoin');
 assert.equal(i.reorg.removed_block,i.chain_snapshots[i.reorg.leg].redeem.blockhash);
 const closed=i.reorg.closed;assert.equal(closed.revision,approved.revision+1);
 assert.deepEqual(closed.resolution,record);assert.deepEqual(closed.inventory,{...approved.inventory,closed:true});
 assert.equal(closed.accepted_event_id,p.accept.event_id);assert.equal(closed.pending_accepts,0);
 assert.deepEqual(i.reorg.reconfirmed,closed);
 return `${p.reverse?'maker-participant':'maker-initiator'}/${i.reorg.leg}`;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
const paths=process.argv.slice(2);assert(paths.length,'provide all native inventory directions');
const seen=new Set();let negative=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));const direction=checkNativeInventory(p);assert(!seen.has(direction));seen.add(direction);
 for(const mutate of [v=>{v.inventory_resolution=null;},v=>{v.inventory_resolution.approved.inventory.reserved=1;},
  v=>{v.inventory_resolution.approved.inventory.remaining--;},v=>{v.inventory_resolution.supervised.child_reaped_on_stop=false;},
  v=>{const s=v.inventory_resolution.supervised;s.events[1].exit_code=0;s.records.find(r=>r.event==='agent_exited').exit_code=0;},
  v=>{v.inventory_resolution.approved.resolution.review.first.funding_vout=1;},
  v=>{v.inventory_resolution.approved.resolution.review.second.confirmations=1;},
  v=>{v.inventory_resolution.quotes_after.bitcoin++;},v=>{v.inventory_resolution.reorg.closed.inventory.closed=false;},
  v=>{v.inventory_resolution.reorg.reconfirmed.inventory.closed=false;},v=>{v.inventory_resolution.approved.resolution.accept_event_id='00'.repeat(32);},v=>{v.inventory_resolution.old_accept_requeue.exit_code=0;},v=>{v.inventory_resolution.broadcasts_after.bitcoin++;},v=>{v.inventory_resolution.old_accept_recreation.exit_code=0;}]) {
  const bad=structuredClone(p);mutate(bad);assert.throws(()=>checkNativeInventory(bad));negative++;
 }
}
assert.equal(seen.size,4,'require both maker roles and both reorg legs');
const native=JSON.parse(execFileSync(process.execPath,['tests/regtest/verify_continuous_negotiation.mjs',...paths],{encoding:'utf8',maxBuffer:1024*1024}));
console.log(JSON.stringify({status:'passed',directions:[...seen],inventory_tamper_rejections:negative,native}));
}
