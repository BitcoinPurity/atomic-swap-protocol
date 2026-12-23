import type {BrowserJournalSettlementReview} from './watcher.js';
export type WalletSettlementReview=Readonly<BrowserJournalSettlementReview & {session_id:string;cold_observation:boolean}>;
