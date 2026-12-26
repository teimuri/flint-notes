/** Files and folders that were dragged in from the computer. */
import { type Picked, isIgnored } from './portability';

const entriesOf = (data: DataTransfer): FileSystemEntry[] => [...data.items].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry()).filter((e) => !!e);

/** True for folders, notes and .zip files. Images and PDFs can also go straight into a note. */
export const isForImport = (data: DataTransfer | null): boolean =>
  !!data && (entriesOf(data).some((e) => e.isDirectory) || [...data.files].some((f) => /\.(md|markdown|zip)$/i.test(f.name)));

/** Reads everything that was dropped, folders included. Call it while the drop happens, because the browser forgets the files right after. */
export function readDrop(data: DataTransfer): Promise<Picked[]> {
  const entries = entriesOf(data);
  const files = [...data.files].map((file) => ({ file, path: file.name }));
  return entries.length ? collect(entries) : Promise.resolve(files);
}
async function collect(entries: FileSystemEntry[]): Promise<Picked[]> {
  const out: Picked[] = [];
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (isIgnored(path)) return;
    if (entry.isFile) { out.push({ file: await new Promise<File>((done, fail) => (entry as FileSystemFileEntry).file(done, fail)), path }); return; }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // A folder is handed over in parts, until there is nothing left.
    for (let part: FileSystemEntry[]; (part = await new Promise((done, fail) => reader.readEntries(done, fail))).length;) for (const e of part) await walk(e, `${path}/${e.name}`);
  };
  for (const e of entries) await walk(e, e.name);
  return out;
}
