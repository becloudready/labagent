// Students: people an admin adds by hand. Each gets a generated password (shown once) and can then sign in and see the GPU labs assigned to them.
import { execute, query, queryFirst } from '@/lib/db';
import { recordEvent } from '@/lib/events';
import type { SessionUser } from '@/lib/auth';
import type { Actor } from '@/lib/permissions';
import { ServiceError } from '@/lib/services/errors';
import { nowIso } from '@/lib/utils';
import { sendEmail, signInMail } from '@/lib/email';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ITER = 600_000;                       // OWASP's 2023 figure for PBKDF2-SHA256. Stored in each hash, so older hashes still verify
const b64 = (b: ArrayBuffer | Uint8Array) => { let s = ''; new Uint8Array(b as ArrayBuffer).forEach(x => { s += String.fromCharCode(x); }); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function derive(password: string, salt: Uint8Array, iter = ITER): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: iter }, key, 256));
}
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITER}$${b64(salt)}$${await derive(password, salt)}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, iter, salt, hash] = stored.split('$');
  if (kind !== 'pbkdf2' || !iter || !salt || !hash) return false;
  const got = await derive(password, unb64(salt), Number(iter));
  let diff = got.length ^ hash.length;
  for (let i = 0; i < Math.min(got.length, hash.length); i++) diff |= got.charCodeAt(i) ^ hash.charCodeAt(i);
  return diff === 0;
}

/** 14 letters and digits, no look-alikes. Shown once to the admin, who gives it to the student. */
export function generatePassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(14)), b => alphabet[b % alphabet.length]).join('');
}

const requireAdmin = (a: Actor & { cRole?: string }) => { if ((a as { cRole?: string }).cRole !== 'admin') throw new ServiceError('Only an admin can do this', 403); };

/** lastSeen: the last time this student used the console while signed in, or null if they never have. */
export interface Student { id: string; email: string; name: string | null; hasLogin: boolean; lastSeen: string | null }

export async function listStudents(actor: Actor): Promise<Student[]> {
  requireAdmin(actor);
  // A row made by Add student has first_seen_at = last_seen_at; every signed-in request moves last_seen_at (lib/users.ts), so a difference means they came.
  const rows = await query<{ id: string; email: string; name: string | null; l: string | null; first_seen_at: string; last_seen_at: string }>(
    "SELECT u.id, u.email, u.name, u.first_seen_at, u.last_seen_at, l.email AS l FROM users u LEFT JOIN logins l ON l.email = u.email WHERE u.role = 'learner' ORDER BY lower(coalesce(u.name, u.email))");
  return rows.map(r => ({ id: r.id, email: r.email, name: r.name, hasLogin: !!r.l, lastSeen: r.last_seen_at !== r.first_seen_at ? r.last_seen_at : null }));
}

/** Add a student (or give an existing learner a password). Returns the password: this is the only time it exists in plain text. */
/** With `send_email`, the password is also emailed to the student. A failed email does not undo the password: `emailed` is false and `email_error` says why. `origin` is the console's address, for the link in the email. */
export async function saveStudent(actor: Actor, input: { email?: unknown; first_name?: unknown; last_name?: unknown; send_email?: unknown }, origin: string | null = null): Promise<{ id: string; email: string; password: string; emailed?: boolean; email_error?: string }> {
  requireAdmin(actor);
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!EMAIL.test(email) || email.length > 120) throw new ServiceError('Give a valid email address.');
  const first = String(input.first_name ?? '').trim().slice(0, 60), last = String(input.last_name ?? '').trim().slice(0, 60);
  const existing = await queryFirst<{ id: string; role: string; name: string | null }>('SELECT id, role, name FROM users WHERE email = ?', [email]);
  if (existing && existing.role !== 'learner') throw new ServiceError('That address belongs to an instructor or admin, not a student.', 409);
  const id = existing?.id ?? `student-${email.replace(/[^a-z0-9]/g, '-')}`;
  const name = [first, last].filter(Boolean).join(' ') || existing?.name || email.split('@')[0];
  const now = nowIso();
  const password = generatePassword();
  await execute(`INSERT INTO users (id, email, name, launchpad_role, role, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name`, [id, email, name, 'learner', 'learner', now, now]);
  await execute(`INSERT INTO people (email, first_name, last_name, status, created_at, updated_at) VALUES (?,?,?,'active',?,?)
    ON CONFLICT(email) DO UPDATE SET first_name=CASE WHEN excluded.first_name != '' THEN excluded.first_name ELSE people.first_name END, last_name=excluded.last_name, updated_at=excluded.updated_at`,
    [email, first || name.split(' ')[0], last, now, now]);
  await execute(`INSERT INTO logins (email, password_hash, created_at, updated_at) VALUES (?,?,?,?)
    ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash, updated_at=excluded.updated_at`, [email, await hashPassword(password), now, now]);
  await recordEvent(actor, existing ? 'student.password' : 'student.add', 'user', id, { email });        // the password is never logged
  if (input.send_email !== true) return { id, email, password };
  const sent = await sendEmail(signInMail(email, first || name.split(' ')[0], password, origin));
  await recordEvent(actor, 'student.email', 'user', id, { email, sent: sent.ok, ...(sent.error ? { reason: sent.error } : {}) });
  return { id, email, password, emailed: sent.ok, ...(sent.error ? { email_error: sent.error } : {}) };
}

