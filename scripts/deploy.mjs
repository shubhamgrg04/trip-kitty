// Puts Trip Kitty live on your Cloudflare account: npm run deploy
//
// 1. Signs you in to Cloudflare in the browser (only the first time).
// 2. Creates the database, or finds the one made last time.
// 3. Sets up or updates its tables.
// 4. Asks for the Resend details used to send sign-in codes (only the first time).
// 5. Builds the app and deploys it.
//
// Safe to run again: that is also how you update the live app.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

const CONFIG = new URL('../wrangler.jsonc', import.meta.url);
const DB_NAME = 'trip-kitty-db';
const onWindows = process.platform === 'win32';

function step(text) {
  console.log(`\n\x1b[1m${text}\x1b[0m`);
}

function stop(message) {
  console.error(`\n\x1b[31m${message}\x1b[0m`);
  process.exit(1);
}

/**
 * Run a command. `capture` collects its output instead of showing it.
 * `prompts: false` stops it asking questions, so it takes the safe default.
 */
function run(command, args, { capture = false, prompts = true } = {}) {
  const result = spawnSync(command, args, {
    stdio: [prompts ? 'inherit' : 'ignore', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'],
    encoding: 'utf8',
    shell: onWindows,
    env: process.env,
  });
  if (result.error) stop(`Could not run ${command}: ${result.error.message}. Run npm install first.`);
  return { ok: result.status === 0, out: result.stdout ?? '', err: result.stderr ?? '' };
}

const wrangler = (args, options) => run('wrangler', args, options);

/** Wrangler can print notices around its JSON; take the JSON itself. */
function parseJson(text, opener) {
  const start = text.indexOf(opener);
  if (start === -1) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

// 1. Sign in --------------------------------------------------------------------

step('Signing in to Cloudflare');
let who = wrangler(['whoami', '--json'], { capture: true });
if (!who.ok) {
  console.log('Your browser will open. Log in to Cloudflare (or sign up, it is free) and allow access.');
  if (!wrangler(['login']).ok) stop('Cloudflare login did not finish. Run npm run deploy again to retry.');
  who = wrangler(['whoami', '--json'], { capture: true });
  if (!who.ok) stop('Still not signed in to Cloudflare. Run npm run deploy again to retry.');
}
const me = parseJson(who.out, '{') ?? {};
console.log(`Signed in${me.email ? ` as ${me.email}` : ''}.`);

const accounts = Array.isArray(me.accounts) ? me.accounts : [];
if (!process.env.CLOUDFLARE_ACCOUNT_ID && accounts.length > 1) {
  console.log('\nYour login has more than one Cloudflare account. Which one should Trip Kitty go on?');
  accounts.forEach((account, i) => console.log(`  ${i + 1}. ${account.name}`));
  const ask = `Type a number from 1 to ${accounts.length}: `;
  const rl = createInterface({ input: process.stdin });
  const lines = rl[Symbol.asyncIterator]();
  let choice;
  while (!choice) {
    process.stdout.write(ask);
    const { value, done } = await lines.next();
    if (done) {
      rl.close();
      stop('No account was picked. Run npm run deploy again, or set CLOUDFLARE_ACCOUNT_ID to the account ID.');
    }
    choice = accounts[Number(value.trim()) - 1];
  }
  rl.close();
  // Every wrangler command below reads this, so none of them ask again.
  process.env.CLOUDFLARE_ACCOUNT_ID = choice.id;
  console.log(`Using ${choice.name}.`);
}

// 2. Database -------------------------------------------------------------------

step('Setting up the database');

function findDatabase() {
  const listed = wrangler(['d1', 'list', '--json'], { capture: true, prompts: false });
  if (!listed.ok) stop(`Could not list your databases.\n${listed.err || listed.out}`);
  const databases = parseJson(listed.out, '[');
  if (!Array.isArray(databases)) stop(`Could not read the list of databases.\n${listed.out}`);
  return databases.find((db) => db.name === DB_NAME);
}

let database = findDatabase();
if (database) {
  console.log(`Found the database "${DB_NAME}" from last time.`);
} else {
  if (!wrangler(['d1', 'create', DB_NAME], { prompts: false }).ok) stop('Could not create the database.');
  database = findDatabase();
  if (!database) stop('The database was created but could not be found afterwards. Run npm run deploy again.');
}
const databaseId = database.uuid ?? database.id;
if (!databaseId) stop('Could not read the database ID.');

// Point the app at this database. Database IDs are not secret.
const config = readFileSync(CONFIG, 'utf8');
const pointed = config.replace(/("database_id"\s*:\s*)"[^"]*"/, `$1"${databaseId}"`);
if (pointed === config && !config.includes(databaseId)) stop('Could not find "database_id" in wrangler.jsonc.');
if (pointed !== config) writeFileSync(CONFIG, pointed);

if (!wrangler(['d1', 'migrations', 'apply', 'DB', '--remote'], { prompts: false }).ok) {
  stop('Could not set up the database tables. Nothing was deployed; run npm run deploy again.');
}

// 3. Sign-in emails ---------------------------------------------------------------
// Every account needs an email address, checked with a code, so the app cannot
// work without a way to send email. Ask before deploying, so a working app is
// never replaced by one where nobody can sign up.

step('Checking sign-in emails');
const EMAIL_SECRETS = ['EMAIL_FROM', 'RESEND_API_KEY'];
// Fails on the very first deploy, before the Worker exists; then nothing is set yet.
const secretList = wrangler(['secret', 'list', '--format', 'json'], { capture: true, prompts: false });
const secretsSet = new Set((secretList.ok ? (parseJson(secretList.out, '[') ?? []) : []).map((secret) => secret.name));
/** Secrets to send with this deploy. Environment variables of the same name are used when set. */
const newSecrets = {};
for (const name of EMAIL_SECRETS) if (!secretsSet.has(name) && process.env[name]) newSecrets[name] = process.env[name];
const missing = EMAIL_SECRETS.filter((name) => !secretsSet.has(name) && !newSecrets[name]);

if (missing.length === 0) {
  console.log(Object.keys(newSecrets).length ? 'Using the email settings from the environment.' : 'Already set up.');
} else {
  const howTo = `Trip Kitty emails a 6-digit code to check each new account's address, and to sign in when a passkey
is not to hand. It sends them with Resend (free for 100 emails a day):
  1. Sign up at https://resend.com
  2. Under Domains, add a domain you own and add the DNS records it shows. Wait until it says Verified.
  3. Under API Keys, create a key with sending access.`;
  if (!process.stdin.isTTY) {
    stop(`${howTo}
Then run npm run deploy in a terminal, or set ${missing.join(' and ')} as environment variables. Nothing was deployed.`);
  }
  console.log(howTo);
  if (missing.includes('EMAIL_FROM')) {
    newSecrets.EMAIL_FROM = await askUntil(
      '\nSender for the emails, on that domain (for example: Trip Kitty <codes@example.com>): ',
      // A bare address, or a name followed by an address in <angle brackets>.
      (value) => /^([^<>@]*<[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)$/.test(value),
      'Type an address like codes@example.com, or a name and address like Trip Kitty <codes@example.com>.',
    );
  }
  if (missing.includes('RESEND_API_KEY')) {
    newSecrets.RESEND_API_KEY = await askUntil(
      'Resend API key (starts with re_, hidden as you type): ',
      (value) => value.startsWith('re_'),
      'Resend keys start with re_. Try again.',
      { hidden: true },
    );
  }
}

/** Ask a question until the answer passes `valid`; an empty answer stops the deploy. */
async function askUntil(question, valid, retry, { hidden = false } = {}) {
  for (;;) {
    const answer = hidden ? await askHidden(question) : await ask(question);
    if (!answer) stop('No answer, so nothing was deployed. Run npm run deploy again when you have it.');
    if (valid(answer)) return answer;
    console.log(retry);
  }
}

async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** Like ask, without echoing what is typed or pasted. */
function askHidden(question) {
  return new Promise((resolve) => {
    const input = process.stdin;
    let value = '';
    process.stdout.write(question);
    input.setRawMode(true);
    input.setEncoding('utf8');
    input.resume();
    const done = () => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write('\n');
    };
    function onData(chunk) {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          done();
          resolve(value.trim());
          return;
        }
        if (char === '\u0003') {
          done();
          process.exit(130);
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
    }
    input.on('data', onData);
  });
}

// 4. Build ----------------------------------------------------------------------

step('Building the app');
if (!run('npm', ['run', 'build']).ok) stop('The build failed, so nothing was deployed. The errors are above.');

// 5. Deploy ---------------------------------------------------------------------

step('Deploying');
const deployArgs = ['deploy'];
let secretsDir;
if (Object.keys(newSecrets).length) {
  // Sent with the upload itself, which also works the first time, before the Worker exists.
  // Secrets already on the Worker are kept. The file is private to you and deleted straight after.
  secretsDir = mkdtempSync(join(tmpdir(), 'trip-kitty-'));
  const secretsFile = join(secretsDir, 'secrets.json');
  writeFileSync(secretsFile, JSON.stringify(newSecrets), { mode: 0o600 });
  deployArgs.push('--secrets-file', secretsFile);
}
// Prompts stay on: a brand-new account is asked to pick its workers.dev address here.
const deployed = wrangler(deployArgs);
if (secretsDir) rmSync(secretsDir, { recursive: true, force: true });
if (!deployed.ok) stop('The deploy did not finish. The reason is above; run npm run deploy again once it is fixed.');

console.log(`
\x1b[1m\x1b[32mTrip Kitty is live.\x1b[0m
Open the https://….workers.dev address printed above on your phone, then add it to your home screen.
Run npm run deploy again whenever you want to update it.`);
