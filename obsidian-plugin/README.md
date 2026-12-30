# Flint Sync for Obsidian

Keeps an Obsidian vault the same on all your devices and on your own Flint website. Notes, folders and files are encrypted on the device, in the same way as in Flint, so the server cannot read them.

**First version. Try it on a copy of a vault.** Turn off Obsidian Sync, iCloud and any other sync for that copy.

## Try it

1. Copy the vault folder and open the copy in Obsidian.
2. In the copy, put the folder `obsidian-plugin/dist/flint-sync` into `.obsidian/plugins/`. The `.obsidian` folder is hidden. On a Mac, Cmd+Shift+. shows it in the Finder.
3. In Obsidian: Settings, Community plugins, turn on "Flint Sync".
4. Open its settings. Press **Create my server** the first time, or connect to the server you have with its address and your Master Password.

## Your own server

The plugin builds the server in your own Cloudflare account, which is free. It opens Cloudflare's page for making a key, and you paste the key into the plugin. Files can be stored in R2, which is faster and holds more, but asks for a payment card. Later, the settings show when a newer version of the server is ready, and **Update** installs it.

What the plugin connects to: your own Flint server, `api.cloudflare.com` while it creates or updates the server, and `raw.githubusercontent.com`, where Flint is published, while its settings are open or a server is created. The key goes only to Cloudflare. It is forgotten afterwards, unless you choose to have it remembered on this device.

A `server.zip` next to `main.js` is used instead of the published version if it is newer, or if the published ones cannot be reached. It is not checked for a signature, so use only one that you made yourself.

## What it does

- Of two versions, the newer one is used. The other one goes to the recovery folder, where the settings of the plugin list it. Deleted files go there, too. Copies stay for 30 days.
- An ordinary update from another device leaves a copy of the note at most every 10 minutes.
- Nothing is written before it has arrived whole and passed its check. What is damaged on the server is reported, and the file on the device stays as it is.
- When many files disappear at once, it asks first.
- It leaves out `.obsidian`, everything hidden, files over 100 MB, and notes over about 1.9 million characters after compression.
- A file that is not a note is uploaded again at most once a minute. Its older versions stay in Flint's Trash for 30 days and use storage.

## For developers

`node obsidian-plugin/build.mjs` builds it. `src/engine` knows nothing about Obsidian. Tests: `npx vitest run --project obsidian` (more random stories with `SEEDS=500`, other ones with `SEED=1000`) `node tests/obsidian/plugin.mjs`, and `node tests/obsidian/setup.mjs` for creating and updating a server.
