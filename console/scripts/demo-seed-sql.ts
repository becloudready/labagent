// Demo directory for the five personas: departments, people and reporting lines. Prints idempotent SQL on stdout.
// npm run seed:sql, then npm run db:apply .data/seed.sql   (people sign in later; their role comes from the session)
const NOW = new Date().toISOString();
const q = (s: string | null) => (s === null ? 'NULL' : `'${s.replace(/'/g, "''")}'`);
const DEPTS = [['dept-eng', 'Engineering', 'Builds and runs the platform'], ['dept-data', 'Data and AI', 'Analytics, ML and model work'], ['dept-ops', 'Operations', 'Business and operations teams']];
const BASE = process.env.SEED_DOMAIN || 'launchpad.internal';
const P: [string, string, string, string | null, string | null, string][] = [
  // local part, first, last, department, manager local part, title
  ['admin', 'Ada', 'Admin', null, null, 'Platform owner'],
  ['l&d', 'Lena', 'Dunn', null, null, 'Training admin'],
  ['trainer.raj', 'Raj', 'Patel', 'dept-data', null, 'Trainer'],
  ['mgr.eng', 'Mia', 'Chen', 'dept-eng', null, 'Engineering manager'],
  ['alice', 'Alice', 'Wong', 'dept-eng', 'mgr.eng', 'Software engineer'],
  ['ben', 'Ben', 'Ortiz', 'dept-eng', 'mgr.eng', 'Software engineer'],
  ['chloe', 'Chloe', 'Nash', 'dept-data', 'mgr.eng', 'Data analyst'],
  ['dev', 'Dev', 'Rao', 'dept-ops', null, 'Operations analyst'],
];
const out: string[] = [];
for (const [id, name, d] of DEPTS) out.push(`INSERT OR IGNORE INTO departments (id, name, description, created_at) VALUES (${q(id)}, ${q(name)}, ${q(d)}, ${q(NOW)});`);
for (const [l, f, ln, dept, mgr, title] of P) {
  out.push(`INSERT INTO people (email, first_name, last_name, department_id, manager_email, job_title, status, created_at, updated_at) VALUES (${q(`${l}@${BASE}`)}, ${q(f)}, ${q(ln)}, ${dept ? q(dept) : 'NULL'}, ${mgr ? q(`${mgr}@${BASE}`) : 'NULL'}, ${q(title)}, 'active', ${q(NOW)}, ${q(NOW)})
    ON CONFLICT(email) DO UPDATE SET first_name=excluded.first_name, last_name=excluded.last_name, department_id=excluded.department_id, manager_email=excluded.manager_email, job_title=excluded.job_title, updated_at=excluded.updated_at;`);
}
console.log(out.join('\n'));
