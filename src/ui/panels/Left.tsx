import { CaseSensitive, ChevronRight, HelpCircle, PinOff, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useIndex } from '../../vault/linkIndex';
import { togglePin } from '../../vault/ops';
import { type Match, type SearchResult, parseQuery, searchVault } from '../../vault/search';
import { getEntry, useVault } from '../../vault/store';
import { commitAll } from '../../editor/hub';
import { openTag, useUi } from '../ui';
import * as ws from '../workspace';
import { entryMenu } from './Explorer';

export function MatchText({ match }: { match: Match }) {
  return <>{match.text.slice(0, match.start)}<mark>{match.text.slice(match.start, match.end)}</mark>{match.text.slice(match.end)}</>;
}

export function SearchPanel() {
  const index = useIndex();
  const text = useUi((s) => s.searchText);
  const focus = useUi((s) => s.searchFocus);
  const [caseSensitive, setCase] = useState(false);
  const [sort, setSort] = useState<'best' | 'modified' | 'name'>('best');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [limit, setLimit] = useState(50);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [help, setHelp] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const query = useMemo(() => parseQuery(text, caseSensitive), [text, caseSensitive]);

  useEffect(() => { input.current?.focus(); input.current?.select(); }, [focus]);
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(() => { void searchVault(index, query, abort.signal).then((r) => { if (r) setResults(r); }); }, 120);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [index, query]);
  useEffect(() => setLimit(50), [query]);

  const sorted = useMemo(() => [...results].sort((a, b) => (sort === 'name' ? a.note.name.localeCompare(b.note.name) : sort === 'modified' ? b.note.modified - a.note.modified : b.score - a.score || b.note.modified - a.note.modified)), [results, sort]);
  const total = results.reduce((n, r) => n + r.total, 0);
  const active = query.groups.length > 0;
  const open = (id: string, m: Match | undefined, e: { metaKey: boolean; ctrlKey: boolean }) => { commitAll(); ws.openEntry(id, { ...ws.eventOptions(e), reveal: m && { from: m.from, to: m.to } }); };

  return (
    <section className="panel" aria-label="Search">
      <div className="search-box">
        <Search size={15} aria-hidden />
        <input ref={input} value={text} placeholder="Search all notes" aria-label="Search all notes" spellCheck={false} onChange={(e) => useUi.setState({ searchText: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter' && sorted[0]) open(sorted[0].note.id, sorted[0].matches[0], e); }} />
        {text && <button className="icon-button" aria-label="Clear search" onClick={() => { useUi.setState({ searchText: '' }); input.current?.focus(); }}><X size={14} /></button>}
        <button className={`icon-button${caseSensitive ? ' is-on' : ''}`} aria-pressed={caseSensitive} aria-label="Match case" title="Match case" onClick={() => setCase(!caseSensitive)}><CaseSensitive size={16} /></button>
        <button className={`icon-button${help ? ' is-on' : ''}`} aria-expanded={help} aria-label="Search tips" title="Search tips" onClick={() => setHelp(!help)}><HelpCircle size={15} /></button>
      </div>
      {(help || !text) && (
        <dl className="search-help">
          {[['tag:#work', 'notes with a tag, including nested ones'], ['path:Projects', 'notes in matching folders'], ['file:plan', 'names only'], ['"exact phrase"', 'words in this order'], ['-draft', 'leave out matches'], ['one OR two', 'either word'], ['/\\d{4}/', 'regular expression']].map(([k, v]) => (
            <div key={k}><dt><button onClick={() => { useUi.setState({ searchText: `${text ? `${text.trim()} ` : ''}${k}` }); input.current?.focus(); }}>{k}</button></dt><dd>{v}</dd></div>
          ))}
        </dl>
      )}
      {query.error && <p className="form-error">{query.error}</p>}
      {active && (
        <div className="search-summary" role="status">
          <span>{results.length.toLocaleString()} {results.length === 1 ? 'note' : 'notes'}{total > 0 && `, ${total.toLocaleString()} ${total === 1 ? 'match' : 'matches'}`}</span>
          <select aria-label="Sort results" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}><option value="best">Best match</option><option value="modified">Recently edited</option><option value="name">Name</option></select>
        </div>
      )}
      <div className="panel-scroll">
        {active && sorted.slice(0, limit).map((r) => {
          const shut = closed.has(r.note.id);
          return (
            <div key={r.note.id} className="result">
              <div className="result-head">
                <button className="icon-button" aria-label={shut ? 'Show matches' : 'Hide matches'} aria-expanded={!shut} disabled={!r.matches.length} onClick={() => setClosed((c) => { const n = new Set(c); if (shut) n.delete(r.note.id); else n.add(r.note.id); return n; })}><ChevronRight size={14} className={`chevron${shut ? '' : ' is-open'}`} /></button>
                <button className="result-title" onClick={(e) => open(r.note.id, r.matches[0], e)}>{r.note.name}</button>
                {r.total > 0 && <span className="count">{r.total}</span>}
              </div>
              {!shut && r.matches.slice(0, 8).map((m, i) => <button key={i} className="snippet" onClick={(e) => open(r.note.id, m, e)}><MatchText match={m} /></button>)}
              {!shut && r.total > 8 && <p className="more">{(r.total - 8).toLocaleString()} more in this note</p>}
            </div>
          );
        })}
        {active && sorted.length > limit && <button className="button is-wide" onClick={() => setLimit(limit + 100)}>Show more notes</button>}
        {active && !sorted.length && <p className="empty-note">No notes match.</p>}
      </div>
    </section>
  );
}

interface TagNode { name: string; full: string; count: number; children: TagNode[] }

export function TagPanel() {
  const index = useIndex();
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const tree = useMemo(() => {
    const root: TagNode[] = [];
    for (const { label } of [...index.tags.values()].sort((a, b) => a.label.localeCompare(b.label))) {
      let level = root;
      let full = '';
      for (const part of label.split('/')) {
        full = full ? `${full}/${part}` : part;
        let node = level.find((n) => n.name.toLowerCase() === part.toLowerCase());
        if (!node) level.push((node = { name: part, full, count: index.notesWithTag(full).size, children: [] }));
        level = node.children;
      }
    }
    return root;
  }, [index]);
  const draw = (nodes: TagNode[], depth: number) => nodes.map((n) => {
    const closed = shut.has(n.full);
    return (
      <li key={n.full}>
        <div className="tag-row" style={{ paddingLeft: 6 + depth * 14 }}>
          {n.children.length ? <button className="icon-button" aria-label={closed ? `Expand ${n.full}` : `Collapse ${n.full}`} aria-expanded={!closed} onClick={() => setShut((s) => { const next = new Set(s); if (closed) next.delete(n.full); else next.add(n.full); return next; })}><ChevronRight size={14} className={`chevron${closed ? '' : ' is-open'}`} /></button> : <span className="spacer" />}
          <button className="tag-name" onClick={() => openTag(n.full)}><i>#</i>{n.name}</button><span className="count">{n.count}</span>
        </div>
        {n.children.length > 0 && !closed && <ul>{draw(n.children, depth + 1)}</ul>}
      </li>
    );
  });
  return (
    <section className="panel" aria-label="Tags">
      <div className="panel-scroll">{tree.length ? <ul className="tag-tree">{draw(tree, 0)}</ul> : <p className="empty-note">Type #tag in a note and it shows up here. Use #area/topic to nest tags.</p>}</div>
    </section>
  );
}

export function PinnedPanel() {
  const index = useIndex();
  const pinned = useVault((s) => s.settings.pinned);
  const activeId = ws.useActiveNoteId();
  const entries = pinned.map((id) => getEntry(id)).filter((e) => e && e.trashedAt === null);
  return (
    <section className="panel" aria-label="Pinned notes">
      <div className="panel-scroll">
        {!entries.length && <p className="empty-note">Pin a note from its menu to keep it here.</p>}
        <ul className="plain-list">
          {entries.map((e) => (
            <li key={e!.id} className={e!.id === activeId ? 'is-active' : ''} onContextMenu={(ev) => { ev.preventDefault(); entryMenu(ev, e!, index); }}>
              <button className="list-link" onClick={(ev) => ws.openEntry(e!.id, ws.eventOptions(ev))}>{e!.name}</button>
              <button className="icon-button" aria-label={`Unpin ${e!.name}`} title="Unpin" onClick={() => togglePin(e!.id)}><PinOff size={14} /></button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
