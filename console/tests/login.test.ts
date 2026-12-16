import { describe, expect, it } from 'vitest';
import { adminEmails, adminLogin, sameSecret } from '@/lib/login';

const env = { CONSOLE_ADMIN_EMAILS: 'Boss@Example.com, other@example.com', CONSOLE_ADMIN_PASSWORD: 'correct-horse-battery-staple' };

describe('the console\'s own sign-in', () => {
  it('lets a listed email in with the password, as a super admin', async () => {
    const u = await adminLogin(' boss@example.com ', env.CONSOLE_ADMIN_PASSWORD, env);
    expect(u).toMatchObject({ email: 'boss@example.com', role: 'super_admin', id: 'admin-boss-example-com' });
  });
  it('refuses a wrong password, an unlisted email, and anything that is not a string', async () => {
    expect(await adminLogin('boss@example.com', 'wrong-password-wrong', env)).toBeNull();
    expect(await adminLogin('nobody@example.com', env.CONSOLE_ADMIN_PASSWORD, env)).toBeNull();
    expect(await adminLogin(null, env.CONSOLE_ADMIN_PASSWORD, env)).toBeNull();
    expect(await adminLogin('boss@example.com', ['x'], env)).toBeNull();
  });
  it('is closed when it is not configured or the password is short', async () => {
    expect(await adminLogin('boss@example.com', 'x', {})).toBeNull();
    expect(await adminLogin('boss@example.com', 'short', { ...env, CONSOLE_ADMIN_PASSWORD: 'short' })).toBeNull();
    expect(await adminLogin('boss@example.com', env.CONSOLE_ADMIN_PASSWORD, { CONSOLE_ADMIN_PASSWORD: env.CONSOLE_ADMIN_PASSWORD })).toBeNull();
  });
  it('reads the email list from commas, spaces or new lines and drops what is not an email', () => {
    expect(adminEmails({ CONSOLE_ADMIN_EMAILS: 'a@xio.test\nb@xio.test; c@xio.test, nonsense' })).toEqual(['a@xio.test', 'b@xio.test', 'c@xio.test']);
  });
  it('compares secrets without caring about length', async () => {
    expect(await sameSecret('abc', 'abc')).toBe(true);
    expect(await sameSecret('abc', 'abcd')).toBe(false);
  });
});

describe('demo people', () => {
  it('seeds a super admin whose user id matches the sign-in session, plus the rest of the team, and can run twice', async () => {
    const { freshDb } = await import('./helpers/db');
    const { executeMany, query, queryFirst } = await import('@/lib/db');
    const { peopleSql } = await import('@/lib/demo-people');
    const { adminId } = await import('@/lib/login');
    await freshDb();
    const run = () => executeMany(peopleSql().split('\n').filter(l => /^(INSERT|  ON CONFLICT)/.test(l) || l.startsWith('  ')).reduce<string[]>((a, l) => { if (l.startsWith('  ON')) a[a.length - 1] += ' ' + l.trim(); else a.push(l); return a; }, []).map(sql => ({ sql, params: [] })));
    await run(); await run();
    const admin = await queryFirst<{ id: string; name: string; launchpad_role: string; role: string }>("SELECT * FROM users WHERE email = 'alex.morgan@labagent.test'");
    expect(admin).toMatchObject({ id: adminId('alex.morgan@labagent.test'), name: 'Alex Morgan', launchpad_role: 'super_admin', role: 'admin' });
    expect((await query('SELECT email FROM people')).length).toBe(8);
    expect((await query('SELECT id FROM departments')).length).toBe(3);
    expect(await queryFirst("SELECT 1 FROM people WHERE last_name = 'O''Brien'")).toBeTruthy();
  });
});
