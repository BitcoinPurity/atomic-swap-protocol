import {test,expect,chromium,firefox,webkit} from '@playwright/test';
import {openCorePeer} from '../helpers/core-peer-browser.mjs';
import matrix from '../../playwright.matrix.config.mjs';

test('owned peer engines isolate executables and arguments from the primary project',async({browser,context,browserName},testInfo)=>{
 const pairs=[];
 for(const peerName of ['chromium','firefox','webkit']){
  if(peerName===browserName)continue;
  const projects=testInfo.config.projects.some(p=>p.name===peerName)?testInfo.config.projects:matrix.projects;
  const peer=await openCorePeer({browser,context,browserName,peerName,marketUi:true,projects,types:{chromium,firefox,webkit}});
  try{
   expect(peer.browser).not.toBe(browser);expect(peer.context).not.toBe(context);expect(peer.browser.browserType().name()).toBe(peerName);
   const page=await peer.context.newPage();await page.goto('data:text/html,<title>Owned peer launch</title>');
   const agent=await page.evaluate(()=>navigator.userAgent);
   if(peerName==='firefox')expect(agent).toContain('Firefox/');
   else if(peerName==='chromium')expect(agent).toContain('Chrome/');
   else{expect(agent).toContain('AppleWebKit/');expect(agent).not.toMatch(/Chrome\/|Firefox\//);}
   pairs.push({primary:browserName,peer:peerName,actual_engine:peer.browser.browserType().name(),version:peer.browser.version(),user_agent:agent});
  }finally{await peer.close();}
 }
 expect(pairs).toHaveLength(2);
 await testInfo.attach('peer-launch-isolation',{body:Buffer.from(JSON.stringify({pairs,wallets_created:false,core_queries:0})),contentType:'application/json'});
});
