import {mainnet, publicNetwork, type PublicNetwork} from "./public-network.js";
import {BrowserSignetReader, parseSignetEndpoints, type SignetVerifier} from "./signet-reader.js";
import {PUBLIC_SIGNET_MEMPOOL} from "./signet-public-mempool.js";
import {PUBLIC_SIGNET_ELECTRUM, readElectrumTipHeights} from "./signet-electrum.js";

const STORAGE_KEY = `purity-${publicNetwork}-observation-v1`;
const chains = ["bitcoin", "purity"] as const;
/** Names the setting that refuses a chain tip for its age, so that the user can change it. */
export function staleTipHint(error: unknown): string {
  return [error, error instanceof Error ? error.cause : ""].join().includes("stale Signet tip")
    ? " The time of the newest blocks is outside the accepted range. Check the clock of this computer. Then wait for a new block, " +
      "or raise the maximum chain tip MTP age in the chain monitoring settings." : "";
}
export type SignetReaderSession = <T>(
  signal: AbortSignal, use: (readers: Readonly<Record<typeof chains[number], BrowserSignetReader>>, signal: AbortSignal) => Promise<T>,
) => Promise<T>;

type SignetObservationSettings = {
  version: "1";
  network: PublicNetwork;
  bitcoin_endpoints: string[];
  purity_endpoints: string[];
  max_tip_age_seconds: string;
};

function usesElectrumPair(settings: Pick<SignetObservationSettings, "bitcoin_endpoints" | "purity_endpoints">): boolean {
  return chains.every(chain => {
    const endpoints = settings[`${chain}_endpoints`];
    return Array.isArray(endpoints) && endpoints.length === 1 && endpoints[0] === PUBLIC_SIGNET_ELECTRUM[chain];
  });
}

export function parseSignetObservationSettings(value: unknown): SignetObservationSettings {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "bitcoin_endpoints,max_tip_age_seconds,network,purity_endpoints,version")
    throw Error("invalid Signet settings");
  const raw = value as Record<string, unknown>;
  const age = raw.max_tip_age_seconds;
  if (raw.version !== "1" || raw.network !== publicNetwork ||
      typeof age !== "string" || !/^[1-9][0-9]{0,4}$/.test(age) || Number(age) > 86400)
    throw Error("invalid Signet observation age or network");
  if (usesElectrumPair(raw as SignetObservationSettings)) return {version:"1", network:publicNetwork,
    bitcoin_endpoints:[PUBLIC_SIGNET_ELECTRUM.bitcoin], purity_endpoints:[PUBLIC_SIGNET_ELECTRUM.purity], max_tip_age_seconds:age};
  const bitcoin = parseSignetEndpoints(raw.bitcoin_endpoints);
  const purity = parseSignetEndpoints(raw.purity_endpoints);
  if (bitcoin.some(url => purity.includes(url))) throw Error("Signet chains need distinct endpoints");
  if (bitcoin.includes(PUBLIC_SIGNET_MEMPOOL.purity) || purity.includes(PUBLIC_SIGNET_MEMPOOL.bitcoin))
    throw Error("Public Mempool endpoint belongs to the other Signet chain");
  return {version:"1", network:publicNetwork, bitcoin_endpoints:bitcoin, purity_endpoints:purity, max_tip_age_seconds:age};
}

