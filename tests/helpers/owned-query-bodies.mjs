import assert from 'node:assert/strict';

export async function observeOwnedQueryBodies(page,endpoints,{currentDocument=false}={}) {
  assert.equal(new Set(endpoints).size,endpoints.length);
  const bodies=new WeakMap(),pending=new Map(),dispatches=new Map();
  const names={begin:'__purityOwnedQueryBegin',seen:'__purityOwnedQuerySeen',cancel:'__purityOwnedQueryCancel'};
  let next=0,failure,closed=false;
  const cancelAll=reason=>{
    if(pending.size||dispatches.size)failure??=Error(reason);
    for(const entry of dispatches.values())entry.resolve(false);
    pending.clear();dispatches.clear();
  };
  await page.exposeBinding(names.begin,({frame},record)=>{
    assert.equal(closed,false);if(failure)throw failure;
    assert.equal(frame,page.mainFrame());assert.ok(endpoints.includes(record.url));
    assert.equal(record.method,'POST');assert.equal(typeof record.raw,'string');assert.equal(pending.has(record.url),false);
    let resolve;const ack=new Promise(done=>{resolve=done;});
    const entry={...record,id:++next,ack,resolve,observed:false};pending.set(record.url,entry);dispatches.set(entry.id,entry);return entry.id;
  });
  await page.exposeBinding(names.seen,async({frame},id)=>{
    assert.equal(frame,page.mainFrame());const entry=dispatches.get(id);assert.ok(entry,'owned dispatch disappeared before observation');
    return entry.ack;
  });
  await page.exposeBinding(names.cancel,(_source,id)=>{
    const entry=dispatches.get(id);
    if(entry&&!entry.observed){failure??=Error('owned request ended before its SDK start event');pending.delete(entry.url);entry.resolve(false);}
    dispatches.delete(id);return entry?.observed===true;
  });
  page.on('request',request=>{
    if(!endpoints.includes(request.url()))return;
    try{
      if(failure)throw failure;
      if(request.method()==='OPTIONS'){
        assert.ok(request.postData()===null||request.postData()==='');bodies.set(request,null);return;
      }
      assert.equal(request.method(),'POST');assert.equal(request.frame(),page.mainFrame());
      const entry=pending.get(request.url());assert.ok(entry,'owned POST has no browser observation');
      const sdk=request.postData();if(sdk!==null)assert.equal(sdk,entry.raw,'SDK and observed POST bytes differ');
      bodies.set(request,entry.raw);entry.observed=true;pending.delete(entry.url);entry.resolve(true);
    }catch(error){failure??=error;cancelAll('owned request association failed');}
  });
  page.on('framenavigated',frame=>{if(frame===page.mainFrame())cancelAll('navigation interrupted an owned request observation');});
  page.on('close',()=>{closed=true;cancelAll('page closed during owned request observation');});
  const initialize=({endpoints,names})=>{
    const original=globalThis.fetch,tails=new Map();
    globalThis.fetch=function(...args){
      const [input,init]=args,url=typeof input==='string'?input:input instanceof Request?input.url:null;
      if(!endpoints.includes(url))return original.apply(this,args);
      if(typeof input!=='string'||typeof init?.body!=='string')return Promise.reject(Error('owned query observation requires a URL and string body'));
      let request;try{request=new Request(input,init);}catch(error){return Promise.reject(error);}
      if(request.method!=='POST')return original.apply(this,args);
      const receiver=this;
      const execute=async()=>{
        if(request.signal.aborted)return {response:original.call(receiver,request)};
        const raw=await request.clone().text();
        if(request.signal.aborted)return {response:original.call(receiver,request)};
        const id=await globalThis[names.begin]({url,method:request.method,raw});
        try{
          const response=original.call(receiver,request);
          const seen=await Promise.race([globalThis[names.seen](id),response.then(()=>globalThis[names.cancel](id))]);
          if(seen!==true)throw Error('owned POST completed without a matching SDK start event');
          return {response};
        }finally{await globalThis[names.cancel](id);}
      };
      const dispatch=(tails.get(url)??Promise.resolve()).then(execute);
      tails.set(url,dispatch.then(()=>{},()=>{}));
      return dispatch.then(({response})=>response);
    };
  };
  await page.addInitScript(initialize,{endpoints,names});
  if(currentDocument)await page.evaluate(initialize,{endpoints,names});
  const rawBody=request=>{
    if(failure)throw failure;
    assert.ok(bodies.has(request),'request has no verified browser/body association');return bodies.get(request);
  };
  return {
    rawBody,
    postDataJSON(request){const raw=rawBody(request);return raw===null?null:JSON.parse(raw);},
    assertComplete(){if(failure)throw failure;assert.equal(closed,false);assert.equal(pending.size,0);assert.equal(dispatches.size,0);},
  };
}
