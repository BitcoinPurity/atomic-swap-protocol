export async function openCorePeer({browser,context,browserName,peerName,marketUi,projects,types,baseURL='http://127.0.0.1:18080'}){
 const engines=['chromium','firefox','webkit'],mixed=peerName!==undefined&&peerName!==null;
 if(!engines.includes(browserName)||mixed&&(!engines.includes(peerName)||peerName===browserName||!marketUi))throw Error('invalid mixed browser configuration');
 let peerBrowser=browser,peerContext=context;
 if(mixed){
  const project=projects.find(p=>p.name===peerName);
  if(!project||project.use.browserName!==peerName)throw Error('peer browser project differs');
  const options=project.use.launchOptions??{};
  // Playwright merges the primary worker's launch defaults into every browser type.
  peerBrowser=await types[peerName].launch({...options,channel:project.use.channel,executablePath:options.executablePath??types[peerName].executablePath(),args:options.args??[]});
 }
 try{
  if(mixed&&peerBrowser.browserType().name()!==peerName)throw Error('launched peer browser differs');
  if(marketUi)peerContext=await peerBrowser.newContext({baseURL});
 }catch(error){if(peerBrowser!==browser)await peerBrowser.close();throw error;}
 return {browser:peerBrowser,context:peerContext,name:peerName??browserName,close:async()=>{
  try{if(peerContext!==context)await peerContext.close();}
  finally{if(peerBrowser!==browser)await peerBrowser.close();}
 }};
}
