import { beforeEach, describe, expect, it } from 'vitest';
import { getIndex } from '@/vault/linkIndex';
import * as ops from '@/vault/ops';
import { getEntry, updateSettings, useVault } from '@/vault/store';
import { DEFAULT_SETTINGS, type Entry, type Note, completeSettings } from '@/vault/types';

const body = (id: string) => (getEntry(id) as Note).body;
const allEntries = () => [...useVault.getState().entries.values()].filter((e): e is Entry => e.kind !== 'config');
beforeEach(() => useVault.setState({ entries: new Map(), settings: DEFAULT_SETTINGS }));

describe('link resolution', () => {
  it('matches names loosely, prefers the same folder, and follows paths', () => {
    const a = ops.ensureFolder('Work/Projects')!;
    const b = ops.ensureFolder('Home')!;
    const work = ops.createNote({ name: 'Plan', folder: a });
    const home = ops.createNote({ name: 'Plan', folder: b });
    const src = ops.createNote({ name: 'Src', folder: b });
    const i = getIndex();
    expect(i.resolve('plan', src.id)?.id).toBe(home.id);
    expect(i.resolve('Projects/Plan')?.id).toBe(work.id);
    expect(i.resolve('work/projects/plan.md')?.id).toBe(work.id);
    expect(i.resolve('Nope')).toBeNull();
    expect(i.linkText(work)).toBe('Work/Projects/Plan');
  });

  it('tracks backlinks, missing notes and nested tags', () => {
    const t = ops.createNote({ name: 'Target' });
    const s = ops.createNote({ name: 'S', body: '[[Target]] [[Ghost]] #area/work\n`[[Target]] #no`' });
    const i = getIndex();
    expect([...i.back.get(t.id)!]).toEqual([s.id]);
    expect(i.missing.get('ghost')!.name).toBe('Ghost');
    expect(i.notesWithTag('area').has(s.id)).toBe(true);
    expect(i.tags.has('no')).toBe(false);
  });

  it('survives folder loops created by edits on two devices', () => {
    const a = ops.createFolder('A', null);
    const b = ops.createFolder('B', a.id);
    useVault.setState((s) => ({ entries: new Map(s.entries).set(a.id, { ...a, folder: b.id }) }));
    const i = getIndex();
    expect(i.folders.length).toBe(2);
    expect((i.children.get(null) ?? []).length).toBeGreaterThan(0);
  });
});

