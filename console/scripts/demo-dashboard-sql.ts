// Fictional history for the Overview dashboard, so a screenshot or a demo video has something to show.
// Prints SQL on stdout:  tsx scripts/demo-dashboard-sql.ts            (insert, idempotent)
//                        tsx scripts/demo-dashboard-sql.ts --remove   (delete exactly what the insert made)
// Everything it makes has an id starting with "ovdemo-" (not "demo-": npm run seed:users already owns demo-class and demo-enrollment, and --remove must never touch those), every class is named "(demo)", every learner is @demo.labagent.test.
// Every machine it adds is already 'destroyed' and has no job that is queued or running, so nothing here can reach a real
// pack or a real cloud, and destroying a demo class has nothing to destroy. Local dev only (npm run seed:demo).
// The output is a few big multi-row statements: D1 refuses a single SQL text over 100 KB, so this stays well under that.
export {};
const q = (s: string | null) => (s === null ? 'NULL' : `'${s.replace(/'/g, "''")}'`);
const DAY = 86_400_000, HOUR = 3_600_000;
const out: string[] = [];

if (process.argv.includes('--remove')) {
  for (const t of ['events', 'jobs', 'instances', 'enrollments', 'cohorts']) out.push(`DELETE FROM ${t} WHERE id LIKE 'ovdemo-%';`);
  console.log(out.join('\n'));
  process.exit(0);
}

let seed = 20261114;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const ADMIN = `SELECT id FROM users ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, first_seen_at LIMIT 1`;
const GPU_SLUG = `COALESCE((SELECT slug FROM labs WHERE slug = 'gpu-notebooks'), (SELECT slug FROM labs ORDER BY slug LIMIT 1))`;
const OTHER_SLUG = `COALESCE((SELECT slug FROM labs WHERE slug <> 'gpu-notebooks' ORDER BY slug LIMIT 1), ${GPU_SLUG})`;

// Classes: name, learners, budget cap in dollars, ended N days ago. Every demo class is already ended on purpose: a class that is
// running could be picked in the GPU launch form or started from Class sections, and that would bill a real cloud for fake learners.
const CLASSES: [string, number, number, number][] = [
  ['Fall GPU Bootcamp (demo)', 50, 2500, 1],
  ['RAG Engineering, Cohort 4 (demo)', 24, 900, 6],
  ['LLM Fine-tuning Workshop (demo)', 32, 1400, 12],
  ['Databricks Agents, Cohort 2 (demo)', 18, 300, 21],
  ['Hackathon Weekend (demo)', 60, 1200, 26],
];
const cohortRows: string[] = [], enrollRows: string[] = [];
CLASSES.forEach(([name, learners, cap, endedAgo], c) => {
  const id = `ovdemo-class-${c + 1}`;
  const ends = now - endedAgo * DAY, starts = ends - 5 * DAY;
  cohortRows.push(`(${q(id)},${q(name)},${cap * 100},${q(iso(starts))},${q(iso(ends))},${q(iso(starts - 3 * DAY))})`);
  for (let n = 1; n <= learners; n++) enrollRows.push(`(${q(`ovdemo-enr-${c + 1}-${n}`)},${q(id)},${q(`learner${n}.c${c + 1}@demo.labagent.test`)},NULL,${q(iso(starts - DAY))})`);
});
out.push(`WITH v(id, name, cap, starts, ends, made) AS (VALUES ${cohortRows.join(',')}), a AS (${ADMIN})
INSERT OR IGNORE INTO cohorts (id, name, instructor_id, lab_slug, platform, starts_at, ends_at, budget_cap_cents, max_hours_per_session, status, created_at)
SELECT v.id, v.name, a.id, ${GPU_SLUG}, 'auto', v.starts, v.ends, v.cap, 8, 'ended', v.made FROM v, a;`);
out.push(`INSERT OR IGNORE INTO enrollments (id, cohort_id, learner_email, learner_id, created_at) VALUES ${enrollRows.join(',')};`);

