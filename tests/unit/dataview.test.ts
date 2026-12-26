import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { notesNaming, previewOf, readView } from '@/dataview/query';
import * as ops from '@/vault/ops';
import { useVault } from '@/vault/store';
import { DEFAULT_SETTINGS } from '@/vault/types';

const CODE = /```dataviewjs\n([\s\S]*?)```/.exec(readFileSync('tests/fixtures/obsidian-template.md', 'utf8'))![1]!;
/** The list of every note that links here, as written for Dataview. */
const LINKING = 'for (let p of dv.pages("[[]]")) {\n  dv.header(3, p.file.link);\n  let text = await dv.io.load(p.file.path);\n  let shown = text.split("\\n").slice(0, 4);\n  dv.paragraph(shown.join("\\n\\n"));\n}\n';
beforeEach(() => useVault.setState({ entries: new Map(), settings: DEFAULT_SETTINGS }));

describe('reading a block', () => {
  it('knows its own, and the same list written for Dataview', () => {
    expect(readView('sub-content', '')).toEqual({ property: 'Parents', lines: 3, lists: false });
    expect(readView('dataviewjs', CODE)).toEqual({ property: 'Parents', lines: 2, lists: true });
    expect(readView('dataviewjs', CODE.replaceAll('p.Parents', 'p["Part of"]'))).toEqual({ property: 'Part of', lines: 2, lists: true });
    expect(readView('dataviewjs', CODE.replace('shown.push(line);', 'if (/^[-*+]\\s/.test(line)) continue; shown.push(line);'))).toEqual({ property: 'Parents', lines: 2, lists: false });
    expect(readView('dataviewjs', LINKING)).toEqual({ property: null, lines: 4, lists: true });
  });
  it('leaves every other block alone', () => {
    expect(readView('js', CODE)).toBeNull();
    expect(readView('dataview', 'LIST FROM #a')).toBeNull();
    expect(readView('dataviewjs', LINKING.replace('[[]]', '#a'))).toBeNull();
    expect(readView('dataviewjs', 'for (let p of dv.pages("[[]]")) dv.paragraph(p.file.name)')).toBeNull();
    expect(readView('dataviewjs', 'dv.list(dv.pages("#a").where(p => p.done).file.link)')).toBeNull();
    expect(readView('dataviewjs', 'let me = dv.current(); dv.list(dv.pages().where(p => p.rating > 3))')).toBeNull();
  });
});

describe('notes that name another one', () => {
  it('counts links in that property only, however it is written', () => {
    const top = ops.createNote({ name: 'Top' });
    const add = (name: string, body: string) => ops.createNote({ name, body });
    add('B list', '---\ntitle: x\nParents:\n  - "[[Other]]"\n  - "[[Top]]"\n---\n');
    add('A line', '---\nparents: "[[Top|the top]]"\ntags: [a]\n---\n');
    add('C bare', '---\nParents: [[Top]]\n---\n');
    add('D quoted name', '---\n"Parents": ["[[Top]]"]\n---\n');
    add('Mentions it', '---\nParents:\n  - "[[Other]]"\n---\nSee [[Top]].');
    add('Another property', '---\nParents: []\nrelated:\n  - "[[Top]]"\n---\n');
    add('Trashed', '---\nParents: "[[Top]]"\n---\n');
    ops.trashEntry([...useVault.getState().entries.values()].find((e) => e.kind === 'note' && e.name === 'Trashed')!.id);
    expect(notesNaming(top.id, 'Parents').map((n) => n.name)).toEqual(['A line', 'B list', 'C bare', 'D quoted name']);
    expect(notesNaming(top.id, 'related').map((n) => n.name)).toEqual(['Another property']);
  });
  it('counts a link anywhere when no property is asked for', () => {
    const top = ops.createNote({ name: 'Top', body: 'I link to [[Top]] myself.' });
    ops.createNote({ name: 'In the text', body: 'See [[Top]] and [[Top|again]].' });
    ops.createNote({ name: 'As a parent', body: '---\nParents: "[[Top]]"\n---\n' });
    ops.createNote({ name: 'Not at all', body: 'Top' });
    expect(notesNaming(top.id, null).map((n) => n.name)).toEqual(['As a parent', 'In the text']);
  });
  it('follows a rename, and tells notes with the same name apart', () => {
    const a = ops.createNote({ name: 'Plan', folder: ops.ensureFolder('Work') });
    const b = ops.createNote({ name: 'Plan', folder: ops.ensureFolder('Home') });
    const child = ops.createNote({ name: 'Child', body: '---\nParents:\n  - "[[Home/Plan]]"\n---\n' });
    expect(notesNaming(a.id, 'Parents')).toEqual([]);
    expect(notesNaming(b.id, 'Parents').map((n) => n.id)).toEqual([child.id]);
    ops.renameEntry(b.id, 'Garden');
    expect(notesNaming(b.id, 'Parents').map((n) => n.id)).toEqual([child.id]);
  });
});

describe('previews', () => {
  it('take the first lines of plain text', () => {
    expect(previewOf('---\ntitle: x\n---\n\nOne.\n\n- item\n> quote\n| a | b |\n1. first\n![[pic.png]]\n---\nkey:: value\nTwo with **bold**.\n```js\nno\n```\n$$\nx\n$$\nThree.\nFour.', 3)).toBe('One.\n\nTwo with **bold**.\n\nThree.');
  });
  it('can keep lists and quotes', () => {
    expect(previewOf('- item\n| a | b |\n> quote\n1. first\nText.', 3, true)).toBe('- item\n\n> quote\n\n1. first');
  });
  it('stop at a heading, and can be empty', () => {
    expect(previewOf('Before.\n## Part\nAfter.', 3)).toBe('Before.');
    expect(previewOf('---\na: 1\n---\n\n\n### Sub-Content\n```sub-content\n```\n', 3)).toBe('');
  });
});