describe('renaming and moving', () => {
  it('updates every link form and keeps aliases, headings, embeds and table pipes', () => {
    const t = ops.createNote({ name: 'Old name' });
    const s = ops.createNote({
      name: 'S',
      body: '[[Old name]] [[old name|Alias]] [[Old name#Part one]] ![[Old name]] [md](Old%20name.md) [h](Old%20name.md#Part%20one)\n| [[Old name\\|x]] |\n`[[Old name]]`',
    });
    expect(ops.renameEntry(t.id, 'New (1)')).toBe(7);
    expect(body(s.id)).toBe(
      '[[New (1)]] [[New (1)|Alias]] [[New (1)#Part one]] ![[New (1)]] [md](New%20%281%29.md) [h](New%20%281%29.md#Part%20one)\n| [[New (1)\\|x]] |\n`[[Old name]]`',
    );
    expect(getIndex().back.get(t.id)!.has(s.id)).toBe(true);
  });

  it('repairs path links when a folder is renamed or a note moves', () => {
    const f = ops.ensureFolder('Alpha')!;
    ops.createNote({ name: 'N', folder: null });
    const n = ops.createNote({ name: 'N', folder: f });
    const s = ops.createNote({ name: 'S', body: '[[Alpha/N]]' });
    ops.renameEntry(f, 'Beta');
    expect(body(s.id)).toBe('[[Beta/N]]');
    ops.moveEntry(n.id, ops.ensureFolder('Gamma/Deep'));
    expect(body(s.id)).toBe('[[Gamma/Deep/N]]');
  });

  it('moves several at once, and gives the second of two equal names a number', () => {
    const [a, b, to] = [ops.ensureFolder('A')!, ops.ensureFolder('B')!, ops.ensureFolder('To')!];
    const one = ops.createNote({ name: 'Plan', folder: a });
    const two = ops.createNote({ name: 'plan', folder: b, body: 'See [[A/Plan]].' });
    const three = ops.createNote({ name: 'Other' });
    ops.moveEntries([one.id, two.id, three.id, to], to);
    expect([one, two, three].map((n) => getIndex().path(n.id))).toEqual(['To/Plan', 'To/plan 1', 'To/Other']);
    expect(getIndex().parent.get(to)).toBeNull();
    expect(getIndex().resolve('Plan')!.id).toBe(one.id);
    expect(body(two.id)).toMatch(/^See \[\[(To\/)?Plan\]\]\.$/);
  });

  it('keeps links pointing at the same note when a rename makes a name ambiguous', () => {
    const f = ops.ensureFolder('F')!;
    const deep = ops.createNote({ name: 'Topic', folder: f });
    const other = ops.createNote({ name: 'Other' });
    const s = ops.createNote({ name: 'S', body: '[[Topic]]' });
    ops.renameEntry(other.id, 'Topic');
    expect(body(s.id)).toBe('[[F/Topic]]');
    expect(getIndex().resolve('F/Topic')!.id).toBe(deep.id);
  });

  it('leaves links alone when the setting is off, and avoids duplicate names', () => {
    const t = ops.createNote({ name: 'T' });
    const s = ops.createNote({ name: 'S', body: '[[T]]' });
    updateSettings({ updateLinks: false });
    ops.renameEntry(t.id, 'S');
    expect(body(s.id)).toBe('[[T]]');
    expect(getEntry(t.id)!.name).toBe('S 1');
  });

  it('refuses to move a folder into itself', () => {
    const a = ops.createFolder('A', null);
    const b = ops.createFolder('B', a.id);
    expect(ops.canMove(a.id, b.id)).toBe(false);
    expect(ops.canMove(b.id, null)).toBe(true);
  });

  it('strips characters that would break links or files', () => {
    expect(ops.cleanName('a/b:c [x] #1|2?')).toBe('a b c x 1 2');
    expect(ops.cleanName('..hidden. ')).toBe('hidden');
  });
});

describe('Trash', () => {
  it('trashes a folder with its contents and restores exactly that', () => {
    const f = ops.ensureFolder('F/Sub')!;
    const top = getIndex().parent.get(f)!;
    const early = ops.createNote({ name: 'early', folder: f });
    const n = ops.createNote({ name: 'n', folder: f });
    useVault.setState((s) => ({ entries: new Map(s.entries).set(early.id, { ...early, trashedAt: 5 }) }));
    ops.togglePin(n.id);
    expect(ops.trashEntry(top).length).toBe(3);
    expect(getIndex().notes.length).toBe(0);
    expect(useVault.getState().settings.pinned).toEqual([]);
    ops.restoreEntry(top, allEntries());
    expect(getIndex().path(n.id)).toBe('F/Sub/n');
    expect(getEntry(early.id)!.trashedAt).toBe(5);
  });

  it('brings back parent folders, or uses the top level if they are gone', () => {
    const f = ops.ensureFolder('F')!;
    const n = ops.createNote({ name: 'n', folder: f });
    ops.trashEntry(f);
    ops.restoreEntry(n.id, allEntries());
    expect(getIndex().path(n.id)).toBe('F/n');
    ops.trashEntry(f);
    useVault.setState((s) => { const e = new Map(s.entries); e.delete(f); return { entries: e }; });
    ops.restoreEntry(n.id, allEntries());
    expect(getIndex().path(n.id)).toBe('n');
  });
});

it('keeps a title property in step with the name, unless it says something else', () => {
  const same = ops.createNote({ name: 'Old', body: '---\ntitle: Old\nother: 1 # why\n---\nText' });
  const own = ops.createNote({ name: 'Plain', body: '---\ntitle: A longer title\n---\n' });
  ops.renameEntry(same.id, 'New');
  ops.renameEntry(own.id, 'Simple');
  expect(body(same.id)).toBe('---\ntitle: New\nother: 1 # why\n---\nText');
  expect(body(own.id)).toContain('title: A longer title');
});
