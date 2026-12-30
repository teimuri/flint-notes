/** Stands in for Obsidian in a browser: the same interface as far as Flint Sync uses it, with a vault kept in localStorage. Not a proof that the real one behaves alike. */
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const dirOf = (p) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
  const enc = (b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer;

  /* The disk: path -> { data (base64) or null for a folder, mtime } */
  const disk = new Map(JSON.parse(localStorage.getItem('disk') ?? '[]'));
  const keep = () => localStorage.setItem('disk', JSON.stringify([...disk]));
  const pause = () => new Promise((r) => setTimeout(r, Math.random() * 3));

  class TAbstractFile {} class TFile extends TAbstractFile {}
  class TFolder extends TAbstractFile { constructor() { super(); this.children = []; } isRoot() { return this.path === '/'; } }
  const root = Object.assign(new TFolder(), { path: '/', name: '' });
  const known = new Map([['/', root]]);
  const hidden = (p) => /(^|\/)\./.test(p);
  const listeners = {};
  const emit = (name, ...args) => { for (const f of listeners[name] ?? []) f(...args); };
  const statOf = (d) => ({ ctime: d.mtime, mtime: d.mtime, size: atob(d.data).length });
  /** Brings Obsidian's own list of files up to date with one path. */
  const index = (path, quiet) => {
    if (hidden(path)) return;
    const d = disk.get(path);
    const have = known.get(path);
    if (!d) { if (have) { known.delete(path); if (!quiet) emit('delete', have); } return; }
    if (have) { if (have instanceof TFile) { have.stat = statOf(d); if (!quiet) emit('modify', have); } return; }
    const f = Object.assign(d.data === null ? new TFolder() : new TFile(), { path, name: path.split('/').at(-1) });
    if (d.data !== null) f.stat = statOf(d);
    known.set(path, f);
    if (!quiet) emit('create', f);
  };
  for (const p of disk.keys()) index(p, true);
  const put = (path, data, mtime) => {
    if (dirOf(path) && !disk.has(dirOf(path))) throw new Error(`ENOENT: ${path}`);
    disk.set(path, { data: data === null ? null : enc(data), mtime: Math.round(mtime ?? Date.now()) }); keep(); index(path);
  };
  const drop = (path) => { for (const p of [...disk.keys()].reverse()) if (p === path || p.startsWith(`${path}/`)) { disk.delete(p); index(p); } keep(); };

  const isZip = (p) => p === '.obsidian/plugins/flint-sync/server.zip';
  const adapter = {
    async exists(p) { await pause(); if (isZip(p)) return (await fetch('/server.zip')).ok; return disk.has(p); },
    async stat(p) { await pause(); const d = disk.get(p); return d ? (d.data === null ? { type: 'folder', ctime: 0, mtime: 0, size: 0 } : { type: 'file', ...statOf(d) }) : null; },
    async list(p) { await pause(); const inside = [...disk].filter(([k]) => dirOf(k) === p); return { files: inside.filter(([, d]) => d.data !== null).map(([k]) => k), folders: inside.filter(([, d]) => d.data === null).map(([k]) => k) }; },
    async readBinary(p) { await pause(); if (isZip(p)) return (await fetch('/server.zip')).arrayBuffer(); const d = disk.get(p); if (!d || d.data === null) throw new Error(`ENOENT: ${p}`); return dec(d.data); },
    async writeBinary(p, data, o) { await pause(); put(p, data, o?.mtime); },
    async mkdir(p) { await pause(); put(p, null); },
    async remove(p) { await pause(); drop(p); },
    async rmdir(p) { await pause(); drop(p); },
  };
  const vault = {
    adapter, getName: () => 'Invented vault',
    getAbstractFileByPath: (p) => known.get(p) ?? null,
    getAllLoadedFiles: () => [...known.values()],
    async createFolder(p) { if (disk.has(p)) throw new Error('Folder already exists.'); put(p, null); return known.get(p); },
    async createBinary(p, data, o) { await pause(); if (disk.has(p)) throw new Error('File already exists.'); put(p, data, o?.mtime); return known.get(p); },
    async modifyBinary(f, data, o) { await pause(); put(f.path, data, o?.mtime); },
    async process(f, change, o) { await pause(); const now = new TextDecoder().decode(dec(disk.get(f.path).data)); const next = change(now); if (next !== now) put(f.path, new TextEncoder().encode(next).buffer, o?.mtime); return next; },
    async rename(f, to) {
      await pause();
      const from = f.path;
      if (disk.has(to)) throw new Error('Destination file already exists!');
      if (dirOf(to) && !disk.has(dirOf(to))) throw new Error(`ENOENT: ${to}`);
      const moved = [...disk].filter(([p]) => p === from || p.startsWith(`${from}/`));
      const events = [];
      for (const [p, d] of moved) {
        const next = to + p.slice(from.length);
        disk.delete(p); disk.set(next, d);
        const k = known.get(p);
        if (k) { known.delete(p); k.path = next; k.name = next.split('/').at(-1); known.set(next, k); events.push([k, p]); }
      }
      keep();
      for (const [k, p] of events) emit('rename', k, p);
    },
    async delete(f) { await pause(); drop(f.path); },
    on(name, f) { (listeners[name] ??= []).push(f); return { name, f }; },
  };

  class View {} class TextFileView extends View {}
  const leaves = [];
  const secrets = { getSecret: (id) => localStorage.getItem(`secret:${id}`), setSecret: (id, v) => localStorage.setItem(`secret:${id}`, v) };
  const app = {
    vault,
    workspace: { onLayoutReady: (f) => setTimeout(f, 20), iterateAllLeaves: (f) => leaves.forEach(f) },
    loadLocalStorage: (k) => JSON.parse(localStorage.getItem(`app:${k}`) ?? 'null'),
    saveLocalStorage: (k, v) => { if (v === null) localStorage.removeItem(`app:${k}`); else localStorage.setItem(`app:${k}`, JSON.stringify(v)); },
    secretStorage: secrets,
  };
  class Component {
    #end = [];
    onload() {} onunload() {}
    registerEvent(ref) { this.#end.push(() => { listeners[ref.name] = listeners[ref.name].filter((f) => f !== ref.f); }); }
    registerDomEvent(t, name, f) { t.addEventListener(name, f); this.#end.push(() => t.removeEventListener(name, f)); }
    unload() { this.onunload(); for (const f of this.#end) f(); }
  }
  class Plugin extends Component {
    constructor() { super(); this.app = app; this.manifest = { id: 'flint-sync', dir: '.obsidian/plugins/flint-sync' }; this.commands = {}; }
    async loadData() { return JSON.parse(localStorage.getItem('data.json') ?? 'null'); }
    async saveData(d) { localStorage.setItem('data.json', JSON.stringify(d)); }
    addStatusBarItem() { const e = el('div', 'status'); document.body.append(e); return e; }
    addCommand(c) { this.commands[c.id] = c.callback; }
    addSettingTab(t) { this.tab = t; }
    registerObsidianProtocolHandler(action, f) { this.links = { ...this.links, [action]: f }; }
  }
  class PluginSettingTab { constructor(a) { this.app = a; this.containerEl = el('div', 'settings'); } hide() {} }
  class Modal {
    constructor(a) { this.app = a; this.box = el('div', 'modal'); this.titleEl = el('h2'); this.contentEl = el('div'); this.box.append(this.titleEl, this.contentEl); }
    open() { document.body.append(this.box); this.onOpen(); }
    close() { this.box.remove(); this.onClose(); }
    onOpen() {} onClose() {}
  }
  class Notice { constructor(m) { document.body.append(el('div', 'notice', m)); } }
  const control = (tag, on) => {
    const e = el(tag); let f = () => {}; e.addEventListener(on, () => f(tag === 'input' && e.type === 'checkbox' ? e.checked : e.value));
    // Like the real ones, these have a `then` that returns them, so a promise that is given one never ends.
    const c = { then(g) { g(c); return c; }, inputEl: e, buttonEl: e, setValue(v) { if (e.type === 'checkbox') e.checked = v; else e.value = v; return c; }, setPlaceholder(v) { e.placeholder = v; return c; }, onChange(g) { f = g; return c; }, onClick(g) { f = g; return c; }, setButtonText(v) { e.textContent = v; return c; }, setCta: () => c, setWarning: () => c, setDisabled(v) { e.disabled = v; return c; } };
    return c;
  };
  class Setting {
    constructor(parent) { this.settingEl = el('div', 'setting'); this.nameEl = el('b'); this.descEl = el('small'); this.controls = el('span'); this.settingEl.append(this.nameEl, this.descEl, this.controls); parent.append(this.settingEl); }
    setName(v) { this.nameEl.textContent = v; return this; } setDesc(v) { this.descEl.textContent = v; return this; } setHeading() { return this; }
    #add(c, f) { if (c.inputEl.tagName === 'INPUT') c.inputEl.setAttribute('aria-label', this.nameEl.textContent); this.controls.append(c.inputEl); f(c); return this; }
    addText(f) { return this.#add(control('input', 'input'), f); }
    addButton(f) { return this.#add(control('button', 'click'), f); }
    addToggle(f) { const c = control('input', 'change'); c.inputEl.type = 'checkbox'; return this.#add(c, f); }
  }
  const requestUrl = async (r) => {
    const body = r.body === undefined ? null : typeof r.body === 'string' ? { text: r.body } : { base64: enc(r.body) };
    // On an emulated phone there is no connection to the test itself, so the page's own server passes requests on.
    const ask = window.nodeRequest ?? (async (o) => (await fetch('/pass', { method: 'POST', body: JSON.stringify(o) })).json());
    const res = await ask({ url: r.url, method: r.method, headers: r.headers, body });
    return { status: res.status, arrayBuffer: dec(res.base64) };
  };
  window.obsidian = { TAbstractFile, TFile, TFolder, View, TextFileView, Component, Plugin, PluginSettingTab, Modal, Notice, Setting, requestUrl, setIcon() {}, Platform: { isMobile: /mobile/.test(location.search) } };

  /* For the tests: what a person does, and what is there. */
  window.person = {
    async start() {
      const module = { exports: {} };
      new Function('module', 'exports', 'require', await (await fetch('/main.js')).text())(module, module.exports, (n) => { if (n !== 'obsidian') throw new Error(`Not available on a phone: ${n}`); return window.obsidian; });
      window.plugin = new module.exports.default();
      await window.plugin.onload();
    },
    write(path, text) { let at = ''; for (const part of dirOf(path).split('/').filter(Boolean)) { at = at ? `${at}/${part}` : part; if (!disk.has(at)) put(at, null); } put(path, new TextEncoder().encode(text).buffer); },
    rename: (from, to) => vault.rename(known.get(from), to),
    delete: (path) => drop(path),
    /** An open note with words that are only in the editor so far. */
    typing(path, text) { const view = Object.assign(new TextFileView(), { file: known.get(path), async save() { leaves.length = 0; put(path, new TextEncoder().encode(text).buffer); } }); leaves.push({ view }); },
    files: () => Object.fromEntries([...disk].filter(([p, d]) => d.data !== null && !hidden(p)).map(([p, d]) => [p, new TextDecoder().decode(dec(d.data))]).sort(([a], [b]) => (a < b ? -1 : 1))),
    recovered: () => [...disk].filter(([p, d]) => d.data !== null && p.startsWith('.flint-recovery/')).map(([p, d]) => [p, new TextDecoder().decode(dec(d.data))]),
    settings() { document.querySelector('.settings')?.remove(); document.body.prepend(window.plugin.tab.containerEl); window.plugin.tab.display(); },
  };
})();
