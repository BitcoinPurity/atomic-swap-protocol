import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
const [manifest,output]=process.argv.slice(2),fixture=JSON.parse(readFileSync(manifest,'utf8')),c=fixture.funding_review_case;
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const spend=htlcObservedSpend(wasm,{context:c.context,now:c.context.now_utc,candidates:{second:{final:c.expected_second}}},'second','redeem',{sequence:0xfffffffc});
writeFileSync(output,JSON.stringify(spend)+'\n',{mode:0o600});
