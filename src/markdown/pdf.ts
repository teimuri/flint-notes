/** Inline PDF viewer. Pages are drawn as they scroll into view, which also works on Android where browsers cannot embed PDFs. */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { fileBytes } from '../vault/attachments';

type PdfJs = typeof import('pdfjs-dist');
let pdfjs: Promise<PdfJs> | null = null;

// The "legacy" copy also runs in Apple's engine and in older Android ones. The standard copy leaves pages blank there.
function loadPdfJs(): Promise<PdfJs> {
  pdfjs ??= Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<PdfJs>, import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  });
  return pdfjs;
}

/** Draws the PDF into `host` and returns a cleanup function. */
export async function mountPdf(host: HTMLElement, fileId: string, onPages?: (count: number) => void): Promise<() => void> {
  const [lib, data] = await Promise.all([loadPdfJs(), fileBytes(fileId)]);
  const task = lib.getDocument({ data, isEvalSupported: false } as Parameters<PdfJs['getDocument']>[0]);
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (err) {
    throw new Error((err as Error).name === 'PasswordException' ? 'This PDF is protected with a password' : 'This PDF could not be read');
  }
  onPages?.(doc.numPages);
  const first = (await doc.getPage(1)).getViewport({ scale: 1 });
  const pages: HTMLElement[] = [];
  const drawnWidth = new Map<HTMLElement, number>();

  const draw = async (el: HTMLElement) => {
    const width = Math.round(el.clientWidth);
    if (!width || drawnWidth.get(el) === width) return;
    drawnWidth.set(el, width);
    const page = await doc.getPage(Number(el.dataset.page));
    const base = page.getViewport({ scale: 1 });
    el.style.aspectRatio = `${base.width} / ${base.height}`;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale: (width / base.width) * ratio });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise;
    el.replaceChildren(canvas);
  };
  const seen = new IntersectionObserver((items) => {
    for (const item of items) {
      const el = item.target as HTMLElement;
      if (item.isIntersecting) void draw(el).catch(() => { drawnWidth.delete(el); el.textContent = 'This page could not be drawn'; });
      else if (drawnWidth.has(el)) { el.replaceChildren(); drawnWidth.delete(el); }
    }
  }, { root: host, rootMargin: '600px 0px' });

  for (let n = 1; n <= doc.numPages; n++) {
    const el = document.createElement('div');
    el.className = 'pdf-page';
    el.dataset.page = String(n);
    el.style.aspectRatio = `${first.width} / ${first.height}`;
    pages.push(el);
    seen.observe(el);
  }
  host.replaceChildren(...pages);
  return () => {
    seen.disconnect();
    void task.destroy();
  };
}
