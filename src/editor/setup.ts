import { closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { codeFolding, foldGutter, foldKeymap, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, type Extension, Prec } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, keymap, lineNumbers, placeholder } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import type { HydrateContext } from '../markdown/hydrate';
import type { EditorMode, Settings } from '../vault/types';
import { noteCompletion } from './autocomplete';
import { WRAP_KEYS, noteKeymap } from './commands';
import { editorTracking, noteContext } from './context';
import { noteLanguage } from './grammar';
import { livePreview, sourceStyling } from './livePreview';

export const modeSlot = new Compartment();
export const optionSlot = new Compartment();

export const modeExtension = (mode: EditorMode): Extension => (mode === 'source' ? [sourceStyling, EditorView.editorAttributes.of({ class: 'is-source' })] : [livePreview, EditorView.editorAttributes.of({ class: 'is-live' })]);
export const optionExtension = (s: Settings): Extension => [
  EditorView.contentAttributes.of({ spellcheck: String(s.spellcheck), autocorrect: s.spellcheck ? 'on' : 'off', autocapitalize: 'sentences' }),
  s.lineNumbers ? lineNumbers() : [],
];

const wrapSelection = EditorView.inputHandler.of((view, _from, _to, text) => {
  if (!WRAP_KEYS.has(text) || view.state.selection.ranges.every((r) => r.empty)) return false;
  view.dispatch(view.state.changeByRange((r) => (r.empty ? { range: r } : {
    changes: [{ from: r.from, insert: text }, { from: r.to, insert: text }],
    range: EditorSelection.range(r.anchor + text.length, r.head + text.length),
  })), { userEvent: 'input.type' });
  return true;
});

/** Pasting a web address over selected text turns the text into a link. */
const pasteLink = EditorView.domEventHandlers({
  paste(e, view) {
    const url = e.clipboardData?.getData('text/plain').trim() ?? '';
    const { main } = view.state.selection;
    if (main.empty || !/^https?:\/\/\S+$/.test(url) || e.clipboardData?.files.length) return false;
    const text = view.state.sliceDoc(main.from, main.to);
    if (/\n|^https?:/.test(text)) return false;
    e.preventDefault();
    const insert = `[${text}](${url})`;
    view.dispatch({ changes: { from: main.from, to: main.to, insert }, selection: { anchor: main.from + insert.length }, userEvent: 'input.paste' });
    return true;
  },
});

export function editorExtensions(ctx: HydrateContext, mode: EditorMode, settings: Settings): Extension {
  return [
    editorTracking,
    noteContext.of(ctx),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentUnit.of('    '),
    EditorState.tabSize.of(4),
    EditorView.lineWrapping,
    noteLanguage,
    noteLanguage.language.data.of({ closeBrackets: { brackets: ['(', '[', '{', '"', '`'] } }),
    syntaxHighlighting(classHighlighter),
    closeBrackets(),
    wrapSelection,
    pasteLink,
    noteCompletion,
    search({ top: true }),
    highlightSelectionMatches({ minSelectionLength: 3 }),
    codeFolding({ placeholderText: '…' }),
    foldGutter({ openText: '⌄', closedText: '›' }),
    placeholder(matchMedia('(pointer: coarse)').matches ? 'Start writing' : 'Start writing, or press Cmd/Ctrl+P for commands'),
    Prec.high(keymap.of(noteKeymap)),
    keymap.of([...closeBracketsKeymap, ...completionKeymap, ...searchKeymap.filter((k) => k.key !== 'Mod-Alt-g' && k.key !== 'Alt-g'), ...historyKeymap, ...foldKeymap, ...defaultKeymap.filter((k) => k.key !== 'Mod-i' && k.key !== 'Mod-Enter' && k.key !== 'Mod-Alt-\\')]),
    modeSlot.of(modeExtension(mode)),
    optionSlot.of(optionExtension(settings)),
  ];
}
