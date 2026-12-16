import { execute } from '@/lib/db';
import { consoleRole, type SessionUser } from '@/lib/auth';
import { nowIso } from '@/lib/utils';

/** Record the signed-in person (the cookie is the source of truth) and link any cohort enrollments made by email before they signed in. */
export async function ensureUser(s: SessionUser): Promise<void> {
  const now = nowIso();
  const name = [s.first_name, s.last_name].filter(Boolean).join(' ') || null;
  await execute(
    `INSERT INTO users (id, email, name, launchpad_role, role, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET email=excluded.email, name=excluded.name, launchpad_role=excluded.launchpad_role, role=excluded.role, last_seen_at=excluded.last_seen_at`,
    [s.id, s.email.toLowerCase(), name, s.role, consoleRole(s.role), now, now]);
  await execute('UPDATE enrollments SET learner_id = ? WHERE learner_id IS NULL AND lower(learner_email) = ?', [s.id, s.email.toLowerCase()]);
}
