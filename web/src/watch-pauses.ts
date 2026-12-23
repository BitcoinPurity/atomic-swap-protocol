export type WatchPauseReason = 'LOCAL_ABORT' | 'PEER_ABORT' | 'CHAIN_READ_FAILED' | 'CHAIN_REORG' | 'RECOVERY_ISOLATION' | 'LEGACY_UNKNOWN' | 'FUNDING_TERMINATED' | 'FUNDING_CONFIRMATION_LOST' | 'UNAGREED_SPEND';
export type WatchPauseCause = {reason:WatchPauseReason;leg:'first'|'second'|null;round:string;observed_at_utc:string;tip_hash:string|null};
const reasons:WatchPauseReason[]=['LOCAL_ABORT','PEER_ABORT','CHAIN_READ_FAILED','CHAIN_REORG','RECOVERY_ISOLATION','LEGACY_UNKNOWN','FUNDING_TERMINATED','FUNDING_CONFIRMATION_LOST','UNAGREED_SPEND'];
export function validateWatchPauseCauses(value:unknown):WatchPauseCause[]{
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>24)throw Error('invalid watch pause causes');
  const seen=new Set<string>();
  for(const cause of value){
    if(!cause||typeof cause!=='object'||Array.isArray(cause)||Object.keys(cause).sort().join(',')!=='leg,observed_at_utc,reason,round,tip_hash'||
      !reasons.includes(cause.reason)||![null,'first','second'].includes(cause.leg)||
      ['round','observed_at_utc'].some(key=>typeof cause[key]!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(cause[key])||BigInt(cause[key])>0xffffffffffffffffn)||
      (cause.tip_hash!==null&&(typeof cause.tip_hash!=='string'||!/^[0-9a-f]{64}$/.test(cause.tip_hash)))||
      (cause.leg===null&&cause.tip_hash!==null)||
      (['LOCAL_ABORT','PEER_ABORT','RECOVERY_ISOLATION','LEGACY_UNKNOWN','FUNDING_TERMINATED'].includes(cause.reason)&&cause.leg!==null)||
      (['CHAIN_READ_FAILED','FUNDING_CONFIRMATION_LOST','UNAGREED_SPEND'].includes(cause.reason)&&cause.leg===null))throw Error('invalid watch pause cause');
    const id=`${cause.reason}:${cause.leg}`;if(seen.has(id))throw Error('duplicate watch pause cause');seen.add(id);
  }
  return structuredClone(value);
}
export function validateWatchPauseTransition(previous:unknown,next:unknown,legacyPaused:boolean):void{
  const before=validateWatchPauseCauses(previous),after=validateWatchPauseCauses(next);
  if(after.length<before.length||before.some((cause,i)=>Object.keys(cause).some(key=>cause[key as keyof WatchPauseCause]!==after[i][key as keyof WatchPauseCause]))||
    (legacyPaused&&before.length===0&&after.length>0&&after[0].reason!=='LEGACY_UNKNOWN'))throw Error('watch pause history conflict');
}
