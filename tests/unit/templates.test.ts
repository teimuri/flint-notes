import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { readProperties } from '@/markdown/properties';
import { fromTemplater, isDamaged } from '@/templates/templater';
import { addStarterTemplate, applyTemplate, asksForParent, dailyNote, fillTemplate, templateForNewNotes, templateNotes } from '@/templates/templates';
import { getIndex } from '@/vault/linkIndex';
import * as ops from '@/vault/ops';
import { getEntry, getSettings, updateSettings, useVault } from '@/vault/store';
import { DEFAULT_SETTINGS } from '@/vault/types';

const OBSIDIAN = readFileSync('tests/fixtures/obsidian-template.md', 'utf8');
const now = new Date(2026, 11, 5, 9, 7);
const values = (text: string) => { const p = readProperties(text); expect(p?.error).toBeNull(); return Object.fromEntries(p!.properties.map((x) => [x.key, x.value])); };
beforeEach(() => useVault.setState({ entries: new Map(), settings: DEFAULT_SETTINGS }));

describe('a template that was copied from a formatted page', () => {
  it('is recognised, because its quotes and line breaks are gone', () => {
    expect(isDamaged(OBSIDIAN)).toBe(false);
    expect(isDamaged(OBSIDIAN.replaceAll('`', ''))).toBe(true);
    expect(isDamaged('# {{title}}')).toBe(false);
    expect(isDamaged('<%* await tp.file.rename("x") %>')).toBe(false); // writes nothing, on purpose
  });
});

describe('placeholders', () => {
  it('are filled in, including custom formats', () => {
    expect(fillTemplate('{{title}} {{date}} {{time}} {{date:dddd D MMMM}} {{other}}', { title: 'T', now })).toBe('T 2026-12-05 09:07 Saturday 5 December {{other}}');
  });

  it('link to the parent in the shortest way that is clear', () => {
    const a = ops.createNote({ name: 'Plan', folder: ops.ensureFolder('Work') });
    expect(fillTemplate('Up: {{parent}}', { title: 'T', parent: a })).toBe('Up: [[Plan]]');
    ops.createNote({ name: 'Plan', folder: ops.ensureFolder('Home') });
    expect(fillTemplate('Up: {{parent}}', { title: 'T', parent: a })).toBe('Up: [[Work/Plan]]');
    expect(fillTemplate('Up: {{parent}}', { title: 'T' })).toBe('Up: ');
  });

  it.each(["'quoted", 'yes', '2026', '- dash', '@home', '{a}', "It's", '!x', '100%', 'plain name'])('keep the properties readable for a note called %s', (title) => {
    const parent = ops.createNote({ name: title });
    for (const [t, p] of [['{{title}}', '{{parent}}'], ['"{{title}}"', '"{{parent}}"'], ["'{{title}}'", "'{{parent}}'"]]) {
      const text = fillTemplate(`---\ntitle: ${t}\nParents:\n  - ${p}\nUp: ${p}\n---\nText`, { title, parent });
      expect(values(text)).toEqual({ title, Parents: [`[[${parent.name}]]`], Up: `[[${parent.name}]]` });
      expect(text.endsWith('\n---\nText')).toBe(true);
    }
  });

  it('leave an empty list when there is no parent, and keep other items', () => {
    expect(fillTemplate('---\nParents:\n  - "{{parent}}"\ntags:\n---\n', { title: 'T' })).toBe('---\nParents: []\ntags:\n---\n');
    expect(values(fillTemplate('---\nParents:\n  - "{{parent}}"\n  - "[[Home]]"\n---\n', { title: 'T' }))).toEqual({ Parents: ['[[Home]]'] });
    expect(values(fillTemplate('---\nParents: {{parent}}\n---\n', { title: 'T' }))).toEqual({ Parents: '' });
  });
});

