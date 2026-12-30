import { Cloud, Download, Globe, HardDrive, Info, Keyboard, Lock, Paintbrush, PenLine, Upload } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { StorageResponse } from '@shared/api';
import { D1_DAILY_READS, D1_DAILY_WRITES, D1_DB_LIMIT_BYTES, R2_CAP_BYTES, SHARD_SOFT_CAP_BYTES } from '@shared/limits';
import { api, usageToday } from '../../lib/api';
import { formatBytes, formatDate } from '../../lib/dates';
import { DAMAGED, isDamaged } from '../../templates/templater';
import { addStarterTemplate, asksForParent, templateForNewNotes } from '../../templates/templates';
import { useIndex } from '../../vault/linkIndex';
import { trashEntry, unusedAttachments } from '../../vault/ops';
import { changePassword, replaceRecoveryKey } from '../../vault/session';
import { canStay, setStaysUnlocked, staysUnlocked } from '../../vault/stay';
import { updateSettings, useVault } from '../../vault/store';
import { DEFAULT_SETTINGS, type EditorMode, type Settings } from '../../vault/types';
import { COMMANDS, keyLabel } from '../actions';
import { NewPassword, RecoveryKeyCard } from '../Gate';
import { native } from '../../lib/native';
import { canInstall, install } from '../pwa';
import { openDialog, toast } from '../ui';
import { ConnectionSection } from './Connection';
import { Dialog } from './Dialog';
import { ImportDialog } from './Import';
import { runExport } from './export';

const SECTIONS = [
  ['editor', 'Editor', PenLine], ['look', 'Appearance', Paintbrush], ['files', 'Files and templates', HardDrive], ['security', 'Security', Lock],
  ['storage', 'Storage', Cloud], ['transfer', 'Import and export', Download], ['keys', 'Shortcuts', Keyboard], ['connection', 'Connection', Globe], ['about', 'About', Info],
] as const;
type Section = (typeof SECTIONS)[number][0];

