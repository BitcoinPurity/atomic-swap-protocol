import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {schnorr} from '@noble/curves/secp256k1.js';
import canonicalize from 'canonicalize';
export function jcsOrder(){
 const {event_id,signature,...body}=JSON.parse(readFileSync(new URL('../../test-vectors/events.json',import.meta.url)))[0].event;
 body.extensions=[{id:'vendor.note',critical:false,data:{'2':'two','10':'ten','\n':'lf','"':'quote','💧':'pair','\uE000':'bmp'}}];
 const tag=createHash('sha256').update('Purity/purity-order/1/ORDER').digest(),id=createHash('sha256').update(tag).update(tag).update(canonicalize(body)).digest(),key=new Uint8Array(32);key[31]=1;
 return {body,event:{...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,key,new Uint8Array(32))).toString('hex')}};
}
