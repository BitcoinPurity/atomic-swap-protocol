import {createRequire} from 'node:module';
import {watchApprovalFixture} from './browser-watch-resume-approval.mjs';
import {prepareBrowserWatchResumeApproval} from '../../web/dist/watch-resume-approval.js';
import {prepareBrowserRecoveryAuthorization} from '../../web/dist/recovery-authorization.js';
import {projectWatchResume} from '../../web/dist/watch-resume-authorization.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export async function controlHistory(scope='funded',side='SELL',party='maker',leg='first'){
 const e=await watchApprovalFixture(scope,side,party,leg),p=await prepareBrowserRecoveryAuthorization(e.writer,wasm,e.options);p.close();let v=await e.writer.read();v.snapshot.private_material.recovery_authorizations=[p.record];await e.writer.commit(v.revision,v.snapshot);
 const a=await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options);v=await e.writer.read();const s=v.snapshot;s.private_material.recovery_authorizations.push(a.record);projectWatchResume(s,a.record);s.state.recovery_only=false;s.runtime.control.state.recovery_only=false;
 return {snapshot:s,revision:String(BigInt(v.revision)+1n),epoch:e.writer.epoch,ordinary:p.record,watch:a.record};
}
