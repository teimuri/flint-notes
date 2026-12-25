import { File, FileText, Folder, RotateCcw, Trash2 } from 'lucide-react';
import { TRASH_DAYS } from '@shared/limits';
import { relativeTime } from '../../lib/dates';
import { trashedEntries } from '../../vault/ops';
import { useVault } from '../../vault/store';
import { purgeForever } from '../../vault/sync';
import type { Entry } from '../../vault/types';
import { allEntries, restore } from '../actions';
import { openDialog, toast } from '../ui';
import { ConfirmDialog } from './Confirm';
import { Dialog } from './Dialog';

export function TrashDialog() {
  useVault((s) => s.entries);
  const all = trashedEntries(allEntries());
  const ids = new Set(all.map((e) => e.id));
  // Items trashed together with their folder are listed under it, not separately.
  const top = all.filter((e) => !(e.folder && ids.has(e.folder) && all.find((p) => p.id === e.folder)!.trashedAt === e.trashedAt));
  const inside = (id: string): Entry[] => all.filter((e) => e.folder === id).flatMap((e) => [e, ...(e.kind === 'folder' ? inside(e.id) : [])]);

  const remove = (entries: Entry[], title: string) => openDialog(
    <ConfirmDialog title={title} danger action="Delete forever" body="This removes the encrypted data from the server. It cannot be undone."
      onConfirm={async () => { await purgeForever(entries.map((e) => e.id)); toast('Deleted'); setTimeout(() => openDialog(<TrashDialog />)); }} />,
  );

  return (
    <Dialog title="Trash">
      <p className="muted">Items stay here for {TRASH_DAYS} days, then they are deleted for good.</p>
      {!top.length && <p className="empty-note">The Trash is empty.</p>}
      <ul className="trash-list">
        {top.map((e) => {
          const count = e.kind === 'folder' ? inside(e.id).length : 0;
          const left = Math.max(0, Math.ceil((e.trashedAt! + TRASH_DAYS * 86_400_000 - Date.now()) / 86_400_000));
          const Icon = e.kind === 'folder' ? Folder : e.kind === 'note' ? FileText : File;
          return (
            <li key={e.id}>
              <Icon size={16} aria-hidden />
              <span className="trash-name">{e.name}<small>{count > 0 && `${count} inside, `}trashed {relativeTime(e.trashedAt!)}, {left} {left === 1 ? 'day' : 'days'} left</small></span>
              <button className="button" onClick={() => { restore(e.id); toast(`Restored "${e.name}"`); }}><RotateCcw size={14} /> Restore</button>
              <button className="icon-button is-danger" aria-label={`Delete ${e.name} forever`} title="Delete forever" onClick={() => remove([e, ...inside(e.id)], `Delete "${e.name}" forever?`)}><Trash2 size={16} /></button>
            </li>
          );
        })}
      </ul>
      {top.length > 0 && <div className="dialog-actions"><button className="button is-danger" onClick={() => remove(all, `Delete all ${all.length} items forever?`)}>Empty Trash</button></div>}
    </Dialog>
  );
}
