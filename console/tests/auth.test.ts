import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { SignJWT } from 'jose';
import { consoleRole, cookieOptions, createSession, getSecret, verifySession } from '@/lib/auth';
import { middleware } from '../middleware';
import { query, execute, initializeDb } from '@/lib/db';
import { resetLocalDb } from '@/lib/localdb';

const SECRET = 'x'.repeat(40);
const env = { ...process.env };

beforeEach(() => { process.env.JWT_SECRET = SECRET; });
afterEach(() => { process.env = { ...env }; });

const user = { id: 'u1', email: 'a@example.com', role: 'learner' };

describe('roles', () => {
  it('maps Launchpad roles to console roles', () => {
    expect(consoleRole('super_admin')).toBe('admin');
    expect(consoleRole('training_admin')).toBe('admin');
    expect(consoleRole('trainer')).toBe('instructor');
    expect(consoleRole('manager')).toBe('learner');
    expect(consoleRole('learner')).toBe('learner');
    expect(consoleRole('something-new')).toBe('learner');
  });
});

describe('session', () => {
  it('round-trips a Launchpad-shaped token', async () => {
    const t = await createSession(user);
    expect((await verifySession(t))?.email).toBe('a@example.com');
  });
  it('rejects a token signed with another secret', async () => {
    const bad = await new SignJWT({ ...user }).setProtectedHeader({ alg: 'HS256' }).sign(new TextEncoder().encode('y'.repeat(40)));
    expect(await verifySession(bad)).toBeNull();
  });
  it('rejects a token without an id', async () => {
    const t = await new SignJWT({ email: 'a@b.c', role: 'learner' }).setProtectedHeader({ alg: 'HS256' }).sign(getSecret());
    expect(await verifySession(t)).toBeNull();
  });
  it('refuses to run without a strong secret', () => {
    process.env.JWT_SECRET = 'short';
    expect(() => getSecret()).toThrow(/JWT_SECRET/);
    delete process.env.JWT_SECRET;
    expect(() => getSecret()).toThrow(/JWT_SECRET/);
  });
  it('sets the cookie domain only when configured', () => {
    delete process.env.SESSION_COOKIE_DOMAIN;
    expect(cookieOptions()).not.toHaveProperty('domain');
    process.env.SESSION_COOKIE_DOMAIN = '.example.com';
    expect(cookieOptions().domain).toBe('.example.com');
    expect(cookieOptions().httpOnly).toBe(true);
  });
});

describe('middleware', () => {
  const req = (path: string, token?: string) =>
    new NextRequest(`http://localhost${path}`, token ? { headers: { cookie: `lms_session=${token}` } } : {});
  const tokenFor = (role: string) => createSession({ ...user, role });

  it('sends anonymous pages to sign-in and anonymous API calls to 401', async () => {
    expect((await middleware(req('/learner/catalog'))).status).toBe(307);
    expect((await middleware(req('/api/instances'))).status).toBe(401);
  });
  it('leaves health and sign-in open, and nothing else', async () => {
    expect((await middleware(req('/api/health'))).status).toBe(200);
    expect((await middleware(req('/api/dev-login'))).status).toBe(200);   // the route itself is 404 in production and off localhost
    expect((await middleware(req('/api/runs/abc/callback'))).status).toBe(401);
    expect((await middleware(req('/api/cron/cleanup'))).status).toBe(401);
  });
  it('refuses a write that another site started, even with a valid session', async () => {
    const t = await tokenFor('super_admin');
    const cross = new NextRequest('http://localhost/api/instances', { method: 'POST', headers: { cookie: `lms_session=${t}`, 'sec-fetch-site': 'cross-site' } });
    expect((await middleware(cross)).status).toBe(403);
    const same = new NextRequest('http://localhost/api/instances', { method: 'POST', headers: { cookie: `lms_session=${t}`, 'sec-fetch-site': 'same-origin' } });
    expect((await middleware(same)).status).toBe(200);
    const read = new NextRequest('http://localhost/api/instances', { headers: { cookie: `lms_session=${t}`, 'sec-fetch-site': 'cross-site' } });
    expect((await middleware(read)).status).toBe(200);
  });
  it('keeps learners out of instructor and admin pages', async () => {
    const t = await tokenFor('learner');
    const a = await middleware(req('/admin/jobs', t));
    expect(a.status).toBe(307);
    expect(a.headers.get('location')).toContain('/learner/labs');          // a real page, not a bare /learner
    expect((await middleware(req('/instructor/cohorts', t))).status).toBe(307);
  });
  it('lets instructors reach cohorts but not admin', async () => {
    const t = await tokenFor('trainer');
    expect((await middleware(req('/instructor/cohorts', t))).status).toBe(200);
    expect((await middleware(req('/admin/jobs', t))).status).toBe(307);
  });
  it('lets admins reach everything', async () => {
    const t = await tokenFor('super_admin');
    for (const p of ['/admin/jobs', '/instructor/cohorts', '/learner/catalog']) expect((await middleware(req(p, t))).status).toBe(200);
  });
  it('treats a bad token as signed out', async () => {
    const res = await middleware(req('/learner/catalog', 'garbage'));
    expect(res.status).toBe(307);
  });
});

describe('local database', () => {
  it('opens in memory and runs queries', async () => {
    process.env.CONSOLE_DB_PATH = ':memory:';
    resetLocalDb();
    await initializeDb();
    await execute('CREATE TABLE t (a INTEGER)');
    await execute('INSERT INTO t VALUES (?)', [1]);
    expect(await query('SELECT a FROM t')).toEqual([{ a: 1 }]);
    resetLocalDb();
  });
});
