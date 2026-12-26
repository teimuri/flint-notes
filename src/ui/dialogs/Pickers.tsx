import { useMemo } from 'react';
import { recentFirst } from '../../editor/autocomplete';
import { templateNotes } from '../../templates/templates';
import { useIndex } from '../../vault/linkIndex';
import { canMove, cleanName, createFolder } from '../../vault/ops';
import { getSettings } from '../../vault/store';
import { COMMANDS, applyTemplateTo, keyLabel, moveAll, newNote } from '../actions';
import * as ws from '../workspace';
import { type Choice, Picker } from './Picker';

export function QuickSwitcher() {
  const index = useIndex();
  const choices = useMemo(() => {
    const parentPath = (id: string) => index.path(id).split('/').slice(0, -1).join('/');
    const notes = recentFirst(index.notes).flatMap((n): Choice[] => [
      { id: n.id, label: n.name, detail: parentPath(n.id), run: (e) => ws.openEntry(n.id, ws.eventOptions(e)) },
      ...index.parsed.get(n.id)!.aliases.map((a) => ({ id: `${n.id}:${a}`, label: a, detail: `alias of ${n.name}`, run: (e: { metaKey: boolean; ctrlKey: boolean }) => ws.openEntry(n.id, ws.eventOptions(e)) })),
    ]);
    return [...notes, ...index.files.map((f): Choice => ({ id: f.id, label: f.name, detail: parentPath(f.id) || 'attachment', run: (e) => ws.openEntry(f.id, ws.eventOptions(e)) }))];
  }, [index]);
  const create = useMemo(() => (q: string): Choice | null => {
    const name = cleanName(q);
    if (!name || index.resolve(name)) return null;
    return { id: 'create', label: `Create "${name}"`, run: (e) => newNote(null, ws.eventOptions(e), name) };
  }, [index]);
  return <Picker title="Quick switcher" placeholder="Find or create a note" choices={choices} extra={create} empty="Your vault is empty. Type a name to create the first note." />;
}

export function CommandPalette() {
  const choices = useMemo(() => {
    const hasNote = ws.activeNoteId() !== null;
    return COMMANDS.filter((c) => c.id !== 'palette' && (hasNote || !c.needsNote)).map((c): Choice => ({ id: c.id, label: c.name, hint: c.keys && keyLabel(c.keys), run: c.run }));
  }, []);
  return <Picker title="Command palette" placeholder="Type a command" choices={choices} empty="No matching commands" />;
}

export function TemplatePicker({ noteId }: { noteId: string }) {
  useIndex(); // the list follows the vault while it is open
  const choices = templateNotes().map((n): Choice => ({ id: n.id, label: n.name, run: () => applyTemplateTo(noteId, n) }));
  return <Picker title="Insert template" placeholder="Choose a template" choices={choices} empty={`No templates yet. Notes in the "${getSettings().templateFolder}" folder appear here.`} />;
}

export function MovePicker({ ids, onMoved }: { ids: string[]; onMoved?: () => void }) {
  const index = useIndex();
  const go = (folder: string | null) => { moveAll(ids, folder); onMoved?.(); };
  const choices: Choice[] = [
    { id: 'root', label: 'Top level', run: () => go(null) },
    ...index.folders.filter((f) => ids.every((id) => canMove(id, f.id))).map((f): Choice => ({ id: f.id, label: index.path(f.id), run: () => go(f.id) })).sort((a, b) => a.label.localeCompare(b.label)),
  ];
  const create = (q: string): Choice | null => (cleanName(q) && !index.findFolder(q) ? { id: 'create', label: `New folder "${cleanName(q)}"`, run: () => go(createFolder(q, null).id) } : null);
  return <Picker title="Move to folder" placeholder="Choose a folder" choices={choices} extra={create} empty="No matching folders" />;
}
