// What one console process does when it starts (instrumentation.ts calls boot()): check its settings, apply the schema, load the lab catalog from
// labagent, then start the job worker and the cleanup sweep. Settings that are missing stop the start with a message that names them, never a value.
import { execFile } from 'child_process';
import { promisify } from 'util';
import { initializeDb } from '@/lib/db';
import { syncLabs } from '@/lib/labs-sync';
import { adminEmails, MIN_PASSWORD } from '@/lib/login';
import { childEnv } from '@/lib/worker/env';

const run = promisify(execFile);

/** Problems with the settings, as sentences. Empty means the console can start. */
export function settingsProblems(env: Record<string, string | undefined> = process.env): string[] {
  const p: string[] = [];
  if (!env.CONSOLE_DATA_DIR) p.push('CONSOLE_DATA_DIR is not set (the directory for the database, job logs and keys)');
  if ((env.JWT_SECRET ?? '').length < 32) p.push('JWT_SECRET must be at least 32 characters');
  if (!env.CREDENTIALS_PRIVATE_KEY?.includes('PRIVATE KEY') || !env.CREDENTIALS_PUBLIC_KEY?.includes('PUBLIC KEY')) p.push('CREDENTIALS_PRIVATE_KEY and CREDENTIALS_PUBLIC_KEY must be a PEM key pair');
  if (adminEmails(env).length === 0) p.push('CONSOLE_ADMIN_EMAILS has no valid email address');
  if ((env.CONSOLE_ADMIN_PASSWORD ?? '').length < MIN_PASSWORD) p.push(`CONSOLE_ADMIN_PASSWORD must be at least ${MIN_PASSWORD} characters`);
  const url = env.PUBLIC_URL?.trim();
  if (url && !/^https?:\/\/[^\s/]+(:\d+)?\/?$/i.test(url)) p.push('PUBLIC_URL must be a bare origin such as https://labs.example.com');
  return p;
}

/** Make the labs table match `labagent instance kinds --json`. */
export async function loadCatalog(bin = process.env.LABAGENT_BIN ?? 'labagent'): Promise<{ total: number; retired: number }> {
  const { stdout } = await run(bin, ['instance', 'kinds', '--json'], { env: childEnv(), maxBuffer: 10_000_000, timeout: 60_000 });
  return syncLabs(stdout);
}

export async function boot(env: Record<string, string | undefined> = process.env): Promise<void> {
  const problems = settingsProblems(env);
  if (problems.length) throw new Error(`labagent console cannot start:\n- ${problems.join('\n- ')}`);
  await initializeDb();
  try { const c = await loadCatalog(); console.log(`labagent console: ${c.total} lab(s) in the catalog`); }
  catch (e) { console.error(`labagent console: could not load the lab catalog from labagent: ${(e as Error).message.split('\n')[0]}`); }
  const { startLoops } = await import('@/lib/worker/loop');
  await startLoops({ dataDir: env.CONSOLE_DATA_DIR! });
}

/** Start, or stop the process with the reason: a console with missing settings must not half-run. */
export async function bootOrExit(): Promise<void> {
  try { await boot(); }
  catch (e) { console.error((e as Error).message); process.exit(1); }
}
