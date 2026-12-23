import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';

export function localRecoveryOrigin(snapshot,revision,epoch){
  const tag=createHash('sha256').update('Purity/LocalRecoveryState/v1').digest();
  return {format:'purity-browser-recovery-origin-v1',source_revision:revision,source_epoch:epoch,
    state_digest:createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(snapshot))])).digest('hex')};
}