describe('templates', () => {
  it('make each daily note once', () => {
    ops.createNote({ name: 'Daily', folder: ops.ensureFolder('Templates'), body: '---\ntags: [daily]\n---\n# {{title}}\n' });
    updateSettings({ dailyTemplate: 'Daily' });
    const day = new Date(2026, 0, 2);
    const a = dailyNote(day);
    expect(a.created).toBe(true);
    expect(getIndex().path(a.note.id)).toBe('Daily Notes/2026-01-02');
    expect(a.note.body).toBe('---\ntags: [daily]\n---\n# 2026-01-02\n');
    expect(dailyNote(day)).toMatchObject({ created: false, note: { id: a.note.id } });
  });

  it('merge their properties into a note that already has some', () => {
    const r = applyTemplate('---\ntags: [a]\nkeep: 1 # why\n---\nHello world', 26 + 6, '---\ntags: [b]\nkeep: 2\nnew: x\n---\nT', { title: 't' });
    expect(r.body).toContain('keep: 1 # why');
    expect(values(r.body)).toEqual({ tags: ['a', 'b'], keep: 1, new: 'x' });
    expect(r.body.replace(/^---[\s\S]*?---\n/, '')).toHaveLength('Hello world'.length + 1);
  });

  it('for new notes are off at first, and one click sets up a working one', () => {
    expect(templateForNewNotes()).toBeNull();
    const starter = addStarterTemplate();
    expect(templateNotes().map((n) => n.id)).toEqual([starter.id]);
    expect(templateForNewNotes()).toMatchObject({ id: starter.id });
    expect(asksForParent(starter)).toBe(true);
    // The template itself has to stay readable in the properties panel.
    expect(values(starter.body)).toMatchObject({ title: '{{title}}', Parents: ['{{parent}}'] });
    const parent = ops.createNote({ name: 'Physics' });
    const filled = fillTemplate(starter.body, { title: 'Light', parent, now });
    expect(filled).toMatch(/^---\ntitle: Light\nCreation Date: 2026-12-05\naffiliation:\nParents:\n {2}- "\[\[Physics\]\]"\ntags:\n---\n\n\n### /);
    ops.trashEntry(starter.id);
    expect(getSettings().noteTemplate).toBe('Note template');
    expect(templateForNewNotes()).toBe('missing');
  });

  it('get the name the note really ends up with', () => {
    ops.createNote({ name: 'Light' });
    expect(ops.createNote({ name: 'Light', body: (title) => fillTemplate('{{title}}', { title }) })).toMatchObject({ name: 'Light 1', body: 'Light 1' });
  });
});

describe('templates written for Templater', () => {
  it('become placeholders, without running their code', () => {
    const text = fromTemplater(OBSIDIAN);
    expect(text.startsWith('---\ntitle: {{title}}\nCreation Date: {{date:YYYY-MM-DD}}\narea: \nParents: \n - "{{parent}}"\ntags:\n---\n\n\n### <span')).toBe(true);
    expect(text).not.toContain('<%');
    // The data view below is kept exactly as it was, so the note still works in Obsidian.
    expect(text.slice(text.indexOf('```dataviewjs'))).toBe(OBSIDIAN.slice(OBSIDIAN.indexOf('```dataviewjs')));
  });

  it('fill in like any other template', () => {
    const template = ops.createNote({ name: 'Note', folder: ops.ensureFolder('Templates'), body: OBSIDIAN });
    const parent = ops.createNote({ name: "Ann's list" });
    expect(asksForParent(template)).toBe(true);
    const child = ops.createNote({ name: 'Child', body: (title) => fillTemplate(OBSIDIAN, { title, parent, now }) });
    expect(values(child.body)).toEqual({ title: 'Child', 'Creation Date': '2026-12-05', area: '', Parents: ["[[Ann's list]]"], tags: [] });
    expect([...getIndex().back.get(parent.id)!]).toEqual([child.id]);
    ops.renameEntry(parent.id, 'List');
    expect((getEntry(child.id) as { body: string }).body).toContain('- "[[List]]"');
  });

  it('take simple commands, and leave what Flint cannot do in sight', () => {
    expect(fromTemplater('# <% tp.file.title %>\n<% tp.date.now("YYYY") %>, <% tp.date.now() %>')).toBe('# {{title}}\n{{date:YYYY}}, {{date:YYYY-MM-DD}}');
    expect(fromTemplater('<% tp.web.daily_quote() %> <%* alert(1) -%>\nend')).toBe('<% tp.web.daily_quote() %> end');
    expect(fromTemplater('<%* let a = b; let b = a; tR += `x${a}y` %>')).toBe('xy');
    expect(fromTemplater('No commands: 5 < 6 %')).toBe('No commands: 5 < 6 %');
  });
});
