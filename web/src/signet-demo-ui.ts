import {chainNames, signetChainNames} from "./chain-display.js";
import {matchesSignetDemoOrder, parseSignetDemo, signetDemoOffer as offer, signetDemoReadyExpiry, signetDemoStage, type SignetDemo} from "./signet-demo-state.js";
import type {SignetReaderSession} from "./signet-observation-ui.js";
import type {BrowserSignetWallet, SignetNegotiationSummary, SignetSwapWatch} from "./signet-wallet-vault.js";
import type {SignetWatchLeg} from "./signet-watch.js";

type Leg = "first" | "second";
type DemoTerms = {
  risk: {clock_uncertainty_seconds: string; chains: {chain_profile: string; min_confirmations: string}[]};
  deadlines: {first_funding_utc: string; second_funding_utc: string; latest_reveal_utc: string};
  first: {refund_locktime: string}; second: {refund_locktime: string};
};
type Trade = {watch: SignetSwapWatch; terms: DemoTerms; fundingConfirmations: readonly [number, number];
  readyExpiry: string | null; localFundingHeight: string};
const pages = ["wallet", "market", "ready", "funding", "redeem", "refund", "progress"] as const;
type DemoPage = typeof pages[number];
type SetupPanel = Exclude<DemoPage, "progress">;
type Host = {
  wallet(): BrowserSignetWallet | undefined;
  busy(): boolean;
  relay(): string;
  cancel(): void;
  withReaders: SignetReaderSession;
  run(output: HTMLElement, pending: string, failure: string, task: (signal: AbortSignal) => Promise<void>): Promise<void>;
  show(page: DemoPage): void;
  open(panel: SetupPanel, selection: SignetNegotiationSummary | undefined, trade: Trade | undefined, height: string): void;
  setParticipantRedeemTrade(tradeId?: string): void;
};

const labels = {
  negotiate: "Confirm the order", ready: "Both parties are ready", "fund-purity": "Lock test coins on Bitcoin Purity",
  "fund-bitcoin": "Lock test coins on Bitcoin Core", "redeem-bitcoin": "Maker redeems BTC",
  "redeem-purity": "Taker redeems BTC1", verify: "Verify both redemptions", complete: "Swap complete",
  recovery: "Review original transactions and refunds", expired: "Negotiation window closed",
} as const;
const steps = ["negotiate", "ready", "fund-purity", "fund-bitcoin", "redeem-bitcoin", "redeem-purity", "verify"] as const;
const explorers = {purity: "https://mempool.bitcoinpurity.org/signet/tx/", bitcoin: "https://mempool.space/signet/tx/"};
const legs = ["first", "second"] as const;
const unlockMessage = "Create or unlock your wallet. Chain data loads in the background.";
const ui = <T extends HTMLElement = HTMLElement>(name: string) => document.getElementById("signet-demo-" + name) as T;
const time = (seconds: string | number) => new Intl.DateTimeFormat("en", {dateStyle: "medium", timeStyle: "short"}).format(Number(seconds) * 1000);
const pageFromLocation = () => {
  const value = new URL(location.href).searchParams.get("view");
  return pages.find(page => page === value);
};

function boundOutput(leg: SignetWatchLeg | null) {
  const pinned = leg?.funding;
  return pinned && leg.latest?.matches.find(output => output.txid === pinned.first_output.txid &&
    output.vout === pinned.first_output.vout && output.wtxid === pinned.first_output.wtxid &&
    output.creation_block_hash === pinned.first_output.creation_block_hash);
}

export function collapseDemoFields(title: string, fields: readonly HTMLElement[]) {
  const details = document.createElement("details"), summary = document.createElement("summary");
  summary.textContent = title;
  details.append(summary);
  const first = fields[0], firstLabel = first.id ? document.querySelector(`label[for="${first.id}"]`) : null;
  (firstLabel ?? first).before(details);
  for (const field of fields) {
    const label = field.id ? document.querySelector(`label[for="${field.id}"]`) : null;
    if (label) details.append(label);
    details.append(field);
  }
}

export function arrangeDemoPanel(
  panel: HTMLElement, heading: HTMLElement, prefix: string,
  fields: readonly string[], actions: readonly string[], statuses: readonly string[],
) {
  const advanced = document.createElement("details"), summary = document.createElement("summary");
  summary.textContent = "Advanced settings and history";
  advanced.className = "demo-advanced";
  advanced.append(summary);
  const form = document.createElement("div"), buttons = document.createElement("div"), messages = document.createElement("div");
  form.className = "demo-panel-fields";
  buttons.className = "demo-panel-actions";
  messages.className = "demo-panel-status";
  for (const [container, names] of [[form, fields], [buttons, actions], [messages, statuses]] as const) {
    for (const name of names) {
      const node = document.getElementById(prefix + name)!;
      const label = panel.querySelector(`label[for="${node.id}"]`) ?? node.closest("label");
      if (label && !label.contains(node)) {
        const field = document.createElement("div");
        field.append(label, node);
        container.append(field);
      } else container.append(label ?? node);
    }
  }
  heading.remove();
  advanced.append(...Array.from(panel.children));
  panel.classList.add("demo-panel");
  panel.append(heading, messages, form, buttons, advanced);
}

