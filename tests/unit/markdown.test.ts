// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { countWords, parseNote, plainHeading, sectionRange } from '@/markdown/parse';
import { readProperties, removeProperty, renameProperty, setProperty } from '@/markdown/properties';
import { renderMarkdown } from '@/markdown/render';

const html = (s: string, o = {}) => renderMarkdown(s, { strictLineBreaks: false, loadRemoteImages: false, ...o });
const dom = (s: string, o = {}) => { const d = document.createElement('div'); d.innerHTML = html(s, o); return d; };

describe('scanner', () => {
  it('ignores links and tags in code, math and comments', () => {
    const p = parseNote('```\n[[A]] #a\n```\n~~~js\n```\n[[B]]\n~~~\n`[[C]]` $#d$ %%[[E]]%%\n$$\n[[F]]\n$$\n[[G]] #ok #123 x#no #ünï/côdé');
    expect(p.links.map((l) => l.target)).toEqual(['G']);
    expect(p.tags.map((t) => t.tag)).toEqual(['ok', 'ünï/côdé']);
  });

  it('reads link parts with exact positions', () => {
    const text = 'x [[N#H one|al]] ![[p.png|200]] [t](a%20b.md#H) ![](pic.png) [web](https://x.y) | [[N\\|z]] |';
    const p = parseNote(text);
    expect(p.links.map((l) => [l.type, l.embed, l.target, l.sub, l.alias])).toEqual([
      ['wiki', false, 'N', '#H one', 'al'], ['wiki', true, 'p.png', '', '200'], ['md', false, 'a b.md', '#H', 't'], ['md', true, 'pic.png', '', ''], ['wiki', false, 'N', '', 'z'],
    ]);
    expect(text.slice(p.links[0]!.from, p.links[0]!.to)).toBe('[[N#H one|al]]');
  });

  it('reads frontmatter tags, aliases and errors', () => {
    const p = parseNote('---\ntags: [one, "#two/x"]\naliases: Al, Bo\nup: "[[Parent]]"\n---\n# T');
    expect(p.tags.map((t) => t.tag)).toEqual(['one', 'two/x']);
    expect(p.aliases).toEqual(['Al', 'Bo']);
    expect(p.links[0]!.target).toBe('Parent');
    expect(p.headings[0]).toMatchObject({ level: 1, text: 'T', line: 6 });
    expect(parseNote('---\na: [\n---\n').frontmatter!.error).toBeTruthy();
    expect(parseNote('---\nnot closed').frontmatter).toBeNull();
  });

  it('finds sections and blocks', () => {
    const text = '# A\none\n## B\ntwo ^id1\n# C\nthree';
    const p = parseNote(text);
    const cut = (sub: string) => { const r = sectionRange(text, p, sub)!; return text.slice(r.from, r.to); };
    expect(cut('#A')).toBe('# A\none\n## B\ntwo ^id1\n');
    expect(cut('#b')).toBe('## B\ntwo ^id1\n');
    expect(cut('#^id1')).toContain('two');
    expect(sectionRange(text, p, '#Zed')).toBeNull();
  });

  it('cleans headings and counts words', () => {
    expect(plainHeading('**Bold** [[A|b]] `c` ==d== snake_case_name')).toBe('Bold b c d snake_case_name');
    expect(countWords("---\nx: y\n---\nIt's two-part 日本 words")).toBe(5);
  });
});

describe('properties', () => {
  const src = '---\n# note to self\ntitle: Hi\ntags:\n  - a\ndone: false\nn: 3\nwhen: 2026-01-02\n---\nBody\n';
  it('infers types', () => {
    expect(readProperties(src)!.properties.map((p) => [p.key, p.type])).toEqual([['title', 'text'], ['tags', 'list'], ['done', 'checkbox'], ['n', 'number'], ['when', 'date']]);
    expect(readProperties('no props')).toBeNull();
  });
  it('edits one property without disturbing comments, order or text', () => {
    const out = setProperty(src, 'done', true);
    expect(out).toBe(src.replace('done: false', 'done: true'));
    expect(renameProperty(src, 'n', 'count')).toBe(src.replace('n: 3', 'count: 3'));
    expect(removeProperty(src, 'title')).not.toContain('title');
    expect(removeProperty(src, 'title')).toContain('Body');
  });
  it('creates and removes the block as needed', () => {
    const made = setProperty('Text', 'tags', ['x', 'y: z']);
    expect(readProperties(made)!.properties[0]!.value).toEqual(['x', 'y: z']);
    expect(removeProperty(made, 'tags')).toBe('Text');
  });
});

