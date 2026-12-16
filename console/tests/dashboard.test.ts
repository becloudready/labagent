import { beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { execute, query } from '@/lib/db';
import { freshDb, seedBasics } from './helpers/db';
import { dashboard, describeEvent } from '@/lib/services/dashboard';
import { GPU_LAB } from '@/lib/gpu';
import { niceScale, dollars, shortDay } from '@/lib/charts';
import type { Actor } from '@/lib/permissions';

const admin: Actor = { id: 'a1', email: 'a@example.com', cRole: 'admin' };
const ins: Actor = { id: 'i1', email: 'i@example.com', cRole: 'instructor' };
const NOW = Date.parse('2026-11-14T12:00:00Z');

let n = 0;
async function inst(o: { platform: string; cents: number; at: string; status?: string; cohort?: string | null; hourly?: number | null; lab?: string }) {
  const id = `m${++n}`;
  await execute(`INSERT INTO instances (id, owner_id, cohort_id, lab_slug, labagent_name, platform, status, hours, hourly_cents, cost_estimate_cents, created_at, updated_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [id, 'a1', o.cohort ?? null, o.lab ?? 'rag-ide', `lab-${id}`, o.platform, o.status ?? 'destroyed', 4, o.hourly ?? null, o.cents, o.at, o.at]);
  return id;
}

beforeEach(async () => {
  await freshDb(); await seedBasics();
  await execute("INSERT INTO labs (slug, title, summary, synced_at) VALUES (?, 'GPU notebooks', 's', '2026-11-01T00:00:00Z')", [GPU_LAB]);
});

describe('the admin overview', () => {
  it('is for admins only', async () => {
    await expect(dashboard(ins, { now: NOW })).rejects.toMatchObject({ status: 403 });
  });

  it('has one point per day, spend split by cloud, and folds every other platform into "other"', async () => {
    await inst({ platform: 'nebius', cents: 1800, at: '2026-11-14T08:00:00Z' });
    await inst({ platform: 'nebius', cents: 700, at: '2026-11-14T09:00:00Z' });
    await inst({ platform: 'lambda', cents: 500, at: '2026-11-13T09:00:00Z' });
    await inst({ platform: 'ec2', cents: 40, at: '2026-11-13T10:00:00Z' });
    await inst({ platform: 'shadeform', cents: 9999, at: '2026-10-01T10:00:00Z' });                // older than the period
    const d = await dashboard(admin, { days: 7, now: NOW });
    expect(d.series.map(p => p.day)).toEqual(['2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14']);
    const by = Object.fromEntries(d.series.map(p => [p.day, p]));
    expect(by['2026-11-14'].spend).toEqual({ nebius: 2500, lambda: 0, shadeform: 0, other: 0 });
    expect(by['2026-11-14'].launches).toBe(2);
    expect(by['2026-11-13'].spend).toEqual({ nebius: 0, lambda: 500, shadeform: 0, other: 40 });
    expect(d.series.slice(0, 5).every(p => p.launches === 0)).toBe(true);                       // quiet days are zeros, not gaps
    expect(d.kpis.spendCents).toBe(3040);
    expect(d.kpis.launches).toBe(4);
    expect(d.spendByCloud).toEqual([{ group: 'nebius', cents: 2500 }, { group: 'lambda', cents: 500 }, { group: 'other', cents: 40 }]);
  });

  it('reads the cloud of an "auto" GPU launch from its job result, and counts launches that did not start', async () => {
    const id = await inst({ platform: 'auto', cents: 1200, at: '2026-11-14T08:00:00Z', lab: GPU_LAB });
    await execute("INSERT INTO jobs (id,type,input,status,runner,instance_id,created_by,created_at,updated_at,result) VALUES ('j1','launch','{}','succeeded','local',?,'a1',?,?,?)",
      [id, '2026-11-14T08:00:00Z', '2026-11-14T08:05:00Z', JSON.stringify({ summary: { outputs: { cloud: 'shadeform' } } })]);
    await inst({ platform: 'lambda', cents: 0, at: '2026-11-14T09:00:00Z', status: 'failed' });
    const d = await dashboard(admin, { days: 7, now: NOW });
    expect(d.spendByCloud).toEqual([{ group: 'shadeform', cents: 1200 }]);
    expect(d.kpis.failedLaunches).toBe(1);
    expect(d.jobs).toEqual({ succeeded: 1, failed: 0, running: 0, queued: 0 });
  });

  it('counts what is running now: GPU sessions, their hourly price, and the slots they offer', async () => {
    const id = await inst({ platform: 'nebius', cents: 1760, at: '2026-11-14T08:00:00Z', status: 'running', hourly: 440, lab: GPU_LAB });
    for (const s of ['lab-01', 'lab-02', 'lab-03']) await execute("INSERT INTO credentials (id,instance_id,learner_label,url,kind,ciphertext,created_at) VALUES (?,?,?,?,?,?,?)", [`c-${s}`, id, s, `https://x/${s}/lab`, 'jupyter_token', 'x', '2026-11-14T08:00:00Z']);
    await inst({ platform: 'ec2', cents: 10, at: '2026-11-14T08:00:00Z', status: 'running' });
    const d = await dashboard(admin, { days: 7, now: NOW });
    expect(d.kpis.liveGpu).toBe(1);
    expect(d.kpis.liveLabs).toBe(2);
    expect(d.kpis.burnCentsPerHour).toBe(440);
    expect(d.kpis.slots).toEqual({ total: 3, free: 3, assigned: 0, opened: 0, retired: 0 });
  });

  it('lists the cohorts that spent most against their cap, and counts only cohorts that are running now', async () => {
    await execute("INSERT INTO cohorts (id,name,instructor_id,lab_slug,platform,starts_at,ends_at,budget_cap_cents,created_at) VALUES ('cA','Big','i1','rag-ide','local','2026-11-01T00:00:00Z','2026-12-01T00:00:00Z',10000,'2026-10-01T00:00:00Z')");
    await execute("INSERT INTO cohorts (id,name,instructor_id,lab_slug,platform,starts_at,ends_at,budget_cap_cents,created_at) VALUES ('cB','Old','i1','rag-ide','local','2026-09-01T00:00:00Z','2026-09-05T00:00:00Z',5000,'2026-08-01T00:00:00Z')");
    await execute("INSERT INTO enrollments (id,cohort_id,learner_email,created_at) VALUES ('e1','cA','x@example.com','2026-11-01T00:00:00Z'), ('e2','cA','y@example.com','2026-11-01T00:00:00Z'), ('e3','cB','x@example.com','2026-09-01T00:00:00Z')");
    await inst({ platform: 'lambda', cents: 8000, at: '2026-11-10T08:00:00Z', cohort: 'cA' });
    await inst({ platform: 'lambda', cents: 1000, at: '2026-09-02T08:00:00Z', cohort: 'cB' });
    const d = await dashboard(admin, { days: 30, now: NOW });
    expect(d.classes.map(c => [c.name, c.spent_cents, c.cap_cents])).toEqual([['Big', 8000, 10000], ['Old', 1000, 5000]]);
    expect(d.kpis.classesRunning).toBe(1);
    expect(d.kpis.learners).toBe(2);
  });

  it('shows recent activity in plain words and leaves out the noise of reveals and jobs', async () => {
    const ev = (id: string, action: string, details: object, at: string) => execute("INSERT INTO events (id,actor_id,actor_email,action,entity_type,entity_id,details,created_at) VALUES (?,?,?,?,?,?,?,?)", [id, 'a1', 'a@example.com', action, 'cohort', null, JSON.stringify(details), at]);
    await ev('e1', 'cohort.create', { name: 'Fall' }, '2026-11-14T08:00:00Z');
    await ev('e2', 'credential.reveal', {}, '2026-11-14T09:00:00Z');
    await ev('e3', 'job.dispatch', {}, '2026-11-14T10:00:00Z');
    await ev('e4', 'instance.launch', { gpus: 8 }, '2026-11-14T11:00:00Z');
    const d = await dashboard(admin, { now: NOW });
    expect(d.recent.map(r => r.text)).toEqual(['Launched a 8-GPU notebook machine', 'Created cohort Fall']);
    expect(describeEvent('something.new', {})).toBe('something.new');
  });

  it('falls back to 30 days for a period it does not offer', async () => {
    expect((await dashboard(admin, { days: 3, now: NOW })).series).toHaveLength(30);
  });
});