function Row({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return <label className="setting"><span className="setting-text">{label}{help && <small>{help}</small>}</span>{children}</label>;
}
function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return <input type="checkbox" className="switch" role="switch" checked={value} onChange={(e) => onChange(e.target.checked)} />;
}
/** Saves when the user leaves the field, so typing does not queue a save per letter. */
function TextSetting({ value, onSave, placeholder, list }: { value: string; onSave: (v: string) => void; placeholder?: string; list?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  // Closing the settings with Escape removes the field before it loses the focus, so what was typed is saved here.
  const latest = useRef({ text, value, onSave });
  useEffect(() => { latest.current = { text, value, onSave }; });
  useEffect(() => () => { const l = latest.current; if (l.text !== l.value) l.onSave(l.text.trim()); }, []);
  return <input value={text} placeholder={placeholder} list={list} spellCheck={false} onChange={(e) => setText(e.target.value)} onBlur={() => { if (text !== value) onSave(text.trim()); }}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

export function SettingsDialog({ section: start = 'editor' }: { section?: Section }) {
  const [section, setSection] = useState<Section>(start);
  const s = useVault((v) => v.settings);
  const set = (patch: Partial<Settings>) => updateSettings(patch);
  return (
    <Dialog title="Settings" className="dialog-settings">
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map(([id, label, Icon]) => <button key={id} className={section === id ? 'is-active' : ''} aria-current={section === id} onClick={() => setSection(id)}><Icon size={16} aria-hidden />{label}</button>)}
        </nav>
        <div className="settings-page">
          {section === 'editor' && <EditorSection s={s} set={set} />}
          {section === 'look' && <LookSection s={s} set={set} />}
          {section === 'files' && <FilesSection s={s} set={set} />}
          {section === 'security' && <SecuritySection s={s} set={set} />}
          {section === 'storage' && <StorageSection />}
          {section === 'transfer' && <TransferSection />}
          {section === 'keys' && <ul className="key-list">{COMMANDS.filter((c) => c.keys).map((c) => <li key={c.id}>{c.name}<kbd>{keyLabel(c.keys!)}</kbd></li>)}</ul>}
          {section === 'connection' && <ConnectionSection />}
          {section === 'about' && <AboutSection />}
        </div>
      </div>
    </Dialog>
  );
}

type Props = { s: Settings; set: (patch: Partial<Settings>) => void };

function EditorSection({ s, set }: Props) {
  return (
    <>
      <Row label="Open notes in"><select value={s.defaultMode} onChange={(e) => set({ defaultMode: e.target.value as EditorMode })}><option value="live">Live Preview</option><option value="source">Source Mode</option><option value="read">Reading Mode</option></select></Row>
      <Row label="Update links when renaming" help="Links in other notes follow a renamed or moved note."><Toggle value={s.updateLinks} onChange={(v) => set({ updateLinks: v })} /></Row>
      <Row label="Spellcheck"><Toggle value={s.spellcheck} onChange={(v) => set({ spellcheck: v })} /></Row>
      <Row label="Line numbers"><Toggle value={s.lineNumbers} onChange={(v) => set({ lineNumbers: v })} /></Row>
      <Row label="Strict line breaks" help="Ignore single line breaks in Reading Mode, as standard Markdown does."><Toggle value={s.strictLineBreaks} onChange={(v) => set({ strictLineBreaks: v })} /></Row>
      <Row label="Load images from the web" help="Off by default: loading one tells that website you opened the note."><Toggle value={s.loadRemoteImages} onChange={(v) => set({ loadRemoteImages: v })} /></Row>
    </>
  );
}

function LookSection({ s, set }: Props) {
  return (
    <>
      <Row label="Theme"><select value={s.theme} onChange={(e) => set({ theme: e.target.value as Settings['theme'] })}><option value="dark">Dark</option><option value="light">Light</option><option value="system">Match device</option></select></Row>
      <Row label="Accent color"><input type="color" value={s.accent} onChange={(e) => set({ accent: e.target.value })} /></Row>
      <Row label={`Text size: ${s.fontSize}px`}><input type="range" min={12} max={26} value={s.fontSize} onChange={(e) => set({ fontSize: Number(e.target.value) })} /></Row>
      <Row label={`Line height: ${s.lineHeight}`}><input type="range" min={1.2} max={2.2} step={0.05} value={s.lineHeight} onChange={(e) => set({ lineHeight: Number(e.target.value) })} /></Row>
      <Row label={s.lineWidth ? 'Line length' : 'Line length: full width'} help="Drag to the end for full width."><input type="range" min={50} max={125} step={5} value={s.lineWidth || 125} onChange={(e) => set({ lineWidth: Number(e.target.value) >= 125 ? 0 : Number(e.target.value) })} /></Row>
      <Row label="Interface font" help="Any font installed on your device."><TextSetting value={s.interfaceFont} placeholder="System default" onSave={(v) => set({ interfaceFont: v })} /></Row>
      <Row label="Text font"><TextSetting value={s.textFont} placeholder="System default" onSave={(v) => set({ textFont: v })} /></Row>
      <Row label="Code font"><TextSetting value={s.monoFont} placeholder="System default" onSave={(v) => set({ monoFont: v })} /></Row>
      <button className="button" onClick={() => { const { theme, accent, fontSize, lineHeight, lineWidth, interfaceFont, textFont, monoFont } = DEFAULT_SETTINGS; set({ theme, accent, fontSize, lineHeight, lineWidth, interfaceFont, textFont, monoFont }); }}>Reset appearance</button>
    </>
  );
}

function FilesSection({ s, set }: Props) {
  const index = useIndex();
  const now = new Date();
  const template = templateForNewNotes();
  return (
    <>
      <datalist id="folders">{index.folders.map((f) => <option key={f.id} value={index.path(f.id)} />)}</datalist>
      <datalist id="notes">{index.notes.map((n) => <option key={n.id} value={index.linkText(n)} />)}</datalist>
      <h3>Daily notes</h3>
      <Row label="Folder"><TextSetting value={s.dailyFolder} list="folders" placeholder="Top level" onSave={(v) => set({ dailyFolder: v })} /></Row>
      <Row label="Name format" help={`Today: ${formatDate(now, s.dailyFormat)}`}><TextSetting value={s.dailyFormat} onSave={(v) => set({ dailyFormat: v || DEFAULT_SETTINGS.dailyFormat })} /></Row>
      <Row label="Template" help="Name of the note to start from."><TextSetting value={s.dailyTemplate} list="notes" placeholder="None" onSave={(v) => set({ dailyTemplate: v })} /></Row>
      <h3>New notes</h3>
      <Row label="Template" help={`Every new note starts from it. ${!template ? 'If it contains {{parent}}, Flint asks for a name and a parent first.' : template === 'missing' ? `But there is no note called "${s.noteTemplate}".` : isDamaged(template.body) ? DAMAGED : asksForParent(template) ? 'Flint asks for a name and a parent first.' : 'It does not ask for a parent.'}`}><TextSetting value={s.noteTemplate} list="notes" placeholder="None" onSave={(v) => set({ noteTemplate: v })} /></Row>
      {!s.noteTemplate && <button className="button" onClick={() => { const n = addStarterTemplate(); toast(`Added "${n.name}" to ${s.templateFolder || 'your notes'}. New notes start from it now.`); }}>Set up names, parents and sub-content</button>}
      <h3>Templates</h3>
      <Row label="Folder" help="{{title}}, {{date}}, {{time}} and {{parent}} are filled in when you insert one. Simple Templater templates from Obsidian work too."><TextSetting value={s.templateFolder} list="folders" onSave={(v) => set({ templateFolder: v })} /></Row>
      <Row label="{{date}} format" help={formatDate(now, s.dateFormat)}><TextSetting value={s.dateFormat} onSave={(v) => set({ dateFormat: v || DEFAULT_SETTINGS.dateFormat })} /></Row>
      <Row label="{{time}} format" help={formatDate(now, s.timeFormat)}><TextSetting value={s.timeFormat} onSave={(v) => set({ timeFormat: v || DEFAULT_SETTINGS.timeFormat })} /></Row>
      <h3>Attachments</h3>
      <Row label="Folder for new attachments"><TextSetting value={s.attachmentFolder} list="folders" placeholder="Top level" onSave={(v) => set({ attachmentFolder: v })} /></Row>
      <Row label="Keep original image quality" help="Off: images are compressed on this device before encryption, which saves storage and removes location data."><Toggle value={s.keepOriginalImages} onChange={(v) => set({ keepOriginalImages: v })} /></Row>
      {!s.keepOriginalImages && (
        <>
          <Row label="Largest side"><select value={s.imageMaxSize} onChange={(e) => set({ imageMaxSize: Number(e.target.value) })}>{[1280, 1920, 2560, 3840].map((n) => <option key={n} value={n}>{n} pixels</option>)}</select></Row>
          <Row label={`Quality: ${Math.round(s.imageQuality * 100)}%`}><input type="range" min={0.5} max={0.95} step={0.01} value={s.imageQuality} onChange={(e) => set({ imageQuality: Number(e.target.value) })} /></Row>
        </>
      )}
    </>
  );
}

function SecuritySection({ s, set }: Props) {
  const [form, setForm] = useState<'password' | 'recovery' | null>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState<string | null>(null);
  const [recovery, setRecovery] = useState('');
  const [stay, setStay] = useState(staysUnlocked);
  const [stayed] = useState(stay);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await work(); } catch (err) { setError(err instanceof Error ? err.message : 'That did not work'); }
    setBusy(false);
  };
  return (
    <>
      {canStay && <Row label="Stay unlocked on this device" help={`Flint opens without your password, also after a restart, until you choose Lock. ${native === 'mac' ? "The Mac's Keychain" : "Android's Keystore"} protects the key, and your password is not stored. Anyone who can use this ${native === 'mac' ? 'Mac' : 'phone'} while it is unlocked can read your notes.${stay && !stayed ? ' Flint asks for the password once more, the next time it starts.' : ''}`}>
        <Toggle value={stay} onChange={(on) => { setStay(on); void setStaysUnlocked(on); }} />
      </Row>}
      {!stay && <Row label="Lock after inactivity" help={`Locking removes the key and all decrypted notes from memory.${native && !canStay ? ' To stay unlocked, install the newest Flint app.' : ''}`}>
        <select value={s.autoLockMinutes} onChange={(e) => set({ autoLockMinutes: Number(e.target.value) })}>
          {[1, 5, 15, 30, 60, 240].map((n) => <option key={n} value={n}>{n < 60 ? `${n} minute${n === 1 ? '' : 's'}` : `${n / 60} hour${n === 60 ? '' : 's'}`}</option>)}
          <option value={0}>Never</option>
        </select>
      </Row>}
      <h3>Master Password</h3>
      {form !== 'password' ? <button className="button" onClick={() => { setForm('password'); setError(''); }}>Change password</button> : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (next) void submit(() => changePassword(current, next)); }}>
          <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
          <NewPassword onChange={setNext} />
          <p className="muted">Your notes are not re-encrypted. Other devices will need the new password. Your recovery key stays the same.</p>
          <button className="button is-primary" disabled={busy || !current || !next}>{busy ? 'Changing…' : 'Change password'}</button>
        </form>
      )}
      <h3>Recovery key</h3>
      {recovery ? <RecoveryKeyCard value={recovery} /> : form !== 'recovery' ? <button className="button" onClick={() => { setForm('recovery'); setError(''); }}>Create a new recovery key</button> : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(async () => { setRecovery(await replaceRecoveryKey(current)); toast('The old recovery key no longer works'); }); }}>
          <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
          <p className="muted">This replaces your old recovery key, which will stop working.</p>
          <button className="button is-primary" disabled={busy || !current}>{busy ? 'Creating…' : 'Create new key'}</button>
        </form>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </>
  );
}

