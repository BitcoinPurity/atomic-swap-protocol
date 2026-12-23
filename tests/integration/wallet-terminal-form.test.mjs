import test from 'node:test';
import assert from 'node:assert/strict';
import {terminalDraft} from '../../web/dist/wallet-terminal-dialog.js';
test('terminal form pins a bounded integer lifetime and ASCII ABORT reason, while ACK has no reason claim',()=>{assert.deepEqual(terminalDraft('sign-abort','300','cancelled'),{expires_seconds:'300',reason_code:'cancelled'});assert.deepEqual(terminalDraft('sign-ack','300',''),{expires_seconds:'300'});});
test('terminal form rejects ambiguous lifetime, unsupported actions and invalid reason before requesting consent',()=>{for(const value of ['0','01','1.1','3601','18446744073709551616'])assert.throws(()=>terminalDraft('sign-abort',value,'cancelled'));for(const value of ['',undefined,'a/b','x'.repeat(65)])assert.throws(()=>terminalDraft('sign-abort','300',value));assert.throws(()=>terminalDraft('send','300','cancelled'));});
