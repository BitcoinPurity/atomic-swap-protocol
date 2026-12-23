export async function readLiveFundingReview(fixture, BrowserChainBackend, wasm, fetcher) {
  const c=fixture.funding_review_case,terms=c.context.accept.payload.settlement;
  const readers=Object.fromEntries(['first','second'].map(name=>[name,new BrowserChainBackend(fixture.chains.find(chain=>chain.config.expected_profile_id===terms[name].chain_profile).config,wasm,fetcher)]));
  const first=await readers.first.getVerifiedSnapshot(),second=await readers.second.getVerifiedSnapshot();
  const context={...c.context,now_utc:String(Math.floor(Date.now()/1000))};
  return await readers.first.assessSwapFunding(first,readers.second,second,JSON.stringify(context),JSON.stringify(c.request),c.actor,c.input_locators,c.first_funding.height);
}
