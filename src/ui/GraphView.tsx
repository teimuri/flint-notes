import { type SimulationLinkDatum, type SimulationNodeDatum, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force';
import { Maximize, SlidersHorizontal } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type VaultIndex, useIndex } from '../vault/linkIndex';
import { createFromLink } from '../vault/ops';
import { parseQuery, searchNote } from '../vault/search';
import { openTag } from './ui';
import * as ws from './workspace';

type Kind = 'note' | 'file' | 'missing' | 'tag';
interface Node extends SimulationNodeDatum { id: string; label: string; kind: Kind; degree: number }
interface Link extends SimulationLinkDatum<Node> { source: Node | string; target: Node | string }
interface Options { query: string; tags: boolean; files: boolean; missing: boolean; orphans: boolean; depth: number; spread: number; distance: number; labels: number }

const KEY = 'flint.graph';
const DEFAULTS: Options = { query: '', tags: false, files: false, missing: true, orphans: true, depth: 1, spread: 120, distance: 60, labels: 1 };

function buildGraph(index: VaultIndex, o: Options, center: string | null): { nodes: Node[]; links: [string, string][] } {
  const nodes = new Map<string, Node>();
  const edges = new Map<string, [string, string]>();
  const query = o.query.trim() && !center ? parseQuery(o.query) : null;
  const allowed = query?.groups.length ? new Set(index.notes.filter((n) => searchNote(n, index, query)).map((n) => n.id)) : null;
  const node = (id: string, label: string, kind: Kind) => { let n = nodes.get(id); if (!n) nodes.set(id, (n = { id, label, kind, degree: 0 })); return n; };
  const edge = (a: string, b: string) => { if (a !== b) edges.set(a < b ? `${a}|${b}` : `${b}|${a}`, [a, b]); };

  for (const n of index.notes) if (!allowed || allowed.has(n.id)) node(n.id, n.name, 'note');
  for (const n of index.notes) {
    if (!nodes.has(n.id)) continue;
    for (const l of index.out.get(n.id)!) {
      if (l.to_) {
        const target = index.entries.get(l.to_);
        if (target?.kind === 'file') { if (!o.files) continue; node(l.to_, target.name, 'file'); }
        if (nodes.has(l.to_)) edge(n.id, l.to_);
      } else if (o.missing) { const id = `?${l.target.toLowerCase()}`; node(id, l.target, 'missing'); edge(n.id, id); }
    }
    if (o.tags) for (const t of index.parsed.get(n.id)!.tags) { const id = `#${t.tag.toLowerCase()}`; node(id, `#${t.tag}`, 'tag'); edge(n.id, id); }
  }
  let links = [...edges.values()];
  if (center) {
    const near = new Map<string, Set<string>>();
    for (const [a, b] of links) { near.set(a, (near.get(a) ?? new Set()).add(b)); near.set(b, (near.get(b) ?? new Set()).add(a)); }
    const keep = new Set([center]);
    for (let d = 0, edgeOf = [center]; d < o.depth; d++) {
      const next: string[] = [];
      for (const id of edgeOf) for (const m of near.get(id) ?? []) if (!keep.has(m)) { keep.add(m); next.push(m); }
      edgeOf = next;
    }
    for (const id of [...nodes.keys()]) if (!keep.has(id)) nodes.delete(id);
    links = links.filter(([a, b]) => keep.has(a) && keep.has(b));
  }
  for (const [a, b] of links) { nodes.get(a)!.degree++; nodes.get(b)!.degree++; }
  if (!o.orphans && !center) for (const n of [...nodes.values()]) if (!n.degree) nodes.delete(n.id);
  return { nodes: [...nodes.values()], links };
}

const radius = (n: Node) => 3.5 + Math.sqrt(n.degree) * 1.7;

