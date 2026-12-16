import { beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import { query } from '@/lib/db';
import { addInstance, freshDb, seedBasics } from './helpers/db';
import { applyResult, createJob } from '@/lib/jobs/service';
import { recordEvent, SYSTEM } from '@/lib/events';
import { findSecrets, scrubText } from '@/lib/secret-scan';
import { getText } from '@/lib/objects';
import { buildLaunchInput } from '@/lib/jobs/build';
import type { Lab } from '@/lib/types';

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

describe('every API route and page checks who is calling', () => {
  const root = process.cwd();
  const OPEN = new Set(['app/api/health/route.ts', 'app/api/dev-login/route.ts', 'app/api/logout/route.ts', 'app/api/login/route.ts']);       // login IS the authentication (lib/login.ts); health reveals nothing; dev-login is 404 in production; logout only clears the caller's own cookie
  const routes = walk(join(root, 'app/api')).filter(f => f.endsWith('route.ts')).map(f => relative(root, f));

  it('finds the routes', () => { expect(routes.length).toBeGreaterThan(15); });
  it.each(routes)('%s authenticates', rel => {
    if (OPEN.has(rel)) return;
    const src = readFileSync(join(root, rel), 'utf-8');
    expect(/requireActor\(|verifyGithubOidc\(|CRON_SECRET/.test(src), `${rel} has no authentication call`).toBe(true);
  });

  it('dev-login is a 404 in production and without a configured email', () => {
    const src = readFileSync(join(root, 'app/api/dev-login/route.ts'), 'utf-8');
    expect(src).toMatch(/NODE_ENV === 'production'/);
    expect(src).toMatch(/!base/);
  });

  const pages = walk(join(root, 'app')).filter(f => f.endsWith('page.tsx')).map(f => relative(root, f))
    .filter(f => /^app\/(learner|instructor|admin|people|manager)\//.test(f));
  it('finds the pages', () => { expect(pages.length).toBeGreaterThanOrEqual(9); });
  it.each(pages)('%s requires a role', rel => {
    expect(readFileSync(join(root, rel), 'utf-8'), `${rel} does not call requirePage`).toMatch(/requirePage\(\[|requireDirectoryPage\(/);
  });

  it('admin pages and routes only allow admins', () => {
    for (const rel of routes.filter(r => /api\/(jobs|events)/.test(r))) {
      expect(readFileSync(join(root, rel), 'utf-8'), rel).toMatch(/requireActor\(\['admin'\]\)/);
    }
    for (const rel of pages.filter(r => r.startsWith('app/admin/'))) expect(readFileSync(join(root, rel), 'utf-8'), rel).toMatch(/requirePage\(\['admin'\]\)/);
  });
});

describe('no secret reaches the database', () => {
  beforeEach(async () => { await freshDb(); await seedBasics(); await addInstance('inst1', 'l1', 'c1'); });

  const PLANTED = {
    password: 'Zx9!planted-Password-1', ghp: 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1', gsk: 'gsk_' + 'a1B2c3D4e5F6g7H8i9J0k1L2',
    dapi: 'dapi' + '0123456789abcdef0123456789abcdef', bearer: 'Bearer abcdefghijklmnopqrstuvwxyz012345',
    jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4eHh4eHh4eCJ9.c2lnbmF0dXJlc2lnbmF0dXJl', aws: 'AKIA' + 'ABCDEFGHIJKLMNOP', pem: '-----BEGIN ' + 'PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END ' + 'PRIVATE KEY-----',
  };

  async function launchJob() {
    const lab = { slug: 'rag-ide', platforms: ['local'], params: [{ name: 'platform' }, { name: 'hours' }, { name: 'learners' }, { name: 'show_passwords' }] } as unknown as Lab;
    const input = buildLaunchInput({ lab, platform: 'local', name: 'lab-inst1', hours: 4, labels: { ul1: 'l1' } });
    return (await createJob({ type: 'launch', input, runner: 'local', createdBy: 'l1', instanceId: 'inst1', cohortId: 'c1' })).job;
  }

  /** Every cell of every table as text, except the one column that is meant to hold ciphertext. */
  async function dump(): Promise<string> {
    const tables = (await query<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")).map(t => t.name);
    const parts: string[] = [];
    for (const t of tables) {
      for (const row of await query<Record<string, unknown>>(`SELECT * FROM ${t}`)) {
        const copy = { ...row };
        if (t === 'credentials') delete copy.ciphertext;
        parts.push(`${t}: ${JSON.stringify(copy)}`);
      }
    }
    return parts.join('\n');
  }

  it('scrubs a hostile result and log before storing, and nothing secret is left in any table', async () => {
    const job = await launchJob();
    const hostile = {
      command: 'launch', status: 'failed', error: `step failed: password=${PLANTED.password} token ${PLANTED.ghp} ${PLANTED.bearer}`,
      warnings: [`key ${PLANTED.gsk}`, `db ${PLANTED.dapi}`], items: [{ step: 'x', state: 'failed', error: `jwt ${PLANTED.jwt} aws ${PLANTED.aws}` }],
      summary: { note: PLANTED.pem }, secrets: [{ user: 'ul1', kind: 'ide_password', ciphertext: 'Q0lQSEVSVEVYVA==' }],
    };
    // A bare password with no label cannot be recognised by pattern. The defence for that case is that console launches never ask labagent to print one
    // (show_passwords=no, tested in jobs.test.ts). Labelled and token-shaped values are scrubbed.
    const log = Object.entries(PLANTED).filter(([k]) => k !== 'password').map(([, v]) => v).join('\n') + `\nlogin password: ${PLANTED.password}`;
    await applyResult(job.id, hostile, log);
    await recordEvent(SYSTEM, 'test.event', 'job', job.id, { password: PLANTED.password, nested: { api_key: PLANTED.gsk }, note: 'ok' });

    const all = await dump();
    for (const [name, value] of Object.entries(PLANTED)) expect(all, `${name} leaked into the database`).not.toContain(value.split('\n')[1] ?? value);
    expect(findSecrets(all), 'a secret pattern is present in the database').toEqual([]);

    const stored = await getText((await query<{ log_key: string }>('SELECT log_key FROM jobs'))[0].log_key);
    expect(findSecrets(stored!)).toEqual([]);
    for (const v of [PLANTED.password, PLANTED.ghp, PLANTED.gsk, PLANTED.dapi]) expect(stored).not.toContain(v);
    expect((await query('SELECT id FROM events WHERE action = ?', ['job.result.scrubbed'])).length).toBe(1);
  });

  it('keeps ciphertext only in credentials, never in jobs or events', async () => {
    const job = await launchJob();
    await applyResult(job.id, { command: 'launch', status: 'ok', summary: { outputs: { learners: { ul1: { url: 'https://u' } } } }, secrets: [{ user: 'ul1', kind: 'ide_password', ciphertext: 'U0VDUkVUQ0lQSEVS' }] });
    const all = await dump();
    expect(all).not.toContain('U0VDUkVUQ0lQSEVS');
    expect((await query<{ ciphertext: string }>('SELECT ciphertext FROM credentials'))[0].ciphertext).toBe('U0VDUkVUQ0lQSEVS');
  });

  it('does not flag ordinary text', () => {
    expect(findSecrets('Launching lab for ana. Password reset requested. password policy applies. Bearer of bad news.')).toEqual([]);
    expect(scrubText('hello world').found).toEqual([]);
  });
  it('catches the common shapes', () => {
    for (const v of ['password: hunter22', 'PASSWORD=hunter22', '"password":"hunter22"', PLANTED.ghp, PLANTED.bearer, PLANTED.jwt, PLANTED.aws, PLANTED.pem]) {
      expect(findSecrets(v), v).not.toEqual([]);
    }
  });
});

describe('client bundles', () => {
  const dir = join(process.cwd(), '.next/static');
  it.skipIf(!existsSync(dir))('contain no server secret names or values', () => {
    const names = ['CREDENTIALS_PRIVATE_KEY', 'CREDENTIALS_PUBLIC_KEY', 'JWT_SECRET', 'CONSOLE_ADMIN_PASSWORD', 'RESEND_API_KEY', 'TURNSTILE_SECRET_KEY'];
    const files = walk(dir).filter(f => /\.(js|css|map)$/.test(f));
    for (const f of files) {
      const text = readFileSync(f, 'utf-8');
      for (const n of names) expect(text.includes(n), `${n} appears in ${relative(process.cwd(), f)}`).toBe(false);
      expect(findSecrets(text.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '')).filter(n => n === 'private key'), f).toEqual([]);
    }
  });
});

describe('the server bundle', () => {
  const dir = join(process.cwd(), '.next/standalone');
  it.skipIf(!existsSync(dir))('carries only the server: no settings, keys, tests or sources from the project', () => {
    const files = walk(dir).map(f => relative(dir, f)).filter(f => !f.startsWith('node_modules/') && !f.startsWith('.next/'));
    const bad = files.filter(f => /(^|\/)(\.env[^/]*|labagent\.env|credentials|[^/]*_ed25519|[^/]*_api_key)$/.test(f) || /\.(pem|sqlite|key)$/.test(f) || /^(tests|lib|app|scripts|components)\//.test(f));
    expect(bad).toEqual([]);
  });
});
