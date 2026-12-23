import {setup} from './browser-first-redeem-runtime.mjs';
import {fundingReviewFixture} from './funding-review.mjs';
import {projectLegacyFundingEvidence} from './browser-funding-runtime.mjs';

export function projectLegacyRevealEvidence(snapshot){
  const records=snapshot.private_material,exposure=records.first_reveal_exposure;
  const {order}=JSON.parse(records.signed_context_json),risk=exposure.record.signature_record.risk;
  const versions=Object.fromEntries(['first','second'].map(name=>[name,risk[name].chain_profile===order.payload.context.base_chain_profile?'290400':'310100']));
  const fee=({requested_blocks,tip_hash,tip_height,tip_mtp,tip_chainwork,estimate,funds_authorized,broadcast_authorized,secret_exposure_authorized})=>({
    source:'core_fee_policy_hint',requested_blocks,tip_hash,tip_height,tip_mtp,tip_chainwork,mempool_min_sat_per_kvb:'1000',relay_min_sat_per_kvb:'100',
    estimate,funds_authorized,broadcast_authorized,secret_exposure_authorized,
  });
  const outpoints=value=>Object.fromEntries(['first','second'].map(name=>{
    const {txid,vout,tip_hash,tip_height,tip_mtp,tip_chainwork,chain_utxo,funds_authorized,broadcast_authorized}=value[name];
    return [name,{source:'core_outpoint_hint',txid,vout,tip_hash,tip_height,tip_mtp,tip_chainwork,node_version:versions[name],
      mempool_sequence:'1',rbf:'always',chain_utxo,mempool_utxo:chain_utxo,spend:null,funds_authorized,broadcast_authorized}];
  }));
  const common=entry=>{
    entry.policy.first_node_version=versions.first;entry.policy.second_node_version=versions.second;
    entry.preparation.initial_node_hint=fee(entry.preparation.initial_node_hint);
    entry.preparation.final_node_hint=fee(entry.preparation.final_node_hint);
    entry.first_fee_hint=fee(entry.first_fee_hint);
  };
  common(exposure);exposure.second_fee_hint=fee(exposure.second_fee_hint);
  exposure.initial_outpoints=outpoints(exposure.initial_outpoints);exposure.final_outpoints=outpoints(exposure.final_outpoints);
  for(const [key,value] of Object.entries(records))if(key.startsWith('first_redeem_attempt_')){common(value);value.outpoints=outpoints(value.outpoints);}
  return snapshot;
}

export async function historicalExposureSource(side='SELL', party='maker', laterMarker=false) {
  const fixture = fundingReviewFixture(side, party, 1, 1790000000, true);
  const x = setup(side, party, 1790000000, fixture), stop = new AbortController();
  const queue = x.w.queueFirstRedeem;
  x.w.queueFirstRedeem = function (...args) {
    const approve = args[4];
    args[4] = async (...values) => {
      const accepted = await approve(...values);
      if (accepted && laterMarker) x.e.f.now = String(BigInt(x.e.f.now)+1n);
      return accepted;
    };
    return queue.apply(this, args);
  };
  let round = 0;
  await x.w.run(async () => {
    if (++round === 1) {await x.stage(); return;}
    await x.queue();
    stop.abort();
  }, stop.signal);
  const current = await x.e.writer.read();
  projectLegacyRevealEvidence(projectLegacyFundingEvidence(current.snapshot));
  delete current.snapshot.private_material.local_secret;
  const marker = structuredClone(current);
  delete marker.snapshot.private_material.queued_first_redeem;
  marker.snapshot.outbox = marker.snapshot.outbox.filter(a => a.kind !== 'BROADCAST_REDEEM');
  return {x, marker:{...marker, epoch:x.e.writer.epoch}, queued:{...current, epoch:x.e.writer.epoch}};
}
