export async function readLiveFeePolicy(fixture,BrowserChainBackend,wasm,fetcher=fetch){
  const results=[];
  for(const chain of fixture.chains){
    const requests=[],read=async(url,options)=>{requests.push(JSON.parse(options.body));return fetcher(url,options);};
    const reader=new BrowserChainBackend(chain.config,wasm,read),snapshot=await reader.getVerifiedSnapshot(),hint=await reader.getFeePolicyHint(snapshot,'6');
    results.push({chain:chain.chain,hint,requests,frozen:Object.isFrozen(hint)&&(hint.estimate===null||Object.isFrozen(hint.estimate))});
  }
  return results;
}
