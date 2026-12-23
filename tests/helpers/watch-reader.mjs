import {branch} from './isolation.mjs';
export function watchBranches(fixture) {
  return Object.fromEntries(['first','second'].map(name=>{
    const leg=fixture.legs[name],root=branch(leg.profile.chain,leg.profile.chain==='bitcoin'?21:22,1);
    return [name,{profile:leg.profile,headers:leg.evidence.headers,tipHeight:3,blocks:[root.blocks[0],leg.request.creation_block_hex,...leg.remaining]}];
  }));
}