describe('rendering', () => {
  it('renders GFM: tables, tasks, strikethrough, footnotes, code', () => {
    const d = dom('| a | b |\n|--|:-:|\n| [[N\\|x]] | ~~s~~ |\n\n- [ ] one\n- [x] two\n\nT[^1]\n\n[^1]: Foot\n\n```js\nlet a = "<b>"\n```');
    expect(d.querySelectorAll('td').length).toBe(2);
    expect(d.querySelector('td a.internal-link')!.textContent).toBe('x');
    expect(d.querySelector('td s')).toBeTruthy();
    const boxes = [...d.querySelectorAll<HTMLInputElement>('.task-box')];
    expect(boxes.map((b) => [b.dataset.taskLine, b.checked])).toEqual([['4', false], ['5', true]]);
    expect(d.querySelector('.footnotes')!.textContent).toContain('Foot');
    expect(d.querySelector('.code-block code')!.textContent).toBe('let a = "<b>"\n');
    expect(d.querySelector<HTMLElement>('.code-block')!.dataset.lang).toBe('js');
  });

  it('renders Obsidian syntax', () => {
    const d = dom('[[A#B|c]] [[A#B]] ==hi== #tag/x $x^2$ %%gone%% ![[p.png|100]]\n\n$$\na_b\n$$\n\n```mermaid\ngraph TD\n  A --> B\n```\n\npara ^block');
    expect([...d.querySelectorAll('.internal-link')].map((a) => [(a as HTMLElement).dataset.href, a.textContent])).toEqual([['A#B', 'c'], ['A#B', 'A > B']]);
    expect(d.querySelector('mark')!.textContent).toBe('hi');
    expect(d.querySelector<HTMLElement>('.tag')!.dataset.tag).toBe('tag/x');
    expect([...d.querySelectorAll<HTMLElement>('.math')].map((m) => m.textContent)).toEqual(['x^2', 'a_b']);
    expect(d.querySelector<HTMLElement>('.embed')!.dataset).toMatchObject({ embed: 'p.png', alias: '100' });
    expect(d.querySelector<HTMLElement>('.mermaid-block')!.textContent!.trim()).toBe('graph TD\n  A --> B');
    expect(d.textContent).not.toContain('gone');
    expect(d.textContent).not.toContain('^block');
  });

  it('renders callouts: titles, folding, nesting, unknown types', () => {
    const d = dom('> [!warning] Careful **now**\n> Body\n> > [!tip]- Hidden\n> > Inner\n\n> [!custom]\n> x\n\n> plain');
    const [outer, inner, custom] = [...d.querySelectorAll('.callout')];
    expect(outer!.className).toContain('callout-orange');
    expect(outer!.querySelector('.callout-title strong')!.textContent).toBe('now');
    expect(inner!.tagName).toBe('DETAILS');
    expect(inner!.hasAttribute('open')).toBe(false);
    expect(custom!.querySelector('.callout-title')!.textContent!.trim()).toBe('Custom');
    expect(d.querySelectorAll('blockquote').length).toBe(1);
  });

  it('keeps source line numbers across frontmatter', () => {
    const d = dom('---\na: 1\n---\n\n- [ ] t');
    expect(d.querySelector<HTMLElement>('.task-box')!.dataset.taskLine).toBe('4');
  });

  it('strips anything that could run code or phone home', () => {
    const bad = dom([
      '<script>alert(1)</script><img src=x onerror=alert(1)>', '<iframe src="https://e.vil"></iframe>', '<a href="javascript:alert(1)">x</a>', '[x](javascript:alert(1))',
      '<form action="https://e.vil"><input name=q></form>', '<div style="background:url(https://e.vil/a)">s</div>', '<img src="https://e.vil/t.gif">', '![t](https://e.vil/t.gif)',
      '<video src="https://e.vil/v" poster="https://e.vil/p"></video>', '<style>body{display:none}</style>', '<svg><script>1</script></svg>',
    ].join('\n\n'));
    const out = bad.innerHTML;
    expect(out).not.toMatch(/<script|onerror|<iframe|<form|<style|javascript:(?!alert\(1\)\)<)/i);
    expect(bad.querySelector('[src^="http"], [poster], [style*="url"]')).toBeNull();
    expect(bad.querySelectorAll('img[data-remote]').length).toBe(2);
    expect(dom('![t](https://ok.example/t.gif)', { loadRemoteImages: true }).querySelector('img')!.getAttribute('src')).toBe('https://ok.example/t.gif');
  });

  it('follows the line break setting', () => {
    expect(dom('a\nb').querySelector('br')).toBeTruthy();
    expect(dom('a\nb', { strictLineBreaks: true }).querySelector('br')).toBeNull();
  });
});
