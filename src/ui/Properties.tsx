import { AlertTriangle, Calendar, CalendarClock, CheckSquare, ChevronRight, Hash, List, Pencil, Plus, Text, X } from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from 'react';
import { editBody } from '../editor/hub';
import { type Property, type PropertyType, type PropertyValue, readProperties, removeProperty, renameProperty, setProperty } from '../markdown/properties';
import { getIndex } from '../vault/linkIndex';
import type { Note } from '../vault/types';
import { addPropertyTo } from './actions';
import { linkItems } from './linkMenu';
import { openTag, showMenu, useUi } from './ui';
import * as ws from './workspace';

const ICONS: Record<PropertyType, typeof Text> = { text: Text, list: List, number: Hash, checkbox: CheckSquare, date: Calendar, datetime: CalendarClock };
const TYPE_NAMES: [PropertyType, string][] = [['text', 'Text'], ['list', 'List'], ['number', 'Number'], ['checkbox', 'Checkbox'], ['date', 'Date'], ['datetime', 'Date and time']];
/** Lists that hold links to other notes: any that already has one, and "Parents" even while it is empty. */
const holdsLinks = (name: string, values: string[]) => /^parents?$/i.test(name) || values.some((v) => WIKI.test(v));
const WIKI = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/;

function convert(value: PropertyValue, to: PropertyType): PropertyValue {
  const text = Array.isArray(value) ? value.join(', ') : String(value ?? '');
  const day = new Date();
  const iso = new Date(day.getTime() - day.getTimezoneOffset() * 60_000).toISOString();
  switch (to) {
    case 'text': return text;
    case 'list': return Array.isArray(value) ? value : text ? text.split(',').map((s) => s.trim()).filter(Boolean) : [];
    case 'number': return Number.isFinite(parseFloat(text)) ? parseFloat(text) : 0;
    case 'checkbox': return /^(true|yes|1)$/i.test(text);
    case 'date': return /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0] ?? iso.slice(0, 10);
    case 'datetime': return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.exec(text)?.[0] ?? iso.slice(0, 16);
  }
}

/** Editor for a note's YAML frontmatter. Changes go straight into the note text, and edits to the text show up here. */
export function Properties({ note }: { note: Note }) {
  const [open, setOpen] = useState(true);
  const data = readProperties(note.body);
  if (!data) return null;
  if (data.error) return <p className="properties-error"><AlertTriangle size={15} aria-hidden /> The properties in this note can't be read. Fix them in Source Mode. <small>{data.error}</small></p>;
  return (
    <section className="properties" aria-label="Properties">
      <button className="properties-toggle" aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight size={14} className={`chevron${open ? ' is-open' : ''}`} /> Properties</button>
      {open && (
        <>
          {data.properties.map((p) => <PropertyRow key={p.key} note={note} property={p} />)}
          <button className="property-add" onClick={() => addPropertyTo(note.id)}><Plus size={14} /> Add property</button>
        </>
      )}
    </section>
  );
}

function PropertyRow({ note, property: p }: { note: Note; property: Property }) {
  const wanted = useUi((s) => s.renaming === `prop:${note.id}:${p.key}`);
  const [name, setName] = useState(p.key);
  const input = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => { if (wanted) { input.current?.focus(); input.current?.select(); useUi.setState({ renaming: null }); } }, [wanted]);
  const Icon = ICONS[p.type];
  const set = (value: PropertyValue) => editBody(note.id, (body) => setProperty(body, p.key, value));
  const saveName = () => { const next = name.trim(); if (next && next !== p.key) editBody(note.id, (b) => renameProperty(b, p.key, next)); else setName(p.key); };
  return (
    <div className="property" ref={row}>
      <button className="icon-button" title="Property options" aria-label={`Options for ${p.key}`} onClick={(e) => showMenu(e, [
        ...TYPE_NAMES.map(([type, label]) => ({ label, checked: type === p.type, run: () => set(convert(p.value, type)) })),
        { label: '', separator: true }, { label: 'Remove property', danger: true, run: () => editBody(note.id, (b) => removeProperty(b, p.key)) },
      ])}><Icon size={15} /></button>
      <input ref={input} className="property-name" aria-label="Property name" value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} onBlur={saveName}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); row.current?.querySelector<HTMLInputElement>('.property-value input')?.focus(); } }} />
      <div className="property-value"><ValueEditor note={note} property={p} onChange={set} /></div>
    </div>
  );
}

