// Menus that open from a button (Filter, Snooze, More, Send later): the
// arrows move between their items, Escape closes them back to their button,
// and leaving them (Tab, a click elsewhere) closes them.

/** The first item of the menu that just opened takes focus. */
export function focusFirstItem(root: ParentNode, menu: string): void {
  root.querySelector<HTMLElement>(`${menu} [role^="menuitem"]`)?.focus();
}

/** Keys in an open menu (on its `role="menu"` element). */
export function menuKeys(event: KeyboardEvent, close: () => void): void {
  const menu = event.currentTarget as HTMLElement;
  const items = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].filter((i) => !(i as HTMLButtonElement).disabled);
  if (event.key === "Escape") {
    event.preventDefault();
    // Not the dialog around it: only the menu closes.
    event.stopPropagation();
    close();
    menu.parentElement?.querySelector<HTMLElement>("button[aria-haspopup]")?.focus();
    return;
  }
  if (event.key === "Tab") {
    close();
    return;
  }
  const at = items.indexOf(event.composedPath()[0] as HTMLElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
  if (to === undefined || !items.length) return;
  event.preventDefault();
  items[(to + items.length) % items.length]?.focus();
}

/** Closes a menu when focus leaves its wrapper (a click or Tab elsewhere). */
export function closeOnLeave(event: FocusEvent, close: () => void): void {
  const wrapper = event.currentTarget as HTMLElement;
  const next = event.relatedTarget as Node | null;
  if (!next || !wrapper.contains(next)) close();
}
