import {signetChainNames as chainName} from "./chain-display.js";
import type {AnySignetTakerTake, SignetTakeSignatureRecoveryApproval} from "./signet-take-signature-recovery.js";
import type {SignetRejectSignatureRecoveryApproval} from "./signet-reject-signature-recovery.js";
import type {AnySignetMakerReject} from "./signet-reject-signature-recovery.js";
import {canonicalJson} from "./canonical.js";
import type {AnySignetMakerAccept, SignetAcceptSignatureRecoveryApproval} from "./signet-accept-signature-recovery.js";
import type {AnySignetMakerControl, SignetControlSignatureRecoveryApproval} from "./signet-control-signature-recovery.js";
import {BrowserOrderDiscovery, type DiscoveryOrder, type DiscoveryVerifier} from "./order-discovery.js";
import {decimalUnits, priceFraction} from "./wallet-maker.js";
import {transportRelays, type SignetOrderInbox, type SignetOrderInboxMessage, type SignetOrderSendApproval} from "./signet-order-transport.js";
import type {AnySignetMakerOrder, BrowserSignetWallet, SignetMakerOrderApproval, SignetNegotiationSummary, SignetOrderSignatureRecoveryApproval} from "./signet-wallet-vault.js";
import type {SignetNegotiationApproval, SignetOrderActionApproval, SignetMakerLedger} from "./signet-order-journal.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
import {staleTipHint, type SignetReaderSession} from "./signet-observation-ui.js";
import {fundingConsent} from "./wallet-funding-transport-dialog.js";
import {nameSignetHistory, nameSignetStatus} from "./signet-panel-accessibility.js";
import {demoFirstFundingSeconds, demoTakeLifetimeSeconds, matchesSignetDemoOrder, signetDemoOffer, type SignetDemo} from "./signet-demo-state.js";
import {collapseDemoFields} from "./signet-demo-ui.js";

type Host = {
  wallet(): BrowserSignetWallet | undefined; busy(): boolean; cancel(): void;
  loadVerifier(): Promise<SignetWalletVerifier>; withReaders: SignetReaderSession;
  demo?: SignetDemo; rememberDemoOrder?(orderId: string): void;
  run(output: HTMLElement, pending: string, failure: string, task: (signal: AbortSignal) => Promise<void>): Promise<void>;
};
type MarketVerifier = SignetWalletVerifier & Pick<DiscoveryVerifier, "validate_event" | "validate_relay_control" | "validate_browser_order_frame"> & {
  public_signet_market_profile(): string; project_signet_order(order: string, controls: string, now: string): string;
};
const chains = ["bitcoin", "purity"] as const;
const riskFields = [
  ["min_confirmations", "Minimum confirmed"], ["min_chainwork_delta", "Minimum added chain jobs"],
  ["mtp_advance_seconds", "MTP Advance Budget (sec)"], ["mtp_lag_seconds", "MTP delayed budget (sec)"],
  ["confirmation_budget_seconds", "Confirm time budget (sec)"], ["observation_budget_seconds", "Observation time budget (sec)"],
  ["reorg_margin_seconds", "Reorganization residual (sec)"], ["fee_bump_margin_seconds", "Additional cost (sec)"],
  ["max_fee", "Cost cap (the smallest unit in the chain)"], ["min_net_amount", "Minimum net (the smallest unit in the chain)"],
  ["min_cpfp_reserve", "CPFP reserve (smallest unit in chain)"],
] as const;
const takeFields = [["min_lock_gap", "Minimum refund lock differential (sec)"], ["max_lock_gap", "Maximum refund lock differential (sec)"],
  ["latest_first_funding_utc", "First funding at the latest (UTC seconds)"], ["latest_second_funding_utc", "Second funding (UTC seconds)"],
  ["latest_reveal_utc", "Discovery at the latest (UTC seconds)"]] as const;
const acceptFields = [["expiry", "Acceptance due (UTC seconds)"], ["reservation", "Deadline for appointment (UTC seconds)"],
  ["first_locktime", "First leg refund lock (chain MTP seconds)"], ["second_locktime", "Second leg refund lock (chain MTP seconds)"],
  ["first_funding_utc", "First funding deadline (UTC seconds)"], ["second_funding_utc", "Second funding cut-off (UTC seconds)"],
  ["latest_reveal_utc", "Discovery cut-off (UTC seconds)"]] as const;

