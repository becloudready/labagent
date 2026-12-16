import { describe, expect, it, vi } from 'vitest';
import { query } from '@/lib/db';
import { freshDb, seedBasics } from './helpers/db';
import { emailOn, sendEmail, signInMail } from '@/lib/email';
import { importStudents, saveStudent, studentLogin } from '@/lib/students';
import type { Actor } from '@/lib/permissions';

const admin: Actor = { id: 'a1', email: 'a@example.com', cRole: 'admin' };
const on = { RESEND_API_KEY: 're_test', EMAIL_FROM: 'Labs <no-reply@labs.example.com>' };
const answer = (status: number, body: unknown = {}) => vi.fn(async () => ({ ok: status < 300, status, json: async () => body })) as unknown as typeof fetch;
const mail = signInMail('s@example.com', 'Ada', 'pw-ABC123', 'https://labs.example.com');

describe('email to students', () => {
  it('is off unless both the key and the sender are set, and then calls nobody', async () => {
    const f = answer(200);
    expect(emailOn({})).toBe(false); expect(emailOn({ RESEND_API_KEY: 'x' })).toBe(false); expect(emailOn(on)).toBe(true);
    expect((await sendEmail(mail, {}, f)).ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it('posts to Resend with the key, a User-Agent, the sender and one recipient', async () => {
    const f = answer(200, { id: 'x' });
    expect(await sendEmail(mail, on, f)).toEqual({ ok: true });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer re_test', 'User-Agent': 'labagent-console/1.0' });
    expect(JSON.parse(init.body)).toMatchObject({ from: on.EMAIL_FROM, to: ['s@example.com'], subject: 'Your lab sign-in' });
  });

  it('turns a refusal, a used-up limit and an outage into words, and never throws', async () => {
    expect((await sendEmail(mail, on, answer(403, { message: 'The labs.example.com domain is not verified' }))).error).toContain('not verified');
    expect((await sendEmail(mail, on, answer(429, { name: 'daily_quota_exceeded' }))).error).toContain('limit');
    expect((await sendEmail(mail, on, vi.fn(async () => { throw new Error('down'); }) as unknown as typeof fetch)).error).toContain('could not be reached');
  });

  it('writes the sign-in address, email and password, and escapes a name in the HTML', () => {
    expect(mail.text).toContain('https://labs.example.com/login'); expect(mail.text).toContain('Password: pw-ABC123'); expect(mail.text).toContain('Hi Ada,');
    expect(signInMail('s@example.com', '<b>x</b>', 'p', null).html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(signInMail('s@example.com', '', 'p', null).text).not.toContain('Sign in at');
  });
});

describe('adding a student with email', () => {
  it('does not try to email unless asked', async () => {
    await freshDb(); await seedBasics();
    const r = await saveStudent(admin, { email: 's1@example.com' });
    expect(r.emailed).toBeUndefined();
  });

  it('when email is not set up, says so, keeps the password working, and logs no password', async () => {
    await freshDb(); await seedBasics();
    const r = await saveStudent(admin, { email: 's1@example.com', first_name: 'Ada', send_email: true });
    expect(r.emailed).toBe(false); expect(r.email_error).toContain('not set up');
    expect(await studentLogin('s1@example.com', r.password)).toMatchObject({ role: 'learner' });
    const events = await query<{ action: string; details: string }>("SELECT action, details FROM events WHERE action = 'student.email'");
    expect(events).toHaveLength(1); expect(JSON.stringify(events)).not.toContain(r.password);
    const all = await importStudents(admin, [{ email: 's2@example.com' }], { email: true });
    expect(all.results[0]).toMatchObject({ status: 'added', emailed: false });
  });
});
