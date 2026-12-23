import {mkdir, readFile} from 'node:fs/promises';
import {BrowserSignetReader} from '../web/dist/signet-reader.js';
import {fundingLocatorIndex, parseSignetFundingLocators} from '../web/dist/signet-funding-locators.js';
import {PUBLIC_SIGNET_ELECTRUM} from '../web/dist/signet-electrum.js';
import {findIsolationLocator} from '../web/dist/signet-auto-isolation.js';

const usage = `Usage: node tools/signet-public-readiness.mjs cache-dir bitcoin-locators.json purity-locators.json
       node tools/signet-public-readiness.mjs --confirm cache-dir confirmation.json
       node tools/signet-public-readiness.mjs --locate cache-dir bitcoin-input purity-input
       Each input is either txid:vout or an existing locator JSON file.
       Uses the running Electrum gateway at http://127.0.0.1:8080 (override PURITY_SIGNET_ELECTRUM_GATEWAY).`;
const chains = ['bitcoin', 'purity'];
const legs = ['first', 'second'];
const hex32 = /^[0-9a-f]{64}$/;
const nowUtc = () => String(Math.floor(Date.now() / 1000));

function parseOutpoint(value) {
  const [txid, vout, ...extra] = value.split(':');
  if (!hex32.test(txid) || extra.length) throw Error('expected Signet outpoint txid:vout');
  return {txid, vout: fundingLocatorIndex(vout)};
}

function bindConfirmation(manifest, wasm) {
  if (!manifest || !['funded', 'redeem', 'refund'].includes(manifest.outcome) ||
      typeof manifest.trade_id !== 'string' || !hex32.test(manifest.trade_id) ||
      !manifest.context || typeof manifest.context !== 'object' || Array.isArray(manifest.context))
    throw Error('invalid Signet confirmation manifest');
  const {context, outcome, trade_id} = manifest;
  if (!manifest.legs || Object.keys(manifest.legs).sort().join() !== 'first,second' || legs.some(leg => !manifest.legs[leg]))
    throw Error('Signet confirmation requires first and second legs');
  if (legs.map(leg => manifest.legs[leg].chain).sort().join() !== 'bitcoin,purity')
    throw Error('Signet confirmation requires distinct Bitcoin Core and Bitcoin Purity legs');
  const terms = context.accept?.payload?.settlement;
  const actor = terms?.maker_pubkey;
  // Original agreement and notices carry the signed protocol facts. No local wallet metadata is needed.
  const contextJson = JSON.stringify({order: context.order, take: context.take, accept: context.accept,
    asset_limits: context.asset_limits, now_utc: context.now_utc});
  const bound = legs.map(leg => {
    const {chain, creation_height, funding_wtxid, notice, spend} = manifest.legs[leg];
    if (typeof funding_wtxid !== 'string' || !hex32.test(funding_wtxid) || !notice ||
        fundingLocatorIndex(creation_height) === '0' ||
        (outcome === 'funded' ? spend !== undefined : !spend || typeof spend.txid !== 'string' ||
          typeof spend.wtxid !== 'string' || !hex32.test(spend.txid) || !hex32.test(spend.wtxid)))
      throw Error(`invalid Signet ${leg} confirmation evidence`);
    const binding = JSON.stringify({type: 'notice', leg, event: notice});
    const contract = JSON.parse(wasm.verify_signet_contract_binding(chain, contextJson, actor, binding, nowUtc()));
    if (contract.trade_id !== trade_id || contract.chain !== chain || contract.leg !== leg || contract.binding_type !== 'notice')
      throw Error('Signet confirmation binding differs from the selected trade or leg');
    const risk = terms.risk.chains.find(row => row.chain_profile === contract.chain_profile);
    if (!risk) throw Error('Signet confirmation lacks signed chain requirements');
    return {chain, leg, creation_height, funding_wtxid, contract, binding, spend,
      min_confirmations: BigInt(risk.min_confirmations), min_chainwork: BigInt(risk.min_chainwork_delta)};
  });
  if (bound[0].contract.agreement_id !== bound[1].contract.agreement_id)
    throw Error('Signet confirmation legs do not share an agreement');
  return {bound, contextJson, actor, trade_id, outcome};
}

