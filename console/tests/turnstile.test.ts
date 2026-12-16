import { describe, expect, it, vi } from 'vitest';
import { passedTurnstile, turnstileSiteKey } from '@/lib/turnstile';

const on = { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' };
const answer = (body: unknown, ok = true) => vi.fn(async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

describe('person check at sign-in', () => {
  it('is off unless both values are set, and then lets everyone through without asking Cloudflare', async () => {
    const f = answer({ success: false });
    expect(turnstileSiteKey({})).toBeNull();
    expect(turnstileSiteKey({ TURNSTILE_SITE_KEY: 'site' })).toBeNull();
    expect(await passedTurnstile(undefined, null, {}, f)).toBe(true);
    expect(f).not.toHaveBeenCalled();
  });

  it('refuses a missing token without asking Cloudflare', async () => {
    const f = answer({ success: true });
    expect(turnstileSiteKey(on)).toBe('site');
    expect(await passedTurnstile(null, null, on, f)).toBe(false);
    expect(await passedTurnstile('', null, on, f)).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it('passes only when Cloudflare says so, and sends the secret, the token and the address', async () => {
    const f = answer({ success: true });
    expect(await passedTurnstile('tok', '203.0.113.9', on, f)).toBe(true);
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(Object.fromEntries(init.body)).toEqual({ secret: 'secret', response: 'tok', remoteip: '203.0.113.9' });
    expect(await passedTurnstile('tok', null, on, answer({ success: false }))).toBe(false);
  });

  it('refuses when Cloudflare cannot be reached or answers badly', async () => {
    expect(await passedTurnstile('tok', null, on, answer({ success: true }, false))).toBe(false);
    expect(await passedTurnstile('tok', null, on, vi.fn(async () => { throw new Error('down'); }) as unknown as typeof fetch)).toBe(false);
  });
});
