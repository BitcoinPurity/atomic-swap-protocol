import { createHash } from "node:crypto";
import { fixture, hash, txid, profileId } from "./browser-chain.mjs";
const sha = (b) => createHash("sha256").update(b).digest();
const double = (b) => sha(sha(b));
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
function coinbase(height) {
  return Buffer.concat([u32(2), Buffer.from([1]), Buffer.alloc(32), u32(0xffffffff), Buffer.from([2, 1, height]), u32(0xffffffff), Buffer.from([1]), u64(5000000000), Buffer.from([1, 0x51]), u32(0)]);
}
export function scanFixture(spendHeight) {
  const creation = Buffer.from(fixture.transaction, "hex");
  const spend = Buffer.from(creation); Buffer.from(txid, "hex").reverse().copy(spend, 5);
  spend.writeBigUInt64LE(900n, 47);
  const headers = [Buffer.from(fixture.proof.headers[0], "hex")], blocks = [];
  for (let height = 1; height <= 4; height++) {
    const txs = [coinbase(height), ...(height === 2 ? [creation] : []), ...(height === spendHeight ? [spend] : [])];
    let level = txs.map(double);
    while (level.length > 1) { if (level.length % 2) level.push(level.at(-1)); level = Array.from({ length: level.length / 2 }, (_, i) => double(Buffer.concat([level[i * 2], level[i * 2 + 1]]))); }
    const header = Buffer.concat([u32(4), double(headers.at(-1)), level[0], u32(headers[0].readUInt32LE(68) + height * 600), u32(0x207fffff), u32(0)]);
    for (let nonce = 0; ; nonce++) { header.writeUInt32LE(nonce, 76); if (BigInt(`0x${hash(header.toString("hex"))}`) <= (0x7fffffn << 232n)) break; }
    headers.push(header); blocks.push(Buffer.concat([header, Buffer.from([txs.length]), ...txs]).toString("hex"));
  }
  const hashes = headers.map((h) => hash(h.toString("hex")));
  const proof = { headers: headers.map((h) => h.toString("hex")), observed_at_utc: fixture.now };
  const request = { txid, vout: "0", creation_height: "2", creation_block_hex: blocks[1] };
  const envelope = (query) => {
    let result;
    if (query.op === "tip") result = { chain: "regtest", blocks: 4, bestblockhash: hashes[4] };
    else if (query.op === "block") result = blocks[hashes.indexOf(query.hash) - 1];
    else if (query.op === "header") {
      const height = hashes.indexOf(query.hash), h = headers[height];
      result = { hash: query.hash, height, version: h.readInt32LE(0), merkleroot: Buffer.from(h.subarray(36, 68)).reverse().toString("hex"), time: h.readUInt32LE(68), bits: h.readUInt32LE(72).toString(16).padStart(8, "0"), nonce: h.readUInt32LE(76), ...(height ? { previousblockhash: hashes[height - 1] } : {}) };
    } else throw Error("unexpected scan query");
    return { version: "experimental-1", profile: profileId(fixture.profile), network: "regtest", result };
  };
  const tip={hash:hashes[4],height:"4",mtp:String(headers[2].readUInt32LE(68)),block_time:String(headers[4].readUInt32LE(68)),
    chainwork:"a".padStart(64,"0"),observed_at_utc:fixture.now};
  const spend_txid=hash(spend.toString("hex"));
  const funding={txid,wtxid:txid,tx_hex:fixture.transaction,location:{status:"confirmed",block_hash:hashes[2],height:"2",confirmations:"3"}};
  const spender=spendHeight===undefined?null:{txid:spend_txid,wtxid:spend_txid,tx_hex:spend.toString("hex"),
    location:{status:"confirmed",block_hash:hashes[spendHeight],height:String(spendHeight),confirmations:String(5-spendHeight)}};
  const indexedEnvelope=query=>{
    let result;
    if(query.op==="tip")result={chain:"regtest",source:"electrum",blocks:4,bestblockhash:tip.hash};
    else{
      if(query.expected_tip_hash!==tip.hash)throw Error("wrong Electrum tip");
      if(query.op==="electrum_positions")result={tip,tip_hash:tip.hash,tip_height:tip.height,
        positions:query.heights.map(height=>({height,block_hash:hashes[Number(height)]}))};
      else if(query.op==="electrum_script_history"){
        const transactions=query.script_pubkey!=="0014"+"11".repeat(20)?[]:[funding,...(spender?[spender]:[])]
          .filter(row=>Number(row.location.height)>=Number(query.from_height))
          .map(({txid,tx_hex,location})=>({txid,tx_hex,height:location.height,block_hash:location.block_hash}));
        result={format:"regtest-electrum-script-history-v1",tip,script_pubkey:query.script_pubkey,
          from_height:query.from_height,next_height:"5",transactions};
      }
      else if(query.op==="electrum_transaction"){
        if(query.txid!==txid||query.height!=="2")throw Error("unexpected indexed transaction");
        result={format:"regtest-electrum-transaction-v1",tip,transaction:funding};
      }else if(query.op==="electrum_outpoint"){
        if(query.txid!==txid||query.vout!=="0"||query.script_pubkey!=="0014"+"11".repeat(20))throw Error("unexpected indexed output");
        result={format:"regtest-electrum-outpoint-v1",tip,txid,vout:"0",script_pubkey:query.script_pubkey,available:spender===null,
          funding,spender,spend_parent_mtp:spender===null?null:String(headers[Math.floor(spendHeight/2)].readUInt32LE(68))};
      }else throw Error("unexpected non-Electrum query");
    }
    return structuredClone({version:"experimental-1",profile:profileId(fixture.profile),network:"regtest",result});
  };
  return { ...fixture, proof, request, blocks, hashes, spend_txid, envelope, indexedEnvelope };
}
