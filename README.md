# Flint

A private Markdown knowledge base for one person. It lives in your own free Cloudflare account, and everything you write is encrypted on your device before it is sent.

This repository holds the server and the web version. The Mac and Android apps use the same code for their interface, but are not published here. If you use Obsidian, the plugin in [obsidian-plugin](obsidian-plugin) creates the server and keeps your vault in sync with it.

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

## Update Flint

Open Settings > Connection and press **Update**. It first shows what is new, for every version you have missed. Flint also tells you once a day if there is something new. This works in the web version and in the apps. It updates the server and the web version in your Cloudflare account, and in the Mac and Android apps also the app you press it in. Your other devices offer the update when you open them. Your notes are not touched.

You need a Cloudflare key, which Flint helps you make. It can remember the key for next time, encrypted in your vault like your notes.

Releases are published in this repository and signed. Flint checks the signature on your device before it installs anything. The apps check it again at every start, never take code from your server, and go back to the version before if a new one does not work. If the app around the interface has changed too, the same button replaces the whole app. The Mac app goes back to the old one if the new one does not work. The Android app offers to fetch a repaired version. Apps from before 1.7 cannot replace themselves yet, so they need the new file once.

In a browser, your own server fetches the release and passes the requests on to Cloudflare, because Cloudflare does not accept them from web pages. Your key passes through your server and is not kept there.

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

## Links

Right-click a link to open, copy or edit it. This works in the text, in tables and in Reading View. Links to notes can also open in a new tab or to the right.

## Tables

To add one, right-click an empty place in a note and choose **Insert > Table**, or press Cmd+P and type "table".

Click a cell to type in it. Tab and the arrow keys go to the next cell, Enter to the one below, and Shift+Enter starts a new line in the same cell. Enter in the last row adds a row, Escape leaves the table.

The buttons at the edge of a table add, move, sort and delete rows and columns. A right-click or a long press on a cell shows the same, and **Edit as text**. Drag across cells, or click one and Shift+click another, to choose several. Then copy, paste, clear or delete them. Cells copied from Google Sheets or Excel can be pasted into a note as a new table, or into a cell to fill the table from there.

Tables are saved as ordinary Markdown, so other Markdown apps can read them.

## Templates, parents and sub-content

Notes in your Templates folder can be inserted into any note, and one of them can start every new note. Choose it in Settings > Files and templates > New notes. **Set up names, parents and sub-content** there makes a ready one: Flint then asks for a name and a parent for each new note, writes both into its properties, and lists the notes that name it as their parent.

| In a template | Becomes |
| --- | --- |
| `{{title}}` | The name of the note |
| `{{parent}}` | A link to the parent. Flint asks for a name and a parent when the template contains this |
| `{{date}}`, `{{date:YYYY-MM-DD}}`, `{{time}}` | The date or time, in the form you choose |

A `sub-content` code block lists the notes that name this one in their `Parents` property, with the first lines of each. A note that only links to this one is not listed. To change the block, click beside its links or press the `</>` button.

Templates from Obsidian keep working for these uses: Flint translates the common Templater commands for title, date and parent, and recognises a `dataviewjs` block that lists the notes with this one as their parent, or all notes that link to it. It never runs code from a note. Other scripts stay visible as code. Bring in the original file with Import, or drop it on Flint: copying the text from Obsidian's Reading view loses the quotes and code marks, and Flint says so in Settings.

## How it protects your notes

- Your Master Password goes through Argon2id (64 MB) on your device. The result is split in two: one half unlocks the vault key, and the other proves to the server that it is you. The server stores only a hash of the second half.
- The vault key is random. Your password and your recovery key each hold a locked copy of it, so changing the password never re-encrypts your notes.
- Notes, titles, folders, tags, properties, file names, and settings are compressed, padded, and encrypted with AES-256-GCM. Each image or PDF has its own key.
- The offline copy on your device, and drafts that have not been sent yet, are encrypted the same way.
- The Mac and Android apps stay unlocked until you choose Lock, also after a restart. For this they keep the vault key and the sign-in proof on that device, encrypted with a key in the Mac's Keychain or Android's Keystore. Your password is not stored, and nothing about this is sent to the server. You can turn it off in Settings > Security. A browser has no safe place for a key, so the web version always asks for your password.

**What the server can still see:** how many items you have, their approximate sizes, when they change, which items are in the Trash, and your IP address.

**What this cannot protect against:** in a browser, the code comes from your Cloudflare account, so someone who takes over that account could publish a version that steals your password. The Mac and Android apps only run code that came with them or that was signed as a release, so they do not have this weakness. Whoever holds the key that signs releases could also publish a harmful update, but nothing is installed until you press Update. Turn on two-factor sign-in for Cloudflare. An unlocked device, or malware on it, can also read your notes.

## Storage

| Database | Holds | Limit |
| --- | --- | --- |
| `flint-main` | Encrypted notes, settings, Trash, list of attachments | 500 MB |
| `flint-files-1` to `-9` | Encrypted files, in 768 KB pieces | 500 MB each |
| R2 bucket `flint-files`, if you choose it | Encrypted files, in 4 MB pieces | 9.5 GB |

**R2 is optional.** It is faster and holds more, but it must be switched on in your Cloudflare account, which asks for a payment card. The setup asks whether to use it. Later, `npm run storage on` and `npm run storage off` change where new files go. Files that are already stored stay where they are and keep working. R2 is free up to 10 GB. At 9.5 GB, new files go to the databases instead.

Without R2, new files move to the next database at 450 MB. One file can be up to 100 MB. Settings > Storage shows how full each database is.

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
src/templates Templates, and the questions for a new note
src/dataview Lists of notes inside a note, such as sub-content
src/editor   Live Preview editor
src/markdown Rendering for Reading Mode and embeds
src/ui       Screens
```

`tests/fakeCloudflare.mjs` stands in for Cloudflare's own service in tests. It follows Cloudflare's rules as documented, but it is not Cloudflare. The server that Flint uploads to it really runs.

### Publish a release

```bash
npm run release -- 1.5.1 "What is new"
```

This runs the checks, pushes the code to `main`, and publishes a signed package that every copy of Flint then offers. The Mac and Android apps are published with it if their source code is on your computer. It is not part of this repository. It needs `release-key.pem`, the private half of `RELEASE_KEY` in `shared/release.ts`. **Keep that file safe and private.** Without it, nobody's copy accepts your releases. Anyone who has it can publish updates in your name.

If you change the server in a way that older apps cannot work with, raise `SERVER_REVISION` in `shared/api.ts`. If the Mac and Android apps learn something new, raise `SHELL` in `shared/release.ts` and let the interface check it, as `src/vault/stay.ts` does. Raise `NEEDS_SHELL` only if the interface no longer works in older apps. Apps since 1.7 then replace themselves.

To publish releases from your own copy of this project, change `RELEASES` and `RELEASE_KEY` in `shared/release.ts`, and make a key with `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out release-key.pem`.

## Open-source libraries

Flint includes open-source libraries. Their licences are in Settings > About, and in `licenses.txt` in every build.
