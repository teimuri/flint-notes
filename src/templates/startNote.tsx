/** Starts new notes from the chosen template, after asking for what the template needs to know. */
import { useMemo, useRef } from 'react';
import { recentFirst } from '../editor/autocomplete';
import { formatDate } from '../lib/dates';
import { type Choice, Picker } from '../ui/dialogs/Picker';
import { openDialog, toast } from '../ui/ui';
import { getIndex, useIndex } from '../vault/linkIndex';
import type { NewBody } from '../vault/ops';
import { getSettings } from '../vault/store';
import type { Note } from '../vault/types';
import { isDamaged } from './templater';
import { asksForParent, fillTemplate, templateForNewNotes, templateNotes } from './templates';

interface About {
  /** Left out when the person should be asked. */
  name?: string;
  /** Id of the note this one was started from. It is offered first. */
  from?: string | null;
  /** Id of the note being filled in, which can't be its own parent. */
  self?: string;
}
type Answered = (name: string | undefined, parent: Note | null) => void;

/** Calls `create` with the name and text for the new note, or never if the person closes the question. */
export function startNote({ folder = null, ...about }: About & { folder?: string | null }, create: (name: string | undefined, body: NewBody, filled: boolean) => void): void {
  const template = templateForNewNotes();
  const { noteTemplate, templateFolder } = getSettings();
  const templates = getIndex().findFolder(templateFolder);
  // Someone writing a template wants an empty note.
  const inTemplates = !!folder && !!templates && getIndex().isInside(folder, templates.id);
  if (template === 'missing') toast(`The template "${noteTemplate}" was not found. Choose another in Settings > Files and templates.`, { tone: 'error' });
  const damaged = !!template && template !== 'missing' && !inTemplates && isDamaged(template.body);
  if (damaged) toast(`The code in the template "${noteTemplate}" is damaged, so it was not used. Import the original file instead of copying its text.`, { tone: 'error' });
  if (!template || template === 'missing' || inTemplates || damaged) { create(about.name, '', false); return; }
  askFor(template, about, (name, parent) => create(name, (title) => fillTemplate(template.body, { title, parent }), true));
}

/** Asks for the parent, and for the name unless it is known. Templates without a parent need no answers. */
export function askFor(template: Note, about: About, done: Answered): void {
  if (asksForParent(template)) openDialog(<NoteQuestions {...about} done={done} />);
  else done(about.name, null);
}

function NoteQuestions({ name, from, self, done }: About & { done: Answered }) {
  const index = useIndex();
  const today = formatDate(new Date(), 'YYYY-MM-DD');
  const typed = useRef('');
  const field = useRef<HTMLLabelElement>(null);
  const choices = useMemo(() => {
    const finish = (parent: Note | null) => done(name ?? (typed.current.trim() || today), parent);
    const hidden = new Set([self, ...templateNotes().map((n) => n.id)]);
    const notes = recentFirst(index.notes).filter((n) => !hidden.has(n.id));
    const first = notes.findIndex((n) => n.id === from);
    if (first > 0) notes.unshift(...notes.splice(first, 1));
    return [
      { id: 'none', label: 'No parent', run: () => finish(null) },
      ...notes.map((n): Choice => ({ id: n.id, label: n.name, detail: index.path(n.id).split('/').slice(0, -1).join('/'), run: () => finish(n) })),
    ];
  }, [index, name, from, self, today, done]);
  const toParent = () => field.current?.parentElement?.querySelector<HTMLInputElement>('[role=combobox]')?.focus();
  return (
    <Picker title={name === undefined ? 'New note' : `Parent of "${name}"`} placeholder={name === undefined ? 'Parent: type to search' : `Parent of "${name}": type to search`} choices={choices} empty="No note with that name"
      before={name === undefined && (
        <label className="picker-field" ref={field}>
          <input className="picker-input" autoFocus aria-label="Name of the new note" placeholder={`Name (${today} if left empty)`} autoComplete="off" onChange={(e) => { typed.current = e.target.value; }}
            onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === 'ArrowDown') && !e.nativeEvent.isComposing) { e.preventDefault(); toParent(); } }} />
        </label>
      )} />
  );
}