/** Force-directed map of the vault. With `center` it shows only that note's neighborhood. */
export function GraphView({ center = null }: { center?: string | null }) {
  const index = useIndex();
  const [options, setOptions] = useState<Options>(() => { try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Options>), query: '' }; } catch { return DEFAULTS; } });
  const [panel, setPanel] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const positions = useRef(new Map<string, { x: number; y: number }>());
  const engine = useRef<{ fit: () => void } | null>(null);
  const set = (patch: Partial<Options>) => setOptions((o) => { const next = { ...o, ...patch }; localStorage.setItem(KEY, JSON.stringify({ ...next, query: '' })); return next; });

  const shape = useMemo(() => buildGraph(index, options, center), [index, options.query, options.tags, options.files, options.missing, options.orphans, options.depth, center]);
  // Editing text rebuilds the index often; only restart the layout if the graph itself is different.
  const signature = useMemo(() => shape.nodes.map((n) => `${n.id}:${n.label}`).join() + shape.links.join(';'), [shape]);

  useEffect(() => {
    const el = canvas.current!;
    const g = el.getContext('2d')!;
    const nodes = shape.nodes.map((n) => ({ ...n, ...(positions.current.get(n.id) ?? {}) }));
    const known = nodes.filter((n) => n.x !== undefined).length;
    const links: Link[] = shape.links.map(([source, target]) => ({ source, target }));
    const near = new Map<string, Set<string>>();
    for (const [a, b] of shape.links) { near.set(a, (near.get(a) ?? new Set()).add(b)); near.set(b, (near.get(b) ?? new Set()).add(a)); }
    let view = { x: 0, y: 0, k: center ? 1.1 : Math.max(0.25, Math.min(1, 14 / Math.sqrt(nodes.length || 1))) };
    let hover: Node | null = null;
    let frame = 0;
    let touched = false;
    let width = 0;
    let height = 0;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const sim = forceSimulation(nodes)
      .force('link', forceLink<Node, Link>(links).id((n) => n.id).distance(options.distance).strength((l) => 1 / Math.min((l.source as Node).degree, (l.target as Node).degree)))
      .force('charge', forceManyBody().strength(-options.spread).distanceMax(700))
      .force('x', forceX(0).strength(0.045)).force('y', forceY(0).strength(0.045))
      .force('collide', forceCollide<Node>((n) => radius(n) + 3))
      .alpha(known > nodes.length * 0.7 ? 0.25 : 1);

    const draw = () => {
      frame = 0;
      const css = getComputedStyle(el);
      const color = (name: string) => css.getPropertyValue(name).trim();
      const colors: Record<Kind, string> = { note: color('--text-muted'), file: color('--orange'), missing: color('--border-strong'), tag: color('--green') };
      const accent = color('--accent');
      const ratio = window.devicePixelRatio || 1;
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.clearRect(0, 0, width, height);
      g.translate(width / 2 + view.x, height / 2 + view.y);
      g.scale(view.k, view.k);
      const lit = hover ? new Set([hover.id, ...(near.get(hover.id) ?? [])]) : null;
      g.lineWidth = 1 / view.k;
      for (const l of links) {
        const s = l.source as Node;
        const t = l.target as Node;
        const on = hover && (s === hover || t === hover);
        g.strokeStyle = on ? accent : color('--border-strong');
        g.globalAlpha = lit ? (on ? 0.9 : 0.12) : 0.55;
        g.beginPath();
        g.moveTo(s.x!, s.y!);
        g.lineTo(t.x!, t.y!);
        g.stroke();
      }
      for (const n of nodes) {
        g.globalAlpha = lit && !lit.has(n.id) ? 0.18 : 1;
        g.fillStyle = n === hover || n.id === center ? accent : colors[n.kind];
        g.beginPath();
        g.arc(n.x!, n.y!, radius(n), 0, Math.PI * 2);
        g.fill();
      }
      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.fillStyle = color('--text');
      const size = 11.5 / Math.max(view.k, 0.7);
      g.font = `${size}px ${css.fontFamily}`;
      for (const n of nodes) {
        const focus = lit?.has(n.id);
        // Labels of well-connected notes appear first as you zoom in.
        const alpha = focus ? 1 : lit ? 0 : Math.max(0, Math.min(1, (view.k * options.labels * (1 + n.degree / 12) - 0.75) * 2.2));
        if (alpha <= 0.02) continue;
        g.globalAlpha = alpha;
        const text = n.label.length > 34 ? `${n.label.slice(0, 32)}…` : n.label;
        g.fillText(text, n.x!, n.y! + radius(n) + 3 / view.k);
      }
      g.globalAlpha = 1;
    };
    const request = () => { frame ||= requestAnimationFrame(draw); };
    const fit = () => {
      if (!nodes.length || !width) return;
      const xs = nodes.map((n) => n.x!);
      const ys = nodes.map((n) => n.y!);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const k = Math.min(center ? 1.4 : 1.8, Math.max(0.08, Math.min((width - 70) / (x1 - x0 + 40), (height - 70) / (y1 - y0 + 40))));
      view = { k, x: (-(x0 + x1) / 2) * k, y: (-(y0 + y1) / 2) * k };
      request();
    };
    engine.current = { fit: () => { touched = false; fit(); } };
    sim.on('tick', () => { if (!touched) fit(); request(); });
    sim.on('end', () => { for (const n of nodes) positions.current.set(n.id, { x: n.x!, y: n.y! }); });
    if (reduceMotion) { sim.stop(); sim.tick(200); setTimeout(fit); }

    const ro = new ResizeObserver(() => {
      width = el.clientWidth;
      height = el.clientHeight;
      const ratio = window.devicePixelRatio || 1;
      el.width = width * ratio;
      el.height = height * ratio;
      if (!touched) fit();
      draw();
    });
    ro.observe(el);

    const toWorld = (px: number, py: number) => ({ x: (px - width / 2 - view.x) / view.k, y: (py - height / 2 - view.y) / view.k });
    const at = (px: number, py: number, slack: number): Node | null => {
      const p = toWorld(px, py);
      let best: Node | null = null;
      let bestD = Infinity;
      for (const n of nodes) {
        const d = Math.hypot(n.x! - p.x, n.y! - p.y) - radius(n);
        if (d < slack / view.k && d < bestD) { best = n; bestD = d; }
      }
      return best;
    };
    const zoomAt = (px: number, py: number, factor: number) => {
      const k = Math.max(0.05, Math.min(6, view.k * factor));
      const cx = px - width / 2;
      const cy = py - height / 2;
      view = { k, x: cx - ((cx - view.x) / view.k) * k, y: cy - ((cy - view.y) / view.k) * k };
      touched = true;
      request();
    };
    const pointers = new Map<number, { x: number; y: number }>();
    let grabbed: Node | null = null;
    let travelled = 0;
    const local = (e: PointerEvent | WheelEvent) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const down = (e: PointerEvent) => {
      el.setPointerCapture(e.pointerId);
      const p = local(e);
      pointers.set(e.pointerId, p);
      travelled = 0;
      grabbed = pointers.size === 1 ? at(p.x, p.y, e.pointerType === 'touch' ? 14 : 5) : null;
      if (e.pointerType === 'touch') { hover = grabbed; request(); }
    };
    const moveBy = (e: PointerEvent) => {
      const p = local(e);
      const last = pointers.get(e.pointerId);
      if (!last) {
        const next = at(p.x, p.y, 5);
        if (next !== hover) { hover = next; el.style.cursor = next ? 'pointer' : 'grab'; request(); }
        return;
      }
      if (pointers.size === 2) {
        const [other] = [...pointers.entries()].filter(([id]) => id !== e.pointerId).map(([, v]) => v);
        const before = Math.hypot(last.x - other!.x, last.y - other!.y);
        const after = Math.hypot(p.x - other!.x, p.y - other!.y);
        if (before > 0) zoomAt((p.x + other!.x) / 2, (p.y + other!.y) / 2, after / before);
        view.x += (p.x - last.x) / 2;
        view.y += (p.y - last.y) / 2;
      } else {
        travelled += Math.hypot(p.x - last.x, p.y - last.y);
        if (grabbed) {
          if (travelled > 4) { const w = toWorld(p.x, p.y); grabbed.fx = w.x; grabbed.fy = w.y; touched = true; sim.alphaTarget(0.25).restart(); }
        } else { view.x += p.x - last.x; view.y += p.y - last.y; touched = true; }
      }
      pointers.set(e.pointerId, p);
      request();
    };
    const up = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (grabbed) {
        grabbed.fx = grabbed.fy = null;
        sim.alphaTarget(0);
        if (e.type === 'pointerup' && travelled <= 4) openNode(grabbed, e);
      }
      grabbed = null;
      if (e.pointerType === 'touch') { hover = null; request(); }
    };
    const openNode = (n: Node, e: PointerEvent) => {
      if (n.kind === 'tag') openTag(n.label.slice(1));
      else if (n.kind === 'missing') ws.openEntry(createFromLink(n.label).id, ws.eventOptions(e));
      else ws.openEntry(n.id, center ? ws.eventOptions(e) : { newTab: true });
    };
    const wheel = (e: WheelEvent) => { e.preventDefault(); const p = local(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018))); };
    const leave = () => { if (hover && !pointers.size) { hover = null; request(); } };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', moveBy);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('wheel', wheel, { passive: false });
    const themes = new MutationObserver(request);
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    return () => {
      for (const n of nodes) if (n.x !== undefined) positions.current.set(n.id, { x: n.x, y: n.y! });
      sim.stop();
      ro.disconnect();
      themes.disconnect();
      cancelAnimationFrame(frame);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', moveBy);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('wheel', wheel);
    };
  }, [signature, center, options.spread, options.distance, options.labels]);

  const check = (key: 'tags' | 'files' | 'missing' | 'orphans', label: string) => <label className="check"><input type="checkbox" checked={options[key]} onChange={(e) => set({ [key]: e.target.checked })} /> {label}</label>;
  return (
    <div className={`graph${center ? ' is-local' : ''}`} data-no-swipe>
      <canvas ref={canvas} role="img" aria-label={`Graph with ${shape.nodes.length} items and ${shape.links.length} links`} />
      {!shape.nodes.length && <p className="graph-empty">Nothing to show with these filters.</p>}
      <div className="graph-tools">
        <button className="icon-button" title="Fit to view" aria-label="Fit to view" onClick={() => engine.current?.fit()}><Maximize size={16} /></button>
        <button className={`icon-button${panel ? ' is-on' : ''}`} title="Graph options" aria-label="Graph options" aria-expanded={panel} onClick={() => setPanel(!panel)}><SlidersHorizontal size={16} /></button>
      </div>
      {panel && (
        <div className="graph-options">
          {!center && <input value={options.query} placeholder="Filter, e.g. path:Work" aria-label="Filter notes" onChange={(e) => set({ query: e.target.value })} />}
          {center && <label className="field"><span>Depth: {options.depth}</span><input type="range" min={1} max={5} value={options.depth} onChange={(e) => set({ depth: Number(e.target.value) })} /></label>}
          {check('tags', 'Tags')}{check('files', 'Attachments')}{check('missing', 'Notes not created yet')}{!center && check('orphans', 'Notes without links')}
          <label className="field"><span>Spread</span><input type="range" min={20} max={400} value={options.spread} onChange={(e) => set({ spread: Number(e.target.value) })} /></label>
          <label className="field"><span>Link length</span><input type="range" min={20} max={200} value={options.distance} onChange={(e) => set({ distance: Number(e.target.value) })} /></label>
          <label className="field"><span>Labels</span><input type="range" min={0.3} max={3} step={0.1} value={options.labels} onChange={(e) => set({ labels: Number(e.target.value) })} /></label>
        </div>
      )}
    </div>
  );
}
