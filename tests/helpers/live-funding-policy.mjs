export async function readLiveFundingPolicy(fixture, BrowserChainBackend, wasm, fetcher) {
  const c=fixture.funding_review_case,terms=c.context.accept.payload.settlement;
  const readers=Object.fromEntries(['first','second'].map(name=>[name,new BrowserChainBackend(fixture.chains.find(chain=>chain.config.expected_profile_id===terms[name].chain_profile).config,wasm,fetcher)]));
  const first=await readers.first.getVerifiedSnapshot(),second=await readers.second.getVerifiedSnapshot();
  const context={...c.context,now_utc:String(Math.floor(Date.now()/1000))},policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false};
  let consumed=0;
  const run=p=>readers.first.withCheckedFunding(first,readers.second,second,JSON.stringify(context),JSON.stringify(c.request),c.actor,c.input_locators,p,(review,evidence)=>{consumed++;if(JSON.parse(review.finish(String(Math.floor(Date.now()/1000)))).txid!==c.expected_second.txid)throw Error('opaque review mismatch');return evidence;},c.first_funding.height);
  const success=await run(policy);let rejected_fee=false;
  try{await run({...policy,min_sat_per_kvb:'1000000'});}catch(error){
    if(!String(error).includes('frozen funding fee below current local requirement'))throw error;
    rejected_fee=true;
  }
  if(!rejected_fee||consumed!==1)throw Error('current fee refusal reached consumer');
  return {success,rejected_fee,consumed,broadcast:false};
}
