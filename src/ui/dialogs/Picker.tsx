/** A search box with a list below it, driven by typing, arrow keys or taps. */
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { fuzzy } from '../../vault/search';
import { closeDialog } from '../ui';
import { Dialog } from './Dialog';

export interface Choice { id: string; label: string; detail?: string; hint?: string; run: (e: { metaKey: boolean; ctrlKey: boolean }) => void }

function Highlighted({ text, hits }: { text: string; hits: number[] }) {
  if (!hits.length) return <>{text}</>;
  const set = new Set(hits);
  const out: ReactNode[] = [];
  let run = '';
  let on = false;
  [...text].forEach((ch, i) => {
    if (set.has(i) !== on) { if (run) out.push(on ? <b key={i}>{run}</b> : run); run = ''; on = !on; }
    run += ch;
  });
  out.push(on ? <b key="end">{run}</b> : run);
  return <>{out}</>;
}

export function Picker({ title, placeholder, choices, extra, empty, before }: { title: string; placeholder: string; choices: Choice[]; extra?: (query: string) => Choice | null; empty: string; before?: ReactNode }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  // Not deferred: Enter must act on what was typed, however fast.
  const shown = useMemo(() => {
    const hits = choices.flatMap((choice, order) => {
      const byLabel = fuzzy(query, choice.label);
      const byPath = query && choice.detail ? fuzzy(query, `${choice.detail}/${choice.label}`) : null;
      if (!byLabel && !byPath) return [];
      return [{ choice, hits: byLabel?.hits ?? [], score: Math.max(byLabel?.score ?? -Infinity, (byPath?.score ?? -Infinity) - 50), order }];
    });
    if (query) hits.sort((a, b) => b.score - a.score || a.order - b.order);
    const top: { choice: Choice; hits: number[] }[] = hits.slice(0, 60);
    const more = extra?.(query.trim());
    if (more) top.push({ choice: more, hits: [] });
    return top;
  }, [choices, query, extra]);
  useEffect(() => { list.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const pick = (i: number, e: { metaKey: boolean; ctrlKey: boolean }) => { const c = shown[i]?.choice; if (c) { closeDialog(); setTimeout(() => c.run(e)); } };

  return (
    <Dialog title={title} hideTitle className="dialog-picker">
      {before}
      <input className="picker-input" autoFocus={!before} placeholder={placeholder} aria-label={placeholder} value={query} spellCheck={false} autoComplete="off"
        role="combobox" aria-expanded="true" aria-controls="picker-list" aria-activedescendant={shown[active] ? `pick-${active}` : undefined}
        onChange={(e) => { setQuery(e.target.value); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, shown.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); pick(active, e); }
        }} />
      <div className="picker-list" id="picker-list" role="listbox" ref={list}>
        {shown.map(({ choice, hits }, i) => (
          <div key={choice.id} id={`pick-${i}`} role="option" aria-selected={i === active} className={`picker-row${i === active ? ' is-active' : ''}`}
            onMouseMove={() => setActive(i)} onClick={(e) => pick(i, e)}>
            <span className="picker-label"><Highlighted text={choice.label} hits={hits} />{choice.detail && <small>{choice.detail}</small>}</span>
            {choice.hint && <kbd>{choice.hint}</kbd>}
          </div>
        ))}
        {!shown.length && <p className="picker-empty">{empty}</p>}
      </div>
    </Dialog>
  );
}
