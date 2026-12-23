import { secp256k1 } from '@noble/curves/secp256k1.js';
const key = n => n.toString(16).padStart(64, '0');
const keys = new Map(Array.from({ length: 40 }, (_, i) => [Buffer.from(secp256k1.getPublicKey(Buffer.from(key(i + 1), 'hex'))).toString('hex'), key(i + 1)]));
export function bindingMaterial(c, maker) {
  const creator = c.order.payload.initiator_party === (maker ? 'maker' : 'taker');
  return { identity_key_hex: key(maker ? 1 : 2), encryption_key_hex: key(maker ? 21 : 22), swap_keys: ['first', 'second'].map((name, i) => {
    const leg = c.accept.payload.settlement[name], purpose = creator === (i === 0) ? 'refund' : 'redeem';
    const key_hex = keys.get(leg[purpose + '_pubkey']);
    if (!key_hex) throw Error('fixture signing key missing');
    return { chain_profile: leg.chain_profile, purpose, key_hex };
  }), ...(creator ? { secret_hex: '07'.repeat(32) } : {}) };
}
