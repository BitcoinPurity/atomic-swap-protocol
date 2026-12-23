export async function readLiveEvidence(fixture, chainName, kind, BrowserChainBackend, wasm, fetcher) {
  const selected = fixture.chains.find(chain => chain.chain === chainName);
  const other = fixture.chains.find(chain => chain.chain !== chainName);
  const reader = new BrowserChainBackend(selected.config, wasm, fetcher);
  const opposite = new BrowserChainBackend(other.config, wasm, fetcher);
  const snapshot = await reader.getVerifiedSnapshot(), oppositeSnapshot = await opposite.getVerifiedSnapshot();
  if (snapshot.tip.tip_hash !== selected.tip_hash || oppositeSnapshot.tip.tip_hash !== other.tip_hash) throw Error('fixture tip changed');
  const target = selected[kind];
  const vout = target.vout ?? '0';
  const policy = {min_root_height:'0',min_root_depth:'2'};
  const locator = { root_height:target.root_height ?? '1', root_vout:'0', outpoint_txid:target.txid, outpoint_vout:vout,
    steps:kind === 'root' ? [] : [{txid:target.txid,height:target.height,next_output_vout:vout}] };
  const evidence = await reader.getIsolatedInputEvidence(snapshot, opposite, oppositeSnapshot, locator, policy);
  const discovery = await reader.discoverConfirmedScript(snapshot, target.script_pubkey, '1');
  let spent_root_rejected;
  if(kind==='descendant'&&selected.spent_root){
    const spent=selected.spent_root;
    const spentLocator={root_height:spent.root_height,root_vout:spent.vout,outpoint_txid:spent.txid,outpoint_vout:spent.vout,steps:[]};
    try{await reader.getIsolatedInputEvidence(snapshot,opposite,oppositeSnapshot,spentLocator,policy);spent_root_rejected=false;}
    catch(error){if(!String(error).includes('invalid or unsupported browser funding review'))throw error;spent_root_rejected=true;}
  }
  return {chain:chainName, kind, ...evidence, discovery, spent_root_rejected,
    frozen:Object.isFrozen(evidence) && Object.isFrozen(evidence.ancestry) && Object.isFrozen(evidence.consumption) &&
      (evidence.consumption.spend === null || Object.isFrozen(evidence.consumption.spend)) &&
      Object.isFrozen(discovery) && Object.isFrozen(discovery.matches) && discovery.matches.every(output => Object.isFrozen(output) && (output.spend === null || Object.isFrozen(output.spend)))};
}