async function confirmLeg(reader, tip, entry, confirmation, signal) {
  const {leg, creation_height, funding_wtxid, contract, spend, min_confirmations, min_chainwork} = entry;
  const {script_pubkey, outpoint_txid: txid, outpoint_vout: vout, amount_sat} = contract;
  console.error(`${entry.chain}: verifying ${leg} funding ${txid}:${vout}`);
  if (confirmation.outcome === 'funded') {
    const {output} = await reader.getConfirmedOutpoint(tip, script_pubkey, creation_height, txid, vout, signal);
    if (output.wtxid !== funding_wtxid || output.amount_sat !== amount_sat || output.is_coinbase ||
        output.chain_status !== 'no_confirmed_spend' || output.spend !== null || BigInt(output.confirmations) < min_confirmations ||
        BigInt('0x' + reader.getVerifiedWorkFrom(tip, creation_height)) < min_chainwork)
      throw Error(`Signet ${leg} funding does not meet the original contract and confirmation requirements`);
    return {contract, output};
  }
  return reader.withConfirmedSpend(tip, script_pubkey, creation_height, {txid, vout, wtxid: funding_wtxid}, (proof, observed) => {
    if (observed.creation_height !== creation_height || observed.spend_txid !== spend.txid || observed.spend_wtxid !== spend.wtxid ||
        BigInt(observed.funding_confirmations) < min_confirmations || BigInt(observed.spend_confirmations) < min_confirmations ||
        BigInt('0x' + observed.spend_chainwork_delta) < min_chainwork)
      throw Error(`Signet ${leg} confirmed spend differs from the expected witness or confirmation requirements`);
    const reviewed = JSON.parse(proof.review_contract(confirmation.contextJson, confirmation.actor, entry.binding, nowUtc()));
    if (reviewed.spend_semantics !== 'agreed_htlc' || reviewed.spend?.agreed_payment !== true ||
        reviewed.spend.branch !== confirmation.outcome ||
        (confirmation.outcome === 'refund' && (reviewed.spend.refund_mature !== true ||
          BigInt(reviewed.parent_mtp) <= BigInt(contract.refund_locktime))) ||
        (confirmation.outcome === 'redeem' && reviewed.spend.secret_publicly_observed !== true))
      throw Error(`Signet ${leg} did not settle by the expected contract branch`);
    return reviewed;
  }, signal);
}