// Machines: one to three a day over the last 30 days, busier on weekdays. Each belongs to a class that was open that day, or to no class.
const CLOUDS: [string, number][] = [['nebius', 4.4], ['lambda', 3.1], ['shadeform', 3.6]];
const machineRows: string[] = [], jobRows: string[] = [];
let m = 0;
for (let back = 29; back >= 0; back--) {
  const t0 = now - back * DAY;
  const weekday = ![0, 6].includes(new Date(t0).getUTCDay());
  const count = weekday ? 1 + Math.floor(rnd() * 3) : Math.floor(rnd() * 2);
  for (let k = 0; k < count; k++) {
    m++;
    const gpu = rnd() < 0.82;
    const [cloud, perGpu] = pick(CLOUDS);
    const gpus = pick([1, 1, 2, 2, 4, 8]);
    const hours = pick([2, 3, 4, 4, 6]);
    const hourly = gpu ? Math.round(perGpu * gpus * 100) : Math.round(pick([12, 45]));      // cents per hour; other labs are cheap
    const at = t0 - Math.floor(rnd() * 8) * HOUR;
    const open = CLASSES.map((cl, c) => ({ c, cl })).filter(({ cl }) => back >= cl[3] && back <= cl[3] + 5);
    const cls = open.length && rnd() < 0.8 ? `ovdemo-class-${pick(open).c + 1}` : null;
    const failed = rnd() < 0.05;
    const id = `ovdemo-inst-${m}`, end = at + hours * HOUR;
    machineRows.push(`(${q(id)},${cls ? q(cls) : 'NULL'},${q(`ovdemo-lab-${m}`)},${q(gpu ? cloud : pick(['ec2', 'modal']))},${failed ? "'failed'" : "'destroyed'"},${hours},${gpu ? hourly : 'NULL'},${failed ? 0 : hourly * hours},${q(iso(at))},${q(iso(end))},${gpu ? 1 : 0})`);
    jobRows.push(`(${q(`ovdemo-job-${m}`)},${q(id)},${cls ? q(cls) : 'NULL'},${failed ? "'failed'" : "'succeeded'"},${q(iso(at))},${q(iso(at + 240_000))})`);
  }
}
out.push(`WITH v(id, cohort, name, platform, status, hours, hourly, cost, at, until, gpu) AS (VALUES ${machineRows.join(',')}), a AS (${ADMIN})
INSERT OR IGNORE INTO instances (id, owner_id, cohort_id, enrollment_id, lab_slug, labagent_name, platform, status, hours, initial_hours, hourly_cents, cost_estimate_cents, started_at, expires_at, created_at, updated_at)
SELECT v.id, a.id, v.cohort, NULL, CASE v.gpu WHEN 1 THEN ${GPU_SLUG} ELSE ${OTHER_SLUG} END, v.name, v.platform, v.status, v.hours, v.hours, v.hourly, v.cost, v.at, v.until, v.at, v.until FROM v, a;`);
out.push(`WITH j(id, inst, cohort, status, at, done) AS (VALUES ${jobRows.join(',')})
INSERT OR IGNORE INTO jobs (id, type, input, status, runner, instance_id, cohort_id, created_by, created_at, updated_at, finished_at)
SELECT id, 'launch', '{}', status, 'local', inst, cohort, 'system', at, done, done FROM j;`);

// A short, believable activity feed.
const FEED: [number, string, string, string][] = [
  [0.1, 'instance.launch', 'instance', '{"gpus":8}'], [0.3, 'cohort.learners.add', 'cohort', '{"added":50}'], [0.6, 'gpu.slot.assign', 'instance', '{}'],
  [1.2, 'cohort.guide', 'cohort', '{}'], [2.1, 'instance.share', 'instance', '{}'], [3.4, 'cohort.create', 'cohort', '{"name":"Fall GPU Bootcamp (demo)"}'],
  [4.5, 'instance.destroy', 'instance', '{}'], [5.2, 'cohort.offboard', 'cohort', '{}'],
];
out.push(`INSERT OR IGNORE INTO events (id, actor_id, actor_email, action, entity_type, entity_id, details, created_at) VALUES ${FEED.map(([daysAgo, action, type, details], n) =>
  `(${q(`ovdemo-ev-${n + 1}`)},'demo','superadmin@labagent.test',${q(action)},${q(type)},NULL,${q(details)},${q(iso(now - daysAgo * DAY))})`).join(',')};`);

const text = out.join('\n');
if (text.length > 95_000) { console.error(`demo SQL is ${text.length} bytes; D1 refuses a statement over 100 KB. Trim the data.`); process.exit(1); }
console.log(text);
