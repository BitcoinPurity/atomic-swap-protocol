import {test as navigationTest} from '@playwright/test';
import {randomUUID} from 'node:crypto';

export async function loadTradingPage(page,baseURL,readySelector='#trading-settings'){
 if(page.context().browser()?.browserType().name()!=='firefox')return page.goto('/trading.html');
 const target=new URL('/trading.html',baseURL===undefined?navigationTest.info().project.use.baseURL:baseURL).href;
 if(target!=='http://127.0.0.1:18080/trading.html')return page.goto('/trading.html');
 const marker='__purity_navigation_'+randomUUID();
 let resolveLoad,rejectLoad;
 const loaded=new Promise((resolve,reject)=>{resolveLoad=resolve;rejectLoad=reject;});
 const onLoad=()=>{if(page.url()!=='about:blank')resolveLoad();};
 const onClose=()=>rejectLoad(Error('Trading page closed before load'));
 page.on('load',onLoad);page.on('close',onClose);
 try{
  await Promise.all([loaded,page.evaluate(({target,marker})=>{
   Object.defineProperty(window,marker,{value:true,configurable:true});
   setTimeout(()=>location.assign(target),0);
  },{target,marker})]);
  const state=await page.evaluate(({marker,readySelector})=>({url:location.href,ready:document.readyState,
   oldDocument:Object.prototype.hasOwnProperty.call(window,marker),form:!!document.querySelector(readySelector)}),{marker,readySelector});
  if(state.url!==target||state.ready!=='complete'||state.oldDocument||!state.form)
   throw Error(`Trading page load not verified (target=${state.url===target}, ready=${state.ready}, old=${state.oldDocument}, form=${state.form})`);
 }finally{
  page.off('load',onLoad);page.off('close',onClose);
 }
}
