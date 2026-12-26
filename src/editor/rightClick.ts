/**
 * Right-clicking in a note. Browsers select the word under the pointer first, which on empty space is the line break before it. Here the
 * cursor goes there instead. The menu also offers things to insert: the Mac app adds them to its own menu, a browser shows Flint's menu.
 */
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { native, tell } from '../lib/native';
import { type MenuItem, showMenu, toast } from '../ui/ui';
import { noteEditor } from './context';

/** Commands from ui/actions.tsx, by id. */
const INSERT = [['table', 'Table'], ['callout', 'Callout'], ['codeblock', 'Code block'], ['mathblock', 'Math block'], ['rule', 'Horizontal line'], ['footnote', 'Footnote'], ['', ''],
  ['wikilink', 'Link to a note'], ['link', 'Web link'], ['attach', 'File or picture'], ['template', 'Template']] as const;
const IN_CELL = INSERT.filter(([id]) => /^(wikilink|link|attach)$/.test(id));

function overWord(view: EditorView, e: MouseEvent): boolean {
  const at = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
  return [at - 1, at].some((pos) => {
    const box = pos >= 0 && /\S/.test(view.state.sliceDoc(pos, pos + 1)) ? view.coordsForChar(pos) : null;
    return !!box && e.clientX >= box.left - 1 && e.clientX <= box.right + 1 && e.clientY >= box.top - 2 && e.clientY <= box.bottom + 2;
  });
}
const inSelection = (view: EditorView, e: MouseEvent): boolean => {
  const at = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
  return view.state.selection.ranges.some((r) => !r.empty && at >= r.from && at <= r.to);
};

/** Offers what can be inserted at the cursor. `empty` says that there is no word here which the browser's own menu would have something for. */
export function offerInsert(view: EditorView, e: MouseEvent, empty: boolean): void {
  const cell = !!view.state.facet(noteEditor);
  if (native === 'mac') { tell('menu', { title: 'Insert', items: (cell ? IN_CELL : INSERT).map(([id, name]) => ({ id, name })) }); return; }
  if (native || cell || !empty) return;
  e.preventDefault();
  showMenu(e, [
    { label: 'Paste', run: () => void paste(view) }, { label: '', separator: true },
    ...INSERT.map(([id, name]): MenuItem => (id ? { label: id === 'link' || id === 'wikilink' ? name : `Insert ${name.toLowerCase()}`, run: () => void import('../ui/actions').then((m) => m.command(id).run()) } : { label: '', separator: true })),
  ]);
}

/** Pastes from a menu, the same way as from the keyboard. */
async function paste(view: EditorView): Promise<void> {
  view.focus();
  try {
    const data = new DataTransfer();
    for (const item of await navigator.clipboard.read()) {
      for (const type of item.types) {
        const blob = await item.getType(type);
        if (type.startsWith('image/')) data.items.add(new File([blob], `image.${type.slice(6)}`, { type }));
        else data.setData(type, await blob.text());
      }
    }
    if (view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))) view.dispatch(view.state.replaceSelection(data.getData('text/plain')), { userEvent: 'input.paste' });
  } catch { toast('Your browser did not allow this. Use the keyboard to paste.'); }
}

/** Whether the right button is down, and on what. */
let press: 'word' | 'empty' | null = null;
export const rightClick: Extension = EditorView.domEventHandlers({
  mousedown(e, view) {
    press = e.button === 2 || (e.ctrlKey && native === 'mac') ? (overWord(view, e) || inSelection(view, e) ? 'word' : 'empty') : null;
    return false;
  },
  selectstart(e) { if (press === 'empty') e.preventDefault(); return false; },
  contextmenu(e, view) {
    // Without a mouse this is a long press, which has its own ways.
    if (!press) return false;
    const empty = press === 'empty';
    press = null;
    if (empty) { view.focus(); view.dispatch({ selection: { anchor: view.posAtCoords({ x: e.clientX, y: e.clientY }, false) }, userEvent: 'select' }); }
    offerInsert(view, e, empty);
    return e.defaultPrevented;
  },
});
