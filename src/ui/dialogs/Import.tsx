import { FileUp, FolderUp } from 'lucide-react';
import { useState } from 'react';
import { commitAll } from '../../editor/hub';
import { formatBytes } from '../../lib/dates';
import { native } from '../../lib/native';
import { getSettings } from '../../vault/store';
import { type ImportPlan, type ImportResult, type Progress, planImport, runImport } from '../../vault/portability';
import { closeDialog } from '../ui';
import { Dialog } from './Dialog';

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

export function ImportDialog() {
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [size, setSize] = useState(0);
  const [into, setInto] = useState('');
  const [stripRoot, setStripRoot] = useState(true);
  const [keep, setKeep] = useState(getSettings().keepOriginalImages);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);

  const read = async (files: File[]) => {
    if (!files.length) return;
    setError('');
    setReading(true);
    try {
      setSize(files.reduce((n, f) => n + f.size, 0));
      const p = await planImport(files);
      if (!p.notes.length && !p.files.length) setError('No Markdown files or attachments were found.');
      else setPlan(p);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The files could not be read');
    }
    setReading(false);
  };
  const choose = (folder: boolean) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    if (folder) input.webkitdirectory = true;
    else input.accept = '.md,.markdown,.zip,image/*,application/pdf';
    input.onchange = () => void read([...(input.files ?? [])]);
    input.click();
  };
  const start = async () => {
    commitAll();
    setProgress({ done: 0, total: 1, label: '' });
    try {
      setResult(await runImport(plan!, { into, stripRoot, keepOriginalImages: keep }, setProgress));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The import stopped');
    }
    setProgress(null);
  };

  return (
    <Dialog title="Import">
      {result ? (
        <>
          <p>Added {plural(result.notes, 'note')} and {plural(result.files, 'attachment')}.{result.unchanged > 0 && ` ${plural(result.unchanged, 'item')} already in the vault ${result.unchanged === 1 ? 'was' : 'were'} skipped.`}</p>
          {result.failed.length > 0 && <details className="form-error" open><summary>{plural(result.failed.length, 'file')} could not be imported</summary><ul>{result.failed.slice(0, 50).map((f) => <li key={f}>{f}</li>)}</ul></details>}
          <div className="dialog-actions"><button className="button is-primary" onClick={closeDialog}>Done</button></div>
        </>
      ) : progress ? (
        <div className="progress-block" role="status">
          <progress value={progress.done} max={progress.total} />
          <p className="muted">{progress.done.toLocaleString()} of {progress.total.toLocaleString()}{progress.label && `: ${progress.label}`}</p>
          <p className="muted">Keep this window open until the import is done.</p>
        </div>
      ) : plan ? (
        <>
          <p>Found {plural(plan.notes.length, 'note')} and {plural(plan.files.length, 'attachment')} ({formatBytes(size)}).{plan.skipped.length > 0 && ` ${plural(plan.skipped.length, 'unsupported file')} will be skipped.`}</p>
          <label className="field"><span>Put them in folder</span><input value={into} placeholder="Top level" onChange={(e) => setInto(e.target.value)} /></label>
          {plan.root && <label className="check"><input type="checkbox" checked={stripRoot} onChange={(e) => setStripRoot(e.target.checked)} /> Leave out the outer folder "{plan.root}"</label>}
          <label className="check"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep images in original quality</label>
          <p className="muted">Existing notes are never overwritten.</p>
          <div className="dialog-actions"><button className="button" onClick={() => setPlan(null)}>Back</button><button className="button is-primary" onClick={() => void start()}>Import</button></div>
        </>
      ) : (
        <div className="drop-zone" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void read([...e.dataTransfer.files]); }}>
          <p>{reading ? 'Reading files…' : 'Drop .md files, images, PDFs or a .zip here. Obsidian vaults work as they are.'}</p>
          <div className="button-row">
            <button className="button is-primary" disabled={reading} onClick={() => choose(false)}><FileUp size={16} /> Choose files</button>
            {native !== 'android' && 'webkitdirectory' in HTMLInputElement.prototype && <button className="button" disabled={reading} onClick={() => choose(true)}><FolderUp size={16} /> Choose a folder</button>}
          </div>
        </div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </Dialog>
  );
}
