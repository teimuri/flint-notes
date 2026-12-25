import type { EditorView } from '@codemirror/view';

/** The parts of CodeMirror's page reader used below. They are internal, so each one is checked before use. */
interface Reader {
  delayedAndroidKey: unknown;
  clearDelayedFlush(): void;
  delayAndroidKey(key: string, code: number): void;
  flushSoon(): void;
}

/**
 * Stops Enter from an attached keyboard making two lines on Android. Call it once, right after creating the editor.
 * (An extension would be too early: CodeMirror starts those before it creates its page reader.)
 *
 * On Android, CodeMirror (6.44.5) lets the web engine change the page first, then reads the page and presses Enter itself.
 * If an ordinary read is already queued, that read is skipped, so CodeMirror presses Enter without having looked. Its own
 * key press then triggers the skipped read, which finds the new line and presses Enter again. In a list, the second one
 * also ends the list. Dropping the queued read while a key is waiting is safe, because the key does the same read.
 */
export function pressAndroidKeysOnce(view: EditorView) {
  const reader = (view as unknown as { observer?: Partial<Reader> }).observer;
  if (!/Android/.test(navigator.userAgent) || !reader?.delayAndroidKey || !reader.flushSoon || !reader.clearDelayedFlush) return;
  const { delayAndroidKey, flushSoon } = reader;
  reader.delayAndroidKey = function (this: Reader, key, code) {
    this.clearDelayedFlush();
    delayAndroidKey.call(this, key, code);
  };
  reader.flushSoon = function (this: Reader) {
    if (!this.delayedAndroidKey) flushSoon.call(this);
  };
}
