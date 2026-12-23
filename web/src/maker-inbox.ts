import type {PrivateMailboxSource,PrivateMailboxVerifier} from './private-relay.js';
export type MakerInboxVerifier=PrivateMailboxVerifier & {browser_order_mailbox(context:string,key:string,now:string):string;open_browser_order_message(context:string,outer:string,key:string,now:string):string};
export type MakerTakeObservation=Readonly<{outer_json:string;source:PrivateMailboxSource;received_at_utc:string}>;
export type MakerTakeCandidate=Readonly<{order_id:string;take_id:string;take_json:string;observations:readonly MakerTakeObservation[];funds_authorized:false;inventory_authorized:false}>;
export type MakerInboxOptions={clock?:()=>string;signal?:AbortSignal};
