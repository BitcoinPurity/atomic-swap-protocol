import type {BrowserSwapSnapshot} from './journal.js';
import type {LocalReceiptVerifier} from './local-receipt-proposal.js';
export type ReceiptTransportVerifier=LocalReceiptVerifier & {
 validate_browser_receipt_send_permission(snapshot:string,revision:string,epoch:string,id:string,now:string):string;
 prepare_browser_receipt_send_attempt(snapshot:string,revision:string,epoch:string,request:string,now:string):string;
 prepare_browser_receipt_send_delivery(snapshot:string,revision:string,epoch:string,request:string,now:string):string;
};
export type ReceiptAttemptOptions={action_id:string;relay_urls:readonly string[];outer_json:string;started_at_utc:string;now_utc:string;check?:()=>void;sourceGuard?:()=>Promise<void>};
export type ReceiptDeliveryOptions={action_id:string;request_id:string;relay_url:string;status:'accepted'|'rejected'|'unknown';code:string;ack_json:string|null;now_utc:string;check?:()=>void;sourceGuard?:()=>Promise<void>};
export function prepareReceiptTransport(s:BrowserSwapSnapshot,w:ReceiptTransportVerifier,revision:string,epoch:string,o:ReceiptAttemptOptions|ReceiptDeliveryOptions,kind:'attempt'|'delivery'):BrowserSwapSnapshot{
 const request:Record<string,unknown>={...o};delete request.now_utc;delete request.check;delete request.sourceGuard;
 return JSON.parse((kind==='attempt'?w.prepare_browser_receipt_send_attempt:w.prepare_browser_receipt_send_delivery)(JSON.stringify(s),revision,epoch,JSON.stringify(request),o.now_utc)) as BrowserSwapSnapshot;
}
