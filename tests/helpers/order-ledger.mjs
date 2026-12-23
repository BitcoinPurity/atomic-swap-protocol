import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { signRiskEvent } from './reveal-risk.mjs';
const hash = b => createHash('sha256').update(b).digest();
const tagged = (tag, bytes) => { const h = hash(Buffer.from(tag)); return hash(Buffer.concat([h, h, bytes])).toString('hex'); };
const digest = (tag, value) => tagged(tag, Buffer.from(canonicalize(value)));
export function half(context, nonce = '92', takerScalar = 2) {
  const secret = digest('public-order-ledger-fixture', nonce);
  const scalar = n => { const b = Buffer.alloc(32); b[31] = n; return b; };
  const publicKey = n => Buffer.from(secp256k1.getPublicKey(scalar(n), true)).toString('hex');
  const script = pub => '0014' + createHash('ripemd160').update(hash(Buffer.from(pub, 'hex'))).digest('hex');
  const take = signRiskEvent(context.take, e => {
    e.nonce = nonce.repeat(32); e.payload.fill_amount = e.payload.base_amount = '50000000'; e.payload.quote_amount = '50000';
    for (const fee of e.payload.constraints.fees) fee.min_net_amount = '9000';
    if (e.payload.secret_hash) e.payload.secret_hash = secret;
    if (takerScalar !== 2) {
      e.author_pubkey = Buffer.from(schnorr.getPublicKey(scalar(takerScalar))).toString('hex');
      const contact = e.payload.contact;
      contact.owner_pubkey = e.author_pubkey;
      contact.encryption_pubkey = Buffer.from(x25519.getPublicKey(scalar(takerScalar + 20))).toString('hex');
      contact.mailbox_salt = scalar(takerScalar + 120).toString('hex');
      contact.recipient_key_id = tagged('Purity/EncryptionKey/v1', Buffer.from(contact.encryption_pubkey, 'hex'));
      contact.recipient_mailbox = tagged('Purity/Mailbox/v1', Buffer.from(e.author_pubkey + contact.encryption_pubkey + contact.mailbox_salt, 'hex'));
      e.payload.keysets.forEach((key, i) => {
        key.redeem_pubkey = publicKey(70 + i * 2); key.refund_pubkey = publicKey(71 + i * 2);
        const destination = e.payload.destinations.find(d => d.chain_profile === key.chain_profile);
        destination.payout_script = script(key.redeem_pubkey); destination.refund_script = script(key.refund_pubkey);
      });
    }
  }, takerScalar);
  const accept = signRiskEvent(context.accept, e => {
    e.nonce = nonce.repeat(32); e.payload.take_id = take.event_id; e.payload.fill_amount = '50000000';
    const terms = e.payload.settlement; terms.secret_hash = secret; terms.taker_pubkey = take.author_pubkey;
    for (const name of ['first', 'second']) {
      const leg = terms[name]; leg.amount = String(BigInt(leg.amount) / 2n); leg.min_net_amount = String(BigInt(leg.amount) - 1000n);
      const key = take.payload.keysets.find(k => k.chain_profile === leg.chain_profile), destination = take.payload.destinations.find(d => d.chain_profile === leg.chain_profile);
      if ((name === 'first') === (context.order.payload.initiator_party === 'maker')) {
        leg.redeem_pubkey = key.redeem_pubkey; leg.payout_script = destination.payout_script;
      } else { leg.refund_pubkey = key.refund_pubkey; leg.refund_script = destination.refund_script; }
    }
    e.payload.trade_id = terms.trade_id = tagged('Purity/Trade/v1', Buffer.from(context.order.event_id + take.event_id + e.nonce, 'hex'));
    terms.take_id = take.event_id; e.payload.agreement_id = digest('Purity/Settlement/v1', terms);
  }, 1);
  return { ...context, take, accept };
}
