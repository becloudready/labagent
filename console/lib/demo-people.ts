// A believable set of people for a demo: departments, a directory, and the matching sign-in records, with Alex Morgan as the super admin.
// The emails are on a made-up domain (.test) and are not real.
import { adminId } from '@/lib/login';

const q = (s: string | null) => (s === null ? 'NULL' : `'${s.replace(/'/g, "''")}'`);
const ago = (d: number) => new Date(Date.now() - d * 86400_000).toISOString();
export const DEMO_ADMIN_EMAIL = 'alex.morgan@labagent.test';

const DEPTS = [
  { id: 'dept-ml', name: 'Machine Learning', description: 'Model training and evaluation', head: 'alex.morgan@labagent.test' },
  { id: 'dept-data', name: 'Data Engineering', description: 'Pipelines and the lakehouse', head: 'priya.sharma@labagent.test' },
  { id: 'dept-platform', name: 'Platform', description: 'Cloud, GPUs and developer tooling', head: 'mei.tanaka@labagent.test' },
];
// role is the sign-in role: super_admin, trainer, manager or learner
const PEOPLE = [
  { first: 'Alex', last: 'Morgan', email: 'alex.morgan@labagent.test', role: 'super_admin', dept: 'dept-ml', manager: null, title: 'Founder', seen: 0 },
  { first: 'Priya', last: 'Sharma', email: 'priya.sharma@labagent.test', role: 'trainer', dept: 'dept-data', manager: 'alex.morgan@labagent.test', title: 'Lead Instructor', seen: 1 },
  { first: 'Marcus', last: 'Lee', email: 'marcus.lee@labagent.test', role: 'trainer', dept: 'dept-ml', manager: 'alex.morgan@labagent.test', title: 'ML Instructor', seen: 2 },
  { first: 'Mei', last: 'Tanaka', email: 'mei.tanaka@labagent.test', role: 'manager', dept: 'dept-platform', manager: 'alex.morgan@labagent.test', title: 'Platform Manager', seen: 1 },
  { first: 'Aisha', last: 'Khan', email: 'aisha.khan@labagent.test', role: 'learner', dept: 'dept-ml', manager: 'marcus.lee@labagent.test', title: 'ML Engineer', seen: 3 },
  { first: 'Diego', last: 'Alvarez', email: 'diego.alvarez@labagent.test', role: 'learner', dept: 'dept-data', manager: 'priya.sharma@labagent.test', title: 'Data Engineer', seen: 5 },
  { first: 'Sofia', last: 'Rossi', email: 'sofia.rossi@labagent.test', role: 'learner', dept: 'dept-platform', manager: 'mei.tanaka@labagent.test', title: 'DevOps Engineer', seen: 4 },
  { first: 'Liam', last: "O'Brien", email: 'liam.obrien@labagent.test', role: 'learner', dept: 'dept-data', manager: 'priya.sharma@labagent.test', title: 'Analytics Engineer', seen: 7 },
];
const consoleRole = (r: string) => (r === 'super_admin' ? 'admin' : r === 'trainer' ? 'instructor' : 'learner');
// The admin signs in through /api/login, which gives that session this id, so the row must use the same one (users.email is unique).
const userId = (e: string, role: string) => (role === 'super_admin' ? adminId(e) : `demo-${e.split('@')[0].replace(/[^a-z0-9]/g, '-')}`);

export function peopleSql(NOW = new Date().toISOString()): string {
const out: string[] = [];
for (const d of DEPTS) out.push(`INSERT INTO departments (id, name, description, head_email, created_at) VALUES (${q(d.id)}, ${q(d.name)}, ${q(d.description)}, ${q(d.head)}, ${q(NOW)})
  ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, head_email=excluded.head_email;`);
for (const p of PEOPLE) {
  out.push(`INSERT INTO people (email, first_name, last_name, department_id, manager_email, job_title, status, created_at, updated_at) VALUES (${[p.email, p.first, p.last, p.dept, p.manager, p.title].map(q).join(', ')}, 'active', ${q(NOW)}, ${q(NOW)})
  ON CONFLICT(email) DO UPDATE SET first_name=excluded.first_name, last_name=excluded.last_name, department_id=excluded.department_id, manager_email=excluded.manager_email, job_title=excluded.job_title, status='active', updated_at=excluded.updated_at;`);
  out.push(`INSERT INTO users (id, email, name, launchpad_role, role, first_seen_at, last_seen_at) VALUES (${q(userId(p.email, p.role))}, ${q(p.email)}, ${q(`${p.first} ${p.last}`)}, ${q(p.role)}, ${q(consoleRole(p.role))}, ${q(ago(p.seen + 14))}, ${q(ago(p.seen))})
  ON CONFLICT(email) DO UPDATE SET name=excluded.name, launchpad_role=excluded.launchpad_role, role=excluded.role;`);
}
return out.join('\n');
}
