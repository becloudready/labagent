import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execute, queryFirst } from '@/lib/db';
import { createJob, dispatchJob } from '@/lib/jobs/service';
import { LocalRunner } from '@/lib/runners/local';
import { doneFile, MAX_TRIES, requestFile, stuckFile, teardownTick } from '@/lib/worker/teardown';
import { settingsProblems } from '@/lib/boot';
import { appUrl, publicOrigin } from '@/lib/public-url';
import { secureCookies } from '@/lib/auth';
import { objectPath } from '@/lib/objects';
import { addInstance, freshDb, seedBasics } from './helpers/db';

afterEach(() => { vi.unstubAllEnvs(); });

describe('shutdown', () => {
  let dir: string;
  beforeEach(async () => { await freshDb(); await seedBasics(); dir = mkdtempSync(join(tmpdir(), 'data-')); vi.stubEnv('CONSOLE_DATA_DIR', dir); });

  it('does nothing until asked', async () => {
    await addInstance('x1', 'l1', null, 'running');
    expect(await teardownTick(dir)).toBe(false);
    expect(await queryFirst("SELECT id FROM jobs WHERE type='destroy'")).toBeNull();
  });

  it('cancels launches that have not started, destroys every machine, refuses new launches, and says when it is done', async () => {
    await addInstance('x1', 'l1', null, 'running'); await addInstance('x2', 'l1', null, 'queued');
    const { job: launch } = await createJob({ type: 'launch', input: { command: 'launch' }, runner: 'local', createdBy: 'i1', instanceId: 'x2' });
    await dispatchJob(launch.id, new LocalRunner());
    writeFileSync(requestFile(dir), '');
    await expect(createJob({ type: 'launch', input: {}, runner: 'local', createdBy: 'i1' })).rejects.toThrow(/shutting down/);
    expect(await teardownTick(dir)).toBe(false);
    expect((await queryFirst<{ status: string }>('SELECT status FROM jobs WHERE id = ?', [launch.id]))!.status).toBe('failed');
    const destroys = await queryFirst<{ n: number }>("SELECT COUNT(*) AS n FROM jobs WHERE type='destroy' AND status='submitted'");
    expect(destroys!.n).toBe(2);
    expect(existsSync(doneFile(dir))).toBe(false);
    await teardownTick(dir);                                                   // a second tick queues nothing new
    expect((await queryFirst<{ n: number }>("SELECT COUNT(*) AS n FROM jobs WHERE type='destroy'"))!.n).toBe(2);
    await execute("UPDATE jobs SET status='succeeded' WHERE type='destroy'");  // the worker ran them
    await execute("UPDATE instances SET status='destroyed'");
    expect(await teardownTick(dir)).toBe(true);
    expect(existsSync(doneFile(dir))).toBe(true);
  });
});

describe('shutdown when a destroy keeps failing', () => {
  it('retries a few times, then lists the machine as stuck instead of looping', async () => {
    await freshDb(); await seedBasics();
    const dir = mkdtempSync(join(tmpdir(), 'data-'));
    vi.stubEnv('CONSOLE_DATA_DIR', dir);
    await addInstance('x1', 'l1', null, 'failed');
    writeFileSync(requestFile(dir), '');
    const old = new Date(Date.now() - 120_000).toISOString();
    for (let i = 0; i < MAX_TRIES; i++) {
      await teardownTick(dir);
      expect((await queryFirst<{ n: number }>("SELECT COUNT(*) AS n FROM jobs WHERE type='destroy' AND status='submitted'"))!.n).toBe(1);
      await teardownTick(dir);                                                                      // an open destroy is never doubled
      await execute("UPDATE jobs SET status='failed', result='{\"error\":\"no login for this cloud\"}', finished_at=? WHERE type='destroy' AND status='submitted'", [old]);
    }
    expect(await teardownTick(dir)).toBe(false);
    expect((await queryFirst<{ n: number }>("SELECT COUNT(*) AS n FROM jobs WHERE type='destroy'"))!.n).toBe(MAX_TRIES);
    const { readFileSync } = await import('fs');
    expect(readFileSync(stuckFile(dir), 'utf-8')).toBe('lab-x1: no login for this cloud\n');
    expect(existsSync(doneFile(dir))).toBe(false);
  });
});

describe('settings checked at start', () => {
  const good = { CONSOLE_DATA_DIR: '/data', JWT_SECRET: 'j'.repeat(40), CREDENTIALS_PRIVATE_KEY: '-----BEGIN ' + 'PRIVATE KEY-----', CREDENTIALS_PUBLIC_KEY: '-----BEGIN PUBLIC KEY-----',
    CONSOLE_ADMIN_EMAILS: 'a@example.com', CONSOLE_ADMIN_PASSWORD: 'p'.repeat(20) };
  it('accepts a complete set', () => { expect(settingsProblems(good)).toEqual([]); });
  it('names each missing or weak setting, and never a value', () => {
    const p = settingsProblems({ ...good, JWT_SECRET: 'short', CONSOLE_ADMIN_EMAILS: 'nobody', CONSOLE_ADMIN_PASSWORD: 'secret-value', PUBLIC_URL: 'https://x.example.com/path' });
    expect(p.join(' ')).toMatch(/JWT_SECRET.*CONSOLE_ADMIN_EMAILS.*CONSOLE_ADMIN_PASSWORD.*PUBLIC_URL/);
    expect(p.join(' ')).not.toContain('secret-value');
  });
});

describe('the public address', () => {
  const req = (url: string, host?: string) => new Request(url, host ? { headers: { host } } : {});
  it('uses PUBLIC_URL for redirects and email links, whatever Host the request claims', () => {
    vi.stubEnv('PUBLIC_URL', 'https://labs.example.com');
    expect(publicOrigin(req('http://0.0.0.0:3000/api/login', 'evil.example.net'))).toBe('https://labs.example.com');
    expect(appUrl('/login?error=1', req('http://0.0.0.0:3000/x')).toString()).toBe('https://labs.example.com/login?error=1');
  });
  it('falls back to the request without PUBLIC_URL (development)', () => {
    vi.stubEnv('PUBLIC_URL', '');
    expect(publicOrigin(req('http://localhost:3000/x'))).toBe('http://localhost:3000');
  });
  it('keeps the session cookie on HTTPS unless the console is served over plain http', () => {
    expect(secureCookies({ PUBLIC_URL: 'https://labs.example.com' })).toBe(true);
    expect(secureCookies({ PUBLIC_URL: 'http://localhost:3000' })).toBe(false);
    expect(secureCookies({ NODE_ENV: 'production' })).toBe(true);
  });
});

describe('stored files', () => {
  it('cannot be named outside their directory', () => {
    expect(objectPath('/data/objects', 'jobs/abc/log.txt')).toBe('/data/objects/jobs/abc/log.txt');
    for (const bad of ['../keys/jwt_secret', 'jobs/../../x', '/etc/passwd', 'jobs//x', 'jobs/a b']) expect(() => objectPath('/data/objects', bad)).toThrow();
  });
  it('are written to disk with owner-only permissions when a data directory is set', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'obj-'));
    vi.stubEnv('CONSOLE_OBJECT_DIR', dir);
    const { putText, getText } = await import('@/lib/objects');
    await putText('jobs/j1/log.txt', 'hello');
    expect(await getText('jobs/j1/log.txt')).toBe('hello');
    expect(await getText('jobs/none/log.txt')).toBeNull();
    const { statSync } = await import('fs');
    expect(statSync(join(dir, 'jobs/j1/log.txt')).mode & 0o777).toBe(0o600);
  });
});
