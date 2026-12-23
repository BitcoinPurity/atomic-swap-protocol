import {provisionFundingPair} from './wallet-funding-pair.mjs';
import {provisionTwoLeg} from './wallet-two-leg.mjs';
import {fundingPolicy} from './funding-review.mjs';
export async function provisionRefundOwner(page,service,side,party,leg){
 if(leg==='first')await provisionFundingPair(page,service,side,party);else await provisionTwoLeg(page,service,side,party);
 await page.exposeFunction('ownedRefundRawCallCount',()=>service.fundingCalls.length);
 await page.exposeFunction('includeOwnedRefundFunding',({chain,raw,txid,lock})=>{service.mineFunding(chain,raw,txid);for(let i=0;i<6;i++)service.mineEmpty(chain,Number(lock));});
 await page.exposeFunction('advanceOwnedRefundMTP',({chain,lock})=>{for(let i=0;i<6;i++)service.mineEmpty(chain,Number(lock)+1);});
 await page.evaluate(({leg,policy})=>{const f=walletFunding,second=leg==='second';const journal=second?f.peerJournal:f.journal,originalWriter=journal.withWriter.bind(journal);journal.withWriter=fn=>originalWriter(w=>fn({...w,read:async()=>{const r=await w.read();window.refundDebug={revision:r.revision,refund_attempts:Object.keys(r.snapshot.private_material).filter(k=>k.startsWith('refund_attempt_')).length,state:r.snapshot.state,pauses:r.snapshot.runtime.watch_pause_causes,watch:r.snapshot.runtime.watch,funding_status:r.snapshot.runtime.funding_observation?.status,error:r.snapshot.runtime.funding_observation_error};return r;}}));window.refundOwner={wallet:second?f.peerWallet:f.wallet,id:second?f.peerId:f.id,journal:second?f.peerJournal:f.journal,leg,run:options=>second?f.runTwoLeg(policy,'success',options):f.runSwapWatch(options)};},{leg,policy:fundingPolicy});
}
