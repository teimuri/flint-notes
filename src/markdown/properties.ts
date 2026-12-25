/** Reads and edits YAML frontmatter while leaving comments, order and formatting of untouched properties alone. */
import { Document, Pair, Scalar, YAMLMap, isMap, isScalar, parseDocument } from 'yaml';
import { splitFrontmatter } from './parse';

export type PropertyType = 'text' | 'list' | 'number' | 'checkbox' | 'date' | 'datetime';
export type PropertyValue = string | number | boolean | string[] | null;
export interface Property { key: string; type: PropertyType; value: PropertyValue }

const LIST_KEYS = new Set(['tags', 'tag', 'aliases', 'alias', 'cssclasses']);

function toProperty(key: string, raw: unknown): Property {
  if (Array.isArray(raw)) return { key, type: 'list', value: raw.map((v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''))) };
  if (LIST_KEYS.has(key.toLowerCase())) {
    const text = raw === null || raw === undefined ? '' : String(raw);
    return { key, type: 'list', value: text.split(key.toLowerCase().startsWith('tag') ? /[\s,]+/ : ',').map((s) => s.trim()).filter(Boolean) };
  }
  if (typeof raw === 'boolean') return { key, type: 'checkbox', value: raw };
  if (typeof raw === 'number') return { key, type: 'number', value: raw };
  if (raw === null || raw === undefined) return { key, type: 'text', value: '' };
  if (typeof raw === 'object') return { key, type: 'text', value: JSON.stringify(raw) };
  const text = String(raw);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return { key, type: 'date', value: text };
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/.test(text)) return { key, type: 'datetime', value: text.replace(' ', 'T') };
  return { key, type: 'text', value: text };
}

export function readProperties(body: string): { properties: Property[]; error: string | null } | null {
  const split = splitFrontmatter(body);
  if (!split) return null;
  const doc = parseDocument(split.raw);
  if (doc.errors.length) return { properties: [], error: doc.errors[0]!.message.split('\n')[0]! };
  if (doc.contents === null) return { properties: [], error: null };
  if (!isMap(doc.contents)) return { properties: [], error: 'Properties must be written as "name: value" lines.' };
  const data = doc.toJS({ maxAliasCount: 50 }) as Record<string, unknown>;
  return { properties: Object.entries(data).map(([k, v]) => toProperty(k, v)), error: null };
}

function openDocument(body: string): Document {
  const split = splitFrontmatter(body);
  const doc: Document = split ? parseDocument(split.raw) : new Document({});
  if (!isMap(doc.contents)) doc.contents = new YAMLMap() as never;
  return doc;
}

function close(body: string, doc: Document): string {
  const rest = body.slice(splitFrontmatter(body)?.to ?? 0);
  const map = doc.contents as unknown as YAMLMap;
  if (!map.items.length) return rest;
  return `---\n${doc.toString({ lineWidth: 0, flowCollectionPadding: false }).trimEnd()}\n---\n${rest}`;
}

export function setProperty(body: string, key: string, value: PropertyValue): string {
  const doc = openDocument(body);
  const node = value === '' || value === null ? new Scalar(null) : doc.createNode(value);
  doc.set(key, node);
  return close(body, doc);
}

export function removeProperty(body: string, key: string): string {
  const doc = openDocument(body);
  doc.delete(key);
  return close(body, doc);
}

export function renameProperty(body: string, from: string, to: string): string {
  const doc = openDocument(body);
  const map = doc.contents as unknown as YAMLMap;
  if (!to.trim() || (to !== from && map.has(to))) return body;
  const pair = map.items.find((p) => (isScalar(p.key) ? String(p.key.value) : String(p.key)) === from) as Pair | undefined;
  if (!pair) return body;
  pair.key = doc.createNode(to.trim());
  return close(body, doc);
}

/** Frontmatter for `body` with a template's properties added. Existing values win, except lists, which are combined. */
export function mergeFrontmatter(body: string, extraYaml: string): string {
  if (!splitFrontmatter(body)) return `---\n${extraYaml}\n---\n`;
  const doc = openDocument(body);
  const extra: unknown = parseDocument(extraYaml).toJS({ maxAliasCount: 50 });
  if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
    const current = (doc.toJS() ?? {}) as Record<string, unknown>;
    for (const [key, value] of Object.entries(extra)) {
      const mine = current[key];
      if (mine === undefined || mine === null || mine === '') doc.set(key, doc.createNode(value));
      else if (Array.isArray(mine) && Array.isArray(value)) doc.set(key, doc.createNode([...new Set([...mine, ...value] as unknown[])]));
    }
  }
  return close(body.slice(0, splitFrontmatter(body)?.to ?? 0), doc);
}
