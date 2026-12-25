/** Heavy renderers, downloaded only when a note first needs them. */
import { classHighlighter, highlightCode } from '@lezer/highlight';
import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';

let katexModule: Promise<typeof import('katex')> | null = null;
export async function renderMath(el: HTMLElement, tex: string, display: boolean): Promise<void> {
  katexModule ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([k]) => k);
  const katex = (await katexModule).default;
  katex.render(tex, el, { displayMode: display, throwOnError: false, trust: false, output: 'htmlAndMathml', errorColor: 'var(--red)' });
}

let mermaidModule: Promise<typeof import('mermaid')> | null = null;
let mermaidTheme = '';
let mermaidQueue: Promise<unknown> = Promise.resolve();
let mermaidId = 0;
const drawn = new Map<string, string>();

/** Draws a diagram. Mermaid keeps global state, so drawings run one after another. */
export function renderMermaid(source: string): Promise<string> {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(name).trim();
  const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  const cacheKey = `${theme}${color('--accent')}\n${source}`;
  const known = drawn.get(cacheKey);
  if (known) return Promise.resolve(known);
  const job = mermaidQueue.then(async () => {
    mermaidModule ??= import('mermaid');
    const mermaid = (await mermaidModule).default;
    const themeKey = `${theme}${color('--accent')}`;
    if (mermaidTheme !== themeKey) {
      mermaidTheme = themeKey;
      mermaid.initialize({
        startOnLoad: false, securityLevel: 'strict', theme: 'base', suppressErrorRendering: true, fontFamily: 'inherit',
        themeVariables: {
          darkMode: theme === 'dark', background: color('--bg'), primaryColor: color('--bg-raised'), primaryTextColor: color('--text'), primaryBorderColor: color('--accent'),
          lineColor: color('--text-muted'), secondaryColor: color('--bg-side'), tertiaryColor: color('--bg-side'), textColor: color('--text'), noteBkgColor: color('--bg-raised'), noteTextColor: color('--text'),
        },
      });
    }
    const { svg } = await mermaid.render(`mermaid-${++mermaidId}`, source);
    if (drawn.size > 60) drawn.clear();
    drawn.set(cacheKey, svg);
    return svg;
  });
  mermaidQueue = job.catch(() => {});
  return job;
}

export async function highlightInto(code: HTMLElement, lang: string): Promise<void> {
  const text = code.textContent ?? '';
  const desc = lang ? LanguageDescription.matchLanguageName(languages, lang, true) : null;
  if (!desc || text.length > 60_000) return;
  const support = desc.support ?? (await desc.load());
  const out = document.createDocumentFragment();
  highlightCode(text, support.language.parser.parse(text), classHighlighter, (chunk, classes) => {
    if (!classes) { out.append(chunk); return; }
    const span = document.createElement('span');
    span.className = classes;
    span.textContent = chunk;
    out.append(span);
  }, () => out.append('\n'));
  code.replaceChildren(out);
}
