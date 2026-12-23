import {managedEnvironment} from './managed-refunds.mjs';
import {recoveryWasm as wasm} from './browser-recovery-approval.mjs';
import {projectManagedRefunds} from '../../web/dist/managed-refunds.js';
export async function managedProjection(side='SELL',party='maker',leg='first'){
 const e=await managedEnvironment(side,party,leg),first=await e.stage();const second=await e.stage(true);const p=await e.approveRecovery(),v=await e.writer.read();v.snapshot.private_material.recovery_authorizations=[p.record];v.snapshot.state.recovery_only=false;v.snapshot.runtime.control.state.recovery_only=false;await e.writer.commit(v.revision,v.snapshot);
 const current=await e.writer.read(),revision=String(BigInt(current.revision)+1n),snapshot=current.snapshot;projectManagedRefunds(snapshot,wasm,revision,e.writer.epoch,p.record.context);return {snapshot,revision,epoch:e.writer.epoch,first,second};
}