export function mountSignetObservationUI(loadVerifier: () => Promise<SignetVerifier>, demo = false): SignetReaderSession {
  const form = document.getElementById("signet-observation-settings") as HTMLFormElement;
  const endpoints = {
    bitcoin: document.getElementById("signet-bitcoin-endpoints") as HTMLTextAreaElement,
    purity: document.getElementById("signet-purity-endpoints") as HTMLTextAreaElement,
  };
  const age = document.getElementById("signet-max-tip-age") as HTMLInputElement;
  const publicElectrum = document.getElementById("signet-public-electrum") as HTMLButtonElement;
  const verify = document.getElementById("signet-observation-verify") as HTMLButtonElement;
  const cancel = document.getElementById("signet-observation-cancel") as HTMLButtonElement;
  const status = document.getElementById("signet-observation-status")!;
  const demoStatus = demo ? document.getElementById("signet-demo-chain-status")! : undefined;
  const tips = {
    bitcoin: document.getElementById("signet-bitcoin-tip")!,
    purity: document.getElementById("signet-purity-tip")!,
  };
  const defaults = parseSignetObservationSettings({version:"1", network:publicNetwork,
    bitcoin_endpoints:[PUBLIC_SIGNET_ELECTRUM.bitcoin], purity_endpoints:[PUBLIC_SIGNET_ELECTRUM.purity],
    max_tip_age_seconds:age.defaultValue});
  let settings: SignetObservationSettings | undefined = defaults;
  let readers: Record<typeof chains[number], BrowserSignetReader> | undefined;
  let active: AbortController | undefined;
  let dirty = false;
  let demoReady = false;
  let preparation: Promise<void> | undefined;

  function buttons(): void {
    verify.disabled = !settings || dirty || active !== undefined;
    cancel.disabled = !active || active.signal.aborted;
  }

  function clearResults(): void {
    for (const chain of chains) tips[chain].textContent = "";
  }

  function closeReaders(): void {
    for (const chain of chains) readers?.[chain].close();
    readers = undefined;
  }

  function show(config: SignetObservationSettings): void {
    endpoints.bitcoin.value = config.bitcoin_endpoints.join("\n");
    endpoints.purity.value = config.purity_endpoints.join("\n");
    age.value = config.max_tip_age_seconds;
  }

  async function configuredReaders(config: SignetObservationSettings, signal: AbortSignal) {
    if (!readers) {
      const verifier = await loadVerifier();
      signal.throwIfAborted();
      readers = {
        bitcoin: new BrowserSignetReader({chain:"bitcoin", endpoints:config.bitcoin_endpoints,
          max_tip_age_seconds:config.max_tip_age_seconds, electrum:true, demo_evidence_cache:demo, demo_trust_electrum:demo}, verifier),
        purity: new BrowserSignetReader({chain:"purity", endpoints:config.purity_endpoints,
          max_tip_age_seconds:config.max_tip_age_seconds, electrum:true, demo_evidence_cache:demo, demo_trust_electrum:demo}, verifier),
      };
    }
    return readers;
  }

  if (!demo) {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored !== null) {
        const restored = parseSignetObservationSettings(JSON.parse(stored));
        const legacy = !usesElectrumPair(restored);
        settings = legacy ? {...defaults, max_tip_age_seconds:restored.max_tip_age_seconds} : restored;
        if (legacy) localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
        status.textContent = legacy ? "Switched to Double Chain Electrum. " : "Recovered double-chain Electrum settings. ";
      } else status.textContent = "Double Chain Selected. ";
      show(settings);
    } catch {
      settings = undefined;
      status.textContent = "Saved Signet settings are invalid or not readable, recheck. ";
    }
  }
  buttons();

  form.addEventListener("input", () => {
    if (demo) return;
    active?.abort();
    dirty = true;
    clearResults();
    status.textContent = "Signet settings changed. Save before querying again.";
    buttons();
  });

  publicElectrum.addEventListener("click", () => {
    if (demo) return;
    for (const chain of chains) endpoints[chain].value = PUBLIC_SIGNET_ELECTRUM[chain];
    form.dispatchEvent(new Event("input", {bubbles: true}));
    form.requestSubmit();
  });

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (demo) return;
    const sources = (field: HTMLTextAreaElement) => field.value.split("\n").map(value => value.trim()).filter(Boolean);
    try {
      const next = parseSignetObservationSettings({
        version:"1", network:publicNetwork, bitcoin_endpoints:sources(endpoints.bitcoin),
        purity_endpoints:sources(endpoints.purity), max_tip_age_seconds:age.value,
      });
      if (!usesElectrumPair(next)) throw Error("selected Electrum services required");
      const encoded = JSON.stringify(next);
      localStorage.setItem(STORAGE_KEY, encoded);
      active?.abort();
      if (encoded !== JSON.stringify(settings)) closeReaders();
      settings = next;
      dirty = false;
      show(next);
      clearResults();
      status.textContent = "Saved Electrum endpoints for both chains. Select Verify to read their tips.";
    } catch {
      status.textContent = "Could not save Signet settings. Use the configured Electrum services for both chains and check the MTP age limit.";
    }
    buttons();
  });

  async function authenticatedHeights(signal: AbortSignal) {
    const pair = await configuredReaders(settings!, signal);
    const [bitcoin, purity] = await Promise.all(chains.map(async chain => (await pair[chain].getVerifiedSnapshot(signal)).height));
    return {bitcoin, purity};
  }

  async function verifyChains(): Promise<boolean> {
    if (!settings || dirty || active) return false;
    const read = new AbortController();
    active = read;
    clearResults();
    status.textContent = "Reading both Signet chain tips…";
    buttons();
    try {
      const heights = mainnet ? await authenticatedHeights(read.signal) : await readElectrumTipHeights(read.signal);
      read.signal.throwIfAborted();
      for (const chain of chains) tips[chain].textContent = `Height ${heights[chain]}`;
      status.textContent = "Both Signet chain tips are ready.";
      return true;
    } catch (error) {
      if (!read.signal.aborted) status.textContent = "Could not read Electrum chain tips. Try again." + staleTipHint(error);
      return false;
    } finally {
      active = undefined;
      buttons();
    }
  }

  verify.addEventListener("click", () => {if (!demo) void verifyChains();});

  if (demoStatus) {
    const retry = document.getElementById("signet-demo-chain-retry") as HTMLButtonElement;
    const prepare = () => {
      if (preparation || demoReady) return;
      const read = new AbortController();
      active = read;
      demoStatus.textContent = "Reading both chain tips…";
      retry.hidden = true;
      preparation = (async () => {
        try {
          await readElectrumTipHeights(read.signal, true);
          read.signal.throwIfAborted();
          demoReady = true;
          demoStatus.textContent = "Both chain connections are ready";
        } catch {
          if (!read.signal.aborted) {
            demoStatus.textContent = "Could not connect to both chains. Try again.";
            retry.hidden = false;
          }
        } finally {
          active = undefined;
          preparation = undefined;
        }
      })();
    };
    retry.onclick = prepare;
    window.addEventListener("pageshow", event => {
      if (event.persisted) void (preparation ?? Promise.resolve()).then(prepare);
    });
    prepare();
  }

  cancel.addEventListener("click", () => {
    active?.abort();
    clearResults();
    status.textContent = "Canceled Signet Read. ";
    buttons();
  });

  window.addEventListener("pagehide", () => {
    active?.abort();
    demoReady = false;
    closeReaders();
    clearResults();
    status.textContent = "Signet observation stopped. Please select authentication to read again. ";
    buttons();
  });

  return async (signal, use) => {
    signal.throwIfAborted();
    if (preparation) {
      let stop!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        stop = () => reject(signal.reason);
        signal.addEventListener("abort", stop, {once:true});
      });
      try { await Promise.race([preparation, cancelled]); }
      finally { signal.removeEventListener("abort", stop); }
    }
    signal.throwIfAborted();
    if (demo && !demoReady) throw Error("Two-chain connection not ready. Please try again. ");
    if (!settings || dirty || active) throw Error("Signet sources are not available");
    const read = new AbortController();
    active = read;
    buttons();
    const combined = AbortSignal.any([signal, read.signal]);
    try {
      combined.throwIfAborted();
      const pair = await configuredReaders(settings, combined);
      return await use(pair, combined);
    } finally {
      active = undefined;
      buttons();
    }
  };
}
