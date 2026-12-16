// The two test accounts (super admin and student) for local development, and a demo class with the student enrolled in it. Prints idempotent SQL.
// Local: npm run seed:users. Never run this against a real database: these are made-up people on a made-up domain.
import { DEV_USERS, devUserId } from '../lib/dev-users';

const NOW = new Date().toISOString();
const q = (s: string | null) => (s === null ? 'NULL' : `'${s.replace(/'/g, "''")}'`);
const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();
const consoleRole = (lp: string) => (lp === 'learner' ? 'learner' : 'admin');
const out: string[] = [];
for (const u of Object.values(DEV_USERS)) {
  const id = devUserId(u.email), name = `${u.first} ${u.last}`;
  out.push(`INSERT INTO users (id, email, name, launchpad_role, role, first_seen_at, last_seen_at) VALUES (${q(id)}, ${q(u.email)}, ${q(name)}, ${q(u.role)}, ${q(consoleRole(u.role))}, ${q(NOW)}, ${q(NOW)})
    ON CONFLICT(id) DO UPDATE SET email=excluded.email, name=excluded.name, launchpad_role=excluded.launchpad_role, role=excluded.role;`);
  out.push(`INSERT INTO people (email, first_name, last_name, status, created_at, updated_at) VALUES (${q(u.email)}, ${q(u.first)}, ${q(u.last)}, 'active', ${q(NOW)}, ${q(NOW)})
    ON CONFLICT(email) DO UPDATE SET first_name=excluded.first_name, last_name=excluded.last_name, updated_at=excluded.updated_at;`);
}
const admin = devUserId(DEV_USERS.admin.email), student = DEV_USERS.student;
// A class the student is in, running now. It uses the first lab that exists, so the SQL does nothing on a database with no labs yet.
out.push(`INSERT OR IGNORE INTO cohorts (id, name, instructor_id, lab_slug, platform, starts_at, ends_at, budget_cap_cents, max_hours_per_session, status, created_at, description)
  SELECT 'demo-class', 'Demo cohort', ${q(admin)}, 'rag-ide', 'local', ${q(day(-1))}, ${q(day(30))}, 5000, 4, 'scheduled', ${q(NOW)}, 'Made by npm run seed:users'
  WHERE EXISTS (SELECT 1 FROM labs WHERE slug = 'rag-ide');`);
out.push(`INSERT OR IGNORE INTO cohort_labs (cohort_id, lab_slug, platform, position) SELECT 'demo-class', 'rag-ide', 'local', 0 WHERE EXISTS (SELECT 1 FROM cohorts WHERE id = 'demo-class');`);
out.push(`INSERT OR IGNORE INTO enrollments (id, cohort_id, learner_email, learner_id, created_at)
  SELECT 'demo-enrollment', 'demo-class', ${q(student.email)}, ${q(devUserId(student.email))}, ${q(NOW)} WHERE EXISTS (SELECT 1 FROM cohorts WHERE id = 'demo-class');`);
console.log(out.join('\n'));
