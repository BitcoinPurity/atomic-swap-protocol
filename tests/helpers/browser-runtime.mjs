import {expect} from '@playwright/test';
export async function recordBrowserRuntime(page,browser,browserName,info,attachmentName='browser-runtime'){
 expect(browser.browserType().name()).toBe(browserName);
 const runtime=await page.evaluate(async()=>{const wasm=await import('/wasm/purity_wasm.js');await wasm.default();return {user_agent:navigator.userAgent,secure_context:isSecureContext,web_crypto:typeof crypto.subtle==='object',indexed_db:typeof indexedDB.open==='function',web_locks:typeof navigator.locks?.request==='function',websocket:typeof WebSocket==='function',native_wallet:typeof wasm.derive_browser_wallet_public==='function'};});
 const record={engine:browserName,version:browser.version(),...runtime};await info.attach(attachmentName,{body:JSON.stringify(record),contentType:'application/json'});for(const [key,value] of Object.entries(runtime))if(key!=='user_agent')expect(value,key).toBe(true);return record;
}

export async function observePrivateTransport(page){
 await page.evaluate(async()=>{
  window.coreTransportTrace=[];const start=performance.now(),log=(kind,data={})=>coreTransportTrace.push({at_ms:Math.round(performance.now()-start),kind,...data}),Socket=WebSocket;
  globalThis.WebSocket=class extends Socket{constructor(url,...args){super(url,...args);const id=coreTransportTrace.filter(x=>x.kind==='socket').length;this.traceId=id;log('socket',{id,url:String(url)});this.addEventListener('open',()=>log('open',{id}));this.addEventListener('close',e=>log('close',{id,code:e.code}));this.addEventListener('error',()=>log('socket-error',{id}));this.addEventListener('message',e=>{try{const f=JSON.parse(e.data);log('received',{id,type:f[0],accepted:f[0]==='OK'?f[2]:undefined,code:f[0]==='OK'?f[3]:undefined});}catch{log('non-json',{id});}});}send(raw){const f=JSON.parse(raw);log('sent',{id:this.traceId,type:f[0],message_type:f[0]==='EVENT'?JSON.parse(f[1].content).message_type:undefined});return super.send(raw);}};
  const {BrowserPrivatePublisher:P}=await import('/dist/private-relay.js'),publish=P.prototype.publishReady;P.prototype.publishReady=async function(...args){const at=performance.now();log('ready-publish-start',{relay:args[2]});try{const result=await publish.apply(this,args);log('ready-publish-end',{elapsed_ms:Math.round(performance.now()-at),result});return result;}catch(error){log('ready-publish-error',{elapsed_ms:Math.round(performance.now()-at),error:String(error?.message??error)});throw error;}};
 });
}