function ValueEditor({ note, property: p, onChange }: { note: Note; property: Property; onChange: (v: PropertyValue) => void }) {
  if (p.type === 'checkbox') return <input type="checkbox" className="task-box" aria-label={p.key} checked={p.value === true} onChange={(e) => onChange(e.target.checked)} />;
  if (p.type === 'date' || p.type === 'datetime') return <input type={p.type === 'date' ? 'date' : 'datetime-local'} aria-label={p.key} value={String(p.value ?? '')} onChange={(e) => onChange(e.target.value)} />;
  if (p.type === 'list') return <Chips note={note} name={p.key} values={p.value as string[]} onChange={onChange} />;
  if (p.type === 'text' && WIKI.test(String(p.value))) return <LinkValue note={note} name={p.key} value={String(p.value)} onChange={onChange} />;
  return <LazyInput label={p.key} type={p.type === 'number' ? 'number' : 'text'} value={String(p.value ?? '')} onSave={(v) => onChange(p.type === 'number' ? (v === '' ? null : Number(v)) : v)} />;
}

function linkMenu(e: MouseEvent, href: string, noteId: string): void {
  e.preventDefault();
  showMenu(e, linkItems({ href }, { noteId, openLink: (to, how) => ws.openLink(to, noteId, ws.eventOptions(how)) }));
}

/** A single link: shown as a link, and as text only while it is edited. */
function LinkValue({ note, name, value, onChange }: { note: Note; name: string; value: string; onChange: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  if (editing) return <LazyInput label={name} type="text" value={value} autoFocus onSave={onChange} onDone={() => setEditing(false)} />;
  const link = WIKI.exec(value)!;
  return (
    <div className="chips">
      <span className="chip">
        <button className="is-link" onContextMenu={(e) => linkMenu(e, link[1]!, note.id)} onClick={(e) => ws.openLink(link[1]!, note.id, ws.eventOptions(e))}>{link[2] ?? link[1]}</button>
        <button className="chip-remove" title="Edit" aria-label={`Edit ${name}`} onClick={() => setEditing(true)}><Pencil size={11} /></button>
      </span>
    </div>
  );
}

/** Saves on leaving the field rather than on every key. */
function LazyInput({ label, type, value, autoFocus, onSave, onDone }: { label: string; type: string; value: string; autoFocus?: boolean; onSave: (v: string) => void; onDone?: () => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <input type={type} step="any" aria-label={label} value={text} placeholder="Empty" autoFocus={autoFocus} onChange={(e) => setText(e.target.value)} onBlur={() => { if (text !== value) onSave(text); onDone?.(); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

function Chips({ note, name, values, onChange }: { note: Note; name: string; values: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('');
  const isTags = /^tags?$/i.test(name);
  const isLinks = !isTags && holdsLinks(name, values);
  const listId = `suggest-${note.id}-${name}`;
  const add = () => {
    const target = isLinks ? getIndex().resolve(text, note.id) : null;
    const next = target ? [`[[${getIndex().linkText(target)}]]`].filter((s) => !values.includes(s)) : text.split(',').map((s) => (isTags ? s.trim().replace(/^#/, '').replace(/\s+/g, '-') : s.trim())).filter((s) => s && !values.includes(s));
    if (next.length) onChange([...values, ...next]);
    setText('');
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if ((e.key === 'Enter' || e.key === ',') && text.trim()) { e.preventDefault(); add(); }
    if (e.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1));
  };
  return (
    <div className="chips">
      {values.map((v, i) => {
        const link = WIKI.exec(v);
        return (
          <span key={`${v}${i}`} className={`chip${isTags ? ' is-tag' : ''}`}>
            {isTags ? <button onClick={() => openTag(v)}>{v}</button> : link ? <button className="is-link" onContextMenu={(e) => linkMenu(e, link[1]!, note.id)} onClick={(e) => ws.openLink(link[1]!, note.id, ws.eventOptions(e))}>{link[2] ?? link[1]}</button> : v}
            <button className="chip-remove" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((_, j) => j !== i))}><X size={11} /></button>
          </span>
        );
      })}
      <input aria-label={`Add to ${name}`} value={text} list={isTags || isLinks ? listId : undefined} placeholder={values.length ? '' : 'Empty'} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onBlur={add} />
      {isLinks && <datalist id={listId}>{getIndex().notes.filter((n) => n.id !== note.id && n.name.toLowerCase().includes(text.trim().toLowerCase())).slice(0, 50).map((n) => <option key={n.id} value={getIndex().linkText(n)} />)}</datalist>}
      {isTags && <datalist id={listId}>{[...getIndex().tags.values()].filter((t) => !values.includes(t.label)).slice(0, 200).map((t) => <option key={t.label} value={t.label} />)}</datalist>}
    </div>
  );
}