export function mountSignetDemo(demo: SignetDemo, host: Host) {
  const root = document.getElementById("signet-demo")!;
  const walletPanel = document.getElementById("signet-wallet-panel") as HTMLDetailsElement;
  ui("workspace").append(walletPanel);
  for (const child of Array.from(document.querySelector("main")!.children))
    if (child !== root) (child as HTMLElement).hidden = true;
  document.body.classList.add("signet-demo-mode");
  document.title = "BTC1 ↔ BTC live swap";
  root.hidden = false;
  window.addEventListener("hashchange", () => {
    if (parseSignetDemo(new URL(location.href))?.order !== demo.order) location.reload();
  });

  const maker = demo.role === "maker", next = ui<HTMLButtonElement>("next");
  const observe = ui<HTMLButtonElement>("observe"), verify = ui<HTMLButtonElement>("verify"), share = ui<HTMLButtonElement>("share");
  const status = ui("status"), operationStatus = ui("operation"), countdown = ui("countdown");
  const transactions = ui("transactions"), invite = ui<HTMLInputElement>("invite");
  const pageButtons = pages.map(page => ui<HTMLButtonElement>(page));
  ui("role").textContent = maker ? "Window A · Maker" : "Window B · Taker";
  const items = steps.map(step => {
    const item = document.createElement("li");
    item.textContent = labels[step];
    ui("steps").append(item);
    return item;
  });

  let selection: SignetNegotiationSummary | undefined;
  let trade: Trade | undefined;
  let activeWallet: BrowserSignetWallet | undefined;
  let checked: {id: string; spends: readonly [string, string]} | undefined;
  let settlementReady = false;
  let currentSpends: readonly [string, string] = ["", ""];
  let firstHeight = "", deadline: number | undefined;
  let revision = 0, reading: BrowserSignetWallet | undefined, queued = false;
  let recommendedPage: DemoPage = "wallet", requestedPage = pageFromLocation();
  let readyRetryAt = 0, readyError = "", readyReview = "";
  let fundingPoll: {tradeId: string; endpoint?: string} | undefined, nextFundingPoll = 0;
  let shownPage: DemoPage | undefined, preparedKey = "";

  function available(page: DemoPage): boolean {
    return page === "wallet" || page === "progress" || !!activeWallet && (page === "market" || !!trade);
  }

  function updateView() {
    const page = requestedPage && available(requestedPage) ? requestedPage : recommendedPage;
    const busy = host.busy();
    for (const [index, button] of pageButtons.entries()) {
      button.disabled = busy || !available(pages[index]);
      if (pages[index] === page) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    next.hidden = page === recommendedPage;
    next.textContent = recommendedPage === "refund" ? "Review refunds" : "Continue to next step";
    share.hidden = ui("invite-box").hidden = page !== "market" || !invite.value;
    if (shownPage !== page) {
      if (shownPage) window.scrollTo(0, 0);
      shownPage = page;
      preparedKey = "";
      root.dataset.view = page;
      ui("steps").hidden = page !== "progress";
      host.show(page);
    }
    if ((!requestedPage || available(requestedPage)) && pageFromLocation() !== page) {
      const url = new URL(location.href);
      url.searchParams.set("view", page);
      history.replaceState(null, "", url);
    }
    if (page === "progress" || busy) return;
    const subject = page === "market" ? selection?.session_nonce ?? demo.order :
      page === "funding" ? (trade?.watch.ownership.trade_id ?? "") + "/" + firstHeight : trade?.watch.ownership.trade_id;
    const key = [page, activeWallet?.id, subject, page === "ready" ? readyReview : ""].join("/");
    if (key === preparedKey) return;
    preparedKey = key;
    try {host.open(page, selection, trade, firstHeight);}
    catch (error) {
      operationStatus.textContent = error instanceof Error ? "Could not open this action." + error.message : "Could not open this action.";
    }
  }

  function navigate(page: DemoPage) {
    if (!available(page) || host.busy()) return;
    requestedPage = page === recommendedPage ? undefined : page;
    if (pageFromLocation() !== page) {
      const url = new URL(location.href);
      url.searchParams.set("view", page);
      history.pushState(null, "", url);
    }
    updateView();
  }
  pageButtons.forEach((button, i) => {button.onclick = () => navigate(pages[i]);});
  next.onclick = () => navigate(recommendedPage);
  window.addEventListener("popstate", () => {
    if (parseSignetDemo(new URL(location.href))?.order !== demo.order) {location.reload(); return;}
    if (host.busy()) host.cancel();
    requestedPage = pageFromLocation();
    if (requestedPage === recommendedPage) requestedPage = undefined;
    updateView();
  });

  share.onclick = async () => {
    try {await navigator.clipboard.writeText(invite.value); status.textContent = "Invitation copied. Open it in window B.";}
    catch {invite.focus(); invite.select();}
  };
  function renderStage(stage: keyof typeof labels | "wallet", message: string, panel: SetupPanel,
    redemption?: {bitcoin: string; purity: string; bitcoinConfirmed: boolean; purityConfirmed: boolean; canVerify: boolean; participantRedeemTradeId: string | undefined}) {
    host.setParticipantRedeemTrade(redemption?.participantRedeemTradeId);
    if (stage === "ready" && requestedPage === "ready" || stage === "negotiate" && requestedPage === "market" ||
        panel === "redeem" && requestedPage === "funding" && recommendedPage !== "redeem")
      requestedPage = undefined;
    recommendedPage = stage === "complete" || stage === "verify" || stage === "expired" ? "progress" : panel;
    root.dataset.stage = stage;
    ui("stage").textContent = stage === "wallet" ? "Prepare both wallets" : stage === "ready" ? "Preparing the swap" : labels[stage];
    const index = steps.findIndex(step => step === stage);
    items.forEach((item, i) => {
      const step = steps[i];
      const confirmations = step === "redeem-bitcoin" ? redemption?.bitcoin : step === "redeem-purity" ? redemption?.purity : undefined;
      item.textContent = confirmations ? labels[step] + " · " + confirmations : labels[step];
      if (i === index) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
      const done = step === "redeem-bitcoin" ? redemption?.bitcoinConfirmed :
        step === "redeem-purity" ? redemption?.purityConfirmed : index >= 0 && i < index;
      item.classList.toggle("demo-done", stage === "complete" || !!done);
    });
    status.textContent = message;
    observe.hidden = !trade || !!activeWallet?.recoveryOnly;
    verify.hidden = stage !== "verify" && stage !== "complete";
    settlementReady = !!redemption?.canVerify;
    verify.disabled = host.busy() || !settlementReady;
    const complete = stage === "complete" && checked;
    transactions.hidden = !complete;
    transactions.replaceChildren();
    if (complete) for (const [i, chain] of (["purity", "bitcoin"] as const).entries()) {
      const li = document.createElement("li"), link = document.createElement("a");
      link.href = explorers[chain] + complete.spends[i];
      link.textContent = signetChainNames[chain] + " Redeem transaction";
      link.target = "_blank"; link.rel = "noopener noreferrer"; li.append(link); transactions.append(li);
    }
    updateView();
  }

  function autoReady(message: string, task: (signal: AbortSignal) => Promise<void>) {
    if (host.busy() || performance.now() < readyRetryAt) return;
    readyRetryAt = 0;
    void host.run(status, message, "Automatic setup is incomplete.", async signal => {
      try {
        await task(signal);
        signal.throwIfAborted();
        readyError = "";
      } catch (error) {
        signal.throwIfAborted();
        const reason = error instanceof Error ? error.message : String(error);
        readyError = reason === "stale Signet tip" ? "The chain tip is too old. Waiting for a new block." :
          "Automatic setup is incomplete. The wallet will check the records again." + reason;
        readyRetryAt = performance.now() + 5000;
      }
    });
  }

  async function read(wallet: BrowserSignetWallet, check: () => void) {
    const order = demo.order;
    const entries = (await wallet.listNegotiations()).filter(row => row.order_id === order);
    check();
    const orderRow = maker ? entries.find(row => row.kind === "order" && row.role === "Initiator" && row.status === "signed") : undefined;
    const bindings = entries.filter(row => maker ? row.kind === "accept" && row.role === "Initiator" :
      row.kind === "take" && row.role === "Participant");
    if (bindings.length > 1) throw Error("This invitation matches multiple local negotiations. Review them in the trading workbench.");
    const binding = bindings[0];
    const acceptDelivered = async () => !maker || !!binding && (await wallet.getOrderDeliveries("accept", binding.session_nonce))
      .some(row => row.relay_url === host.relay() && row.status === "accepted");
    const published = orderRow && (await wallet.getOrderDeliveries("order", orderRow.session_nonce)).some(row => row.status === "accepted");
    const takeDelivered = !maker && binding?.status === "signed" && (await wallet.getOrderDeliveries("take", binding.session_nonce))
      .some(row => row.relay_url === host.relay() && row.status === "accepted");
    check();
    invite.value = published ? new URL("trading.html?demo=taker#order=" + order, location.href).href : "";
    selection = binding ?? orderRow;
    let resolvedTrade: Trade | undefined;
    const context = binding?.bound ? (maker ? (await wallet.getMakerAccept(binding.session_nonce))?.context_json :
      (await wallet.getTakerTake(binding.session_nonce))?.binding?.context_json) : null;
    check();
    if (context) {
      const data = JSON.parse(context);
      if (data.order.event_id !== order || !matchesSignetDemoOrder(data.order)) throw Error("The agreement does not match the demo order.");
      const watch = (await wallet.listSwapWatches()).find(({ownership}) =>
        ownership.trade_id === data.accept.payload.trade_id && ownership.agreement_id === data.accept.payload.agreement_id &&
        ownership.party === demo.role && ownership.first.chain === "purity" && ownership.second.chain === "bitcoin");
      check();
      if (!watch && binding && !wallet.recoveryOnly) {
        const cutoff = Number(data.accept.payload.settlement.deadlines.first_funding_utc);
        if (Date.now() >= cutoff * 1000) {
          deadline = undefined;
          renderStage("expired", "The funding deadline for the first leg has passed.", "market");
          return;
        }
        const accepted = await acceptDelivered();
        check();
        if (accepted) {
          deadline = cutoff;
          const message = "Setting up monitoring for both chains.";
          renderStage("ready", readyError || message, "ready");
          autoReady(message, async signal => {
            await host.withReaders(signal, (readers, stop) => wallet.installSwapWatch(binding.session_nonce, data, readers, stop));
          });
          return;
        }
      }
      if (watch) {
        const {first_funding_utc, second_funding_utc} = watch.ownership;
        const terms: DemoTerms = data.accept.payload.settlement;
        const fundingConfirmations = legs.map(leg => Number(terms.risk.chains.find(
          risk => risk.chain_profile === watch.ownership[leg].chain_profile)?.min_confirmations));
        const [purity, bitcoin] = fundingConfirmations;
        if (!fundingConfirmations.every(depth => Number.isSafeInteger(depth) && depth > 0))
          throw Error("This order is missing a valid funding confirmation threshold.");
        resolvedTrade = {watch, terms, fundingConfirmations: [purity, bitcoin],
          readyExpiry: signetDemoReadyExpiry(data.take, first_funding_utc, second_funding_utc), localFundingHeight: ""};
      }
    }
    if (!resolvedTrade) {
      fundingPoll = undefined;
      trade = checked = undefined;
      firstHeight = ""; deadline = undefined; currentSpends = ["", ""];
      ui("confirmations").replaceChildren(); updateClock();
      const message = wallet.recoveryOnly ? "This wallet is a read-only recovery copy. Review the original transactions in the trading workbench." :
        maker ? binding?.bound ? "Review the delivery history for the original ACCEPT message." :
          published ? "Copy the invite to window B. The taker’s request will appear here automatically." :
            orderRow ? "Review the original order’s delivery history." : "Publish the demo order to copy its invite link." :
          !order ? "Copy the invite from window A and open it in this browser profile." :
            binding?.bound ? "Preparing the swap." :
              binding?.status === "prepared" ? "Review the original TAKE signature record." :
                takeDelivered ? "TAKE sent. Confirm the swap when the maker replies." :
                  binding ? "Review the original TAKE delivery history." : "The wallet verifies the invited order automatically. Confirm the TAKE when the order appears.";
      renderStage("negotiate", message, "market");
      return;
    }

    const {watch, terms, fundingConfirmations} = resolvedTrade, id = watch.ownership.trade_id;
    const [observations, ready, peerReady, ownNotice, peerNotice, disclosures, broadcasts, redemption, termination] = await Promise.all([
      wallet.getSwapWatchObservations(id), wallet.getSwapReady(id), wallet.getSwapPeerReady(id), wallet.getSwapFundingNotice(id),
      wallet.getSwapPeerFundingNotice(id), wallet.getSwapFundingDisclosures(id), wallet.getSwapFundingBroadcasts(id),
      maker ? wallet.getSwapFirstRedeemBroadcast(id) : wallet.getSwapParticipantRedeemBroadcast(id), wallet.getSwapTermination(id),
    ]);
    check();
    trade = resolvedTrade;
    firstHeight = "";
    ui("confirmations").replaceChildren();
    const now = Math.floor(Date.now() / 1000);
    const readyUntil = Math.min(ready ? Number(JSON.parse(ready.event_json).expires_at) : Infinity,
      peerReady ? Number(JSON.parse(peerReady.inner_event_json).expires_at) : Infinity);
    const first = boundOutput(observations.first), second = boundOutput(observations.second);
    const bitcoinRedeemConfirmations = Number(second?.spend?.confirmations ?? 0);
    trade.localFundingHeight = (watch.ownership.local_leg === "first" ? first : second)?.creation_height ?? "";
    if (first && Number(first.confirmations) >= fundingConfirmations[0] &&
        peerNotice?.txid === first.txid && peerNotice.vout === first.vout && peerNotice.leg === "first") firstHeight = first.creation_height;
    const counts = [Number(first?.confirmations ?? 0), Number(second?.confirmations ?? 0)] as const;
    const fundingConfirmed = counts.map((depth, i) => depth >= fundingConfirmations[i]);
    currentSpends = [first?.spend?.txid ?? "", second?.spend?.txid ?? ""];
    const bothSpends = currentSpends.every(Boolean);
    const spendDepths = [Number(first?.spend?.confirmations ?? 0), bitcoinRedeemConfirmations];
    const settlementDepths = fundingConfirmations.map(depth => Math.max(depth, offer.settlementConfirmations));
    const pendingDepths = spendDepths.flatMap((depth, i) => depth < settlementDepths[i]
      ? [(i === 0 ? "BTC1" : "BTC") + " redemption " + depth + " / " + settlementDepths[i] + " confirmations"] : []);
    const reasons = legs.map(leg => {
      const observation = observations[leg];
      if (observation?.outcome && observation.outcome !== "observed") return observation.outcome;
      const paused = observation?.pause?.reason;
      return bothSpends && observation?.outcome === "observed" && (paused === "read_failed" || paused === "chain_reorg") ? undefined : paused;
    });
    const retrySettlementRead = bothSpends && reasons.includes("read_failed") && reasons.every(reason => !reason || reason === "read_failed");
    const canVerify = bothSpends && !pendingDepths.length && !reasons.some(Boolean) && !termination?.paused;
    if (!canVerify || checked?.id !== id || !checked.spends.every((txid, i) => txid === currentSpends[i])) checked = undefined;
    const faults = legs.flatMap((leg, i) => {
      const reason = reasons[i];
      return reason ? [chainNames[leg === "first" ? "purity" : "bitcoin"] + " · " + ({
        read_failed: "Could not read chain data", anchor_changed: "Block anchor changed", chain_reorg: "Reorganization detected",
        invalid_observation: "Monitoring evidence does not match", history_limit: "Monitoring history reached its limit", witness_mismatch: "Transaction witness does not match",
        mempool_witness_mismatch: "The witness reported by the node does not match",
      })[reason]] : [];
    });
    const funded = !!(first || second || ownNotice || peerNotice || disclosures.length || broadcasts.some(row => row.status !== "rejected"));
    const deliveries = ready && !funded ? await wallet.getSwapReadyDeliveries(id) : [];
    check();
    const relay = !funded ? host.relay() : "";
    const sent = deliveries.some(row => row.relay_url === relay && row.status === "accepted");
    const assembledFromMempool = !maker && fundingConfirmed.every(Boolean) &&
      (await wallet.getSwapParticipantRedeem(id))?.observed_spend.height === null;
    check();
    const cutoff = currentSpends[1] || !maker && fundingConfirmed[1] ? Number(terms.first.refund_locktime) :
      fundingConfirmed[1] ? Number(terms.deadlines.latest_reveal_utc) :
        Math.min(Number(funded ? terms.deadlines.second_funding_utc : terms.deadlines.first_funding_utc), readyUntil);
    deadline = cutoff;
    // Participant assembly checks both original outpoints and the public witness again before saving a transaction.
    const canCheckParticipantRedeem = !maker && !wallet.recoveryOnly && !termination?.paused && now < cutoff &&
      !currentSpends[0] && fundingConfirmed.every(Boolean) && reasons.every(reason => !reason || reason === "read_failed") &&
      legs.every(leg => {
        const observation = observations[leg];
        return (!observation?.pause || observation.pause.reason === "read_failed") &&
          !observation?.funding?.first_witness_mismatch && !observation?.mempool?.first_mismatch;
      });
    const retryParticipantRead = canCheckParticipantRedeem && reasons.includes("read_failed");
    const chainStage = signetDemoStage({watch: true, readyPair: !!ready && !!peerReady && sent && readyUntil > now, funding: counts,
      confirmations: fundingConfirmations, redeemed: [!!currentSpends[0], !!currentSpends[1]], settlement: !!checked,
      expired: now >= cutoff, funded, fault: !!faults.length && !retrySettlementRead && !retryParticipantRead || termination?.paused === true});
    const stage = chainStage === "redeem-bitcoin" && assembledFromMempool && !currentSpends[0] ? "redeem-purity" : chainStage;
    const ownIndex = watch.ownership.local_leg === "first" ? 0 : 1;
    const originalAttempt = broadcasts.find(row => row.status === "accepted" || row.status === "unknown");
    const localOutput = ownIndex === 0 ? first : second, peerOutput = ownIndex === 0 ? second : first;
    const pollLocal = originalAttempt && (reasons[ownIndex] || localOutput?.txid !== originalAttempt.txid ||
      localOutput.wtxid !== originalAttempt.wtxid || !fundingConfirmed[ownIndex]);
    const pollPeer = peerNotice && (reasons[1 - ownIndex] || peerOutput?.txid !== peerNotice.txid ||
      peerOutput.vout !== peerNotice.vout || !fundingConfirmed[1 - ownIndex]);
    if (!wallet.recoveryOnly && !termination?.paused && !retryParticipantRead && reasons.every(reason => !reason || reason === "read_failed") &&
        (pollLocal || pollPeer)) {
      if (fundingPoll?.tradeId !== id || fundingPoll.endpoint !== (pollLocal ? originalAttempt.endpoint : undefined))
        nextFundingPoll = performance.now() + 1000;
      fundingPoll = {tradeId: id, endpoint: pollLocal ? originalAttempt.endpoint : undefined};
    } else fundingPoll = undefined;
    const noticeCutoff = ready && peerReady ? Math.min(Number(terms.deadlines.first_funding_utc), readyUntil) : 0;
    const noticeRecovery = stage === "recovery" && maker && noticeCutoff > 0 && !peerNotice && !second && termination?.paused !== true &&
      broadcasts.length === 1 && broadcasts[0].status === "accepted" && broadcasts[0].preflight_attempt_id === null &&
      !currentSpends[0] && !currentSpends[1] && !!faults.length &&
      legs.every(leg => !observations[leg]?.pause || observations[leg]?.pause?.reason === "read_failed");
    const resumeNotice = noticeRecovery && now < noticeCutoff;
    const noticeExpired = noticeRecovery && now >= noticeCutoff;
    let readyMessage = "", readyTask: ((signal: AbortSignal) => Promise<void>) | undefined;
    if (stage === "ready") {
      if (!sent && !wallet.recoveryOnly && !await acceptDelivered()) {
        check();
        renderStage("negotiate", "Send this ACCEPT from the Orders tab and check the delivery acknowledgments.", "market");
        return;
      }
      check();
      if (wallet.recoveryOnly) readyMessage = "Continue preparing the swap in the original wallet. Use this recovery copy to review records.";
      else if (!ready) {
        const intent = await wallet.getSwapReadySigningIntent(id);
        check();
        if (intent) readyMessage = "The READY signature still needs review. Recover the original signature in advanced settings on the Prepare tab.";
        else {
          readyMessage = "The wallet is signing READY for this swap.";
          readyTask = async signal => {
            await host.withReaders(signal, (readers, stop) => wallet.stageSwapReady(id, readers, resolvedTrade.readyExpiry ? null : "3600", stop));
          };
        }
      } else if (!sent) {
        const attempted = deliveries.find(row => row.relay_url === relay);
        if (attempted) readyMessage = (attempted.status === "rejected" ? "The relay declined READY." : "READY delivery outcome is unknown.") +
          "Review the delivery history in advanced settings on the Prepare tab before resending the original message.";
        else {
          const envelope = await wallet.getSwapReadyPrivateIntent(id);
          check();
          if (envelope?.status === "prepared") readyMessage = "The READY envelope still needs review. Recover the original record in advanced settings on the Prepare tab.";
          else {
            readyMessage = "The wallet is sending the signed READY.";
            readyTask = async signal => {
              await host.withReaders(signal, (readers, stop) => wallet.publishSwapReady(id, readers, relay, {signal: stop, firstAttemptOnly: true}));
            };
          }
        }
      } else {
        readyMessage = "You are ready. Waiting for window " + (maker ? "B" : "A") + ". Keep your wallet unlocked.";
        readyTask = async signal => {
          await wallet.receiveSwapPeerReady(id, relay, {signal, timeout_ms: 10_000});
          signal.throwIfAborted();
          readyRetryAt = performance.now() + 3000;
        };
      }
    }
    readyReview = stage === "ready" && !readyTask ? readyMessage : noticeExpired ? "The funding notice deadline has passed" : "";
    if (!readyTask) {readyRetryAt = 0; readyError = "";}
    const descriptions = {
      ready: readyTask && readyError ? readyError : readyMessage,
      "fund-purity": maker ? originalAttempt ? "Sign and send the original Bitcoin Purity funding notice. The wallet tracks confirmations automatically." :
        "Confirm first-leg funding on Bitcoin Purity, then sign and send the funding notice." : peerNotice ? "Received the Bitcoin Purity funding notice from window A. Waiting for " + fundingConfirmations[0] + " confirmations. " :
        "Receive the funding notice from window A, then refresh chain progress and wait for Bitcoin Purity funding to reach " + fundingConfirmations[0] + " confirmations. ",
      "fund-bitcoin": maker ? peerNotice ? "Received the Bitcoin Core funding notice from window B. Waiting for " + fundingConfirmations[1] + " confirmations. " :
        "Send the Bitcoin Purity funding notice, wait for window B to fund, then receive its Bitcoin Core funding notice." :
        originalAttempt ? "Sign and send the original Bitcoin Core funding notice. The wallet tracks confirmations automatically." :
        "Bitcoin Purity funding reached the confirmation threshold. Open the Fund tab to fund on Bitcoin Core and send the funding notice.",
      "redeem-bitcoin": currentSpends[0] ? "The BTC1 redemption is in a block. Refresh chain progress to check for Bitcoin Core redemption confirmations." : maker ? "After receiving the Bitcoin Core funding notice, sign and assemble the BTC redemption. Review the risk of revealing the preimage, then approve broadcast separately." :
        "Verify the preimage revealed by window A in the Bitcoin Core mempool. Assemble the BTC1 redemption, then approve broadcast.",
      "redeem-purity": maker ? "The BTC redemption is in a confirmed block. Waiting for window B to verify the on-chain preimage and redeem BTC1." :
        assembledFromMempool && !currentSpends[1] ? "The wallet verified the preimage in the Bitcoin Core mempool and assembled the BTC1 redemption. Review the original transaction and its broadcast status." :
        "Window A’s Bitcoin Core redemption is confirmed. Use the public on-chain preimage to verify and assemble the BTC1 redemption.",
      verify: retrySettlementRead ? "Refresh chain progress. Verify once both chains are available again." :
        pendingDepths.length ? pendingDepths.join(", ") + ". Once the confirmation threshold is met, refresh chain progress to verify." :
        "Both spends were observed on-chain. Run native verification to confirm both used the redeem branch.",
      complete: "Native verification confirmed both redemptions. You can view both transactions on-chain.",
      recovery: resumeNotice ? "When chain data is available again, review and resume monitoring on the Prepare tab before signing and sending the original funding notice." :
        noticeExpired ? "The deadline to send the original funding notice has passed (" + time(noticeCutoff) + "). Review the original Bitcoin Purity funding on the Refund tab. Refunds require Bitcoin Purity’s median time past to exceed the refund timelock." :
        "Review the original transactions. Refund eligibility depends on each chain’s verified median time past.",
      expired: "Keep the existing swap records. To start another swap, select Live demo in the navigation.",
      negotiate: "",
    };
    const stageDescription = retryParticipantRead && !assembledFromMempool
      ? "If window A has broadcast the Bitcoin Core redemption, you can retry verification and assemble the BTC1 redemption here. The Bitcoin Core redemption can have zero confirmations."
      : descriptions[stage];
    const statusFlags = [...faults];
    if (originalAttempt?.status === "unknown" && pollLocal || redemption?.status === "unknown") statusFlags.push("Broadcast outcome is unknown. Refresh and check the original transaction.");
    else if (disclosures.some(row => row.status === "unknown")) statusFlags.push("Funding preflight outcome is unknown. Check the original transaction, which can still enter a block after disclosure.");
    if (readyUntil && now >= readyUntil && !funded) statusFlags.push("The original READY has expired.");
    const panel = stage === "recovery" ? funded && !resumeNotice ? "refund" : "ready" : stage === "ready" ? "ready" :
      stage === "fund-purity" || stage === "fund-bitcoin" ? "funding" : "redeem";
    const bitcoinRedemptionDepth = bitcoinRedeemConfirmations + (bitcoinRedeemConfirmations === 1 ? " confirmation" : " confirmations");
    const purityRedemptionDepth = spendDepths[0] + (spendDepths[0] === 1 ? " confirmation" : " confirmations");
    renderStage(stage, [stageDescription, ...statusFlags].join(" "), panel, {
      bitcoin: reasons[1] ? "Pending review" : bitcoinRedemptionDepth,
      purity: reasons[0] ? "Pending review" : purityRedemptionDepth,
      bitcoinConfirmed: !!currentSpends[1] && !reasons[1], purityConfirmed: !!currentSpends[0] && !reasons[0],
      canVerify,
      participantRedeemTradeId: canCheckParticipantRedeem ? id : undefined,
    });
    if (retrySettlementRead) verify.hidden = true;
    for (const [i, leg] of legs.entries()) {
      const title = document.createElement("dt"), value = document.createElement("dd");
      title.textContent = leg === "first" ? "Bitcoin Purity funding" : "Bitcoin Core funding";
      const depth = counts[i] + " / " + fundingConfirmations[i] + " confirmations";
      value.textContent = reasons[i] ? (counts[i] ? "Last checked " + depth : "Confirmations pending review") :
        depth + (currentSpends[i] ? " · Confirmed spend observed" : "");
      if (stage === "recovery") value.textContent += " · Refund timelock " + time(terms[leg].refund_locktime);
      ui("confirmations").append(title, value);
    }
    if (!maker && fundingConfirmed[1]) {
      const title = document.createElement("dt"), value = document.createElement("dd");
      title.className = value.className = "demo-bitcoin-redeem-confirmations";
      title.textContent = "Bitcoin Core redemption";
      value.textContent = reasons[1] ? "Pending review" : bitcoinRedemptionDepth;
      ui("confirmations").append(title, value);
    }
    if (resumeNotice) deadline = noticeCutoff;
    else if (stage === "complete" || stage === "verify" || stage === "recovery" || stage === "expired") deadline = undefined;
    updateClock();
    if (readyTask) autoReady(readyMessage, readyTask);
  }

  function updateClock() {
    const remaining = deadline === undefined ? 0 : Math.max(0, deadline - Math.floor(Date.now() / 1000));
    countdown.textContent = deadline === undefined ? "" : remaining ? "Approximate time remaining: " +
      Math.floor(remaining / 60) + " min " + remaining % 60 + " sec" : "The action window has closed. Refresh and check the original transaction.";
  }
  const ticker = window.setInterval(() => {
    updateClock();
    const target = fundingPoll, wallet = activeWallet;
    if (wallet && target && !reading && !host.busy() && performance.now() >= nextFundingPoll) {
      nextFundingPoll = performance.now() + 30_000;
      void host.run(operationStatus, "Checking the original funding transaction…", "The original funding transaction is temporarily unavailable. The wallet will retry.", async signal => {
        if (target.endpoint) {
          const result = await host.withReaders(signal, (readers, stop) =>
            wallet.reconcileSwapFundingBroadcast(target.tradeId, readers, stop, target.endpoint));
          operationStatus.textContent = result.witness_status === "mismatch" || result.mempool_status === "mismatch" ? "The original funding witness does not match. Review the transaction." :
            result.observation.pause || result.observation.outcome !== "observed" ? "A monitoring issue occurred. Check the original funding transaction on-chain." :
            result.witness_status === "match" && result.confirmed ? "The original funding transaction has reached " + result.confirmed.confirmations + " confirmations. " :
            result.mempool_status === "match" ? "Electrum observed the original funding transaction in the mempool. Waiting for confirmation." : "The wallet has yet to verify the original funding confirmation. It will check again.";
        } else {
          const cycle = await host.withReaders(signal, (readers, stop) => wallet.observeSwapWatch(target.tradeId, readers, stop));
          operationStatus.textContent = legs.every(leg => cycle[leg]?.outcome === "observed") ?
            "Updated chain progress for the counterparty’s funding transaction." : "The counterparty’s funding could not be verified. Check chain progress.";
        }
      });
    }
    if (!reading && !host.busy() && (deadline !== undefined && Date.now() >= deadline * 1000 ||
        root.dataset.stage === "ready" && readyRetryAt && performance.now() >= readyRetryAt)) update();
  }, 1000);
  window.addEventListener("pagehide", () => window.clearInterval(ticker), {once: true});

  function update() {
    const wallet = host.wallet(), busy = host.busy();
    observe.disabled = next.disabled = busy;
    verify.disabled = busy || !settlementReady;
    if (wallet !== activeWallet) {
      readyRetryAt = 0; readyError = readyReview = "";
      fundingPoll = undefined;
      activeWallet = wallet; revision++; checked = trade = selection = undefined; preparedKey = "";
      deadline = undefined; firstHeight = ""; currentSpends = ["", ""];
      operationStatus.textContent = "";
      ui("confirmations").replaceChildren(); invite.value = ""; updateClock();
      renderStage("wallet", wallet ? "Reading authenticated local records…" : unlockMessage, "wallet");
    }
    for (const [i, button] of pageButtons.entries()) button.disabled = busy || !available(pages[i]);
    if (!wallet) return;
    if (busy) {
      if (reading === wallet) revision++;
      return;
    }
    if (reading === wallet) {queued = true; return;}
    const version = ++revision;
    reading = wallet;
    const check = () => {if (version !== revision || host.wallet() !== wallet || host.busy()) throw Error("demo context changed");};
    void read(wallet, check).catch(error => {
      if (revision === version && host.wallet() === wallet && !host.busy()) {
        fundingPoll = undefined; checked = undefined;
        renderStage(trade ? "recovery" : "negotiate", error instanceof Error ? "Could not finish loading this demo swap." + error.message : "Could not finish loading this demo swap.", trade ? "refund" : "market");
      }
    }).finally(() => {
      if (reading !== wallet) return;
      reading = undefined;
      if (queued) {queued = false; update();}
    });
  }

  observe.onclick = () => {
    const wallet = host.wallet(), target = trade;
    if (!wallet || !target) return;
    checked = undefined;
    host.setParticipantRedeemTrade();
    void host.run(operationStatus, "Refreshing chain progress…", "Could not refresh chain progress. Try again shortly.", async signal => {
      const cycle = await host.withReaders(signal, (readers, stop) => wallet.observeSwapWatch(target.watch.ownership.trade_id, readers, stop));
      const failed = legs.filter(leg => cycle[leg]?.outcome === "read_failed").map(leg => chainNames[leg === "first" ? "purity" : "bitcoin"]);
      operationStatus.textContent = failed.length ? failed.join(", ") + " could not refresh. Try again." : "Refreshed the local monitoring records for both chains.";
    });
  };
  verify.onclick = () => {
    const wallet = host.wallet(), target = trade, spends = currentSpends;
    if (!wallet || !target || verify.disabled || verify.hidden) return;
    checked = undefined;
    void host.run(operationStatus, "Verifying both original HTLC redemptions…", "Verification failed. Refresh chain progress and check confirmations and reorganization status.", async signal => {
      const id = target.watch.ownership.trade_id, clock = target.terms.risk.clock_uncertainty_seconds;
      const policy = (depth: number) => ({min_confirmations: String(Math.max(depth, offer.settlementConfirmations)),
        min_chainwork_delta: offer.work, max_recent_reorg_depth: "1", max_age: "90"});
      try {
        const review = await host.withReaders(signal, (readers, stop) => wallet.reviewSwapSettlement(id, readers, {
          first: policy(target.fundingConfirmations[0]), second: policy(target.fundingConfirmations[1]),
          max_clock_uncertainty: clock, max_first_amount: offer.purity, max_second_amount: offer.bitcoin,
        }, clock, stop));
        signal.throwIfAborted();
        const result = JSON.parse(review.settlement_json);
        if (result.outcome !== "redeemed" || result.first.spend_txid !== spends[0] || result.second.spend_txid !== spends[1])
          throw Error("Unable to verify the observed redemptions on both chains");
        checked = {id, spends: [result.first.spend_txid, result.second.spend_txid]};
        operationStatus.textContent = "";
      } catch (error) {
        signal.throwIfAborted();
        const reason = error instanceof Error ? error.message : typeof error === "string" ? error : "Could not retrieve verification evidence";
        operationStatus.textContent = "Verification failed." + reason;
      }
    });
  };

  renderStage("wallet", unlockMessage, "wallet");
  update();
  return {update};
}
