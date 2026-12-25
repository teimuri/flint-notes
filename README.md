# Flint

A private Markdown knowledge base for one person. It lives in your own free Cloudflare account, and everything you write is encrypted on your device before it is sent.

This repository holds the server and the web version. The Mac and Android apps use the same code for their interface, but are not published here.

## Set it up

You need [Node.js](https://nodejs.org) 22 or newer and a free Cloudflare account. No card is needed.

```bash
npm install
```

```bash
npm run setup
```

Your browser opens so you can sign in to Cloudflare. The script then creates 10 databases, publishes the app, and gives you a one-time link. Open it, choose a Master Password, and **save the recovery key**. If you lose both, nobody can open your notes.

The free plan allows 10 D1 databases per account and Flint uses all 10. If your account already has some, use a separate free account.

Your account and database IDs are written to `cloudflare-ids.json`, which git ignores.

## Update your server

Open Settings > Connection and press **Update**. Flint also tells you once a day if there is something new. This works in the web version and in the apps. It updates the server and the web version in your Cloudflare account. It does not touch your notes, and it does not update the Mac or Android app itself.

You need a Cloudflare key, which Flint helps you make. It can remember the key for next time, encrypted in your vault like your notes.

Releases are published in this repository and signed. Flint checks the signature on your device before it installs anything. In a browser, your own server fetches the release and passes the requests on to Cloudflare, because Cloudflare does not accept them from web pages. Your key passes through your server and is not kept there.

If you work from this folder instead, run:

```bash
npm run deploy
```

## Shortcuts

| Keys (use Ctrl instead of Cmd on Windows and Linux) | Action |
| --- | --- |
| Cmd+O | Open or create a note |
| Cmd+P | All commands |
| Cmd+Shift+F | Search everything. Filters: `tag:work`, `path:Projects`, `"exact words"`, `-without` |
| Cmd+F | Find and replace in this note |
| Cmd+E / Cmd+Shift+E | Reading Mode / Source Mode |
| Cmd+Option+N | New note (Cmd+N in the Mac app) |
| Option+D | Today's daily note |
| Option+G | Graph |
| Cmd+\ | Split pane |
| Cmd+Shift+L | Lock |

The full list is in Settings > Shortcuts.

## How it protects your notes

- Your Master Password goes through Argon2id (64 MB) on your device. The result is split in two: one half unlocks the vault key, and the other proves to the server that it is you. The server stores only a hash of the second half.
- The vault key is random. Your password and your recovery key each hold a locked copy of it, so changing the password never re-encrypts your notes.
- Notes, titles, folders, tags, properties, file names, and settings are compressed, padded, and encrypted with AES-256-GCM. Each image or PDF has its own key.
- The offline copy on your device, and drafts that have not been sent yet, are encrypted the same way.

**What the server can still see:** how many items you have, their approximate sizes, when they change, which items are in the Trash, and your IP address.

**What this cannot protect against:** in a browser, the code comes from your Cloudflare account, so someone who takes over that account could publish a version that steals your password. The Mac and Android apps carry their own code and do not have this weakness. Whoever holds the key that signs releases could also publish a harmful update, but nothing is installed until you press Update. Turn on two-factor sign-in for Cloudflare. An unlocked device, or malware on it, can also read your notes.

## Storage

| Database | Holds | Limit |
| --- | --- | --- |
| `flint-main` | Encrypted notes, settings, Trash, list of attachments | 500 MB |
| `flint-files-1` to `-9` | Encrypted images and PDFs, in 768 KB pieces | 500 MB each |

New files move to the next database at 450 MB. One file can be up to 100 MB. Settings > Storage shows how full each database is.

Cloudflare's free plan allows 5 million rows read and 100,000 rows written per day. Saving a note writes a few rows, and only changed notes are downloaded. If you ever reach a daily limit, edits stay encrypted on your device and are sent after the limit resets at midnight UTC.

## Several devices

An edit is sent about a second after you stop typing, and the server tells your other open devices at once, so it normally shows up there within a second or two. If that live connection is blocked or drops, devices check for changes every 5 seconds until it is back. A device that was closed or in the background catches up when you return to it.

The live connection carries only the number of the newest change, never any of your notes.

If the same item was changed on two devices before they could sync, **the version edited last is kept and the older one is discarded**, whichever device connects first. This applies to the whole note, including its name, folder and Trash state. It relies on the devices' clocks, so leave automatic time on. The one exception is a note deleted for good on another device while you had unsent text in it: that text is kept.

## Backups

Settings > Import and export downloads the whole vault as a `.zip` of ordinary `.md` files and attachments. That file is **not encrypted**. Cloudflare can also restore a D1 database to an earlier point in time (7 days on the free plan).

## Development

```bash
npm run dev
```

This runs everything locally at http://localhost:5173 with its own empty databases.

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | Types |
| `npm test` | Encryption, sync, search, Markdown, updates, and the API against real local databases |
| `npm run test:e2e` | The built app in Chrome, on desktop and phone sizes, and updating it |

```
shared/      Limits and message formats used by both sides
worker/      The API: sign-in, notes, storage manager, updates from a browser
migrations/  Database tables
src/lib      Encryption, API client, local cache, setup and updates in a Cloudflare account
src/vault    Notes, links, sync, search, import and export
src/editor   Live Preview editor
src/markdown Rendering for Reading Mode and embeds
src/ui       Screens
```

`tests/fakeCloudflare.mjs` stands in for Cloudflare's own service in tests. It follows Cloudflare's rules as documented, but it is not Cloudflare. The server that Flint uploads to it really runs.

### Publish a release

```bash
npm run release -- 1.4.1 "What is new"
```

This runs the checks, pushes the code to `main`, and publishes a signed package that every copy of Flint then offers. It needs `release-key.pem`, the private half of `RELEASE_KEY` in `shared/release.ts`. **Keep that file safe and private.** Without it, nobody's copy accepts your releases. Anyone who has it can publish updates in your name.

If you change the server in a way that older apps cannot work with, raise `SERVER_REVISION` in `shared/api.ts`.

To publish releases from your own copy of this project, change `RELEASES` and `RELEASE_KEY` in `shared/release.ts`, and make a key with `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out release-key.pem`.

## Open-source libraries

Flint includes open-source libraries. Their licences are in Settings > About, and in `licenses.txt` in every build.
