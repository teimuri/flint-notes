/**
 * Chooses where new files are stored: `npm run storage on` for R2, `npm run storage off` for the databases.
 * Files that are already stored stay where they are and keep working.
 */
import { account, build, connectBucket, isSetUp, migrate, publish, step, stop, useBucket } from './cloudflare.mjs';

const choice = process.argv[2];
if (choice !== 'on' && choice !== 'off') stop('Say what you want: "npm run storage on" stores new files in R2, "npm run storage off" in the databases.');
if (!isSetUp()) stop('Run "npm run setup" first.');
if (!(await account())) stop('You are signed out of Cloudflare. Run "npx wrangler login" and try again.');
const on = choice === 'on';
if (on) { step('R2'); await connectBucket(); }
step('Updating tables'); await migrate();
if (on) { step('Building'); build(); step('Publishing'); publish(); }
await useBucket(on);
console.log(`\nNew files are stored in ${on ? 'R2' : 'the databases'} from now on.`);
