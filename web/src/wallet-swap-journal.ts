import type {WalletBindingPublic} from './local-wallet.js';
export type WalletSwapVerifier={
 prepare_wallet_negotiated_swap(seed:string,nonce:string,profiles:string,context:string,kind:string,source:string,material:string,now:string):string;
 validate_browser_negotiated_binding(snapshot:string):string;
};
export type WalletSwapCreationOptions={
 approve:(request:Readonly<{operation:'CREATE_SWAP_JOURNAL';session_id:string;binding:WalletBindingPublic;expires_at_utc:string;funds_authorized:false}>,signal:AbortSignal)=>boolean|Promise<boolean>;
 clock?:()=>string;
 signal?:AbortSignal;
};
export type WalletSwapJournalInfo=Readonly<{format:'purity-local-wallet-swap-journal-public-v1';session_id:string;binding_id:string;trade_id:string;agreement_id:string;namespace:string;role:'Initiator'|'Participant';status:'prepared'|'created';created_at_utc:string;funds_authorized:false;signing_authorized:false;broadcast_authorized:false;recovery_reactivated:false}>;