function Meter({ label, value, max, detail, warnAt = 0.9 }: { label: string; value: number; max: number; detail: string; warnAt?: number }) {
  const share = Math.min(1, value / max);
  return (
    <div className="meter">
      <div className="meter-text"><span>{label}</span><span>{detail}</span></div>
      <div className={`meter-track${share >= warnAt ? ' is-high' : ''}`} role="meter" aria-label={label} aria-valuenow={Math.round(share * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${Math.max(share * 100, value ? 0.6 : 0)}%` }} /></div>
    </div>
  );
}

function StorageSection() {
  const index = useIndex();
  const [report, setReport] = useState<StorageResponse | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.storage().then(setReport, (e: Error) => setError(e.message)); }, []);
  const usage = usageToday();
  const unused = unusedAttachments(index);
  const total = report ? report.main.bytes + report.shards.reduce((n, s) => n + s.bytes, 0) : 0;
  const bucket = report?.bucket;
  const filling = bucket?.enabled ? undefined : report?.shards.find((s) => s.reserved < SHARD_SOFT_CAP_BYTES);
  // With R2, only databases that still hold older files are of interest.
  const shards = report?.shards.filter((s) => !bucket?.enabled || s.files > 0) ?? [];
  return (
    <>
      {error && <p className="form-error">{error}</p>}
      {!report && !error && <p className="muted">Measuring…</p>}
      {report && (
        <>
          <Meter label={report.bucket ? 'All databases' : 'Total'} value={total} max={10 * D1_DB_LIMIT_BYTES} detail={`${formatBytes(total)} of 5 GB`} />
          <h3>Notes and vault data</h3>
          <Meter label="Main database" value={report.main.bytes} max={D1_DB_LIMIT_BYTES} detail={`${formatBytes(report.main.bytes)} of 500 MB`} />
          <h3>Images and PDFs</h3>
          {bucket && <Meter label={bucket.enabled ? 'R2 (in use now)' : 'R2 (off for new files)'} value={bucket.bytes} max={R2_CAP_BYTES} detail={`${formatBytes(bucket.bytes)} of 9.5 GB, ${bucket.files} ${bucket.files === 1 ? 'file' : 'files'}`} />}
          {shards.map((s) => <Meter key={s.n} label={`Storage ${s.n}${s === filling ? ' (in use now)' : ''}`} value={s.bytes} max={D1_DB_LIMIT_BYTES} detail={`${formatBytes(s.bytes)}, ${s.files} ${s.files === 1 ? 'file' : 'files'}`} />)}
          <p className="muted">{bucket?.enabled ? 'R2 is free up to 10 GB. New files stop going there at 9.5 GB and use the databases instead.' : `New files move on to the next database at ${formatBytes(SHARD_SOFT_CAP_BYTES)}, before the 500 MB limit.`}</p>
        </>
      )}
      <h3>Database use today, from this device</h3>
      <Meter label="Rows read" value={usage.reads} max={D1_DAILY_READS} detail={`${usage.reads.toLocaleString()} of 5,000,000`} />
      <Meter label="Rows written" value={usage.writes} max={D1_DAILY_WRITES} detail={`${usage.writes.toLocaleString()} of 100,000`} />
      <p className="muted">Cloudflare resets both at midnight UTC.</p>
      {unused.length > 0 && (
        <>
          <h3>Unused attachments</h3>
          <p>{unused.length} {unused.length === 1 ? 'file is' : 'files are'} not linked from any note ({formatBytes(unused.reduce((n, f) => n + f.size, 0))}).</p>
          <button className="button" onClick={() => { for (const f of unused) trashEntry(f.id); toast(`Moved ${unused.length} to the Trash`); }}>Move them to the Trash</button>
        </>
      )}
    </>
  );
}

function TransferSection() {
  const [progress, setProgress] = useState('');
  return (
    <>
      <h3>Export</h3>
      <p>Downloads every note as a standard .md file, with folders and attachments, in one .zip. The export is not encrypted.</p>
      <button className="button is-primary" disabled={!!progress} onClick={() => void runExport(setProgress)}><Download size={16} /> {progress ? `Exporting ${progress}` : 'Export vault'}</button>
      <h3>Import</h3>
      <p>Adds .md files, images, PDFs or a whole .zip, including Obsidian vaults.</p>
      <button className="button" onClick={() => openDialog(<ImportDialog />)}><Upload size={16} /> Import</button>
    </>
  );
}

function LicencesDialog() {
  const [text, setText] = useState('Loading…');
  useEffect(() => { void fetch('/licenses.txt').then((r) => (r.ok ? r.text() : Promise.reject(new Error()))).then(setText).catch(() => setText('The list could not be loaded.')); }, []);
  return <Dialog title="Open-source licences"><pre className="licences" tabIndex={0}>{text}</pre></Dialog>;
}

function AboutSection() {
  const index = useIndex();
  return (
    <>
      <p>Flint keeps your notes encrypted end to end. Titles, folders, tags, text and attachments are encrypted on your device, and the server only stores the result.</p>
      <p className="muted">{index.notes.length.toLocaleString()} notes, {index.files.length.toLocaleString()} attachments, {index.folders.length.toLocaleString()} folders</p>
      {native ? <p className="muted">Flint for {native === 'mac' ? 'Mac' : 'Android'} {import.meta.env.VITE_APP_VERSION}</p> : canInstall() ? <button className="button is-primary" onClick={() => void install()}>Install app</button> : (
        <p className="muted">You are using Flint {import.meta.env.VITE_APP_VERSION} in a browser. The Mac and Android apps open the same vault.</p>
      )}
      <button className="button" onClick={() => openDialog(<LicencesDialog />)}>Open-source licences</button>
    </>
  );
}
