import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';

const sources=new Set(['tests/browser/wallet-receipt-ui.spec.mjs','tests/helpers/lineage-archive-history-browser.mjs']);
const statuses=new Set(['passed','failed','timedOut','skipped','interrupted']);

export default class SafeAPIStepTimingReporter {
 #directory;#root;#cases=new WeakMap();#steps=new WeakMap();#caseNumber=0;
 constructor({directory=process.env.PURITY_SAFE_API_TIMING_DIRECTORY,root=process.cwd()}={}){
  if(typeof directory!=='string'||!path.isAbsolute(directory))throw Error('absolute safe API timing directory required');
  this.#directory=directory;this.#root=path.resolve(root);
 }
 onTestBegin(test){
  this.#cases.set(test,{number:++this.#caseNumber,start:performance.now(),started:0,ended:0,dropped:0,events:[]});
 }
 #record(state,event){
  if(state.events.length===2048){state.events.shift();state.dropped++;}
  state.events.push(event);
 }
 onStepBegin(test,_result,step){
  if(step.category!=='pw:api')return;
  const state=this.#cases.get(test),now=performance.now(),point=step.location;let location=null;
  if(typeof point?.file==='string'&&Number.isSafeInteger(point.line)&&point.line>0&&Number.isSafeInteger(point.column)&&point.column>0){
   const file=path.relative(this.#root,point.file).split(path.sep).join('/');
   if(sources.has(file))location={file,line:point.line,column:point.column};
  }
  const number=++state.started;this.#steps.set(step,{number,start:now});
  this.#record(state,{kind:'api_begin',step:number,at_ms:now-state.start,location});
 }
 onStepEnd(test,_result,step){
  const mark=this.#steps.get(step);if(!mark)return;
  const state=this.#cases.get(test),now=performance.now();state.ended++;this.#steps.delete(step);
  this.#record(state,{kind:'api_end',step:mark.number,at_ms:now-state.start,duration_ms:now-mark.start});
 }
 onTestEnd(test,result){
  const state=this.#cases.get(test),report={format:'purity-safe-api-step-timing-v1',case_number:state.number,status:statuses.has(result.status)?result.status:'unknown',elapsed_ms:performance.now()-state.start,steps_started:state.started,steps_ended:state.ended,dropped_events:state.dropped,events:state.events};
  try{
   mkdirSync(this.#directory,{recursive:true,mode:0o700});
   writeFileSync(path.join(this.#directory,`case-${state.number}.json`),JSON.stringify(report)+'\n',{flag:'wx',mode:0o600});return true;
  }catch{return false;}
 }
}
