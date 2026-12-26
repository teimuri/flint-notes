/** Templates: finding them, filling in their placeholders, and combining them with a note. */
import { stringify } from 'yaml';
import { formatDate } from '../lib/dates';
import { mergeFrontmatter } from '../markdown/properties';
import { splitFrontmatter } from '../markdown/parse';
import { getIndex } from '../vault/linkIndex';
import { cleanName, createNote, ensureFolder } from '../vault/ops';
import { getSettings, updateSettings } from '../vault/store';
import type { Note } from '../vault/types';
import { fromTemplater } from './templater';

export interface Answers {
  title: string;
  /** The parent note, or null for none. */
  parent?: Note | null;
  now?: Date;
}

const PLACEHOLDER = /\{\{\s*(date|time|title|parent)(?::([^}]+))?\s*\}\}/gi;
/** A property or list item that is nothing but one placeholder. */
const WHOLE_VALUE = /^(\s*(?:- +|[^\s:-][^:]*: +))(["']?)(\{\{\s*(date|time|title|parent)(?::[^}]+)?\s*\}\})\2\s*$/i;

export function fillTemplate(template: string, { title, parent, now = new Date() }: Answers): string {
  const { dateFormat, timeFormat } = getSettings();
  const fill = (text: string) => text.replace(PLACEHOLDER, (_, name: string, format?: string) => {
    const key = name.toLowerCase();
    if (key === 'title') return title;
    if (key === 'parent') return parent ? `[[${getIndex().linkText(parent)}]]` : '';
    return formatDate(now, format?.trim() || (key === 'date' ? dateFormat : timeFormat));
  });
  const text = fromTemplater(template);
  const head = splitFrontmatter(text);
  if (!head) return fill(text);

  const lines = head.raw.split('\n');
  const out: string[] = [];
  lines.forEach((line, i) => {
    const m = WHOLE_VALUE.exec(line);
    if (!m) { out.push(fill(line)); return; }
    const [, start = '', quote, placeholder = '', name = ''] = m;
    const value = fill(placeholder);
    if (!value) {
      // Without a parent the list stays, but empty.
      if (!start.trimStart().startsWith('-')) out.push(start.trimEnd());
      else if (/:\s*$/.test(out.at(-1) ?? '') && !/^\s*- /.test(lines[i + 1] ?? '')) out.push(`${out.pop()!.trimEnd()} []`);
      return;
    }
    // Names such as "yes", "2026" or "'quoted" need quotes to stay text.
    out.push(start + (quote || /title|parent/i.test(name) ? stringify(value, { lineWidth: 0 }).trimEnd() : value));
  });
  return `---\n${out.join('\n')}\n---\n${fill(text.slice(head.to))}`;
}

/** True for templates that need to know the new note's parent. */
export const asksForParent = (template: Note): boolean => /\{\{\s*parent\s*\}\}/i.test(fromTemplater(template.body));

export function templateNotes(): Note[] {
  const index = getIndex();
  const folder = index.findFolder(getSettings().templateFolder);
  return folder ? index.notes.filter((n) => index.isInside(n.id, folder.id)) : [];
}

const findTemplate = (name: string): Note | null => {
  const found = name ? getIndex().resolve(name) : null;
  return found?.kind === 'note' ? found : null;
};
/** The template new notes start from. "missing" when one is chosen but no longer there. */
export const templateForNewNotes = (): Note | null | 'missing' => {
  const { noteTemplate } = getSettings();
  return noteTemplate ? (findTemplate(noteTemplate) ?? 'missing') : null;
};

/** Combines a template with a note: properties are merged into the frontmatter and the text goes at the cursor. */
export function applyTemplate(body: string, cursor: number, template: string, answers: Answers): { body: string; cursor: number } {
  const filled = fillTemplate(template, answers);
  const props = splitFrontmatter(filled);
  const text = filled.slice(props?.to ?? 0);
  const start = splitFrontmatter(body)?.to ?? 0;
  const at = Math.max(cursor, start);
  const content = body.slice(start, at) + text + body.slice(at);
  const head = props ? mergeFrontmatter(body, props.raw) : body.slice(0, start);
  return { body: head + content, cursor: head.length + (at - start) + text.length };
}

/** Opens the note for a day, creating it from the daily template the first time. */
export function dailyNote(date = new Date()): { note: Note; created: boolean } {
  const s = getSettings();
  const name = cleanName(formatDate(date, s.dailyFormat)) || formatDate(date, 'YYYY-MM-DD');
  const folder = ensureFolder(s.dailyFolder);
  const existing = (getIndex().children.get(folder) ?? []).find((e): e is Note => e.kind === 'note' && e.name === name);
  if (existing) return { note: existing, created: false };
  const template = findTemplate(s.dailyTemplate);
  return { note: createNote({ name, folder, body: template ? fillTemplate(template.body, { title: name }) : '' }), created: true };
}

const STARTER = `---
title: "{{title}}"
Creation Date: "{{date:YYYY-MM-DD}}"
affiliation:
Parents:
  - "{{parent}}"
tags:
---


### <span style="color: #09b1db;">↓ Sub-Content ↓</span>
\`\`\`sub-content
\`\`\`
`;

/** Adds a template that asks for a name and a parent, and starts new notes from it. */
export function addStarterTemplate(): Note {
  const note = createNote({ name: 'Note template', folder: ensureFolder(getSettings().templateFolder), body: STARTER });
  updateSettings({ noteTemplate: getIndex().linkText(note) });
  return note;
}
