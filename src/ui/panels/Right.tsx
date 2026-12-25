import { ChevronRight, FilePlus2, FileText, Paperclip } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { type Heading, plainHeading } from '../../markdown/parse';
import { type ResolvedLink, useIndex } from '../../vault/linkIndex';
import { getEntry } from '../../vault/store';
import type { Note } from '../../vault/types';
import * as ws from '../workspace';

/** The line around a link, trimmed to a readable length, with the link marked. */
function LinkContext({ body, link }: { body: string; link: { from: number; to: number } }) {
  const lineStart = body.lastIndexOf('\n', link.from - 1) + 1;
  const breakAt = body.indexOf('\n', link.to);
  const lineEnd = breakAt < 0 ? body.length : breakAt;
  const start = Math.max(lineStart, link.from - 70);
  const end = Math.min(lineEnd, link.to + 90);
  return <>{start > lineStart && '…'}{body.slice(start, link.from)}<mark>{body.slice(link.from, link.to)}</mark>{body.slice(link.to, end)}{end < lineEnd && '…'}</>;
}

function Group({ title, count, children }: { title: ReactNode; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="result">
      <div className="result-head">
        <button className="icon-button" aria-expanded={open} aria-label={open ? 'Hide mentions' : 'Show mentions'} onClick={() => setOpen(!open)}><ChevronRight size={14} className={`chevron${open ? ' is-open' : ''}`} /></button>
        {title}<span className="count">{count}</span>
      </div>
      {open && children}
    </div>
  );
}

const NoNote = () => <p className="empty-note">Open a note to see this.</p>;

export function OutlinePanel() {
  const index = useIndex();
  const id = ws.useActiveNoteId();
  const headings = (id && index.parsed.get(id)?.headings) || [];
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  if (!id) return <NoNote />;
  if (!headings.length) return <p className="empty-note">Headings in this note appear here.</p>;
  const base = Math.min(...headings.map((h) => h.level));
  let hiddenBelow = Infinity;
  const go = (h: Heading) => ws.openView(ws.activeTab().view, { reveal: { from: h.from } });
  return (
    <ul className="outline">
      {headings.map((h, i) => {
        if (h.level > hiddenBelow) return null;
        hiddenBelow = Infinity;
        const key = `${id}:${h.level}:${h.text}`;
        const hasChildren = (headings[i + 1]?.level ?? 0) > h.level;
        const closed = hasChildren && shut.has(key);
        if (closed) hiddenBelow = h.level;
        return (
          <li key={`${i}:${h.text}`} style={{ paddingLeft: (h.level - base) * 14 }}>
            {hasChildren ? <button className="icon-button" aria-expanded={!closed} aria-label={closed ? 'Expand' : 'Collapse'} onClick={() => setShut((s) => { const n = new Set(s); if (closed) n.delete(key); else n.add(key); return n; })}><ChevronRight size={13} className={`chevron${closed ? '' : ' is-open'}`} /></button> : <span className="spacer" />}
            <button className="list-link" onClick={() => go(h)}>{plainHeading(h.text)}</button>
          </li>
        );
      })}
    </ul>
  );
}

export function BacklinksPanel() {
  const index = useIndex();
  const id = ws.useActiveNoteId();
  const sources = useMemo(() => (id ? [...(index.back.get(id) ?? [])].map((s) => getEntry(s) as Note).filter(Boolean).sort((a, b) => b.modified - a.modified) : []), [index, id]);
  if (!id) return <NoNote />;
  const note = getEntry(id);
  const mentions = note ? unlinked(index.notes, note as Note, index.back.get(id)) : [];
  return (
    <>
      <h3 className="panel-title">Linked here <span className="count">{sources.length}</span></h3>
      {!sources.length && <p className="empty-note">No notes link here yet.</p>}
      {sources.map((s) => {
        const links = index.out.get(s.id)!.filter((l) => l.to_ === id);
        return (
          <Group key={s.id} count={links.length} title={<button className="result-title" onClick={(e) => ws.openEntry(s.id, ws.eventOptions(e))}>{s.name}</button>}>
            {links.map((l) => <button key={l.from} className="snippet" onClick={(e) => ws.openEntry(s.id, { ...ws.eventOptions(e), reveal: { from: l.from, to: l.to } })}><LinkContext body={s.body} link={l} /></button>)}
          </Group>
        );
      })}
      {mentions.length > 0 && <h3 className="panel-title">Mentioned without a link <span className="count">{mentions.length}</span></h3>}
      {mentions.map(({ note: n, from, to }) => (
        <Group key={n.id} count={1} title={<button className="result-title" onClick={(e) => ws.openEntry(n.id, ws.eventOptions(e))}>{n.name}</button>}>
          <button className="snippet" onClick={(e) => ws.openEntry(n.id, { ...ws.eventOptions(e), reveal: { from, to } })}><LinkContext body={n.body} link={{ from, to }} /></button>
        </Group>
      ))}
    </>
  );
}

function unlinked(notes: Note[], target: Note, linked?: Set<string>): { note: Note; from: number; to: number }[] {
  if (target.name.length < 3 || /^Untitled/.test(target.name)) return [];
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}\\[/])${target.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}\\]])`, 'iu');
  const out = [];
  for (const note of notes) {
    if (note.id === target.id || linked?.has(note.id)) continue;
    const m = pattern.exec(note.body);
    if (m) out.push({ note, from: m.index, to: m.index + m[0].length });
    if (out.length >= 30) break;
  }
  return out;
}

export function OutgoingPanel() {
  const index = useIndex();
  const id = ws.useActiveNoteId();
  if (!id) return <NoNote />;
  const note = getEntry(id) as Note | undefined;
  const links = index.out.get(id) ?? [];
  const groups = new Map<string, ResolvedLink[]>();
  for (const l of links) {
    if (l.to_ === id && !l.target) continue;
    const key = l.to_ ?? `missing:${l.target.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  const list = [...groups.entries()];
  const existing = list.filter(([k]) => !k.startsWith('missing:'));
  const missing = list.filter(([k]) => k.startsWith('missing:'));
  const draw = ([key, ls]: [string, ResolvedLink[]]) => {
    const target = getEntry(ls[0]!.to_);
    const Icon = !target ? FilePlus2 : target.kind === 'file' ? Paperclip : FileText;
    return (
      <Group key={key} count={ls.length} title={<button className={`result-title${target ? '' : ' is-missing'}`} title={target ? undefined : 'Create this note'} onClick={(e) => ws.openLink(ls[0]!.target, id, ws.eventOptions(e))}><Icon size={13} aria-hidden /> {target?.name ?? ls[0]!.target}</button>}>
        {ls.map((l) => <button key={l.from} className="snippet" onClick={() => ws.openView(ws.activeTab().view, { reveal: { from: l.from, to: l.to } })}><LinkContext body={note!.body} link={l} /></button>)}
      </Group>
    );
  };
  return (
    <>
      <h3 className="panel-title">Links in this note <span className="count">{existing.length}</span></h3>
      {!existing.length && <p className="empty-note">Type [[ to link to another note.</p>}
      {existing.map(draw)}
      {missing.length > 0 && <h3 className="panel-title">Not created yet <span className="count">{missing.length}</span></h3>}
      {missing.map(draw)}
    </>
  );
}
