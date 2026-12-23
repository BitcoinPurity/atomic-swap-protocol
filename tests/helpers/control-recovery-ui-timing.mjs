const prefix='__PURITY_CONTROL_RECOVERY_TIMING_V1__';
const values={click:['button',['restore','history','reconcile']],status:['state',['initial','verifying','declined','incomplete','committed','records','other']],dialog:['stage',['none','proof','review','commit','reconcile','other']]};
const readOperations=new Set(['tip','header','block','transaction','outpoint_status','mempool_snapshot','mempool_transaction','mempool_package','mempool_ancestors','fee_policy']);

export function decodeControlRecoveryUITimingEvent(text){
 if(typeof text!=='string'||!text.startsWith(prefix))return null;
 let value;try{value=JSON.parse(text.slice(prefix.length));}catch{return null;}
 if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.kind!=='string'||!Object.hasOwn(values,value.kind))return null;
 const [field,allowed]=values[value.kind];
 if(Object.keys(value).sort().join(',')!==['kind',field,'browser_ms'].sort().join(',')||!allowed.includes(value[field])||!Number.isSafeInteger(value.browser_ms)||value.browser_ms<0)return null;
 return {kind:value.kind,[field]:value[field],browser_ms:value.browser_ms};
}

export async function observeControlRecoveryUI(page){
 const events=[],requests=new WeakMap(),started=performance.now();let active=false,sequence=0,dropped=0,ignored=0;
 const record=value=>{if(events.length===512){events.shift();dropped++;}events.push({...value,observer_ms:Math.round(performance.now()-started)});};
 const consoleEvent=message=>{const text=message.text();if(!text.startsWith(prefix))return;const value=decodeControlRecoveryUITimingEvent(text);if(!value){ignored++;return;}record(value);if(value.kind==='click')active=value.button==='restore';if(value.kind==='dialog'&&value.stage==='proof'||value.kind==='status'&&['declined','incomplete','committed'].includes(value.state))active=false;};
 const requestEvent=request=>{if(!active)return;let url,op;try{url=new URL(request.url());if(url.hostname!=='127.0.0.1')return;op=JSON.parse(request.postData()??'null')?.op;}catch{return;}if(!readOperations.has(op))return;const info={request:++sequence,op,port:Number(url.port)||80,started:performance.now()};requests.set(request,info);record({kind:'request_start',request:info.request,op,port:info.port});};
 const complete=(request,kind)=>{const info=requests.get(request);if(info){record({kind,request:info.request,op:info.op,port:info.port,duration_ms:Math.round(performance.now()-info.started)});requests.delete(request);}};
 const finished=request=>complete(request,'requestfinished'),failed=request=>complete(request,'requestfailed');
 const listeners=[['console',consoleEvent],['request',requestEvent],['requestfinished',finished],['requestfailed',failed]],detach=()=>{for(const [event,listener]of listeners)page.off(event,listener);};
 for(const [event,listener]of listeners)page.on(event,listener);
 try{await page.evaluate(prefix=>{
  const started=performance.now(),previous=new Map(),emit=value=>console.debug(prefix+JSON.stringify({...value,browser_ms:Math.round(performance.now()-started)}));
  const states=[['Verifying','verifying'],['Declined','declined'],['Unfinished or cancelled','incomplete'],['Committed','committed'],['Authenticated','records'],['Not yet','initial']],stages={'Proof of original transaction control':'proof','Restoring original transaction control':'review','Submit original transaction recovery record':'commit','Recover the original transaction':'reconcile'};
  const observe=()=>{const text=document.getElementById('wallet-control-recovery-status')?.textContent??'',state=states.find(([textPart])=>text.includes(textPart))?.[1]??'other';if(state!==previous.get('state')){previous.set('state',state);emit({kind:'status',state});}const heading=document.querySelector('[role=dialog] h2,dialog h2')?.textContent??'',stage=heading?(Object.hasOwn(stages,heading)?stages[heading]:'other'):'none';if(stage!==previous.get('stage')){previous.set('stage',stage);emit({kind:'dialog',stage});}};
  new MutationObserver(observe).observe(document,{subtree:true,childList:true,characterData:true});document.addEventListener('click',event=>{const id=event.target?.closest?.('button')?.id,button={'wallet-control-recovery-start':'restore','wallet-control-recovery-history':'history','wallet-control-recovery-reconcile':'reconcile'}[id];if(button)emit({kind:'click',button});},{capture:true,passive:true});observe();
 },prefix);}catch(error){detach();throw error;}
 return async(info,party)=>{
  detach();const body=JSON.stringify({format:'purity-control-recovery-ui-timing-v1',party,events,dropped_events:dropped,ignored_messages:ignored});
  try{await info.attach('owned-control-recovery-ui-timing',{body,contentType:'application/json'});return true;}catch{info.annotations.push({type:'diagnostic-unavailable',description:'Control recovery timing attachment could not be saved.'});return false;}
 };
}
