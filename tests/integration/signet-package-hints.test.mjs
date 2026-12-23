import test from 'node:test';
import assert from 'node:assert/strict';
import * as validators from '../../web/dist/signet-reader.js';
import {exerciseSignetPackageHints} from '../helpers/signet-package-hints.mjs';
for(const [kind,name] of [['refund','validateSignetRefundPackageHint'],['funding','validateSignetFundingPackageHint'],['funding_cancel','validateSignetFundingCancelPackageHint']])test('Signet '+kind+' package strictly binds source and non-authorizing observation',()=>{
 const r=exerciseSignetPackageHints(validators[name],kind);assert.deepEqual(r.checked,r.expected);assert.equal(r.rejected,22);assert.equal(r.frozen,true);assert.equal(r.negative.replacement_fee_floor_sat,'1300');assert.equal(r.unknown.rbf,'unknown');
});
