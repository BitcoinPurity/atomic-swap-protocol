export function nameSignetStatus(status: HTMLElement, name: string): void {
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.setAttribute("aria-label", name);
}

export function nameSignetHistory(region: HTMLElement, name: string): void {
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", name);
  region.tabIndex = 0;
  region.onkeydown = event => {
    if (event.target !== region || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        region.scrollHeight <= region.clientHeight) return;
    const steps: Record<string, number> = {
      ArrowDown: 40, ArrowUp: -40, PageDown: region.clientHeight, PageUp: -region.clientHeight,
    };
    if (steps[event.key] === undefined && event.key !== "Home" && event.key !== "End") return;
    const end = region.scrollHeight - region.clientHeight;
    const top = event.key === "Home" ? 0 : event.key === "End" ? end :
      Math.max(0, Math.min(end, region.scrollTop + steps[event.key]));
    if (top === region.scrollTop) return;
    event.preventDefault();
    region.scrollTop = top;
  };
}
