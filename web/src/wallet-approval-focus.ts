export function keepApprovalTabFocus(dialog: HTMLDialogElement): void {
  const stops = Array.from(dialog.querySelectorAll<HTMLElement>('summary, button'));

  dialog.onkeydown = event => {
    if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return;

    const active = dialog.ownerDocument.activeElement;
    const index = stops.findIndex(stop => stop === active);
    const first = event.shiftKey ? stops.length - 1 : 0;
    const step = event.shiftKey ? -1 : 1;
    const next = index < 0 ? first : (index + step + stops.length) % stops.length;
    event.preventDefault();
    stops[next].focus();
  };
}
