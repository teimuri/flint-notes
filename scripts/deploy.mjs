/** Publishes a new version of the app. Notes and settings are not affected. */
import { account, build, isSetUp, migrate, publish, step, stop } from './cloudflare.mjs';

if (!isSetUp()) stop('Run "npm run setup" first.');
if (!(await account())) stop('You are signed out of Cloudflare. Run "npx wrangler login" and try again.');
step('Building'); build();
step('Updating tables'); await migrate();
step('Publishing');
const url = publish();
console.log(`\nPublished${url ? ` at ${url}` : ''}. Open apps will offer to restart into the new version.`);
