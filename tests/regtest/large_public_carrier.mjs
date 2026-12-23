import {createRequire} from 'node:module';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),f=fundingReviewFixture('BUY','maker');
const a=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.context.now_utc));
if(process.argv[2]==='script')process.stdout.write(JSON.stringify({witness_script:a.second.witness_script,script_pubkey:a.second.script_pubkey}));
else{let input='';for await(const part of process.stdin)input+=part;const core=JSON.parse(input);f.candidates.second.final={...f.candidates.second.final,txid:core.txid};const spend=htlcObservedSpend(wasm,f,'second','redeem',{output_count:1000,fee_sat:'35000'});process.stdout.write(JSON.stringify(spend));}
