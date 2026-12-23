export function exerciseSignetPackageHints(validate,kind){
 const snapshot={tip_hash:'ab'.repeat(32),height:'327024'},endpoint='https://source.example/v1/query',txid='cd'.repeat(32);
 const value={source:`signet_core_${kind}_package_hint`,txid,wtxid:'ef'.repeat(32),tip_hash:snapshot.tip_hash,tip_height:snapshot.height,
 node_version:'290400',rbf:'always',mempool_sequence:'7',base_fee_sat:'1000',base_vsize:'200',package_fee_sat:'1300',package_vsize:'300',
 package_count:'2',modified_package_fee_sat:'1400',replacement_fee_floor_sat:'1400',funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false};
 const checked=validate(value,snapshot,endpoint,txid);let rejected=0;
 const wrongSource=kind==='refund'?'funding':'refund';
 const invalid=[{source:`signet_core_${wrongSource}_package_hint`},{txid:'01'.repeat(32)},{wtxid:'EF'.repeat(32)},
 {tip_hash:'00'.repeat(32)},{tip_height:'327023'},{base_fee_sat:'0'},{package_fee_sat:'999'},{base_vsize:'0'},
 {package_vsize:'200'},{package_count:'257'},{package_count:'1'},{modified_package_fee_sat:'-0'},
 {modified_package_fee_sat:'2100000000000001'},{replacement_fee_floor_sat:'1399'},
 {node_version:'0'},{node_version:'4294967296'},{mempool_sequence:'00'},{rbf:'opt-in'},
 {funds_authorized:true},{broadcast_authorized:true},{secret_exposure_authorized:true},{extra:true}];
 for(const mutation of invalid){let caught=false;try{validate({...value,...mutation},snapshot,endpoint,txid);}catch{caught=true;rejected++;}if(!caught)throw Error('accepted invalid package '+JSON.stringify(mutation));}
 const negative=validate({...value,modified_package_fee_sat:'-2100',replacement_fee_floor_sat:'1300'},snapshot,endpoint,txid);
 const unknown=validate({...value,rbf:'unknown'},snapshot,endpoint,txid);
 return {checked,negative,unknown,rejected,frozen:Object.isFrozen(checked),expected:{...value,endpoint}};
}
