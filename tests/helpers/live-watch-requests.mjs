import assert from 'node:assert/strict';

export function verifyLiveWatchRoundRequests({phase,round,requests},chains) {
  assert.ok(['before','after'].includes(phase));
  assert.ok(Number.isInteger(round)&&round>=1&&round<=(phase==='before'?3:2));
  assert.equal(chains.length,2);
  const endpoints=chains.map(chain=>chain.config.endpoint);
  assert.equal(new Set(endpoints).size,2);
  for(const {url} of requests)assert.ok(endpoints.includes(url),'watch request escaped the owned chains');
  for(const chain of chains){
    const {tip_hash,tip_height,birthday_height,script_pubkey}=chain;
    const signingReady=phase==='before'&&round===1;
    const heights=signingReady||birthday_height===tip_height?[birthday_height]:[birthday_height,tip_height];
    const queries=requests.filter(request=>request.url===chain.config.endpoint).map(request=>request.query);
    assert.deepEqual(queries,[
      {op:'tip'},
      {op:'electrum_positions',heights,expected_tip_hash:tip_hash},
      {op:'electrum_script_history',script_pubkey,from_height:birthday_height,expected_tip_hash:tip_hash},
      {op:'tip'},
      ...(signingReady?[{op:'tip'},{op:'electrum_positions',heights:[birthday_height],expected_tip_hash:tip_hash}]:[]),
    ],`unexpected ${phase} round ${round} for ${chain.chain}`);
  }
}
