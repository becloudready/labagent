import { describe, expect, it } from 'vitest';
import { jwtVerify } from 'jose';
import { mintSession } from '../scripts/mint-session';
import { verifySession } from '@/lib/auth';

const SECRET = 'k'.repeat(40);

describe('mint-session (sign-in for a deployed test console)', () => {
  it('makes a cookie the console accepts, with the same shape a Launchpad session has', async () => {
    const { token, snippet } = await mintSession(SECRET, { email: 'Student@Labagent.test', role: 'learner', first: 'Test', last: 'Student' });
    process.env.JWT_SECRET = SECRET;
    expect(await verifySession(token)).toMatchObject({ email: 'student@labagent.test', role: 'learner', first_name: 'Test' });
    expect(snippet).toContain(`lms_session=${token}`);
    expect(snippet).toMatch(/Secure; SameSite=Lax/);
    const { payload } = await jwtVerify(token, new TextEncoder().encode(SECRET));
    expect((payload.exp as number) - (payload.iat as number)).toBe(8 * 3600);
  });
  it('is rejected by a console that holds a different secret', async () => {
    const { token } = await mintSession(SECRET, { email: 'a@bco.test', role: 'super_admin' });
    process.env.JWT_SECRET = 'z'.repeat(40);
    expect(await verifySession(token)).toBeNull();
  });
  it('refuses a short secret, a bad email and an unknown role', async () => {
    await expect(mintSession('short', { email: 'a@bco.test', role: 'learner' })).rejects.toThrow(/32 characters/);
    await expect(mintSession(SECRET, { email: 'nope', role: 'learner' })).rejects.toThrow(/email/);
    await expect(mintSession(SECRET, { email: 'a@bco.test', role: 'root' })).rejects.toThrow(/unknown role/);
  });
});
