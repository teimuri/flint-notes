import { commitAll } from '../../editor/hub';
import { formatDate } from '../../lib/dates';
import { exportVault, saveAs } from '../../vault/portability';
import { toast } from '../ui';

let running = false;
export async function runExport(onProgress: (text: string) => void = () => {}): Promise<void> {
  if (running) return;
  running = true;
  commitAll();
  toast('Preparing your export');
  try {
    const blob = await exportVault((p) => onProgress(`${p.done} of ${p.total}`));
    if (await saveAs(blob, `Flint vault ${formatDate(new Date(), 'YYYY-MM-DD')}.zip`)) toast('Export ready. The .zip is not encrypted, so keep it somewhere safe.', { ms: 8000 });
  } catch (err) {
    toast(`Export failed: ${err instanceof Error ? err.message : 'unknown error'}`, { tone: 'error' });
  } finally {
    running = false;
    onProgress('');
  }
}
