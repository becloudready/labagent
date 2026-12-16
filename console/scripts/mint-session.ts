// Makes a sign-in cookie for a DEPLOYED console that has no Launchpad in front of it yet, from the JWT_SECRET you set on that Worker.
// The test accounts at /login only work on your own machine (they are refused in production); this is how you sign in to the deployed test.
//
//   npx tsx scripts/mint-session.ts --user admin            super admin (lab creator)
//   npx tsx scripts/mint-session.ts --user student          the test student
//   npx tsx scripts/mint-session.ts --email a@bcom.test --role learner
//
// The cookie is a credential for 8 hours, so it is copied to the clipboard and not printed (add --print to see it). Open the console, press F12,
// choose Console, paste, press Enter, reload. The secret is read from $JWT_SECRET or the file named by --secret-file
// (default ~/.labagent/keys/console_dev_jwt_secret), never from the command line.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createSession } from '../lib/auth';
import { DEV_USERS, devUserId, type DevUserKey } from '../lib/dev-users';

const ROLES = ['super_admin', 'training_admin', 'trainer', 'manager', 'learner'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The Set-Cookie text for a person, signed with `secret`. Throws on a short secret, a bad email or an unknown role. */
export async function mintSession(secret: string, who: { email: string; role: string; first?: string; last?: string }, cookieName = 'lms_session'): Promise<{ token: string; snippet: string }> {
  if (secret.length < 32) throw new Error('the secret must be at least 32 characters (it is the Worker\'s JWT_SECRET)');
  if (!EMAIL.test(who.email)) throw new Error(`not an email address: ${who.email}`);
  if (!ROLES.includes(who.role)) throw new Error(`unknown role '${who.role}' (one of ${ROLES.join(', ')})`);
  process.env.JWT_SECRET = secret;
  const email = who.email.toLowerCase();
  const token = await createSession({ id: devUserId(email), email, role: who.role, first_name: who.first ?? 'Test', last_name: who.last ?? who.role });
  return { token, snippet: `document.cookie = "${cookieName}=${token}; path=/; max-age=28800; Secure; SameSite=Lax"` };
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const secretFile = arg('secret-file') ?? `${homedir()}/.labagent/keys/console_dev_jwt_secret`;
  let secret = process.env.JWT_SECRET?.trim();
  if (!secret) { try { secret = readFileSync(secretFile, 'utf-8').trim(); } catch { /* reported below */ } }
  if (!secret) { console.error(`No secret: set JWT_SECRET or put it in ${secretFile}`); process.exit(1); }
  const key = arg('user') as DevUserKey | undefined;
  const fixed = key ? DEV_USERS[key] : undefined;
  if (key && !fixed) { console.error(`Unknown --user '${key}' (admin or student)`); process.exit(1); }
  const who = fixed ? { email: fixed.email, role: fixed.role, first: fixed.first, last: fixed.last } : { email: arg('email') ?? '', role: arg('role') ?? 'learner' };
  if (!fixed && !who.email) { console.error('Give --user admin|student, or --email and --role'); process.exit(1); }
  const { snippet } = await mintSession(secret, who);
  if (process.argv.includes('--print')) { console.log(snippet); return; }
  const copied = process.platform === 'darwin' && spawnSync('pbcopy', { input: snippet }).status === 0;
  if (!copied) { console.error('Could not reach the clipboard: run again with --print.'); process.exit(1); }
  console.log(`Signed in as ${who.email} (${who.role}). The cookie is on your clipboard and lasts 8 hours.\nOpen the console, press F12, choose Console, paste, press Enter, then reload.`);
}

if (process.argv[1]?.endsWith('mint-session.ts')) main().catch(e => { console.error((e as Error).message); process.exit(1); });
