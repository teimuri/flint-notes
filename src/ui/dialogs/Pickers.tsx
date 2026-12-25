import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { recentFirst } from '../../editor/autocomplete';
import { useIndex } from '../../vault/linkIndex';
import { canMove, cleanName, createFolder, createNote, templateNotes } from '../../vault/ops';
import { fuzzy } from '../../vault/search';
import { getSettings } from '../../vault/store';
import { COMMANDS, applyTemplateTo, keyLabel, move } from '../actions';
import { closeDialog } from '../ui';
import * as ws from '../workspace';
import { Dialog } from './Dialog';

interface Choice { id: string; label: string; detail?: string; hint?: string; run: (e: { metaKey: boolean; ctrlKey: boolean }) => void }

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

function Picker({ title, placeholder, choices, extra, empty }: { title: string; placeholder: string; choices: Choice[]; extra?: (query: string) => Choice | null; empty: string }) {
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
      <input className="picker-input" autoFocus placeholder={placeholder} aria-label={placeholder} value={query} spellCheck={false} autoComplete="off"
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

export function QuickSwitcher() {
  const index = useIndex();
  const choices = useMemo(() => {
    const parentPath = (id: string) => index.path(id).split('/').slice(0, -1).join('/');
    const notes = recentFirst(index.notes).flatMap((n): Choice[] => [
      { id: n.id, label: n.name, detail: parentPath(n.id), run: (e) => ws.openEntry(n.id, ws.eventOptions(e)) },
      ...index.parsed.get(n.id)!.aliases.map((a) => ({ id: `${n.id}:${a}`, label: a, detail: `alias of ${n.name}`, run: (e: { metaKey: boolean; ctrlKey: boolean }) => ws.openEntry(n.id, ws.eventOptions(e)) })),
    ]);
    return [...notes, ...index.files.map((f): Choice => ({ id: f.id, label: f.name, detail: parentPath(f.id) || 'attachment', run: (e) => ws.openEntry(f.id, ws.eventOptions(e)) }))];
  }, [index]);
  const create = useMemo(() => (q: string): Choice | null => {
    const name = cleanName(q);
    if (!name || index.resolve(name)) return null;
    return { id: 'create', label: `Create "${name}"`, run: (e) => ws.openEntry(createNote({ name }).id, ws.eventOptions(e)) };
  }, [index]);
  return <Picker title="Quick switcher" placeholder="Find or create a note" choices={choices} extra={create} empty="Your vault is empty. Type a name to create the first note." />;
}

export function CommandPalette() {
  const choices = useMemo(() => {
    const hasNote = ws.activeNoteId() !== null;
    return COMMANDS.filter((c) => c.id !== 'palette' && (hasNote || !c.needsNote)).map((c): Choice => ({ id: c.id, label: c.name, hint: c.keys && keyLabel(c.keys), run: c.run }));
  }, []);
  return <Picker title="Command palette" placeholder="Type a command" choices={choices} empty="No matching commands" />;
}

export function TemplatePicker({ noteId }: { noteId: string }) {
  useIndex(); // the list follows the vault while it is open
  const choices = templateNotes().map((n): Choice => ({ id: n.id, label: n.name, run: () => applyTemplateTo(noteId, n) }));
  return <Picker title="Insert template" placeholder="Choose a template" choices={choices} empty={`No templates yet. Notes in the "${getSettings().templateFolder}" folder appear here.`} />;
}

export function MovePicker({ id }: { id: string }) {
  const index = useIndex();
  const choices: Choice[] = [
    { id: 'root', label: 'Top level', run: () => move(id, null) },
    ...index.folders.filter((f) => canMove(id, f.id)).map((f): Choice => ({ id: f.id, label: index.path(f.id), run: () => move(id, f.id) })).sort((a, b) => a.label.localeCompare(b.label)),
  ];
  const create = (q: string): Choice | null => (cleanName(q) && !index.findFolder(q) ? { id: 'create', label: `New folder "${cleanName(q)}"`, run: () => move(id, createFolder(q, null).id) } : null);
  return <Picker title="Move to folder" placeholder="Choose a folder" choices={choices} extra={create} empty="No matching folders" />;
}
