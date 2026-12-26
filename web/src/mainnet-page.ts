import {forkHeight} from "./public-network.js";

const labels = ["aria-label", "placeholder"];
const named = (text: string) => text.replace(/\bSignet\b/g, "Mainnet");

function relabel(node: Node): void {
  if (node instanceof Text) {
    const text = named(node.data);
    if (text !== node.data) node.data = text;
  } else if (node instanceof Element) {
    for (const label of labels) {
      const text = node.getAttribute(label);
      if (text !== null && named(text) !== text) node.setAttribute(label, named(text));
    }
    node.childNodes.forEach(relabel);
  }
}

/** The public wallet panels name Signet in their text. This page keeps those panels and names mainnet in each of them. */
export function showMainnetPage(demoRequested: boolean): void {
  const shown = ["mainnet-notice", ...(demoRequested ? ["mainnet-demo-refused"] : ["signet-observation-panel", "signet-wallet-panel"])];
  for (const child of Array.from(document.querySelector("main")!.children) as HTMLElement[]) child.hidden = !shown.includes(child.id);
  document.querySelector("header .tag")!.textContent = "BTC1 / BTC · MAINNET";
  document.title = "BTC1 / BTC mainnet trading and recovery";
  for (const chain of ["bitcoin", "purity"]) {
    const start = document.getElementById(`signet-wallet-${chain}-start`) as HTMLInputElement;
    start.value = start.defaultValue = String(forkHeight);
  }
  // Mainnet block times vary more, so ordinary gaps would exceed the Signet limit.
  const age = document.getElementById("signet-max-tip-age") as HTMLInputElement;
  age.value = age.defaultValue = "21600";
  relabel(document.body);
  new MutationObserver(changes => {
    for (const {type, target, addedNodes} of changes) type === "childList" ? addedNodes.forEach(relabel) : relabel(target);
  }).observe(document.body, {childList: true, characterData: true, attributes: true, attributeFilter: labels, subtree: true});
}
