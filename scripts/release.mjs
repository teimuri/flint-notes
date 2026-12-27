/**
 * Publishes a new version of the server, the web version and what the apps show. Every copy of Flint then offers it under Settings > Connection.
 *   npm run release -- 1.5.1 "What is new" "Something else that is new"
 * The Mac and Android apps come along if their code is on this computer. Otherwise the release names the ones from before.
 * The code goes to the main branch. The finished package goes to a tag, web-1.5.1, and the signed note about it to the release branch.
 */
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildInterface, describeApp, packRelease, releaseSettings, sourceOf, version as current } from './apps.mjs';
import { bold, readIds, step, stop } from './cloudflare.mjs';

const KEY = 'release-key.pem';
const [version, ...notes] = process.argv.slice(2);
if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version ?? '') || !notes.length) stop('Say which version this is and what is new, for example:\n  npm run release -- 1.5.1 "Faster search"');
if (!existsSync(KEY)) stop(`${KEY} is missing. Without it, nobody's copy of Flint accepts the release.`);

const { RELEASES, RELEASE_KEY } = releaseSettings;
const privateKey = createPrivateKey(readFileSync(KEY));
if (createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64') !== RELEASE_KEY) stop(`${KEY} does not belong to RELEASE_KEY in shared/release.ts.`);

function git(args, options = {}) {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, ...options });
  if (r.status !== 0 && !options.optional) stop(`git ${args[0]} did not succeed:\n${r.stderr}`);
  return r.status === 0 ? r.stdout.trim() : '';
}
const newer = (a, b) => { const [x, y] = [a, b].map((v) => v.split('.').map(Number)); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

step('1. Checks');
if (git(['branch', '--show-current']) !== 'main') stop('Switch to the main branch first.');
const remote = git(['ls-remote', 'origin']);
const published = [...remote.matchAll(/refs\/tags\/web-([\d.]+)$/gm)].map((m) => m[1]);
if (published.some((p) => !newer(version, p))) stop(`${version} is not newer than what is already published (${published.sort((a, b) => (newer(a, b) ? -1 : 1))[0]}).`);
if (newer(current, version)) stop(`This folder already has version ${current}.`);
if (/refs\/heads\/main$/m.test(remote)) {
  git(['fetch', '--quiet', 'origin', 'main']);
  if (git(['merge-base', '--is-ancestor', 'FETCH_HEAD', 'HEAD'], { optional: true }) === '' && git(['rev-list', '--count', 'HEAD..FETCH_HEAD']) !== '0') stop('GitHub has changes that this folder does not. Run "git pull" first.');
}
if (version !== current) {
  if (spawnSync('npm', ['version', version, '--no-git-tag-version'], { stdio: 'ignore' }).status !== 0) stop('The version in package.json could not be changed.');
  // The other scripts have read the old version already, so this starts over with the new one.
  process.exit(spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit' }).status ?? 1);
}
for (const [what, args] of [['Types', ['run', '-s', 'typecheck']], ['Tests', ['test', '--', '--reporter=dot']]]) {
  const r = spawnSync('npm', args, { encoding: 'utf8' });
  if (r.status !== 0) stop(`${what} did not pass, so nothing was published:\n${(r.stdout + r.stderr).slice(-3000)}`);
  console.log(`  ${what} are fine`);
}

/** Nothing that belongs only on this computer may be published. */
function secrets() {
  const json = (file) => (existsSync(file) ? Object.values(JSON.parse(readFileSync(file, 'utf8'))) : []);
  const own = readIds();
  return [homedir(), git(['config', '--global', 'user.email'], { optional: true }), ...(own ? [own.account, ...Object.values(own.databases)] : []), ...json('.setup-secrets.json'), ...json('native/android/signing.json'), readFileSync(KEY, 'utf8').split('\n')[1], '-----BEGIN PRIVATE' + ' KEY-----']
    .filter((s) => typeof s === 'string' && s.length > 5);
}
function checkFiles(what, files) {
  const list = secrets();
  for (const [name, data] of files) if (list.some((s) => data.includes(s))) stop(`${name} in ${what} contains something private. Nothing was published.`);
}

const before = /^(\w+)\trefs\/heads\/release$/m.exec(remote)?.[1];
const dir = mkdtempSync(join(tmpdir(), 'flint-release-'));
try {
  step('2. Package');
  buildInterface(join(dir, 'web'));
  const { unzipSync } = await import('fflate');
  const inside = (zip) => Object.entries(unzipSync(zip)).map(([name, data]) => [name, Buffer.from(data)]);
  const files = {}; const apps = {}; const history = [];
  if (before) {
    git(['fetch', '--quiet', 'origin', 'release']);
    // Every release so far, newest first. The new one repeats what was new in them, for people who skipped some.
    for (const commit of git(['rev-list', before]).split('\n')) {
      const { version, date, notes, apps: then } = JSON.parse(JSON.parse(git(['show', `${commit}:latest.json`])).release);
      if (!history.length) Object.assign(apps, then);
      if (!history.some((h) => h.version === version)) history.push({ version, date, notes });
    }
  }
  for (const [kind, name, file] of [['mac', 'Mac', 'Flint-mac.zip'], ['android', 'Android', 'Flint.apk']]) {
    if (!existsSync(join('scripts', `app-${kind}.mjs`))) continue;
    const { sources, forRelease } = await import(`./app-${kind}.mjs`);
    const source = sourceOf(sources);
    const since = apps[kind]?.source === source ? apps[kind].since : version;
    files[file] = forRelease(join(dir, 'web'));
    checkFiles(`the ${name} app`, inside(files[file]));
    apps[kind] = describeApp(version, files[file], source, since);
    console.log(`  ${name} app, ${(files[file].length / 1e6).toFixed(1)} MB. ${since === version ? 'It replaces the ones people have.' : `Apps since ${since} only need the new interface.`}`);
  }
  const { zip, latest } = packRelease(join(dir, 'web'), { version, notes, date: new Date().toISOString().slice(0, 10), apps, history }, privateKey);
  checkFiles('the package', inside(zip));
  Object.assign(files, { 'flint-web.zip': zip, 'latest.json': latest });
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
  console.log(`  ${(zip.length / 1e6).toFixed(1)} MB, signed. It also says what was new in ${history.length} versions before.`);

  step('3. Code');
  git(['add', '--all']);
  checkFiles('the code', git(['ls-files']).split('\n').map((f) => [f, readFileSync(f)]));
  if (git(['status', '--porcelain'])) git(['commit', '--quiet', '-m', `Flint ${version}\n\n${notes.map((n) => `- ${n}`).join('\n')}`]);
  git(['push', '--quiet', 'origin', 'main']);

  step('4. Release');
  const blob = (file) => git(['hash-object', '-w', join(dir, file)]);
  const tree = git(['mktree'], { input: Object.keys(files).sort().map((f) => `100644 blob ${blob(f)}\t${f}\n`).join('') });
  const commit = git(['commit-tree', tree, ...(before ? ['-p', before] : []), '-m', `Flint ${version}`]);
  // The package first, so that no copy of Flint hears of a version it cannot get yet.
  git(['push', '--quiet', 'origin', `${commit}:refs/tags/web-${version}`]);
  git(['push', '--quiet', 'origin', `${commit}:refs/heads/release`]);

  step('5. Looking at it from outside');
  const get = async (path) => { const r = await fetch(`${RELEASES}/${path}`, { cache: 'no-store' }).catch(() => null); return r?.ok ? Buffer.from(await r.arrayBuffer()) : null; };
  const sum = (data) => createHash('sha256').update(data).digest('hex');
  let there = false;
  for (let i = 0; i < 10 && !there; i++) { if (i) await new Promise((r) => setTimeout(r, 3000)); const got = await get(`web-${version}/flint-web.zip`); there = !!got && sum(got) === sum(zip); }
  for (const name of Object.keys(files).filter((f) => f.startsWith('Flint'))) { const got = await get(`web-${version}/${name}`); there &&= !!got && sum(got) === sum(files[name]); }
  if (!there) stop(`Everything was sent, but ${RELEASES}/web-${version}/flint-web.zip cannot be read yet. Is the repository public?`);
  const shown = (await get('release/latest.json'))?.toString() === latest;
  console.log(`\n${bold(`Flint ${version} is published.`)} ${shown ? 'Everyone can install it now.' : 'GitHub shows it to everyone within about 5 minutes.'}`);
} finally { rmSync(dir, { recursive: true, force: true }); }
