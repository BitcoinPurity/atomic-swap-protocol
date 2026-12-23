// Model ownership fixture; it does not establish public chain provenance.
const assert=value=>{if(!value)throw Error('model invariant');};
assert.equal=(a,b)=>assert(a===b);
const anchor=327022,root=327023,spend=root+100,tip=spend+2;
const hash=n=>n.toString(16).padStart(64,'0');
const branch=(chain,height)=>hash(height+(chain==='bitcoin'?1000000:0));
const locator={root_height:String(root),root_vout:'0',outpoint_txid:hash(9),outpoint_vout:'1',
  ancestry:[{height:String(spend),txid:hash(8),next_vout:'0'},{height:String(spend),txid:hash(9),next_vout:'1'}]};
const policy={intended_min_depth:'100',opposite_min_depth:'2'};

export function inputTransferFixture(BrowserSignetReader,capabilities={}){
  const requests=[],verified=[];
  let mode='stable', now='1000';
  const owners=[];
  const flags={source_authenticated:false,history_completeness_proved:false,signing_authorized:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false};
  class Input {
    constructor(summary){this.summary=summary;this.freed=0;this.moved=false;owners.push(this);}
    finish(at){assert(!this.moved&&!this.freed);return JSON.stringify({...this.summary,checked_at_utc:at});}
    free(){assert(!this.moved&&!this.freed);this.freed++;}
  }
  class Review {
    constructor(){this.inputs=[];this.live=true;}
    request_id(){assert(this.live);return hash(99);}
    add_input(proof,at){assert(this.live&&!proof.freed&&!proof.moved);proof.moved=true;if(mode==='native-error')throw Error('Native rejection');this.inputs.push({...proof.summary,checked_at_utc:at});}
    free(){this.live=false;}
  }
  class Path {
    constructor(chain){this.chain=chain;this.height=anchor-1;}
    static from_electrum_window(chain,height) {
      const path=new Path(chain);
      path.height=Number(height);
      return path;
    }
    add_electrum_positions(raw){for(const row of JSON.parse(raw))assert.equal(row.block_hash,this.verified_block_hash(row.height));}
    tip(){
      return JSON.stringify({network:'signet',chain:this.chain,checkpoint_height:String(anchor-1),
        height:String(this.height),tip_hash:branch(this.chain,this.height),mtp:'990',segment_work:hash(this.height)});
    }
    fork(){const copy=new Path(this.chain);copy.height=this.height;return copy;}
    verified_block_hash(at){return branch(this.chain,Number(at));}
    verify_input_isolation(other,now,raw){
      assert.equal(now,'1000');
      assert.equal(this.chain,'purity');
      assert.equal(other.chain,'bitcoin');
      const r=JSON.parse(raw);
      verified.push(r);
      return JSON.stringify({format:'purity-signet-input-isolation-v1',network:'signet',intended_chain:this.chain,
        opposite_chain:other.chain,intended_tip:branch(this.chain,tip),opposite_tip:branch(other.chain,tip),
        root_height:r.root_height,intended_root_block:branch(this.chain,root),opposite_root_block:branch(other.chain,root),
        root_txid:hash(2),opposite_coinbase_txid:hash(3),outpoint_txid:mode==='wrong-result'?hash(0):r.outpoint_txid,
        outpoint_vout:r.outpoint_vout,creation_height:String(spend),creation_block:branch(this.chain,spend),
        amount_sat:'20000',script_pubkey:'51',utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false});
    }
    review_input_isolation(other,observed,at,raw){
      const r=JSON.parse(raw), proof=JSON.parse(this.verify_input_isolation(other,'1000',raw));
      const view=path=>({tip_hash:branch(path.chain,tip),height:String(tip),segment_work:hash(tip),mtp:'990'});
      const summary={format:'purity-signet-native-input-isolation-v1',network:'signet',request_id:hash(55),proof,
        policy:{intended_min_depth:r.intended_min_depth,opposite_min_depth:r.opposite_min_depth,intended_max_age_seconds:r.intended_max_age_seconds,opposite_max_age_seconds:r.opposite_max_age_seconds},
        tips:{intended:view(this),opposite:view(other)},observed_at_utc:observed,checked_at_utc:at,expires_at_utc:'1030',...flags};
      if(mode==='policy')summary.policy.opposite_max_age_seconds='71';
      if(mode==='expiry')summary.expires_at_utc='1031';
      if(mode==='authority')summary.signing_authorized=true;
      if(mode==='metadata')summary.extra=true;
      if(mode==='tip')summary.tips.intended.tip_hash=hash(0);
      return new Input(summary);
    }
    free(){}
  }
  const verifier={BrowserSignetHeaderPath:Path,BrowserSignetFundingIsolationReview:Review,
    signet_funding_mempool_wtxid:(_raw,txid)=>txid};
  if(capabilities.factory===false)delete Path.prototype.review_input_isolation;
  if(capabilities.receiver===false)delete verifier.BrowserSignetFundingIsolationReview;
  const readers=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,new BrowserSignetReader({
    chain,
    max_tip_age_seconds:chain==='bitcoin'?'70':'40',
  },verifier,async(url,init)=>{
    const body=JSON.parse(init.body);
    requests.push({chain,body,url});
    const current={chain,activation_block_hash:branch(chain,anchor),tip_height:tip,tip_hash:branch(chain,tip)};
    if(url==='/electrum/signet/window')return Response.json({...current,headers_hex:'00'.repeat(12*80)});
    if(url==='/electrum/signet/headers'&&body.tip_only)return Response.json({...current,
      tip_hash:mode==='changed-tip'?hash(0):current.tip_hash,
      headers_hex:null});
    if(url==='/electrum/signet/coinbase'||url==='/electrum/signet/transaction'){
      if(mode==='missing'&&chain==='bitcoin')return new Response(null,{status:502});
      const txid=body.txid??hash(chain==='purity'?2:3);
      return Response.json({...current,height:body.height,block_hash:branch(chain,body.height),
        txid,position:body.txid?Number(BigInt('0x'+txid)-7n):0,tx_hex:txid});
    }
    throw Error('unexpected Electrum isolation request');
  },()=> now)]));
  return {readers,requests,verified,owners,Review,verifier,locator,policy,setMode(value){mode=value;},setNow(value){now=value;}};
}