async function verify(cacheDir, {inputs: requestedInputs = [], confirmationFile}) {
  const locators = await Promise.all(requestedInputs.map(async input => input.file ?
    parseSignetFundingLocators(await readFile(input.file, 'utf8')) : null));
  const {default: wasm} = await import('../target/wasm-node/purity_wasm.js');
  const confirmation = confirmationFile ? bindConfirmation(JSON.parse(await readFile(confirmationFile, 'utf8')), wasm) : null;
  const gateway = new URL(process.env.PURITY_SIGNET_ELECTRUM_GATEWAY ?? 'http://127.0.0.1:8080');
  if (gateway.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(gateway.hostname) ||
      gateway.pathname !== '/' || gateway.username || gateway.password || gateway.search || gateway.hash)
    throw Error('expected a local Signet Electrum gateway address');
  await mkdir(cacheDir, {recursive: true, mode: 0o700});
  const readOnly = new Set(['window', 'headers', 'positions', 'history', 'spend-time', 'transaction', 'coinbase', 'raw', 'position', 'status']
    .map(path => '/electrum/signet/' + path));
  const readers = {};
  const reports = {};
  const controller = new AbortController();
  const stop = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]);
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);
  try {
    for (const chain of chains) {
      const endpoint = PUBLIC_SIGNET_ELECTRUM[chain];
      let count = 0;
      reports[chain] = {endpoint, inputs: [], get requests() {return count;}};
      const fetchElectrum = async (url, init) => {
        const path = String(url);
        const request = JSON.parse(init?.body ?? 'null');
        if (!readOnly.has(path) || init?.method !== 'POST' || request?.chain !== chain)
          throw Error('Signet readiness allows only Electrum reads for the selected chain');
        count++;
        return fetch(new URL(path, gateway), init);
      };
      readers[chain] = new BrowserSignetReader({chain, endpoints:[endpoint], electrum:true, max_tip_age_seconds:'7200'}, wasm, fetchElectrum);
    }
    try {
      await Promise.all(chains.map(async chain => {
        console.error(`${chain}: reading Electrum tip`);
        const entry = confirmation?.bound.find(leg => leg.chain === chain);
        reports[chain].tip = entry ? await readers[chain].getWatchSnapshot(entry.creation_height, stop) :
          await readers[chain].getVerifiedSnapshot(stop);
      }));
    } catch (error) {
      controller.abort();
      throw error;
    }
    if (confirmation) {
      const results = {};
      for (const entry of confirmation.bound) {
        const {chain, leg} = entry;
        results[leg] = await confirmLeg(readers[chain], reports[chain].tip, entry, confirmation, stop);
      }
      await Promise.all(chains.map(chain => readers[chain].recheckVerifiedTip(reports[chain].tip, stop)));
      return {format: 'purity-public-signet-confirmation-v1', trade_id: confirmation.trade_id,
        outcome: confirmation.outcome, checked_at_utc: new Date().toISOString(), legs: results,
        tips: Object.fromEntries(chains.map(chain => [chain, reports[chain].tip])),
        funds_authorized: false, broadcast_authorized: false};
    }
    for (const [index, chain] of chains.entries()) {
      const other = chains[1 - index];
      const {tip, inputs} = reports[chain];
      const {point} = requestedInputs[index];
      if (point) {
        console.error(`${chain}: locating ancestry for ${point.txid}:${point.vout}`);
        const locate = await findIsolationLocator(point, tip.height, reports[other].tip.height, '100', '3',
          selected => readers[chain].getPublicAncestryHint(tip, selected.txid, stop, selected.vout),
          async locator => {
            try {
              await readers[chain].verifyIsolatedInput(tip, readers[other], reports[other].tip,
                locator, {intended_min_depth:'100', opposite_min_depth:'3'}, stop);
              return true;
            } catch {
              stop.throwIfAborted();
              readers[chain].assertCurrentSnapshot(tip);
              readers[other].assertCurrentSnapshot(reports[other].tip);
              return false;
            }
          });
        if (!locate) throw Error('no eligible mature Signet ancestry root within both chain paths');
        locators[index] = [locate];
      }
      for (const locator of locators[index]) {
        console.error(`${chain}: verifying ${locator.outpoint_txid}:${locator.outpoint_vout}`);
        const isolation = await readers[chain].verifyIsolatedInput(tip, readers[other], reports[other].tip,
          locator, {intended_min_depth: '100', opposite_min_depth: '3'}, stop);
        console.error(`${chain}: isolated input verified at ${isolation.creation_height}; checking current spend status`);
        const confirmed = await readers[chain].getConfirmedOutpoint(tip, isolation.script_pubkey,
          isolation.creation_height, locator.outpoint_txid, locator.outpoint_vout, stop);
        const hints = await readers[chain].getOutpointStatusHints(tip, locator.outpoint_txid, locator.outpoint_vout, stop);
        const output = confirmed.output;
        const [hint] = hints;
        if (output.chain_status !== 'no_confirmed_spend' || output.spend !== null ||
            output.amount_sat !== isolation.amount_sat || BigInt(output.confirmations) < 2n ||
            hints.length !== 1 || hint.source !== 'signet_public_outpoint_hint' || hint.spending_txid !== null ||
            [hint.chain_utxo, hint.mempool_utxo].some(coin => !coin || coin.amount_sat !== output.amount_sat ||
              coin.script_pubkey !== output.script_pubkey || coin.confirmations !== output.confirmations))
          throw Error(`${chain}: current outpoint evidence is insufficient or contradicts the input proof`);
        inputs.push({locator, isolation, confirmed, source_hint: hint});
      }
    }
    await Promise.all(chains.map(chain => readers[chain].recheckVerifiedTip(reports[chain].tip, stop)));
    return {format: 'purity-public-signet-input-readiness-v1', checked_at_utc: new Date().toISOString(),
      funds_authorized: false, broadcast_authorized: false, chains: reports};
  } finally {
    controller.abort();
    for (const reader of Object.values(readers)) reader.close();
    process.removeListener('SIGINT', interrupt);
  }
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else if (args.length !== (args[0] === '--locate' ? 4 : 3) ||
    (args[0]?.startsWith('--') && !['--confirm', '--locate'].includes(args[0]))) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    const result = args[0] === '--confirm' ? await verify(args[1], {confirmationFile: args[2]}) :
      args[0] === '--locate' ? await verify(args[1], {inputs: args.slice(2).map(input => input.includes(':') ?
        {point: parseOutpoint(input)} : {file: input})}) :
      await verify(args[0], {inputs: args.slice(1).map(file => ({file}))});
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    for (let cause = error; cause; cause = cause.cause) console.error(String(cause));
    process.exitCode = 1;
  }
}
