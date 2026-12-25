/**
 * Where new versions of the server and the web version are published. Every copy of Flint looks here.
 *   release/latest.json          what the newest version is, signed
 *   web-1.2.3/flint-web.zip      that version
 */
export const RELEASES = 'https://raw.githubusercontent.com/teimuri/flint-notes';
export const LATEST = 'release/latest.json';
export const packageOf = (version: string): string => `web-${version}/flint-web.zip`;
export const isReleaseFile = (path: string): boolean => path === LATEST || /^web-\d{1,4}\.\d{1,4}\.\d{1,4}\/flint-web\.zip$/.test(path);

/** The public half of release-key.pem. Flint installs nothing that was not signed with the other half, wherever it came from. */
export const RELEASE_KEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEIojuS1scDxXweH9HeIvHbDknc2sRLo32PbvbFyRXpmlswmwFNJVKXMVdWEbsUfxxZxb4oy4lh2F9UA8gNg8VRQ==';
