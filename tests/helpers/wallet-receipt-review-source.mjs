import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

export function receiptReviewSource(expect){
 const text=readFileSync(new URL('../browser/wallet-receipt-ui.spec.mjs',import.meta.url),'utf8'),source=ts.createSourceFile('wallet-receipt-ui.spec.mjs',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),branches=[];
 assert.equal(source.parseDiagnostics.length,0);
 const visit=node=>{if(ts.isIfStatement(node)&&node.expression.getText(source)==="side==='SELL'&&initiator==='maker'")branches.push(node.thenStatement.getText(source));ts.forEachChild(node,visit);};visit(source);
 const branch=operation=>{const matches=branches.filter(body=>body.includes("maker.locator('#receipt-"+operation+"').click()"));assert.equal(matches.length,1);return matches[0];};
 const fill=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='fillReceipt');assert.ok(fill);
 const step=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='receiptStep');assert.ok(step);
 return new Function('expect',`return {receiptStep:(${step.getText(source)}),fillReceipt:(${fill.getText(source)}),rejectPrivate:async function(maker)${branch('sign-private')},revokePublic:async function(maker)${branch('sign-public')}};`)(expect);
}
