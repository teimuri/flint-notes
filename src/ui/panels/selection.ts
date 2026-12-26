/** Which rows in the file list are selected. Kept apart from the list itself, so the rules can be tested alone. */
export interface Selection {
  ids: ReadonlySet<string>;
  /** Where a range starts. */
  anchor: string | null;
  /** Started with "Select" in the menu: a plain click or tap then adds or removes, without a key held down. */
  sticky: boolean;
}
export const NOTHING: Selection = { ids: new Set(), anchor: null, sticky: false };

/** Adds or removes one row. The open note counts as the first one, as the highlighted item does in Finder. */
export function toggle(s: Selection, id: string, order: readonly string[], open: string | null): Selection {
  const ids = new Set(s.ids);
  if (!ids.size && !s.sticky && open && open !== id && order.includes(open)) ids.add(open);
  if (!ids.delete(id)) ids.add(id);
  return ids.size ? { ...s, ids, anchor: id } : NOTHING;
}

/** Selects everything between the anchor and this row. `add` keeps what was selected before. */
export function range(s: Selection, id: string, order: readonly string[], open: string | null, add = false): Selection {
  const start = [s.anchor, open].find((a) => a !== null && order.includes(a)) ?? id;
  const [a, b] = [order.indexOf(start), order.indexOf(id)].sort((x, y) => x - y) as [number, number];
  return { ...s, ids: new Set([...(add ? s.ids : []), ...order.slice(a, b + 1)]), anchor: start };
}

/** What an action applies to: the selected rows that can be seen, without those inside a selected folder. */
export function chosen(s: Selection, order: readonly string[], parentOf: (id: string) => string | null | undefined): string[] {
  if (!s.ids.size) return [];
  const seen = order.filter((id) => s.ids.has(id));
  const all = new Set(seen);
  return seen.filter((id) => { for (let p = parentOf(id); p; p = parentOf(p)) if (all.has(p)) return false; return true; });
}