export function mountSignetMarketUI(host: Host) {
  const panel = document.getElementById("signet-market-panel")!;
  const el = (tag: string, text = "", name?: string) => {
    const node = document.createElement(tag); node.textContent = text;
    if (name) node.id = "signet-market-" + name;
    return node;
  };
  const field = (parent: HTMLElement, name: string, label: string, choices?: readonly string[]): HTMLInputElement | HTMLSelectElement => {
    const caption = el("label", label); caption.setAttribute("for", "signet-market-" + name);
    const input = el(choices ? "select" : "input", "", name) as HTMLInputElement | HTMLSelectElement;
    if (choices) for (const choice of choices) (input as HTMLSelectElement).add(new Option(choice, choice));
    else { (input as HTMLInputElement).inputMode = "decimal"; (input as HTMLInputElement).maxLength = 78; }
    parent.append(caption, input); return input;
  };
  const actionButton = (parent: HTMLElement, name: string, label: string) => {
    const button = el("button", label, name) as HTMLButtonElement; button.type = "button"; button.disabled = true; parent.append(button); return button;
  };
  const group = (title: string) => { const node = el("fieldset"); node.append(el("legend", title)); panel.append(node); return node; };
  const output = (parent: HTMLElement, name: string, tag = "pre") => { const node = el(tag, "", name); parent.append(node); return node; };
  const header = el("h2", "Signet Orders and Consultations", "heading"); panel.append(header);
  if (!host.demo) panel.append(el("p", "Initiator locks the money, refunds it longer and holds a price option for disclosure; Participant lock-in funds, relying on set time to make the exchange. Role fixed by order. All signatures, dispatches, acceptances and bindings are approved separately and neither READY nor funds are authorized to operate. "));
  const config = group("Independent play with local discovery"), label = el("label", "Signet play (one WSS per line, local test available WS)");
  label.setAttribute("for", "signet-market-relays");
  const relays = el("textarea", "", "relays") as HTMLTextAreaElement; relays.rows = 3; relays.maxLength = 16384;
  config.append(label, relays);
  const discover = actionButton(config, "discover", "Found Signet Order"), stop = actionButton(config, "stop", "Stop Signet Order Discovery");
  const sources = output(config, "sources", "p"), orders = output(config, "orders", "ul"), selection = output(config, "selection", "p");
  nameSignetStatus(sources, "Signet Order Source State");
  const own = group("My record and delivery history."), list = actionButton(own, "list", "Read Signet Consultation List");
  const sessions = field(own, "sessions", "Signet Consultation Record", []) as HTMLSelectElement;
  sessions.add(new Option("Select Personal Record", ""));
  const read = actionButton(own, "read", "Read Signet consultation records"), send = actionButton(own, "send", "Can not open message");
  const receive = actionButton(own, "receive", "Receive current Signet private messages"), bind = actionButton(own, "bind", "Signet binding verified ACCEPT");
  const watch = actionButton(own, "watch", "Register Signet Exchange of Observation");
  const status = output(own, "status", "p"); nameSignetStatus(status, "Signet Market Operation Status");
  const overview = output(own, "overview", "p"), originals = el("details"); originals.append(el("summary", "Verification of originals and delivery records")); own.append(originals);
  const record = output(originals, "record"), delivery = output(originals, "delivery"), inbox = output(own, "inbox", "ul");
  nameSignetHistory(record, "Signet Consultation Original");
  nameSignetHistory(delivery, "Signet Bargaining History");
  const recoveryGroup = group("Retrieve original ACCEPT signature"); recoveryGroup.id = "signet-market-accept-recovery";
  recoveryGroup.append(el("p", "Please read your uncompleted ACCEPT signature intentions before choosing the original signature document. File verified by original bytes, not automatically removing BOM or blanks. Keep the evidence only on this machine, not re-sign or send; The original signature date was not proven and could have been disseminated earlier. The original deadline is maintained against the funding door, and read-only copies are not activated. ", "recovery-note"));
  const recoverySummary = output(recoveryGroup, "recovery-summary", "p"); recoverySummary.style.overflowWrap = "anywhere";
  const fileLabel = el("label", "Original ACCEPT file (UTF-8 JSON, max. 512KiB)"); fileLabel.setAttribute("for", "signet-market-accept-signature-file");
  const signatureFile = el("input", "", "accept-signature-file") as HTMLInputElement; signatureFile.type = "file"; signatureFile.accept = ".json,application/json";
  recoveryGroup.append(fileLabel, signatureFile);
  const recover = actionButton(recoveryGroup, "recover-accept", "Verify and save the original ACCEPT signature"), recoverStop = actionButton(recoveryGroup, "recover-stop", "Cancel the original ACCEPT approval waiting.");
  const orderRecoveryGroup = group("Retrieving the original ORDER signature"); orderRecoveryGroup.id = "signet-market-order-recovery";
  orderRecoveryGroup.append(el("p", "Read your uncompleted ORDER signature and select the original signature file. Check as original bytes, without BOM or blanks; Keep evidence only encrypted in this machine, do not re-sign, send or fund, do not write or roll back inventory. The original signature date was not proven and could have been disseminated earlier; Keep the original deadline and resume read-only copy only. ", "order-recovery-note"));
  const orderRecoverySummary = output(orderRecoveryGroup, "order-recovery-summary", "p"); orderRecoverySummary.style.overflowWrap = "anywhere";
  const orderFileLabel = el("label", "Original ORDER file (UTF-8 JSON, max. 512KiB)"); orderFileLabel.setAttribute("for", "signet-market-order-signature-file");
  const orderSignatureFile = el("input", "", "order-signature-file") as HTMLInputElement; orderSignatureFile.type = "file"; orderSignatureFile.accept = ".json,application/json";
  orderRecoveryGroup.append(orderFileLabel, orderSignatureFile);
  const recoverOrder = actionButton(orderRecoveryGroup, "recover-order", "Verify and save original order signature"), orderRecoverStop = actionButton(orderRecoveryGroup, "order-recover-stop", "Cancel original order for approval and waiting.");
  const takeRecoveryGroup = group("Retrieving original TAKE signature"); takeRecoveryGroup.id = "signet-market-take-recovery";
  takeRecoveryGroup.append(el("p", "Read your uncompleted TAKE signature intent, then select the original signature file. Check as original bytes, without BOM or blanks; Keep evidence only encrypted on this machine, without re-signing, sending or financing, without binding ACCEPT, registering watch or writing inventory. The original signature date was not proven and could have been disseminated earlier; TAKE is just a proposal, not an acceptance or a deal.; Keep the original deadline and resume read-only copy only. ", "take-recovery-note"));
  const takeRecoverySummary = output(takeRecoveryGroup, "take-recovery-summary", "p"); takeRecoverySummary.style.overflowWrap = "anywhere";
  const takeFileLabel = el("label", "Signed TAKE file (UTF-8 JSON, max. 512KiB)"); takeFileLabel.setAttribute("for", "signet-market-take-signature-file");
  const takeSignatureFile = el("input", "", "take-signature-file") as HTMLInputElement; takeSignatureFile.type = "file"; takeSignatureFile.accept = ".json,application/json";
  takeRecoveryGroup.append(takeFileLabel, takeSignatureFile);
  const recoverTake = actionButton(takeRecoveryGroup, "recover-take", "Verify and save the original TAKE signature"), takeRecoverStop = actionButton(takeRecoveryGroup, "take-recover-stop", "Cancel the original TAKE approval waiting");
  const maker = group("Create price-limited orders"), side = field(maker, "order-side", "Signet Hang One Direction", ["BUY", "SELL"]);
  const role = field(maker, "order-role", "The handover role of the marker.", ["Initiator", "Participant"]);
  const orderInputs = {
    price: field(maker, "order-price", "Price (sat/BTC1)"), amount: field(maker, "order-amount", "Number of Signet mount sheets (BTC1)"),
    minimum: field(maker, "order-minimum", "Minimal Deal (BTC1)"), expiry: field(maker, "order-expiry", "Due order (UTC seconds)"),
  };
  const expiryHelp = el("p", "Enter a Unix timestamp within the next 24 hours. For a 1-hour validity period, enter the current timestamp plus 3600. ", "order-expiry-help");
  maker.append(expiryHelp);
  orderInputs.expiry.setAttribute("aria-describedby", expiryHelp.id);
  orderInputs.expiry.inputMode = "numeric";
  orderInputs.expiry.addEventListener("input", () => orderInputs.expiry.setCustomValidity(""));
  const signOrder = actionButton(maker, "order-sign", "Sign new Signet order");
  const taker = group("Local selection and TAKE proposal"), takeFill = field(taker, "take-fill", "Deal (BTC1)"), takeExpiry = field(taker, "take-expiry", "TAKE due (UTC seconds)");
  for (const [name, title] of takeFields) {
    const control = field(taker, "take-" + name, title) as HTMLInputElement;
    if (host.demo && name.startsWith("latest_")) control.readOnly = true;
  }
  field(taker, "clock_uncertainty_seconds", "Wall clock deviation budget (sec)");
  for (const chain of chains) {
    const box = el("fieldset"); box.append(el("legend", chainName[chain] + " risks and costs")); taker.append(box);
    for (const [name, title] of riskFields) field(box, chain + "-" + name, title);
    field(box, chain + "-required_observation", "Observation capacity", ["", "mempool", "confirmed-only"]);
    const replacement = field(box, chain + "-require_replacement", "Require reliable trade replacements") as HTMLInputElement; replacement.type = "checkbox";
  }
  const signTake = actionButton(taker, "take-sign", "Sign the current Signet TAKE");
  const acceptGroup = group("Maker local acceptance of TAKE");
  for (const [name, title] of acceptFields) field(acceptGroup, "accept-" + name, title);
  const signAccept = actionButton(acceptGroup, "accept-sign", "Accept selected Signet TAKE");
  const controls = group("Order renewal, cancellation and rejection");
  if (host.demo) {
    const summary = config.querySelector("legend")!;
    summary.textContent = "Presentation Order";
    collapseDemoFields("Advanced Connection Settings", [relays, stop]);
    discover.textContent = "Re-search the order";
    signOrder.textContent = "Publish demo order";
    signTake.textContent = "Confirm TAKE";
    signAccept.textContent = "Accept and confirm order";
    bind.textContent = "Confirm swap";
    send.textContent = "Check and send original messages";
    receive.textContent = "Recheck.";
    watch.textContent = "Prepare for exchange.";
    (takeExpiry as HTMLInputElement).readOnly = true;
    maker.hidden = host.demo.role !== "maker";
    taker.hidden = host.demo.role !== "taker";
    acceptGroup.hidden = host.demo.role !== "maker";
    controls.hidden = true;
    for (const group of [recoveryGroup, takeRecoveryGroup]) group.hidden = true;
    collapseDemoFields("Quoting and order period", [side, role, ...Object.values(orderInputs), expiryHelp]);
    collapseDemoFields("Billing amounts and risk settings", Array.from(taker.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement && !["LABEL", "LEGEND", "BUTTON"].includes(child.tagName)));
    collapseDemoFields("Duration of funding and refund locks", acceptFields.map(([key]) => panel.querySelector<HTMLElement>("#signet-market-accept-" + key)!));
    relays.value = "wss://relay.bitcoinpurity.org";
  }
  controls.append(el("p", "Inventory update from current authentication records. Cancel only new acceptances, keep an appointment and exchange; Refusal not to release stockpiles. Signature and dispatch of separate ratifications. "));
  controls.append(el("p", "Release the original order to the new Relay and then the control history in the revised order; It’s not automatic. Accurate ACK does not represent a web-wide sync. "));
  const inventory = output(controls, "inventory", "p");
  const controlExpiry = field(controls, "control-expiry", "Update / Cancel due (UTC seconds)");
  const controlReason = field(controls, "control-reason", "Reason for cancellation", []) as HTMLSelectElement;
  for (const [value, label] of [["USER_CANCEL", "Cancel at your own initiative"], ["OTHER", "Other"]]) controlReason.add(new Option(label, value));
  const signUpdate = actionButton(controls, "control-update", "Sign Signet inventory update"), signCancel = actionButton(controls, "control-cancel", "Sign Signet Cancel");
  const rejectExpiry = field(controls, "reject-expiry", "Deny expiration (UTC seconds)"), rejectReason = field(controls, "reject-reason", "Reason for rejection", []) as HTMLSelectElement;
  for (const [value, label] of [["MAKER_DECLINED", "Reject this proposal."], ["PRICE_CHANGED", "Price conditions have changed"], ["OTHER", "Other"]]) rejectReason.add(new Option(label, value));
  const signReject = actionButton(controls, "reject-sign", "Reject selected Signet TAKE");
  const actions = field(controls, "actions", "This order control and rejection record", []) as HTMLSelectElement;
  actions.add(new Option("Select Control or Reject Record", ""));
  const readAction = actionButton(controls, "action-read", "Read Signet Control or Reject"), sendAction = actionButton(controls, "action-send", "Send selected Signet control or rejection");
  const actionOverview = output(controls, "action-overview", "p"), actionDetails = el("details");
  actionDetails.append(el("summary", "Verification control/rejection of originals and delivery records")); controls.append(actionDetails);
  const actionRecord = output(actionDetails, "action-record"), actionDelivery = output(actionDetails, "action-delivery");
  nameSignetHistory(actionRecord, "Signet Order Control and Refuse Original");
  nameSignetHistory(actionDelivery, "Signet Order Control and Decrypt Delivery History");
  const controlRecoveryGroup = group("Retrieving original order control signature"); controlRecoveryGroup.id = "signet-market-control-recovery";
  controlRecoveryGroup.append(el("p", "Read your own order, then read the uncompleted order to update or cancel signing records and finally select the original signature document. Check as original bytes, without BOM or blanks; Not re-sign, send or finance. The original signature date was not proven and could have been disseminated earlier; Retain the original appointment and exchange, restore a copy only to read only. ", "control-recovery-note"));
  const controlRecoverySummary = output(controlRecoveryGroup, "control-recovery-summary", "p"); controlRecoverySummary.style.overflowWrap = "anywhere";
  const controlFileLabel = el("label", "Original single control document (UTF-8 JSON, max. 512KiB)"); controlFileLabel.setAttribute("for", "signet-market-control-signature-file");
  const controlSignatureFile = el("input", "", "control-signature-file") as HTMLInputElement; controlSignatureFile.type = "file"; controlSignatureFile.accept = ".json,application/json";
  controlRecoveryGroup.append(controlFileLabel, controlSignatureFile);
  const recoverControl = actionButton(controlRecoveryGroup, "recover-control", "Verify and save original order control signature"), controlRecoverStop = actionButton(controlRecoveryGroup, "control-recover-stop", "Cancel original order control clearance waiting");
  const rejectRecoveryGroup = group("Retrieving original rejection of signature"); rejectRecoveryGroup.id = "signet-market-reject-recovery";
  rejectRecoveryGroup.append(el("p", "Read your own orders and incomplete rejection records, then select the original signature file. Strictly verify original bytes, do not re-sign or send, do not write in or roll back inventory. The original signature date was not proven and could have been disseminated earlier; The recovery copy remains read-only. ", "reject-recovery-note"));
  const rejectRecoverySummary = output(rejectRecoveryGroup, "reject-recovery-summary", "p"); rejectRecoverySummary.style.overflowWrap = "anywhere";
  const rejectFileLabel = el("label", "Original rejected file (UTF-8 JSON, Max. 512 KiB)"); rejectFileLabel.setAttribute("for", "signet-market-reject-signature-file");
  const rejectSignatureFile = el("input", "", "reject-signature-file") as HTMLInputElement; rejectSignatureFile.type = "file"; rejectSignatureFile.accept = ".json,application/json";
  rejectRecoveryGroup.append(rejectFileLabel, rejectSignatureFile);
  const recoverReject = actionButton(rejectRecoveryGroup, "recover-reject", "Verify and save the original rejected signature"), rejectRecoverStop = actionButton(rejectRecoveryGroup, "reject-recover-stop", "Cancel original denial waiting");
  let owner: BrowserSignetWallet | undefined, epoch = 0, discovery: BrowserOrderDiscovery | undefined, timer: ReturnType<typeof setInterval> | undefined;
  let displayedOrders = "";
  let entries: readonly SignetNegotiationSummary[] = [], current: SignetNegotiationSummary | undefined;
  let chosen: DiscoveryOrder | undefined, chosenTake: SignetOrderInboxMessage | undefined, replies: SignetOrderInbox | undefined;
  let context: unknown;
  let makerLedger: SignetMakerLedger | undefined, stock: {remaining_amount: string; reserved_amount: string; available_amount: string; closed: boolean; expires_at: string} | undefined;
  let actionRows: readonly (AnySignetMakerControl | AnySignetMakerReject)[] = [], currentAction: AnySignetMakerControl | AnySignetMakerReject | undefined;
  let takeDecisions = new Map<string, string>();
  let loadedAccept: AnySignetMakerAccept | undefined, lastSignatureFile: File | undefined, recoveryRunning = false, recoveryNeedsRead = false;
  const clearSignatureFile = () => {signatureFile.value = ""; lastSignatureFile = undefined;};
  let lastControlFile: File | undefined, controlRecoveryRunning = false, controlRecoveryNeedsRead = false;
  const clearControlFile = () => {controlSignatureFile.value = ""; lastControlFile = undefined;};
  let lastRejectFile: File | undefined, rejectRecoveryRunning = false, rejectRecoveryNeedsRead = false;
  const clearRejectFile = () => {rejectSignatureFile.value = ""; lastRejectFile = undefined;};
  let loadedOrder: AnySignetMakerOrder | undefined, lastOrderFile: File | undefined, orderRecoveryRunning = false, orderRecoveryNeedsRead = false;
  const clearOrderFile = () => {orderSignatureFile.value = ""; lastOrderFile = undefined;};
  let loadedTake: AnySignetTakerTake | undefined, lastTakeFile: File | undefined, takeRecoveryRunning = false, takeRecoveryNeedsRead = false;
  const clearTakeFile = () => {takeSignatureFile.value = ""; lastTakeFile = undefined;};
  const actionLabel = (value: AnySignetMakerControl | AnySignetMakerReject) => JSON.parse(value.prepared_json).body.message_type +
    ("sequence" in value ? " · Revision " + value.sequence : "");
  const input = (name: string) => document.getElementById("signet-market-" + name) as HTMLInputElement | HTMLSelectElement;
  const utc = (name: string) => {
    const value = input(name).value;
    if (!/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > 0xffffffffffffffffn) throw Error("invalid Signet integer");
    return value;
  };
  const nonce = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
  const urls = () => transportRelays(relays.value.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean));
  const interrupt = () => { epoch++; mailboxPoll?.abort(); host.cancel(); if (host.busy()) status.textContent = "Signet condition modified and this operation cancelled. Please recheck. "; };
  const clearAction = () => { clearRejectFile(); rejectRecoveryNeedsRead = false; rejectRecoverySummary.textContent = ""; clearControlFile(); controlRecoveryNeedsRead = false; controlRecoverySummary.textContent = ""; currentAction = undefined; actionRecord.textContent = actionDelivery.textContent = actionOverview.textContent = ""; };
  const clearRecord = () => {
    clearTakeFile(); loadedTake = undefined; takeRecoverySummary.textContent = ""; takeRecoveryNeedsRead = false;
    clearOrderFile(); loadedOrder = undefined; orderRecoverySummary.textContent = ""; orderRecoveryNeedsRead = false;
    clearSignatureFile(); loadedAccept = undefined; recoverySummary.textContent = ""; recoveryNeedsRead = false;
    current = undefined; demoSent = false; chosenTake = undefined; replies = undefined; context = undefined; makerLedger = undefined; stock = undefined; actionRows = []; takeDecisions = new Map();
    record.textContent = delivery.textContent = overview.textContent = inventory.textContent = ""; inbox.replaceChildren();
    actions.replaceChildren(new Option("Select Control or Reject Record", "")); clearAction();
  };
  let demoSent = false, mailboxFailed = false;
  let mailboxPoll: AbortController | undefined;
  let nextMailboxPoll = 0;
  function closeDiscovery(): void {
    discovery?.close(); discovery = undefined; if (timer !== undefined) clearInterval(timer); timer = undefined;
    chosen = undefined; displayedOrders = ""; selection.textContent = sources.textContent = ""; orders.replaceChildren();
  }
  function update(): void {
    if (owner !== host.wallet()) {
      interrupt(); owner = host.wallet(); closeDiscovery(); clearRecord(); entries = [];
      sessions.replaceChildren(new Option("Select Personal Record", "")); status.textContent = "";
      for (const node of Array.from(panel.querySelectorAll<HTMLInputElement>("input"))) { node.value = ""; node.checked = false; }
      side.value = "BUY"; role.value = "Initiator"; for (const chain of chains) input(chain + "-required_observation").value = "";
      controlReason.selectedIndex = rejectReason.selectedIndex = 0;
      if (host.demo) {
        side.value = "SELL";
        orderInputs.price.value = signetDemoOffer.price;
        orderInputs.amount.value = orderInputs.minimum.value = signetDemoOffer.amount;
        orderInputs.expiry.value = String(Math.floor(Date.now() / 1000) + 14400);
      }
    }
    const busy = host.busy(), writable = !!owner && !owner.recoveryOnly;
    const expired = stock && BigInt(stock.expires_at) <= BigInt(Math.floor(Date.now() / 1000));
    const pendingInventory = !!makerLedger && (makerLedger.pending_accept_nonce !== null || makerLedger.pending_control_nonce !== null);
    const makerOrder = current?.kind === "order" && current.status === "signed" && !!makerLedger;
    const inventoryOpen = makerOrder && !!stock && !stock.closed && !expired && !pendingInventory;
    discover.disabled = busy || !!discovery; stop.disabled = !discovery;
    if (host.demo) {
      const live = discovery?.sources().some(source => source.state !== "closed" && source.state !== "error");
      discover.hidden = host.demo.role !== "taker" || !host.demo.order || !!live;
      discover.disabled = busy || discover.hidden;
    }
    list.disabled = busy || !owner; read.disabled = busy || !owner || !sessions.value;
    sessions.disabled = !owner || entries.length === 0;
    signOrder.disabled = busy || !writable || !!host.demo && (host.demo.role !== "maker" || !!host.demo.order) || Object.values(orderInputs).some(n => !n.value);
    signTake.disabled = busy || !writable || !chosen || !takeFill.value || !takeExpiry.value ||
      Array.from(taker.querySelectorAll<HTMLInputElement>("input:not([type=checkbox])")).some(n => !n.value) || chains.some(chain => !input(chain + "-required_observation").value);
    signAccept.disabled = busy || !writable || !inventoryOpen || !chosenTake || takeDecisions.has(chosenTake.inner_event_id) || acceptFields.some(([n]) => !input("accept-" + n).value) ||
      !!host.demo && Number(input("accept-expiry").value) <= Date.now() / 1000;
    signUpdate.disabled = signCancel.disabled = busy || !writable || !inventoryOpen || !controlExpiry.value;
    signReject.disabled = busy || !writable || !makerOrder || !chosenTake || takeDecisions.has(chosenTake.inner_event_id) || !rejectExpiry.value;
    actions.disabled = !owner || actionRows.length === 0;
    readAction.disabled = busy || !owner || !makerOrder || !actions.value;
    sendAction.disabled = busy || !writable || !makerOrder || currentAction?.status !== "signed" ||
      (currentAction?.format === "purity-signet-maker-control-recovered-v1" || currentAction?.format === "purity-signet-maker-reject-recovered-v1") && BigInt(JSON.parse(currentAction.event_json!).expires_at) <= BigInt(Math.floor(Date.now() / 1000));
    const controlRecoverable = !!owner && makerOrder && currentAction?.format === "purity-signet-maker-control-v1" &&
      currentAction.status === "prepared" && currentAction.order_nonce === current?.session_nonce && currentAction.session_nonce === actions.value &&
      makerLedger?.pending_control_nonce === currentAction.session_nonce && makerLedger.pending_accept_nonce === null &&
      makerLedger.pending_resolution_trade_id == null && !controlRecoveryNeedsRead;
    controlSignatureFile.disabled = busy || !controlRecoverable; recoverControl.disabled = controlSignatureFile.disabled || controlSignatureFile.files?.length !== 1;
    controlRecoverStop.disabled = !controlRecoveryRunning;
    const rejectRecoverable = !!owner && makerOrder && currentAction?.format === "purity-signet-maker-reject-v1" &&
      currentAction.status === "prepared" && currentAction.order_nonce === current?.session_nonce && currentAction.session_nonce === actions.value && !rejectRecoveryNeedsRead;
    rejectSignatureFile.disabled = busy || !rejectRecoverable; recoverReject.disabled = rejectSignatureFile.disabled || rejectSignatureFile.files?.length !== 1;
    rejectRecoverStop.disabled = !rejectRecoveryRunning;
    inventory.textContent = stock ? (stock.closed ? "Cancelled (retention of original exchange obligation)" : expired ? "Due (no release appointment)" : "Open") +
      " • Remaining " + stock.remaining_amount + " • Reserved " + stock.reserved_amount + " • Available " + stock.available_amount + "(BTC1 smallest unit)" +
      (pendingInventory ? " :: Inventory not signed and manual reconciliation required; Suspension of new acceptances and controls. " : "") : "";
    const recovered = loadedAccept?.format === "purity-signet-maker-accept-recovered-v1" ? JSON.parse(loadedAccept.event_json!) : null;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const recoveredSendExpired = !!recovered && [recovered.expires_at, recovered.payload.reservation_deadline, recovered.payload.settlement.deadlines.first_funding_utc].some(at => BigInt(at) <= now);
    const recoveredWatchExpired = !!recovered && BigInt(recovered.payload.settlement.deadlines.first_funding_utc) <= now;
    const recoverable = !!owner && current?.kind === "accept" && current.session_nonce === loadedAccept?.session_nonce &&
      loadedAccept?.format === "purity-signet-maker-accept-v1" && loadedAccept.status === "prepared" && !recoveryNeedsRead;
    signatureFile.disabled = busy || !recoverable; recover.disabled = signatureFile.disabled || signatureFile.files?.length !== 1;
    recoverStop.disabled = !recoveryRunning;
    const orderRecoverable = !!owner && current?.kind === "order" && current.session_nonce === loadedOrder?.session_nonce &&
      loadedOrder?.format === "purity-signet-maker-order-v1" && loadedOrder.status === "prepared" && !orderRecoveryNeedsRead;
    orderSignatureFile.disabled = busy || !orderRecoverable; recoverOrder.disabled = orderSignatureFile.disabled || orderSignatureFile.files?.length !== 1;
    orderRecoverStop.disabled = !orderRecoveryRunning;
    const recoveredOrderExpired = loadedOrder?.format === "purity-signet-maker-order-recovered-v1" && BigInt(JSON.parse(loadedOrder.event_json!).expires_at) <= now;
    const takeRecoverable = !!owner && current?.kind === "take" && current.session_nonce === loadedTake?.session_nonce &&
      loadedTake?.format === "purity-signet-taker-take-v1" && loadedTake.status === "prepared" && !takeRecoveryNeedsRead;
    takeSignatureFile.disabled = busy || !takeRecoverable; recoverTake.disabled = takeSignatureFile.disabled || takeSignatureFile.files?.length !== 1;
    takeRecoverStop.disabled = !takeRecoveryRunning;
    const recoveredTake = loadedTake?.format === "purity-signet-taker-take-recovered-v1" ? JSON.parse(loadedTake.event_json!) : null;
    const recoveredTakeExpired = !!recoveredTake && [recoveredTake.expires_at, JSON.parse(loadedTake!.order_json).expires_at,
      recoveredTake.payload.constraints.latest_first_funding_utc].some(at => BigInt(at) <= now);
    const takeAccept = recoveredTake && replies?.messages.length === 1 && replies.messages[0].message_type === "ACCEPT" ? JSON.parse(replies.messages[0].inner_event_json) : null;
    const recoveredTakeBindExpired = recoveredTakeExpired || !!takeAccept && [takeAccept.expires_at, takeAccept.payload.reservation_deadline,
      takeAccept.payload.settlement.deadlines.first_funding_utc].some(at => BigInt(at) <= now);
    const recoveredTakeWatchExpired = !!recoveredTake && !!loadedTake?.binding &&
      BigInt(JSON.parse(loadedTake.binding.context_json).accept.payload.settlement.deadlines.first_funding_utc) <= now;
    send.disabled = busy || !writable || current?.status !== "signed" || recoveredSendExpired || recoveredOrderExpired || recoveredTakeExpired;
    receive.disabled = busy || !writable || current?.status !== "signed" || current.kind === "accept";
    bind.disabled = busy || !writable || current?.kind !== "take" || current.bound || !replies || replies.conflict || replies.rejected ||
      replies.messages.length !== 1 || replies.messages[0].message_type !== "ACCEPT" || recoveredTakeBindExpired;
    if (host.demo) {
      send.hidden = current?.status !== "signed" || demoSent;
      receive.hidden = !mailboxFailed || !current || current.status !== "signed" || !demoSent || current.kind === "accept" || current.bound;
      bind.hidden = current?.kind !== "take" || current.bound || !replies?.messages.some(message => message.message_type === "ACCEPT");
      signTake.hidden = current?.kind === "take";
      signOrder.hidden = !!host.demo.order;
      signAccept.hidden = current?.kind !== "order" || !chosenTake;
    }
    watch.disabled = busy || !writable || !current?.bound || !context || recoveredWatchExpired || recoveredTakeWatchExpired;
    for (const node of [...Array.from(maker.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select")), ...Array.from(taker.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select")), ...Array.from(acceptGroup.querySelectorAll<HTMLInputElement>("input")), controlExpiry, controlReason, rejectExpiry, rejectReason]) node.disabled = !writable;
  }
  function showOrders(): void {
    const views = discovery?.sources() ?? [];
    const rows = (discovery?.orders() ?? []).filter(row => !host.demo ||
      host.demo.role === "taker" && row.order_id === host.demo.order && matchesSignetDemoOrder(JSON.parse(row.order_json)));
    if (host.demo) {
      const match = rows.find(row => row.selectable);
      const live = views.some(source => source.state !== "closed" && source.state !== "error");
      if (match && !chosen) {
        chosen = discovery!.select(match.order_id);
        fillDemoTake();
        selection.textContent = "The orders in the invitation have been reconciled to confirm the receipt. ";
      }
      if (chosen && !match) {chosen = undefined; selection.textContent = ""; interrupt();}
      const message = views.length === 0 ? "" : match ? "Found the order in the invite. " :
        live ? "Waiting for the order in the invite…" : "The order connection is not complete, please try again. ";
      if (sources.textContent !== message) sources.textContent = message;
      update();
      return;
    }
    sources.textContent = views.filter(s => s.state === "ready").length + "/" + views.length + " Relay has finished the snapshot. " +
      views.map(s => s.url + " " + s.state + (s.error ? " (" + s.error + ")" : "")).join(" / ");
    const display = JSON.stringify(rows.map(row => [row.order_id, row.status, row.available_amount, row.selectable]));
    if (display !== displayedOrders) {
      displayedOrders = display;
      orders.replaceChildren();
      for (const row of rows) {
        const signed = JSON.parse(row.order_json), item = el("li", row.order_id + " · " + signed.payload.side + " · " + signed.payload.price.N + "/" + signed.payload.price.D + " sat/BTC1 · " + row.status + " • Minimum available units " + row.available_amount);
        const choose = actionButton(item, "", "Select this Signet order"); choose.removeAttribute("id"); choose.disabled = !row.selectable;
        choose.onclick = () => {
          interrupt(); chosen = discovery!.select(row.order_id);
          selection.textContent = "Selected locally " + row.order_id + "; No signature or dispatch of TAKE. "; update();
        };
        orders.append(item);
      }
    }
    if (chosen && !rows.some(row => row.order_id === chosen!.order_id && row.selectable)) { chosen = undefined; selection.textContent = "The selected order is currently not acceptable, please re-select. "; interrupt(); }
    update();
  }
  function action(pending: string, task: (wallet: BrowserSignetWallet, signal: AbortSignal, check: () => void) => Promise<void>, needsWallet = true): void {
    mailboxPoll?.abort();
    const original = host.wallet(), generation = epoch, trigger = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    void host.run(status, pending, "Signet operation not completed. Read the persistent record and check it. ", async signal => {
      const check = () => { signal.throwIfAborted(); if (epoch !== generation || host.wallet() !== original || needsWallet && !original) throw Error("Signet context changed"); };
      check(); await task(original!, signal, check); check();
    }).finally(() => {
      const focus = trigger === recover && trigger.disabled ? read : trigger === recoverControl && trigger.disabled ? readAction : trigger === recoverReject && trigger.disabled ? readAction : trigger === recoverOrder && trigger.disabled ? read : trigger === recoverTake && trigger.disabled ? read : trigger;
      if (epoch === generation && host.wallet() === original && focus?.isConnected && !focus.disabled &&
          (document.activeElement === document.body || document.activeElement === trigger)) focus.focus();
    });
  }
  async function refresh(wallet: BrowserSignetWallet, check: () => void, preferred = sessions.value): Promise<void> {
    const next = await wallet.listNegotiations(); check();
    entries = host.demo ? next.filter(row => row.order_id === host.demo!.order) : next;
    sessions.replaceChildren(new Option("Select Personal Record", ""), ...entries.map(row => new Option(row.kind.toUpperCase() + " · " + row.status + " · " + row.role + " · " + row.session_nonce, row.kind + ":" + row.session_nonce)));
    if (entries.some(row => row.kind + ":" + row.session_nonce === preferred)) sessions.value = preferred;
  }
  function showInbox(data: SignetOrderInbox): void {
    replies = data; chosenTake = undefined; inbox.replaceChildren();
    if (data.conflict) inbox.append(el("li", "Authenticate conflicts and ban new bindings; Original and existing binding reservations. "));
    if (data.rejected) inbox.append(el("li", "Maker has signed off.; No binding. "));
    const currentTime = Math.floor(Date.now() / 1000);
    const eligible = host.demo ? data.messages.filter(message => {
      if (message.message_type !== "TAKE" || takeDecisions.has(message.inner_event_id)) return false;
      const take = JSON.parse(message.inner_event_json);
      return Number(take.expires_at) > currentTime && Number(take.payload.constraints.latest_first_funding_utc) -
        Number(take.expires_at) >= demoFirstFundingSeconds - demoTakeLifetimeSeconds;
    }) : [];
    for (const message of data.messages) {
      const signed = JSON.parse(message.inner_event_json), item = el("li", host.demo ?
        (message.message_type === "TAKE" ? "Request for orders... " : message.message_type === "ACCEPT" ? "\"Standing is accepted.\" " : "Maker declined · ") +
          signed.author_pubkey.slice(0, 12) :
        message.message_type + " · " + message.inner_event_id + " :: Counterparties " + signed.author_pubkey + " • Sources " + message.observations.length);
      if (message.message_type === "TAKE") {
        const decided = takeDecisions.get(message.inner_event_id);
        if (decided) item.append(el("p", decided));
        if (!decided && host.demo && Number(signed.payload.constraints.latest_first_funding_utc) - Number(signed.expires_at) <
            demoFirstFundingSeconds - demoTakeLifetimeSeconds) {
          item.append(el("p", "This TAKE uses legacy funding deadlines. Start a new demo and have the taker open the new invite."));
          inbox.append(item);
          continue;
        }
        const chooseTake = () => {
          chosenTake = message;
          if (host.demo) {
            const take = JSON.parse(message.inner_event_json), c = take.payload.constraints;
            const reveal = Number(c.latest_reveal_utc), now = Math.floor(Date.now() / 1000);
            const fields = {expiry: take.expires_at, reservation: Math.min(now + 300, Number(c.latest_first_funding_utc) - 1),
              first_locktime: reveal + 21600, second_locktime: reveal + 7200,
              first_funding_utc: c.latest_first_funding_utc, second_funding_utc: c.latest_second_funding_utc, latest_reveal_utc: reveal};
            for (const [key, value] of Object.entries(fields)) input("accept-" + key).value = String(value);
          }
          selection.textContent = host.demo ? "Single " + signed.author_pubkey.slice(0, 12) : "Maker Local Selection TAKE " + message.inner_event_id + "; Not accepted. ";
        };
        if (host.demo && !eligible.includes(message)) {
          inbox.append(item);
          continue;
        }
        if (eligible.length === 1) chooseTake();
        else {
          const choose = actionButton(item, "", host.demo ? "Select this TAKE" : "Select this TAKE");
          choose.removeAttribute("id"); choose.disabled = !owner || owner.recoveryOnly || !!decided;
          choose.onclick = () => {interrupt(); chooseTake(); update();};
        }
      }
      inbox.append(item);
    }
  }
  async function readRecord(wallet: BrowserSignetWallet, check: () => void, preferredAction = actions.value): Promise<void> {
    const row = entries.find(row => row.kind + ":" + row.session_nonce === sessions.value); if (!row) throw Error("select Signet record");
    clearRecord();
    const value = row.kind === "order" ? await wallet.getMakerOrder(row.session_nonce) : row.kind === "take" ? await wallet.getTakerTake(row.session_nonce) : await wallet.getMakerAccept(row.session_nonce);
    const ledger = row.kind === "order" && row.status === "signed" ? await wallet.getMakerLedger(row.session_nonce) : null;
    const history = row.status === "signed" ? await wallet.getOrderDeliveries(row.kind, row.session_nonce) : [];
    const messages = row.status === "signed" && row.kind !== "accept" ? await wallet.getNegotiationInbox(row.kind === "order" ? "maker" : "taker", row.session_nonce) : null;
    const historyRows = ledger ? await wallet.getMakerActions(row.session_nonce) : null;
    const nextActions = historyRows ? [
      ...[...historyRows.controls].sort((a, b) => BigInt(a.sequence) < BigInt(b.sequence) ? -1 : BigInt(a.sequence) > BigInt(b.sequence) ? 1 : 0),
      ...[...historyRows.rejects].sort((a, b) => BigInt(a.created_at_utc) < BigInt(b.created_at_utc) ? -1 : BigInt(a.created_at_utc) > BigInt(b.created_at_utc) ? 1 : a.session_nonce.localeCompare(b.session_nonce)),
    ] : [];
    const nextAction = nextActions.find(a => a.session_nonce === preferredAction);
    const actionHistory = nextAction?.status === "signed" ? await wallet.getOrderDeliveries("sequence" in nextAction ? "control" : "reject", nextAction.session_nonce) : [];
    const nextDecisions = new Map<string, string>(), rawLedger = ledger ? JSON.parse(ledger.ledger_json) : null;
    for (const entry of rawLedger?.entries ?? []) if (entry.kind === "Accept") nextDecisions.set(JSON.parse(entry.take_json).event_id, "Accepted; Retention of the original exchange obligation. ");
    if (ledger?.pending_accept_nonce) {
      const pending = await wallet.getMakerAccept(ledger.pending_accept_nonce); if (!pending) throw Error("missing Signet ACCEPT intent");
      nextDecisions.set(JSON.parse(pending.take_json).event_id, "Acceptance of signature not completed, manual reconciliation required. ");
    }
    for (const rejected of historyRows?.rejects ?? []) nextDecisions.set(rejected.take_id, rejected.status === "signed" ? "Declined; Original record of signature retained. " : "Refusal to sign incomplete, manual reconciliation required. ");
    check(); current = row; loadedAccept = row.kind === "accept" && value ? value as AnySignetMakerAccept : undefined;
    if (host.demo) demoSent = history.some(attempt => attempt.status === "accepted" && attempt.relay_url === urls()[0]);
    if (loadedAccept?.format === "purity-signet-maker-accept-recovered-v1") {
      const recovered = loadedAccept.signature_recovery;
      recoverySummary.textContent = "Original signature recovered; The original signature date was not proven and could have been disseminated earlier. Date of original approval (UTC seconds):" + loadedAccept.approval_deadline_utc +
        "; Approved/completed in UTC seconds:" + recovered.approved_at_utc + " / " + recovered.completed_at_utc +
        (wallet.recoveryOnly ? ". The recovery copy remains read-only. " : ". The original deadline, appointment and funding are kept. ") + "It does not represent a deal or a financial authorization. ";
    } else if (loadedAccept?.status === "prepared") recoverySummary.textContent = "Original signature intention not completed; Could verify original signature file. Keep unknown when original documents are not available and cannot be signed. ";
    loadedOrder = row.kind === "order" && value ? value as AnySignetMakerOrder : undefined;
    if (loadedOrder?.format === "purity-signet-maker-order-recovered-v1") {
      const recovered = loadedOrder.signature_recovery;
      orderRecoverySummary.textContent = "Original purchase order signed back; The original signature date was not proven and could have been disseminated earlier. Date of original approval (UTC seconds):" + loadedOrder.approval_deadline_utc +
        "; Approved/completed in UTC seconds:" + recovered.approved_at_utc + " / " + recovered.completed_at_utc +
        (wallet.recoveryOnly ? ". The recovery copy remains read-only. " : ". The original deadline is maintained with an independent release door ban. ") + "Not creating or rewriting inventories, does not represent a transaction or financial authorization. ";
    } else if (loadedOrder?.status === "prepared") orderRecoverySummary.textContent = "The original order was signed with intent not completed; Could verify original signature file. Keep unknown when original documents are not available and cannot be signed. ";
    loadedTake = row.kind === "take" && value ? value as AnySignetTakerTake : undefined;
    if (loadedTake?.format === "purity-signet-taker-take-recovered-v1") {
      const recovered = loadedTake.signature_recovery;
      takeRecoverySummary.textContent = "Original TAKE signed back; The original signature date was not proven and could have been disseminated earlier. Date of original approval (UTC seconds):" + loadedTake.approval_deadline_utc +
        "; Approved/completed in UTC seconds:" + recovered.approved_at_utc + " / " + recovered.completed_at_utc +
        (wallet.recoveryOnly ? ". The recovery copy remains read-only. " : ". Maintenance of original deadline and independent dispatch/bound door ban. ") + "The proposal does not represent accepted or concluded, nor authorizes a watch or fund operation. ";
    } else if (loadedTake?.status === "prepared") takeRecoverySummary.textContent = "The original TAKE signature intent was not completed; Could verify original signature file. Keep unknown when original documents are not available and cannot be signed. ";
    overview.textContent = row.kind.toUpperCase() + " · " + row.status + " · " + row.role + " · " + (row.bound ? "Bound" : "Unbound") + (wallet.recoveryOnly ? " • Recovering copy only" : "");
    makerLedger = ledger ?? undefined; takeDecisions = nextDecisions; actionRows = nextActions;
    stock = rawLedger ? {remaining_amount: rawLedger.remaining_amount, reserved_amount: rawLedger.reserved_amount,
      available_amount: rawLedger.available_amount, closed: rawLedger.closed, expires_at: JSON.parse(rawLedger.order_json).expires_at} : undefined;
    actions.replaceChildren(new Option("Select Control or Reject Record", ""), ...nextActions.map(a => new Option(actionLabel(a) + " · " + a.status + " · " + a.session_nonce, a.session_nonce)));
    if (nextAction) {
      actions.value = nextAction.session_nonce; currentAction = nextAction;
      actionOverview.textContent = actionLabel(nextAction) + " · " + nextAction.status + (nextAction.status === "prepared" ? " :: Signature not completed, originals retained and manual check; Prohibition of re-signing or sending. " : " • Signed; Delivery does not mean transaction or settlement. ");
      if ("signature_recovery" in nextAction) actionOverview.textContent += " • The original signature has been retrieved; The original signature date was not proven, it may have been disseminated earlier and the original deadline maintained. ";
      if (nextAction.format === "purity-signet-maker-control-recovered-v1") {
        const r = nextAction.signature_recovery;
        controlRecoverySummary.textContent = "Original order control signature retrieved; The original signature date was not proven and could have been disseminated earlier. Date of original approval (UTC seconds):" + nextAction.approval_deadline_utc +
          "; Approved/completed in UTC seconds:" + r.approved_at_utc + " / " + r.completed_at_utc +
          (wallet.recoveryOnly ? ". The recovery copy remains read-only. " : ". The original deadline and the prohibition on funding are maintained. ") + "The original appointment and exchange reservation does not represent a refund or transaction. ";
      } else if (nextAction.format === "purity-signet-maker-control-v1" && nextAction.status === "prepared")
        controlRecoverySummary.textContent = "The original intent to control signature was not completed; Could verify original signature file. Keep unknown when original documents are not available and cannot be signed. ";
      if (nextAction.format === "purity-signet-maker-reject-recovered-v1") {
        const r = nextAction.signature_recovery;
        rejectRecoverySummary.textContent = "Original rejected signature has been retrieved; The original signature date was not proven and could have been disseminated earlier. Date of original approval (UTC seconds):" + nextAction.approval_deadline_utc +
          "; Approved/completed in UTC seconds:" + r.approved_at_utc + " / " + r.completed_at_utc +
          (wallet.recoveryOnly ? ". The recovery copy remains read-only. " : ". The original deadline and the prohibition on funding are maintained. ") + "Do not write or roll back, it doesn’t mean we have a deal. ";
      } else if (nextAction.format === "purity-signet-maker-reject-v1" && nextAction.status === "prepared")
        rejectRecoverySummary.textContent = "The original refusal to sign was not completed; Could verify original signature file. Keep unknown when original documents are not available and cannot be signed. ";
      actionRecord.textContent = JSON.stringify(nextAction, null, 2); actionDelivery.textContent = JSON.stringify(actionHistory, null, 2);
    }
    record.textContent = JSON.stringify({record: value, ...(ledger ? {ledger} : {})}, null, 2); delivery.textContent = JSON.stringify(history, null, 2);
    context = row.kind === "accept" ? (value as Awaited<ReturnType<BrowserSignetWallet["getMakerAccept"]>>)?.context_json : row.kind === "take" ? (value as Awaited<ReturnType<BrowserSignetWallet["getTakerTake"]>>)?.binding?.context_json : undefined;
    if (messages) showInbox(messages);
    status.textContent = row.status === "prepared" ? "Original signature intent not completed, record-keeping and manual reconciliation; Prohibition of re-signing or sending. " : "Signet Original and Enduring History Certified; It does not represent a deal or a financial authorization. ";
    update();
  }
  function approve(request: Parameters<SignetMakerOrderApproval>[0] | Parameters<SignetNegotiationApproval>[0],
    signal: AbortSignal, endpoints?: readonly string[]) {
    if (request.funds_authorized !== false || request.broadcast_authorized !== false) throw Error("invalid Signet consent");
    const titles = {SIGN_SIGNET_ORDER: ["Sign Signet Orders", "Publish demo order"], SIGN_SIGNET_TAKE: ["Signature Signet TAKE", "Confirm TAKE"],
      SIGN_SIGNET_ACCEPT: ["Accept Signet TAKE", "Accept and confirm order"], BIND_SIGNET_ACCEPT: ["Tie Signet ACCEPT", "Confirm swap"]};
    const description = host.demo ? [
      endpoints ? "The wallet will sign and send this order. " : "Please check and confirm the terms of exchange received. ",
      request.operation === "SIGN_SIGNET_ACCEPT" || request.operation === "BIND_SIGNET_ACCEPT" ? "The wallets exchange READY automatically. Keep both windows online." : "",
      "Funding still requires separate approval. "].filter(Boolean).join("") :
      "Only the local Signet original below is approved. Accept meeting appointment inventory and send and fund operations still require separate approval. ";
    const fields: [string, string][] = [["Wallet", request.wallet_id], ["Session", request.session_nonce]];
    if (endpoints) fields.push(["Delivery relays", endpoints.join("\n")]);
    fields.push(["Full proposal and risks", request.prepared_json], ["Approval deadline (UTC seconds)", request.approval_deadline_utc]);
    const title = titles[request.operation][host.demo ? 1 : 0];
    if (!host.demo) return fundingConsent(title, description, fields, request.approval_deadline_utc, signal);
    const prepared = JSON.parse(request.prepared_json);
    const body = prepared.body ?? prepared.context.accept;
    const terms = body.payload.settlement;
    const offer = signetDemoOffer;
    const amount = body.payload.fill_amount ?? body.payload.amount;
    if (amount !== offer.purity || request.operation === "SIGN_SIGNET_TAKE" && prepared.quote_amount !== offer.bitcoin ||
        terms && (terms.first.amount !== offer.purity || terms.second.amount !== offer.bitcoin))
      throw Error("The demo order does not match the original agreement.");
    const summary: [string, string][] = [["Swap amount", offer.amount + " BTC1 for " + Number(offer.bitcoin).toLocaleString("en-US") + " sats"]];
    if (terms) {
      const counterpart = host.demo.role === "maker" ? terms.taker_pubkey : terms.maker_pubkey;
      const clock = new Intl.DateTimeFormat("en", {dateStyle: "medium", timeStyle: "short"});
      summary.push(["Counterparty wallet", counterpart.slice(0, 12)],
        ["BTC1 funding deadline", clock.format(Number(terms.deadlines.first_funding_utc) * 1000)],
        ["BTC funding deadline", clock.format(Number(terms.deadlines.second_funding_utc) * 1000)]);
    }
    return fundingConsent(title, description, summary, request.approval_deadline_utc, signal, fields, "View original order and detailed terms");
  }
  const approveAction: SignetOrderActionApproval = (request, signal) => {
    if (request.funds_authorized !== false || request.broadcast_authorized !== false) throw Error("invalid Signet consent");
    const kind = JSON.parse(request.prepared_json).body.message_type;
    const title = kind === "ORDER_UPDATE" ? "Sign Signet inventory update" : kind === "CANCEL" ? "Sign Signet Cancel" : "Sign Signet Denied";
    return fundingConsent(title, "Sign current local original only, not automatically. Cancel reservations and exchanges, refuse not to release stocks; READY and the funds still need to be independently approved. ",
      [["Wallet", request.wallet_id], ["Original order", request.order_id], ["TAKE", request.take_id ?? "Order control"], ["Exact proposal", request.prepared_json], ["Approval deadline (UTC seconds)", request.approval_deadline_utc]], request.approval_deadline_utc, signal);
  };
  const approveSend: SignetOrderSendApproval = (request, signal) => fundingConsent(({PUBLISH_SIGNET_ORDER: "Issue Signet Orders", SEND_SIGNET_TAKE: "Send Signet TAKE", SEND_SIGNET_ACCEPT: "Send Signet ACCEPT", PUBLISH_SIGNET_CONTROL: "Publish Signet Controls", SEND_SIGNET_REJECT: "Send Signet Rejected"})[request.operation],
    "Send the signed Signet message to the listed relays. A matching ACK only confirms relay receipt. Unknown outcomes are retained.", [["Wallet", request.wallet_id], ["Original order", request.order_id], ["Accurate delivery ID", request.event_id], ["Opponent.", request.peer_pubkey ?? "Public orders"], ["Receive mailbox", request.recipient_mailbox ?? "Public discovery"], ["relay", request.relay_urls.join("\n")], ["Original", request.inner_event_json]], request.approval_deadline_utc, signal);
  async function sendNegotiation(wallet: BrowserSignetWallet, kind: SignetNegotiationSummary["kind"], id: string,
    endpoints: readonly string[], approval: SignetOrderSendApproval, signal: AbortSignal) {
    if (kind === "order") return wallet.publishMakerOrder(id, endpoints, approval, signal);
    if (kind === "take") return wallet.sendTakerTake(id, endpoints, approval, signal);
    return wallet.sendMakerAccept(id, endpoints, approval, signal);
  }
  async function sendDemoNegotiation(wallet: BrowserSignetWallet, kind: SignetNegotiationSummary["kind"], signed: {
    session_nonce: string; event_json: string | null;
  }, endpoints: readonly string[], signal: AbortSignal, check: () => void) {
    const operation = {order: "PUBLISH_SIGNET_ORDER", take: "SEND_SIGNET_TAKE", accept: "SEND_SIGNET_ACCEPT"}[kind];
    try {
      await sendNegotiation(wallet, kind, signed.session_nonce, endpoints, (request, stop) => {
        check(); stop.throwIfAborted();
        return request.operation === operation && request.wallet_id === wallet.id &&
          request.session_nonce === signed.session_nonce && request.inner_event_json === signed.event_json &&
          request.funds_authorized === false && request.broadcast_authorized === false &&
          request.relay_urls.length === endpoints.length && request.relay_urls.every((url, i) => url === endpoints[i]);
      }, signal);
    } catch {check();}
    check(); await readRecord(wallet, check);
    status.textContent = demoSent ? {order: "Demo order published. You can copy its invite link.", take: "TAKE sent. Waiting for the maker.", accept: "Order accepted. Preparing the swap."}[kind] :
      "Delivery unconfirmed. The original message was signed. Review the signed message and its delivery records.";
  }
  list.onclick = () => action("Reading Local Signet Bargaining List...", async (wallet, _signal, check) => { await refresh(wallet, check); status.textContent = "Reads his encrypted records. "; });
  read.onclick = () => action("Authenticating original Signet and history...", (wallet, _signal, check) => readRecord(wallet, check));
  discover.onclick = () => action("Connecting to independentSignet play...", async (_wallet, _signal, check) => {
    const verifier = await host.loadVerifier() as MarketVerifier; check();
    try {
      if (host.demo) closeDiscovery();
      const next = BrowserOrderDiscovery.signet(urls(), verifier, {changed: showOrders}); discovery = next; next.start(); timer = setInterval(showOrders, 1000); showOrders();
      status.textContent = host.demo ? "Searching for an invitation order. " : "Local Signet has begun to discover. Please wait for a snapshot. ";
    } catch (error) {
      closeDiscovery();
      sources.textContent = "Could not start order discovery (" + (error instanceof Error ? error.message : String(error)) + ")";
      throw error;
    }
  }, false);
  stop.onclick = () => { interrupt(); clearSignatureFile(); clearControlFile(); clearRejectFile(); clearOrderFile(); clearTakeFile(); closeDiscovery(); update(); };
  function fillDemoTakeTiming(): void {
    const now = Math.floor(Date.now() / 1000);
    const time = {latest_first_funding_utc: now + demoFirstFundingSeconds,
      latest_second_funding_utc: now + 150 * 60, latest_reveal_utc: now + 159 * 60};
    takeExpiry.value = String(now + demoTakeLifetimeSeconds);
    for (const [key, value] of Object.entries(time)) input("take-" + key).value = String(value);
  }
  function fillDemoTake(): void {
    const offer = signetDemoOffer;
    fillDemoTakeTiming();
    takeFill.value = offer.amount;
    input("take-min_lock_gap").value = "3600";
    input("take-max_lock_gap").value = "14400";
    input("clock_uncertainty_seconds").value = "5";
    for (const chain of chains) {
      const risk = {min_confirmations: offer.fundingConfirmations[chain], min_chainwork_delta: offer.work, mtp_advance_seconds: "1800",
        mtp_lag_seconds: "7200", confirmation_budget_seconds: "900", observation_budget_seconds: "300",
        reorg_margin_seconds: "600", fee_bump_margin_seconds: "300", max_fee: offer.feeCap,
        min_net_amount: String(BigInt(offer[chain]) - BigInt(offer.feeCap)), min_cpfp_reserve: offer.reserve,
        required_observation: "confirmed-only"};
      for (const [key, value] of Object.entries(risk)) input(chain + "-" + key).value = value;
    }
  }
  signOrder.onclick = () => {
    if (host.demo && (side.value !== "SELL" || role.value !== "Initiator" || orderInputs.amount.value !== signetDemoOffer.amount ||
        orderInputs.minimum.value !== signetDemoOffer.amount || orderInputs.price.value !== signetDemoOffer.price)) {
      status.textContent = "Show fixed quotes. Other orders should be created at the full trading desk. ";
      return;
    }
    const expiry = orderInputs.expiry.value, now = BigInt(Math.floor(Date.now() / 1000));
    const valid = /^[1-9][0-9]{0,19}$/.test(expiry) && BigInt(expiry) > now && BigInt(expiry) <= now + 86400n;
    orderInputs.expiry.setCustomValidity(valid ? "" : `Please enter a Unix timestamp within the next 24 hours, for example ${now + 3600n} (about 1 hour later). `);
    if (!orderInputs.expiry.reportValidity()) return;
    action("Preparing Signet’s order...", async (wallet, signal, check) => {
      const draft = {side: side.value as "BUY" | "SELL", price: priceFraction(orderInputs.price.value), amount: decimalUnits(orderInputs.amount.value, 8), min_fill: decimalUnits(orderInputs.minimum.value, 8), expires_at: utc("order-expiry")};
      const endpoints = host.demo ? urls() : undefined;
      const id = nonce(); const signed = await wallet.stageMakerOrder(id, role.value as "Initiator" | "Participant", draft, (request, stop) => approve(request, stop, endpoints), signal); check();
      if (host.demo && signed.event_id) host.rememberDemoOrder?.(signed.event_id);
      await refresh(wallet, check, "order:" + id); await readRecord(wallet, check);
      if (endpoints) {await sendDemoNegotiation(wallet, "order", signed, endpoints, signal, check); return;}
      status.textContent = "Signet’s orders signed. Next click Send Current Signet Message, check and approve for release. ";
      status.tabIndex = -1;
      status.focus();
    });
  };
  signTake.onclick = () => action("Preparing Signet TAKE...", async (wallet, signal, check) => {
    if (host.demo) fillDemoTakeTiming();
    const selected = discovery!.select(chosen!.order_id), verifier = await host.loadVerifier(); check();
    const market = JSON.parse(verifier.public_signet_market_profile!());
    const constraints = {swap_versions: ["1"], template_ids: ["p2wsh-sha256-cltv-v1"], ...Object.fromEntries(takeFields.map(([n]) => [n, utc("take-" + n)])),
      risk: {policy_version: "test-v1", clock_uncertainty_seconds: utc("clock_uncertainty_seconds"), chains: chains.map(chain => ({chain_profile: market.profiles[chain].id,
        ...Object.fromEntries(riskFields.slice(0, 8).map(([n]) => [n, utc(chain + "-" + n)])), required_observation: input(chain + "-required_observation").value, require_replacement: (input(chain + "-require_replacement") as HTMLInputElement).checked}))},
      fees: chains.map(chain => ({chain_profile: market.profiles[chain].id, ...Object.fromEntries(riskFields.slice(8).map(([n]) => [n, utc(chain + "-" + n)]))}))};
    constraints.risk.chains.sort((a, b) => a.chain_profile < b.chain_profile ? -1 : 1);
    constraints.fees.sort((a, b) => a.chain_profile < b.chain_profile ? -1 : 1);
    const endpoints = host.demo ? urls() : undefined;
    if (host.demo && (await wallet.listNegotiations()).some(row => row.kind === "take" && row.order_id === selected.order_id))
      throw Error("This is a receipt. Please unlock the original wallet and check it. ");
    check();
    const id = nonce(); const signed = await wallet.stageTakerTake(id, selected.order_json, selected.controls_json, {observed_revision: selected.revision, fill_amount: decimalUnits(takeFill.value, 8), expires_at: utc("take-expiry"), constraints}, (request, stop) => approve(request, stop, endpoints), signal); check();
    await refresh(wallet, check, "take:" + id); await readRecord(wallet, check);
    if (endpoints) {await sendDemoNegotiation(wallet, "take", signed, endpoints, signal, check); return;}
    status.textContent = "Signet TAKE signed, not sent. ";
  });
  signAccept.onclick = () => action("Preparing local Signet for acceptance...", async (wallet, signal, check) => {
    const parent = current!.session_nonce, take = chosenTake!.inner_event_json, id = nonce();
    if (host.demo) input("accept-reservation").value =
      String(Math.min(Math.floor(Date.now() / 1000) + 300, Number(input("accept-first_funding_utc").value) - 1));
    const draft = {expires_at: utc("accept-expiry"), reservation_deadline: utc("accept-reservation"),
      ...Object.fromEntries(acceptFields.slice(2).map(([n]) => [n, utc("accept-" + n)]))} as Parameters<BrowserSignetWallet["stageMakerAccept"]>[3];
    const endpoints = host.demo ? urls() : undefined;
    const signed = await wallet.stageMakerAccept(parent, id, take, draft, (request, stop) => approve(request, stop, endpoints), signal);
    check(); await refresh(wallet, check, "accept:" + id); await readRecord(wallet, check);
    if (endpoints) {await sendDemoNegotiation(wallet, "accept", signed, endpoints, signal, check); return;}
    status.textContent = "Signet ACCEPT signed and reserved; not yet sent. ";
  });
  for (const [kind, button] of [["ORDER_UPDATE", signUpdate], ["CANCEL", signCancel]] as const) button.onclick = () => action("We’re preparing signaturet inventory control...", async (wallet, signal, check) => {
    const draft = kind === "ORDER_UPDATE" ? {message_type: kind, expires_at: utc("control-expiry")} : {message_type: kind, expires_at: utc("control-expiry"), reason_code: controlReason.value};
    const value = await wallet.stageMakerControl(current!.session_nonce, nonce(), draft, approveAction, signal); check();
    await readRecord(wallet, check, value.session_nonce); status.textContent = "Signet control signed, reservation reserved, not published. ";
  });
  signReject.onclick = () => action("Preparing Signet to refuse...", async (wallet, signal, check) => {
    const value = await wallet.stageMakerReject(current!.session_nonce, nonce(), chosenTake!.inner_event_json,
      {reason_code: rejectReason.value, expires_at: utc("reject-expiry")}, approveAction, signal); check();
    await readRecord(wallet, check, value.session_nonce); status.textContent = "Signet refused to sign, inventory remained unchanged and had not been sent. ";
  });
  readAction.onclick = () => action("Authenticating Signet to control or reject history...", (wallet, _signal, check) => readRecord(wallet, check));
  sendAction.onclick = () => action("Sending Signet control or rejecting independently...", async (wallet, signal, check) => {
    const value = currentAction!, endpoints = urls();
    const result = "sequence" in value ? await wallet.publishMakerControl(value.session_nonce, endpoints, approveSend, signal) : await wallet.sendMakerReject(value.session_nonce, endpoints, approveSend, signal);
    check(); await readRecord(wallet, check, value.session_nonce); status.textContent = result ? "Relay exact ACK: " + result.accepted + "; not a trade or settlement. " : "Declined sending; the original is kept. ";
  });
  send.onclick = () => action("Sending original signaturet independently...", async (wallet, signal, check) => {
    const row = current!, endpoints = urls();
    const result = await sendNegotiation(wallet, row.kind, row.session_nonce, endpoints, approveSend, signal);
    check(); await readRecord(wallet, check);
    if (result) {
      const states = {accepted: "This time it’s accepted.", already_acknowledged: "Previously accepted", rejected: "Rejected", unknown: "The results are unknown."};
      status.textContent = `Message Send Result ${result.accepted}/${result.outcomes.length} Relay confirmed receiving. ` +
        result.outcomes.map(outcome => outcome.relay_url + " " + states[outcome.status]).join(" / ");
      status.tabIndex = -1;
      status.focus();
    } else status.textContent = "Declined sending; the original is kept. ";
  });
  receive.onclick = () => action("Authentication of Signet’s private receipt...", async (wallet, signal, check) => {
    const row = current!, options = host.demo ? {signal, timeout_ms: 10_000} : {signal};
    for (const url of urls()) {
      check();
      if (row.kind === "order") await wallet.receiveMakerTakes(row.session_nonce, url, options);
      else await wallet.receiveTakerReplies(row.session_nonce, url, options);
    }
    check(); mailboxFailed = false; await readRecord(wallet, check); status.textContent = "Incoming certified; Not accepted or bound. ";
  });
  async function pollDemoInbox() {
    const wallet = host.wallet(), row = current;
    if (!wallet || wallet.recoveryOnly || host.busy() || panel.hidden || mailboxPoll ||
        performance.now() < nextMailboxPoll || !demoSent || row?.status !== "signed" ||
        row.kind === "accept" || row.bound || replies?.messages.some(message => message.message_type !== "TAKE") ||
        inbox.querySelector("button")) return;
    const poll = new AbortController(), generation = epoch;
    mailboxPoll = poll;
    const fresh = () => !poll.signal.aborted && current === row && epoch === generation && host.wallet() === wallet && !host.busy();
    try {
      const relay = urls()[0], options = {signal: poll.signal, timeout_ms: 10_000};
      const result = row.kind === "order" ? await wallet.receiveMakerTakes(row.session_nonce, relay, options) :
        await wallet.receiveTakerReplies(row.session_nonce, relay, options);
      const found = result.changed || !replies || chosenTake && Number(input("accept-expiry").value) <= Date.now() / 1000
        ? await wallet.getNegotiationInbox(row.kind === "order" ? "maker" : "taker", row.session_nonce) : undefined;
      if (!fresh()) return;
      mailboxFailed = false;
      if (found) showInbox(found);
      update();
    } catch {
      if (!fresh()) return;
      mailboxFailed = true;
      update();
    } finally {
      nextMailboxPoll = performance.now() + 3000;
      mailboxPoll = undefined;
    }
  }
  bind.onclick = () => action("Checking Signet binding...", async (wallet, signal, check) => {
    const row = current!, message = replies!.messages[0]; await wallet.bindTakerAccept(row.session_nonce, message.inner_event_json, approve, signal); check();
    await refresh(wallet, check); await readRecord(wallet, check); status.textContent = "Signet ACCEPT has been bound and is not yet registered for watch or authorized funds. ";
  });
  recover.onclick = () => {
    if (recover.disabled || host.busy()) return;
    recoveryRunning = true;
    action("Verifying original ACCEPT signature file...", async (wallet, signal, check) => {
      const selected = current!, original = loadedAccept!, file = signatureFile.files?.[0], preferred = "accept:" + selected.session_nonce;
      const reload = async () => {check(); await refresh(wallet, check, preferred); await readRecord(wallet, check);};
      try {
        if (!file || signatureFile.files?.length !== 1 || file.size === 0 || file.size > 524288 ||
            selected.kind !== "accept" || original.format !== "purity-signet-maker-accept-v1" || original.status !== "prepared") throw Error("missing original ACCEPT signature file");
        const reading = file.arrayBuffer();
        const data = await new Promise<ArrayBuffer>((resolve, reject) => {
          const cancel = () => {signal.removeEventListener("abort", cancel); reject(signal.reason);};
          signal.addEventListener("abort", cancel, {once: true});
          if (signal.aborted) cancel();
          reading.then(value => {
            signal.removeEventListener("abort", cancel);
            if (signal.aborted) {new Uint8Array(value).fill(0); return;}
            resolve(value);
          }, error => {signal.removeEventListener("abort", cancel); reject(error);});
        });
        const buffer = new Uint8Array(data); let raw: string;
        try {raw = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(buffer);} finally {buffer.fill(0);}
        check(); if (signatureFile.files?.[0] !== file || raw.length > 524288) throw Error("original ACCEPT signature file changed");
        const approveRecovery: SignetAcceptSignatureRecoveryApproval = async (q, stop) => {
          check();
          const verified = JSON.parse(q.candidate_json), context = JSON.parse(verified.context_json), event = context.accept, p = event.payload, terms = p.settlement;
          if (q.operation !== "RECOVER_SIGNET_ACCEPT_SIGNATURE" || q.wallet_id !== wallet.id || q.session_nonce !== selected.session_nonce || q.order_nonce !== original.order_nonce ||
              q.original_record_json !== canonicalJson(original) || q.recovery_only !== wallet.recoveryOnly || q.signature_time !== "not_proved" || q.prior_propagation_possible !== true ||
              q.adoption_clock !== "approved_at_utc" || ["funds_authorized", "broadcast_authorized", "secret_exposure_authorized", "recovery_reactivated", "inventory_release_authorized", "receipt_authorized"].some(k => q[k as keyof typeof q] !== false) ||
              verified.event_json !== raw || verified.ledger_before_json !== original.ledger_before_json || verified.evaluated_at_utc !== original.created_at_utc || signatureFile.files?.[0] !== file) throw Error("invalid original ACCEPT evidence approval");
          const chain = (leg: typeof terms.first) => leg.chain_profile === context.order.payload.context.base_chain_profile ? chainName.purity : chainName.bitcoin;
          const yes = await fundingConsent("Save the original ACCEPT signature evidence", "Keep verified original signatures only on this machine, re-establish the original agreed appointment and do not sign, read or send. The original signature date was not proven and could have been disseminated earlier; The original deadline is maintained against the funding door, and read-only copies are not activated. ", [
            ["Personal wallet/mode", wallet.id + (wallet.recoveryOnly ? " / Read-only restored copy" : " / Activity Wallet")],
            ["Original order direction/maker role", context.order.payload.side + " / " + (context.order.payload.initiator_party === "maker" ? "Initiator" : "Participant")],
            ["Quantity (BTC1 minimum unit)/price (sat/BTC1)", p.fill_amount + " / " + p.price.N + "/" + p.price.D],
            ["First leg: chain/value (minimal unit)/refund lock (MTP seconds)", chain(terms.first) + " / " + terms.first.amount + " / " + terms.first.refund_locktime],
            ["Second leg: chain/value (minimal unit)/refund lock (MTP seconds)", chain(terms.second) + " / " + terms.second.amount + " / " + terms.second.refund_locktime],
            ["Deadline for original intent to create/approval (UTC seconds, no proof of signing time)", original.created_at_utc + " / " + original.approval_deadline_utc],
            ["This time, the clock is adopted.", "This UTC approval is recorded independently without change to the original deadline."], ["Deadline for this saved authorization (UTC seconds)", q.approval_deadline_utc],
            ["Original order/ TAKE", p.order_id + " / " + p.take_id], ["Original exchange/contract summary", p.trade_id + " / " + p.agreement_id], ["Original Event ID", verified.event_id],
          ], q.approval_deadline_utc, stop);
          check(); if (signatureFile.files?.[0] !== file) throw Error("original ACCEPT signature file changed"); return yes;
        };
        const result = await wallet.recoverMakerAcceptSignature(selected.session_nonce, raw, approveRecovery, signal);
        await reload(); status.textContent = result ? "Encrypted retention of the original ACCEPT signature evidence; The original signature date was not proven and could have been disseminated earlier. No dispatch or contribution, original deadline maintained with door ban. " : "Declined to save; the original unknown intent is kept. ";
      } catch (error) {
        try {await reload();} catch {if (!signal.aborted) clearRecord(); recoveryNeedsRead = true;}
        throw error;
      } finally {clearSignatureFile(); recoveryRunning = false; update();}
    });
  };
  recoverStop.onclick = () => {interrupt(); clearSignatureFile(); recoveryNeedsRead = true; status.textContent = "Canceled the original ACCEPT verification. Read the saved records again. Unknown outcomes are never retried automatically."; update();};
  recoverControl.onclick = () => {
    if (recoverControl.disabled || host.busy()) return;
    controlRecoveryRunning = true;
    action("Verifying original order control signature file...", async (wallet, signal, check) => {
      const selected = current!, original = currentAction!, file = controlSignatureFile.files?.[0], preferred = "order:" + selected.session_nonce;
      const reload = async () => {check(); await refresh(wallet, check, preferred); await readRecord(wallet, check, original.session_nonce);};
      try {
        if (!file || controlSignatureFile.files?.length !== 1 || file.size === 0 || file.size > 524288 ||
            selected.kind !== "order" || original.format !== "purity-signet-maker-control-v1" || original.status !== "prepared") throw Error("missing original control signature file");
        const reading = file.arrayBuffer();
        const data = await new Promise<ArrayBuffer>((resolve, reject) => {
          const cancel = () => {signal.removeEventListener("abort", cancel); reject(signal.reason);};
          signal.addEventListener("abort", cancel, {once: true});
          if (signal.aborted) cancel();
          reading.then(value => {
            signal.removeEventListener("abort", cancel);
            if (signal.aborted) {new Uint8Array(value).fill(0); return;}
            resolve(value);
          }, error => {signal.removeEventListener("abort", cancel); reject(error);});
        });
        const buffer = new Uint8Array(data); let raw: string;
        try {raw = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(buffer);} finally {buffer.fill(0);}
        check(); if (controlSignatureFile.files?.[0] !== file || raw.length > 524288) throw Error("original control signature file changed");
        const approveRecovery: SignetControlSignatureRecoveryApproval = async (q, stop) => {
          check();
          const verified = JSON.parse(q.candidate_json), event = JSON.parse(verified.event_json), p = event.payload,
            before = JSON.parse(original.ledger_before_json), order = JSON.parse(before.order_json), kind = JSON.parse(original.prepared_json).body.message_type;
          if (q.operation !== "RECOVER_SIGNET_CONTROL_SIGNATURE" || q.message_type !== kind || !["ORDER_UPDATE", "CANCEL"].includes(kind) ||
              q.wallet_id !== wallet.id || q.session_nonce !== original.session_nonce || q.order_nonce !== selected.session_nonce ||
              q.original_record_json !== canonicalJson(original) || q.recovery_only !== wallet.recoveryOnly || q.signature_time !== "not_proved" || q.prior_propagation_possible !== true ||
              q.adoption_clock !== "approved_at_utc" || ["funds_authorized", "broadcast_authorized", "secret_exposure_authorized", "recovery_reactivated", "inventory_release_authorized", "receipt_authorized"].some(k => q[k as keyof typeof q] !== false) ||
              verified.event_json !== raw || verified.ledger_before_json !== original.ledger_before_json || verified.evaluated_at_utc !== original.created_at_utc ||
              event.message_type !== kind || event.author_pubkey !== order.author_pubkey || p.order_id !== order.event_id || p.revision !== original.sequence ||
              controlSignatureFile.files?.[0] !== file) throw Error("invalid original control evidence approval");
          const yes = await fundingConsent("Save proof of original order control signature", "Keep verified original signatures and records of control only in this machine, without re-signing, reading chains, sending or financing. The original signature date was not proven and could have been disseminated earlier; The original period, appointment and exchange of reservations, cancellation is not a refund. Read-only restored copy will not activate it. ", [
            ["Personal wallet/mode", wallet.id + (wallet.recoveryOnly ? " / Read-only restored copy" : " / Activity Wallet")],
            ["Original control/revision", kind + " / " + original.sequence], ["Original effect", kind === "CANCEL" ? "Stop New Accept; Keep the original appointment and exchange, not representing a refund" : "Sync Original Inventory; No new appointments or releases"],
            ["Original order direction/maker role", order.payload.side + " / " + (order.payload.initiator_party === "maker" ? "Initiator" : "Participant")],
            ["Original surplus/scheduled/available account (BTC1 smallest unit)", before.remaining_amount + " / " + before.reserved_amount + " / " + before.available_amount],
            ["Original price sat/BTC1", order.payload.price.N + "/" + order.payload.price.D],
            ["Original control expired/order expired (UTC seconds)", event.expires_at + " / " + order.expires_at],
            ["Deadline for original intent to create/approval (UTC seconds, no proof of signing time)", original.created_at_utc + " / " + original.approval_deadline_utc],
            ["This time, the clock is adopted.", "This UTC approval is recorded independently without change to the original deadline."], ["Deadline for this saved authorization (UTC seconds)", q.approval_deadline_utc],
            ["Reason for cancellation", kind === "CANCEL" ? p.reason_code : "Not applicable"], ["Original orders/forwards", p.order_id + " / " + p.previous_update_id], ["Original Event ID", verified.event_id],
          ], q.approval_deadline_utc, stop);
          check(); if (controlSignatureFile.files?.[0] !== file) throw Error("original control signature file changed"); return yes;
        };
        const result = await wallet.recoverMakerControlSignature(original.session_nonce, raw, approveRecovery, signal);
        await reload(); status.textContent = result ? "Encrypted retention of original order control signature evidence; The original signature date was not proven and could have been disseminated earlier. No dispatch or contribution, original deadline maintained with door ban. " : "Declined to save; the original unknown intent is kept. ";
      } catch (error) {
        try {await reload();} catch {if (!signal.aborted) clearRecord(); controlRecoveryNeedsRead = true;}
        throw error;
      } finally {clearControlFile(); controlRecoveryRunning = false; update();}
    });
  };
  controlRecoverStop.onclick = () => {interrupt(); clearControlFile(); controlRecoveryNeedsRead = true; status.textContent = "The original order was cancelled and the control check is pending. Please read the persistent record again; Unknown does not automatically retry. "; update();};
  recoverReject.onclick = () => {
    if (recoverReject.disabled || host.busy()) return;
    rejectRecoveryRunning = true;
    action("Verifying original refusal to sign file...", async (wallet, signal, check) => {
      const selected = current!, original = currentAction!, file = rejectSignatureFile.files?.[0], preferred = "order:" + selected.session_nonce;
      const reload = async () => {check(); await refresh(wallet, check, preferred); await readRecord(wallet, check, original.session_nonce);};
      try {
        if (!file || rejectSignatureFile.files?.length !== 1 || file.size === 0 || file.size > 524288 ||
            selected.kind !== "order" || original.format !== "purity-signet-maker-reject-v1" || original.status !== "prepared") throw Error("missing original reject signature file");
        const reading = file.arrayBuffer();
        const data = await new Promise<ArrayBuffer>((resolve, reject) => {
          const cancel = () => {signal.removeEventListener("abort", cancel); reject(signal.reason);};
          signal.addEventListener("abort", cancel, {once: true});
          if (signal.aborted) cancel();
          reading.then(value => {
            signal.removeEventListener("abort", cancel);
            if (signal.aborted) {new Uint8Array(value).fill(0); return;}
            resolve(value);
          }, error => {signal.removeEventListener("abort", cancel); reject(error);});
        });
        const buffer = new Uint8Array(data); let raw: string;
        try {raw = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(buffer);} finally {buffer.fill(0);}
        check(); if (rejectSignatureFile.files?.[0] !== file || raw.length > 524288) throw Error("original reject signature file changed");
        const approveRecovery: SignetRejectSignatureRecoveryApproval = async (q, stop) => {
          check();
          const verified = JSON.parse(q.candidate_json), event = JSON.parse(verified.event_json), p = event.payload,
            before = JSON.parse(original.ledger_before_json), order = JSON.parse(before.order_json), take = JSON.parse(original.take_json);
          if (q.operation !== "RECOVER_SIGNET_REJECT_SIGNATURE" ||
              q.wallet_id !== wallet.id || q.session_nonce !== original.session_nonce || q.order_nonce !== selected.session_nonce ||
              q.original_record_json !== canonicalJson(original) || q.recovery_only !== wallet.recoveryOnly || q.signature_time !== "not_proved" || q.prior_propagation_possible !== true ||
              q.adoption_clock !== "approved_at_utc" || ["funds_authorized", "broadcast_authorized", "secret_exposure_authorized", "recovery_reactivated", "inventory_release_authorized", "receipt_authorized"].some(k => q[k as keyof typeof q] !== false) ||
              verified.event_json !== raw || verified.ledger_before_json !== original.ledger_before_json || verified.evaluated_at_utc !== original.created_at_utc || verified.inventory_changed !== false ||
              event.message_type !== "REJECT" || event.author_pubkey !== order.author_pubkey || p.order_id !== order.event_id || p.take_id !== take.event_id ||
              verified.take_id !== take.event_id || rejectSignatureFile.files?.[0] !== file) throw Error("invalid original reject evidence approval");
          const ledger = await wallet.getMakerLedger(selected.session_nonce); check();
          if (!ledger) throw Error("missing current Signet inventory");
          const latest = JSON.parse(ledger.ledger_json);
          const yes = await fundingConsent("Save evidence of original refusal to sign", "Retain verified refusals to sign only on this machine, without re-signing, reading chains, sending or financing, not writing in or rolling back inventory. The original signature date was not proven and could have been disseminated earlier; The original period and other exchanges of reservations. Read-only restored copy will not activate it. ", [
            ["Personal wallet/mode", wallet.id + (wallet.recoveryOnly ? " / Read-only restored copy" : " / Activity Wallet")],
            ["Original decision/cause", "REJECT / " + p.reason_code], ["Old TAKE", p.take_id],
            ["Original order direction/maker role", order.payload.side + " / " + (order.payload.initiator_party === "maker" ? "Initiator" : "Participant")],
            ["Original prefix left/scheduled/available account (BTC1 smallest unit)", before.remaining_amount + " / " + before.reserved_amount + " / " + before.available_amount],
            ["Current surplus/Appointed/ Available Accounts (BTC1 smallest unit)", latest.remaining_amount + " / " + latest.reserved_amount + " / " + latest.available_amount],
            ["Original price sat/BTC1", order.payload.price.N + "/" + order.payload.price.D],
            ["Original rejection due/due order (UTC seconds)", event.expires_at + " / " + order.expires_at],
            ["Deadline for original intent to create/approval (UTC seconds, no proof of signing time)", original.created_at_utc + " / " + original.approval_deadline_utc],
            ["This time, the clock is adopted.", "This UTC approval is recorded independently without change to the original deadline."], ["Deadline for this saved authorization (UTC seconds)", q.approval_deadline_utc],
            ["Original order", p.order_id], ["Original Event ID", verified.event_id],
          ], q.approval_deadline_utc, stop);
          check(); if (rejectSignatureFile.files?.[0] !== file) throw Error("original reject signature file changed"); return yes;
        };
        const result = await wallet.recoverMakerRejectSignature(original.session_nonce, raw, approveRecovery, signal);
        await reload(); status.textContent = result ? "Encrypted retention of original evidence of refusal to sign; The original signature date was not proven and could have been disseminated earlier. No dispatch or contribution, original deadline maintained with door ban. " : "Declined to save; the original unknown intent is kept. ";
      } catch (error) {
        try {await reload();} catch {if (!signal.aborted) clearRecord(); rejectRecoveryNeedsRead = true;}
        throw error;
      } finally {clearRejectFile(); rejectRecoveryRunning = false; update();}
    });
  };
  rejectRecoverStop.onclick = () => {interrupt(); clearRejectFile(); rejectRecoveryNeedsRead = true; status.textContent = "The original denial of clearance is cancelled. Please reread the durable record; Unknown does not automatically retry. "; update();};
  recoverOrder.onclick = () => {
    if (recoverOrder.disabled || host.busy()) return;
    orderRecoveryRunning = true;
    action("Verifying original ORDER signature file...", async (wallet, signal, check) => {
      const selected = current!, original = loadedOrder!, file = orderSignatureFile.files?.[0], preferred = "order:" + selected.session_nonce;
      const reload = async () => {check(); await refresh(wallet, check, preferred); await readRecord(wallet, check);};
      try {
        if (!file || orderSignatureFile.files?.length !== 1 || file.size === 0 || file.size > 524288 ||
            selected.kind !== "order" || original.format !== "purity-signet-maker-order-v1" || original.status !== "prepared") throw Error("missing original ORDER signature file");
        const reading = file.arrayBuffer();
        const data = await new Promise<ArrayBuffer>((resolve, reject) => {
          const cancel = () => {signal.removeEventListener("abort", cancel); reject(signal.reason);};
          signal.addEventListener("abort", cancel, {once: true});
          if (signal.aborted) cancel();
          reading.then(value => {
            signal.removeEventListener("abort", cancel);
            if (signal.aborted) {new Uint8Array(value).fill(0); return;}
            resolve(value);
          }, error => {signal.removeEventListener("abort", cancel); reject(error);});
        });
        const buffer = new Uint8Array(data); let raw: string;
        try {raw = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(buffer);} finally {buffer.fill(0);}
        check(); if (orderSignatureFile.files?.[0] !== file || raw.length > 524288) throw Error("original ORDER signature file changed");
        const approveRecovery: SignetOrderSignatureRecoveryApproval = async (q, stop) => {
          check();
          const verified = JSON.parse(q.candidate_json), event = JSON.parse(verified.event_json), p = event.payload,
            prepared = JSON.parse(original.prepared_json), unsigned = {...event};
          delete unsigned.event_id; delete unsigned.signature;
          if (q.operation !== "RECOVER_SIGNET_ORDER_SIGNATURE" || q.wallet_id !== wallet.id || q.session_nonce !== selected.session_nonce ||
              q.original_record_json !== canonicalJson(original) || q.recovery_only !== wallet.recoveryOnly || q.signature_time !== "not_proved" || q.prior_propagation_possible !== true ||
              q.adoption_clock !== "approved_at_utc" || ["funds_authorized", "broadcast_authorized", "secret_exposure_authorized", "recovery_reactivated", "inventory_release_authorized", "receipt_authorized"].some(k => q[k as keyof typeof q] !== false) ||
              verified.format !== "purity-signet-order-signature-recovery-v1" || verified.event_id !== event.event_id ||
              verified.event_json !== raw || verified.evaluated_at_utc !== prepared.body.created_at || verified.inventory_changed !== false ||
              event.message_type !== "ORDER" || canonicalJson(unsigned) !== canonicalJson(prepared.body) || orderSignatureFile.files?.[0] !== file) throw Error("invalid original ORDER evidence approval");
          const yes = await fundingConsent("Save proof of original order signature", "Keep verified original order signatures only on this machine, without re-signing, reading chains, sending or financing, without creating or rewriting inventories. The original signature date was not proven and could have been disseminated earlier; The original deadline is maintained with the independent release door ban, which does not activate a read-only copy. ", [
            ["Personal wallet/mode", wallet.id + (wallet.recoveryOnly ? " / Read-only restored copy" : " / Activity Wallet")],
            ["Original order direction/maker role", p.side + " / " + original.role],
            ["Original number/minimum transaction (BTC1 minimum unit)", p.amount + " / " + p.min_fill], ["Original price sat/BTC1", p.price.N + "/" + p.price.D],
            ["Number of original quotations (sat)/filling steps (BTC1 smallest units)", prepared.quote_amount + " / " + prepared.fill_step],
            ["Original order due (UTC seconds)", event.expires_at],
            ["Deadline for original intent to create/approval (UTC seconds, no proof of signing time)", prepared.body.created_at + " / " + original.approval_deadline_utc],
            ["This time, the clock is adopted.", "This UTC approval is recorded independently without change to the original deadline."], ["Deadline for this saved authorization (UTC seconds)", q.approval_deadline_utc],
            ["Original Event ID", verified.event_id], ["Original Network Context", event.network_context],
          ], q.approval_deadline_utc, stop);
          check(); if (orderSignatureFile.files?.[0] !== file) throw Error("original ORDER signature file changed"); return yes;
        };
        const result = await wallet.recoverMakerOrderSignature(selected.session_nonce, raw, approveRecovery, signal);
        await reload(); status.textContent = result ? "The original order signature evidence is encrypted; The original signature date was not proven and could have been disseminated earlier. No dispatch or contribution, original deadline maintained with door ban. " : "Declined to save; the original unknown intent is kept. ";
      } catch (error) {
        try {await reload();} catch {if (!signal.aborted) clearRecord(); orderRecoveryNeedsRead = true;}
        throw error;
      } finally {clearOrderFile(); orderRecoveryRunning = false; update();}
    });
  };
  orderRecoverStop.onclick = () => {interrupt(); clearOrderFile(); orderRecoveryNeedsRead = true; status.textContent = "Canceled the original ORDER verification. Read the saved records again. Unknown outcomes are never retried automatically."; update();};
  recoverTake.onclick = () => {
    if (recoverTake.disabled || host.busy()) return;
    takeRecoveryRunning = true;
    action("Verifying original TAKE signature file...", async (wallet, signal, check) => {
      const selected = current!, original = loadedTake!, file = takeSignatureFile.files?.[0], preferred = "take:" + selected.session_nonce;
      const reload = async () => {check(); await refresh(wallet, check, preferred); await readRecord(wallet, check);};
      try {
        if (!file || takeSignatureFile.files?.length !== 1 || file.size === 0 || file.size > 524288 ||
            selected.kind !== "take" || original.format !== "purity-signet-taker-take-v1" || original.status !== "prepared") throw Error("missing original TAKE signature file");
        const reading = file.arrayBuffer();
        const data = await new Promise<ArrayBuffer>((resolve, reject) => {
          const cancel = () => {signal.removeEventListener("abort", cancel); reject(signal.reason);};
          signal.addEventListener("abort", cancel, {once: true});
          if (signal.aborted) cancel();
          reading.then(value => {
            signal.removeEventListener("abort", cancel);
            if (signal.aborted) {new Uint8Array(value).fill(0); return;}
            resolve(value);
          }, error => {signal.removeEventListener("abort", cancel); reject(error);});
        });
        const buffer = new Uint8Array(data); let raw: string;
        try {raw = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(buffer);} finally {buffer.fill(0);}
        check(); if (takeSignatureFile.files?.[0] !== file || raw.length > 524288) throw Error("original TAKE signature file changed");
        const approveRecovery: SignetTakeSignatureRecoveryApproval = async (q, stop) => {
          check();
          const verified = JSON.parse(q.candidate_json), event = JSON.parse(verified.event_json), p = event.payload,
            prepared = JSON.parse(original.prepared_json), order = JSON.parse(original.order_json), unsigned = {...event};
          delete unsigned.event_id; delete unsigned.signature;
          if (q.operation !== "RECOVER_SIGNET_TAKE_SIGNATURE" || q.wallet_id !== wallet.id || q.session_nonce !== selected.session_nonce ||
              q.original_record_json !== canonicalJson(original) || q.recovery_only !== wallet.recoveryOnly || q.signature_time !== "not_proved" || q.prior_propagation_possible !== true ||
              q.adoption_clock !== "approved_at_utc" || ["funds_authorized", "broadcast_authorized", "secret_exposure_authorized", "recovery_reactivated", "inventory_release_authorized", "receipt_authorized"].some(k => q[k as keyof typeof q] !== false) ||
              verified.format !== "purity-signet-take-signature-recovery-v1" || verified.event_id !== event.event_id ||
              verified.event_json !== raw || verified.evaluated_at_utc !== prepared.body.created_at || verified.inventory_changed !== false ||
              event.message_type !== "TAKE" || canonicalJson(unsigned) !== canonicalJson(prepared.body) || takeSignatureFile.files?.[0] !== file) throw Error("invalid original TAKE evidence approval");
          const yes = await fundingConsent("Save original TAKE signature evidence", "Keep verified original TAKE signatures only in this machine, without re-signing, reading chains, sending or financing, without binding ACCEPT, registering watch or writing inventory. The original signature date was not proven and could have been disseminated earlier; The proposal does not represent acceptance or a deal, the original deadline is maintained with an independent sending/locking door ban and the read-only copy recovery will not activate. ", [
            ["Personal wallet/mode", wallet.id + (wallet.recoveryOnly ? " / Read-only restored copy" : " / Activity Wallet")],
            ["Original order direction/taker role", order.payload.side + " / " + (order.payload.initiator_party === "taker" ? "Initiator" : "Participant")],
            ["Number of transactions (BTC1 minimum unit)/Quantity of quotations (sat)", p.base_amount + " / " + p.quote_amount],
            ["Original price (sat/BTC1)/observation revision", order.payload.price.N + "/" + order.payload.price.D + " / " + p.observed_revision],
            ["Original TAKE due/expired original order (UTC seconds)", event.expires_at + " / " + order.expires_at],
            ["Original constraints (refund lock differential/cut-off UTC/bichain risk/cost/version)", canonicalJson(p.constraints)],
            ["Deadline for original intent to create/approval (UTC seconds, no proof of signing time)", prepared.body.created_at + " / " + original.approval_deadline_utc],
            ["This time, the clock is adopted.", "This UTC approval is recorded independently without change to the original deadline."], ["Deadline for this saved authorization (UTC seconds)", q.approval_deadline_utc],
            ["Original Event ID", verified.event_id], ["Original Network Context", event.network_context],
          ], q.approval_deadline_utc, stop);
          check(); if (takeSignatureFile.files?.[0] !== file) throw Error("original TAKE signature file changed"); return yes;
        };
        const result = await wallet.recoverTakerTakeSignature(selected.session_nonce, raw, approveRecovery, signal);
        await reload(); status.textContent = result ? "Encrypted retention of original TAKE signature evidence; The original signature date was not proven and could have been disseminated earlier. No dispatch or contribution, original deadline maintained with door ban. " : "Declined to save; the original unknown intent is kept. ";
      } catch (error) {
        try {await reload();} catch {if (!signal.aborted) clearRecord(); takeRecoveryNeedsRead = true;}
        throw error;
      } finally {clearTakeFile(); takeRecoveryRunning = false; update();}
    });
  };
  takeRecoverStop.onclick = () => {interrupt(); clearTakeFile(); takeRecoveryNeedsRead = true; status.textContent = "The original TAKE check is cancelled. Please read the persistent record again; Unknown does not automatically retry. "; update();};
  watch.onclick = () => action("Registering original Signet exchange observation...", async (wallet, signal, check) => {
    const row = current!, original = JSON.parse(context as string);
    try {
      await host.withReaders(signal, (readers, stop) => wallet.installSwapWatch(row.session_nonce, original, readers, stop));
    } catch (error) {
      check();
      if (typeof error !== "string" && !(error instanceof Error)) throw error;
      if (host.demo && error instanceof Error && error.message === "stale Signet tip") {
        status.textContent = "The chain time is beyond the scope of this operation. Try again after the chain is updated. ";
        return;
      }
      const reason = typeof error === "string" ? error :
        error.cause instanceof Error ? error.message + " (" + error.cause.message + ")" : error.message;
      status.textContent = "Signet observation registration is not complete. Read the persistent record and check it. Reason:" + reason + staleTipHint(error);
      return;
    }
    check();
    status.textContent = "Signet’s original exchangewatch registered.; Not signed READY or execution fund operation. ";
  });
  sessions.onchange = () => { interrupt(); clearRecord(); update(); };
  actions.onchange = () => { interrupt(); clearSignatureFile(); clearOrderFile(); clearTakeFile(); clearAction(); update(); };
  for (const name of ["input", "change"]) panel.addEventListener(name, event => {
    if (event.target === sessions || event.target === actions) return;
    if (event.target === signatureFile) {
      const file = signatureFile.files?.[0]; if (file === lastSignatureFile) {update(); return;}
      interrupt(); clearControlFile(); clearRejectFile(); clearOrderFile(); clearTakeFile(); lastSignatureFile = file;
    } else if (event.target === controlSignatureFile) {
      const file = controlSignatureFile.files?.[0]; if (file === lastControlFile) {update(); return;}
      interrupt(); clearSignatureFile(); clearRejectFile(); clearOrderFile(); clearTakeFile(); lastControlFile = file;
    } else if (event.target === rejectSignatureFile) {
      const file = rejectSignatureFile.files?.[0]; if (file === lastRejectFile) {update(); return;}
      interrupt(); clearSignatureFile(); clearControlFile(); clearOrderFile(); clearTakeFile(); lastRejectFile = file;
    } else if (event.target === orderSignatureFile) {
      const file = orderSignatureFile.files?.[0]; if (file === lastOrderFile) {update(); return;}
      interrupt(); clearSignatureFile(); clearControlFile(); clearRejectFile(); clearTakeFile(); lastOrderFile = file;
    } else if (event.target === takeSignatureFile) {
      const file = takeSignatureFile.files?.[0]; if (file === lastTakeFile) {update(); return;}
      interrupt(); clearSignatureFile(); clearControlFile(); clearRejectFile(); clearOrderFile(); lastTakeFile = file;
    } else {interrupt(); clearSignatureFile(); clearControlFile(); clearRejectFile(); clearOrderFile(); clearTakeFile();}
    if (event.target === relays) closeDiscovery(); update();
  });
  for (const event of ["input", "submit"]) document.getElementById("signet-observation-settings")!.addEventListener(event, () => {interrupt(); clearSignatureFile(); clearControlFile(); clearRejectFile(); clearOrderFile(); clearTakeFile(); update();});
  const demoMailboxTimer = host.demo ? window.setInterval(() => void pollDemoInbox(), 1000) : undefined;
  window.addEventListener("pagehide", () => { clearInterval(demoMailboxTimer); interrupt(); clearSignatureFile(); clearControlFile(); clearRejectFile(); clearOrderFile(); clearTakeFile(); closeDiscovery(); });
  update(); return {update, relay: () => urls()[0], openDemoOrder(row?: SignetNegotiationSummary) {
    if (!row) {
      if (host.demo?.role === "taker" && host.demo.order && !discovery && !host.busy()) discover.click();
      return;
    }
    const key = row.kind + ":" + row.session_nonce;
    if (current?.kind === row.kind && current.session_nonce === row.session_nonce) return;
    action("Reading consultation records for this presentation...", async (wallet, _signal, check) => {
      await refresh(wallet, check, key);
      await readRecord(wallet, check);
    });
  }};
}