describe('chart helpers', () => {
  it('picks a tidy axis that starts at zero and covers the data', () => {
    expect(niceScale(0).ticks).toEqual([0, 1]);
    const s = niceScale(93);
    expect(s.ticks[0]).toBe(0);
    expect(s.top).toBeGreaterThanOrEqual(93);
    expect(s.ticks.at(-1)).toBe(s.top);
  });
  it('formats money and days without a timezone shift', () => {
    expect([dollars(1800), dollars(5), dollars(123456, true), dollars(123456)]).toEqual(['$18', '$0.05', '$1.2K', '$1,235']);
    expect(shortDay('2026-11-05')).toBe('Nov 5');
  });
});

describe('the demo history for screenshots', () => {
  const sqlOf = (...args: string[]) => execFileSync('node_modules/.bin/tsx', ['scripts/demo-dashboard-sql.ts', ...args], { encoding: 'utf-8' });
  const run = async (sql: string) => { for (const st of sql.trim().split(/;\n(?=WITH |INSERT |DELETE )/)) await execute(st.replace(/;$/, '')); };

  it('adds fictional history that cannot reach a real cloud, shows up on the overview, and removes only what it added', async () => {
    // rows that belong to someone else, including ones whose ids start with "demo-" (npm run seed:users makes demo-class)
    await execute("INSERT INTO cohorts (id,name,instructor_id,lab_slug,platform,starts_at,ends_at,created_at) VALUES ('demo-class','Demo cohort','i1','rag-ide','local','2026-11-01T00:00:00Z','2099-01-01T00:00:00Z','2026-11-01T00:00:00Z')");
    await execute("INSERT INTO enrollments (id,cohort_id,learner_email,created_at) VALUES ('demo-enrollment','demo-class','s@example.com','2026-11-01T00:00:00Z')");
    const count = async (t: string) => (await query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`))[0].n;
    const before = { cohorts: await count('cohorts'), enrollments: await count('enrollments'), instances: await count('instances') };

    const base = (await dashboard(admin)).kpis;
    const add = sqlOf();
    await run(add);
    const d = await dashboard(admin);
    expect(d.kpis.spendCents).toBeGreaterThan(0);
    expect(d.spendByCloud.map(x => x.group)).toEqual(expect.arrayContaining(['nebius', 'lambda', 'shadeform']));
    expect(d.classes.length).toBeGreaterThan(2);
    expect(d.recent.length).toBeGreaterThan(0);
    // nothing demo can be started, run or destroyed: every machine is already finished, every class is already over, no job is open
    expect(await query("SELECT id FROM instances WHERE id LIKE 'ovdemo-%' AND status NOT IN ('destroyed','failed')")).toEqual([]);
    expect(await query("SELECT id FROM cohorts WHERE id LIKE 'ovdemo-%' AND (status != 'ended' OR ends_at > ?)", [new Date().toISOString()])).toEqual([]);
    expect(await query("SELECT id FROM jobs WHERE id LIKE 'ovdemo-%' AND status IN ('queued','submitted','running')")).toEqual([]);
    expect([d.kpis.liveGpu, d.kpis.classesRunning]).toEqual([base.liveGpu, base.classesRunning]);      // the demo adds no running machine and no running class
    expect(add.length).toBeLessThan(95_000);                                                  // D1 refuses a statement over 100 KB

    await run(sqlOf('--remove'));
    expect({ cohorts: await count('cohorts'), enrollments: await count('enrollments'), instances: await count('instances') }).toEqual(before);
    expect(await query("SELECT id FROM cohorts WHERE id = 'demo-class'")).toHaveLength(1);       // the other script's rows survive
  }, 60_000);                                                                                      // it starts tsx twice, which is slow when the suite runs in parallel
});