/** The session for a student who signs in, or null. Same answer for an unknown email and a wrong password. */
export async function studentLogin(email: unknown, password: unknown): Promise<SessionUser | null> {
  if (typeof email !== 'string' || typeof password !== 'string' || password.length < 8) return null;
  const e = email.trim().toLowerCase();
  const row = await queryFirst<{ password_hash: string; id: string; name: string | null }>(
    "SELECT l.password_hash, u.id, u.name FROM logins l JOIN users u ON u.email = l.email WHERE l.email = ? AND u.role = 'learner'", [e]);
  const ok = await verifyPassword(password, row?.password_hash ?? 'pbkdf2$1$AAAA$AAAA');         // always does the work, so a missing email takes as long as a wrong password
  if (!row || !ok) return null;
  const [first, ...rest] = (row.name ?? e.split('@')[0]).split(' ');
  return { id: row.id, email: e, role: 'learner', first_name: first, last_name: rest.join(' ') };
}

export interface ImportResult { email: string; name: string; status: 'added' | 'updated' | 'skipped'; password: string | null; reason?: string; emailed?: boolean; email_error?: string }

/** Add many students. One that already has a sign-in is left alone (and reported) unless `reset` asks for a new password. One bad row never stops the rest. */
export async function importStudents(actor: Actor, rows: unknown, opts: { reset?: boolean; email?: boolean; origin?: string | null } = {}): Promise<{ results: ImportResult[] }> {
  requireAdmin(actor);
  if (!Array.isArray(rows) || rows.length === 0) throw new ServiceError('Send a list of students.');
  if (rows.length > 50) throw new ServiceError('Send up to 50 students at a time.');
  const results: ImportResult[] = [];
  for (const r of rows as { email?: unknown; first_name?: unknown; last_name?: unknown }[]) {
    const email = typeof r?.email === 'string' ? r.email.trim().toLowerCase() : '';
    const name = [r?.first_name, r?.last_name].filter(x => typeof x === 'string' && x).join(' ');
    try {
      const had = email ? await queryFirst<{ email: string }>('SELECT email FROM logins WHERE email = ?', [email]) : null;
      if (had && !opts.reset) { results.push({ email, name, status: 'skipped', password: null, reason: 'already has a sign-in' }); continue; }
      const saved = await saveStudent(actor, { email: r?.email, first_name: r?.first_name, last_name: r?.last_name, send_email: opts.email === true }, opts.origin ?? null);
      results.push({ email: saved.email, name, status: had ? 'updated' : 'added', password: saved.password,
        ...(saved.emailed !== undefined ? { emailed: saved.emailed } : {}), ...(saved.email_error ? { email_error: saved.email_error } : {}) });
    } catch (e) {
      results.push({ email, name, status: 'skipped', password: null, reason: e instanceof ServiceError ? e.message : 'could not save' });
    }
  }
  return { results };
}
