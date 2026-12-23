import {test as base,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {prepareTestChromeProfile} from './browser_tls.mjs';
const path=process.env.PURITY_LIVE_BROWSER_SWAP_FIXTURE??process.env.PURITY_LIVE_BROWSER_CONTROL_FIXTURE??process.env.PURITY_LIVE_FEE_DISPATCH_FIXTURE??process.env.PURITY_LIVE_CANCELLED_INVENTORY_FIXTURE??process.env.PURITY_WALLET_FUNDING_FIXTURE,fixture=path?JSON.parse(readFileSync(path,'utf8')):null,tls=fixture?.browser_swap_case?.tls??fixture?.tls;
const official=['api.purity.org','matcher.purity.org','orders.purity.org','swap.purity.org'];
export const test=tls?base.extend({browser:[async({playwright},use)=>{
 const directory=join(tls.directory,'chrome-profile');prepareTestChromeProfile(directory,tls.ca);
 const persistent=await playwright.chromium.launchPersistentContext(directory,{executablePath:process.env.PURITY_CHROMIUM_EXECUTABLE,headless:true,ignoreHTTPSErrors:false}),browser=persistent.browser(),create=browser.newContext.bind(browser);
 browser.newContext=async options=>{
  const context=await create({...options,ignoreHTTPSErrors:false,serviceWorkers:'block'}),allowed=new Set([tls.frontend,...tls.chains.map(x=>new URL(x).origin),...(tls.control?[new URL(tls.control).origin]:[])]);
  const evidence=context.tlsNetwork={blocked_http_hosts:new Set(),blocked_ws_hosts:new Set(),allowed_http_origins:new Set(),allowed_ws_urls:new Set(),unexpected_egress:0};
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(allowed.has(url.origin)){evidence.allowed_http_origins.add(url.origin);return route.continue();}
   if(official.includes(url.hostname))evidence.blocked_http_hosts.add(url.hostname);else evidence.unexpected_egress++;
   return route.abort();
  });
  await context.routeWebSocket('**/*',route=>{
   const url=new URL(route.url());
   if([...tls.relays,...(tls.fault_relays??[])].includes(route.url())){evidence.allowed_ws_urls.add(route.url());route.connectToServer();}
   else{if(official.includes(url.hostname))evidence.blocked_ws_hosts.add(url.hostname);else evidence.unexpected_egress++;route.close();}
  });
  context.on('response',response=>{if(response.request().isNavigationRequest()&&new URL(response.url()).origin===tls.frontend)context.tlsSecurity=response.securityDetails();});
  return context;
 };
 try{await use(browser);}finally{await persistent.close();}
},{scope:'worker'}]}):base;
export {expect};

export async function probeOfficialTlsDenial(page){
 const outcomes=await page.evaluate(async hosts=>{
  return Promise.all(hosts.map(async host=>{
   let http=false;try{await fetch('https://'+host+'/phase7-unavailable');}catch{http=true;}
   const ws=await new Promise(resolve=>{const socket=new WebSocket('wss://'+host+'/phase7-unavailable');const timer=setTimeout(()=>{socket.close();resolve(false);},2000);socket.onopen=()=>{clearTimeout(timer);socket.close();resolve(false);};socket.onerror=socket.onclose=()=>{clearTimeout(timer);resolve(true);};});
   return {host,http,ws};
  }));
 },official);
 expect(outcomes).toEqual(official.map(host=>({host,http:true,ws:true})));
 const evidence=page.context().tlsNetwork;
 expect([...evidence.blocked_http_hosts].sort()).toEqual(official);expect([...evidence.blocked_ws_hosts].sort()).toEqual(official);
}

export async function readTlsNetwork(page){
 expect(await page.evaluate(()=>isSecureContext)).toBe(true);
 const evidence=page.context().tlsNetwork;
 return Object.fromEntries(Object.entries(evidence).map(([k,v])=>[k,v instanceof Set?[...v].sort():v]));
}
