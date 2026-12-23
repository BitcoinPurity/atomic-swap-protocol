export function finalizeLiveFunding(candidate, wasm) {
  const {context, request, signatures, change_pubkey, built, side, initiator, leg} = candidate;
  const final = JSON.parse(wasm.finalize_swap_funding(JSON.stringify(context), JSON.stringify(request),
    built.unsigned_tx_hex, JSON.stringify(signatures), change_pubkey));
  return {side, initiator, leg, final};
}
