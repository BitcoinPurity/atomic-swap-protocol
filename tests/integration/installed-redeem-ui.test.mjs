import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertInstalledRedeemSelection} from '../../web/dist/wallet-installed-redeem-ui.js';
const candidate={context:'11'.repeat(32),txid:'22'.repeat(32),wtxid:'33'.repeat(32),fee_sat:'1000',role:'Participant',leg:'first',spend_request_json:'{"leg":"first","fee_sat":"1000"}'};
test('installed public-redeem selection binds disclosure and broadcast to the original owned role and exact candidate',()=>{
 for(const role of ['Initiator','Participant']){
  const c={...candidate,role,leg:role==='Initiator'?'second':'first'},disclose={role,candidate_context:c.context,txid:c.txid,wtxid:c.wtxid,fee_sat:c.fee_sat},broadcast={operation:'BROADCAST_'+role.toUpperCase()+'_REDEEM',review:{candidate_context:c.context,assessment:{plan:{spend_request_json:c.spend_request_json}}}};
  assert.doesNotThrow(()=>assertInstalledRedeemSelection(disclose,c,role,'disclose'));assert.doesNotThrow(()=>assertInstalledRedeemSelection(broadcast,c,role,'broadcast'));
  for(const key of ['role','candidate_context','txid','wtxid','fee_sat'])assert.throws(()=>assertInstalledRedeemSelection({...disclose,[key]:key==='fee_sat'?'1001':'44'.repeat(32)},c,role,'disclose'));
  assert.throws(()=>assertInstalledRedeemSelection(broadcast,{...c,leg:role==='Initiator'?'first':'second'},role,'broadcast'));
  assert.throws(()=>assertInstalledRedeemSelection({...broadcast,operation:'BROADCAST_OTHER_REDEEM'},c,role,'broadcast'));
  assert.throws(()=>assertInstalledRedeemSelection({...broadcast,review:{...broadcast.review,candidate_context:'44'.repeat(32)}},c,role,'broadcast'));
  assert.throws(()=>assertInstalledRedeemSelection({...broadcast,review:{...broadcast.review,assessment:{plan:{spend_request_json:'{}'}}}},c,role,'broadcast'));
 }
});
