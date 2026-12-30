/** Takes the place of Flint's own api.ts and native.ts in the code that the plugin shares with the apps. There is no app around it here, and the plugin brings its own way to send requests. */
const none = (): never => { throw new Error('Not available in Obsidian'); };
export const api = { status: none, release: none, cloudflare: none };
export const native = null;
export const [ask, installHere, replaceApp] = [none, none, none];
export const [appFixed, appVersion, failedVersion, shell] = ['', '', '', 0];
