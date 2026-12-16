import { query, queryFirst } from '@/lib/db';
import type { Actor } from '@/lib/permissions';
import { GPU_LAB } from '@/lib/gpu';
import type { Cohort } from '@/lib/types';
import { forbidden } from './errors';
import { slotTable, type SlotCounts } from './gpu-slots';
import { cohortState } from './cohorts';

/** Entities the spend chart tells apart. Anything else folds into "other": the palette has three validated slots, and a fourth is never invented. */
export const SPEND_GROUPS = ['nebius', 'lambda', 'shadeform', 'other'] as const;
export type SpendGroup = (typeof SPEND_GROUPS)[number];
export const SPEND_LABEL: Record<SpendGroup, string> = { nebius: 'Nebius', lambda: 'Lambda', shadeform: 'Shadeform', other: 'Other labs' };

export interface DayPoint { day: string; spend: Record<SpendGroup, number>; launches: number }
export interface ClassBudget { id: string; name: string; spent_cents: number; cap_cents: number; learners: number }
export interface DashboardEvent { id: string; when: string; who: string; text: string }
export interface Dashboard {
  days: number;
  from: string;
  kpis: {
    liveGpu: number; liveLabs: number; burnCentsPerHour: number; classesRunning: number; learners: number;
    spendCents: number; launches: number; failedLaunches: number; slots: SlotCounts;
  };
  series: DayPoint[];
  spendByCloud: { group: SpendGroup; cents: number }[];
  classes: ClassBudget[];
  jobs: { succeeded: number; failed: number; running: number; queued: number };
  recent: DashboardEvent[];
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const LIVE = "('queued','launching','running','idle')";

function groupOf(platform: string, cloud: string | null): SpendGroup {
  const id = platform !== 'auto' ? platform : cloud ?? '';
  return id === 'nebius' || id === 'lambda' || id === 'shadeform' ? id : 'other';
}

/** One plain sentence for an event row, for the activity feed. Unknown actions fall back to the action name. */
export function describeEvent(action: string, details: Record<string, unknown>): string {
  const name = typeof details.name === 'string' ? details.name : null;
  const n = (k: string) => (typeof details[k] === 'number' ? (details[k] as number) : null);
  switch (action) {
    case 'cohort.create': return `Created cohort ${name ?? ''}`.trim();
    case 'cohort.launch': return 'Started a cohort lab';
    case 'cohort.offboard': return 'Ended a cohort and cleaned up its labs';
    case 'cohort.learners.add': return `Added ${n('added') ?? ''} learners to a cohort`.replace('  ', ' ');
    case 'cohort.learners.remove': return `Removed ${n('removed') ?? ''} learners from a cohort`.replace('  ', ' ');
    case 'cohort.guide': return 'Updated a cohort sign-in guide';
    case 'instance.launch': return n('gpus') ? `Launched a ${n('gpus')}-GPU notebook machine` : 'Launched a lab';
    case 'instance.destroy': return 'Shut a lab down';
    case 'instance.extend': return 'Extended a lab';
    case 'instance.share': return 'Gave a GPU session to a cohort';
    case 'gpu.slot.assign': return 'Gave a GPU slot to a learner';
    case 'gpu.slot.unassign': return 'Took a GPU slot back';
    case 'credential.reveal': return 'A learner opened their lab';
    case 'cleanup.run': return 'Cleanup ran';
    case 'job.failed': return 'A job failed';
    default: return action;
  }
}

/** The admin overview: counts, spend by day and cloud, slot use, class budgets, recent activity. All spend figures are estimates at list price for the booked hours, not a bill. */
export async function dashboard(actor: Actor, opts: { days?: number; now?: number } = {}): Promise<Dashboard> {
  if (actor.cRole !== 'admin') throw forbidden();
  const days = [7, 14, 30].includes(opts.days ?? 30) ? opts.days ?? 30 : 30;
  const now = opts.now ?? Date.now();
  const first = now - (days - 1) * 86_400_000;
  const from = isoDay(first);

  const rows = await query<{ day: string; platform: string; cloud: string | null; cents: number; n: number; failed: number }>(
    `SELECT substr(i.created_at, 1, 10) AS day, i.platform AS platform,
            (SELECT json_extract(j.result, '$.summary.outputs.cloud') FROM jobs j WHERE j.instance_id = i.id AND j.type = 'launch' ORDER BY j.created_at DESC LIMIT 1) AS cloud,
            SUM(i.cost_estimate_cents) AS cents, COUNT(*) AS n, SUM(CASE WHEN i.status = 'failed' THEN 1 ELSE 0 END) AS failed
     FROM instances i WHERE i.created_at >= ? GROUP BY day, platform, cloud`, [`${from}T00:00:00.000Z`]);

  const series: DayPoint[] = [];
  for (let k = 0; k < days; k++) series.push({ day: isoDay(first + k * 86_400_000), spend: { nebius: 0, lambda: 0, shadeform: 0, other: 0 }, launches: 0 });
  const at = new Map(series.map(p => [p.day, p]));
  const totals: Record<SpendGroup, number> = { nebius: 0, lambda: 0, shadeform: 0, other: 0 };
  let launches = 0, failedLaunches = 0;
  for (const r of rows) {
    const g = groupOf(r.platform, r.cloud), p = at.get(r.day);
    if (!p) continue;
    p.spend[g] += r.cents ?? 0; p.launches += r.n; totals[g] += r.cents ?? 0;
    launches += r.n; failedLaunches += r.failed ?? 0;
  }

  const live = await query<{ id: string; lab_slug: string; hourly_cents: number | null }>(`SELECT id, lab_slug, hourly_cents FROM instances WHERE status IN ${LIVE}`);
  const liveGpu = live.filter(i => i.lab_slug === GPU_LAB);
  const slots: SlotCounts = { total: 0, free: 0, assigned: 0, opened: 0, retired: 0 };
  for (const s of liveGpu) {
    const c = (await slotTable(actor, s.id)).counts;
    for (const k of Object.keys(slots) as (keyof SlotCounts)[]) slots[k] += c[k];
  }

  const cohorts = await query<{ id: string; name: string; status: Cohort['status']; starts_at: string; ends_at: string; budget_cap_cents: number; learners: number; spent_cents: number }>(
    `SELECT c.id, c.name, c.status, c.starts_at, c.ends_at, c.budget_cap_cents,
            (SELECT COUNT(*) FROM enrollments e WHERE e.cohort_id = c.id) AS learners,
            COALESCE((SELECT SUM(cost_estimate_cents) FROM instances i WHERE i.cohort_id = c.id), 0) AS spent_cents
     FROM cohorts c ORDER BY spent_cents DESC, c.created_at DESC`);
  const running = cohorts.filter(c => cohortState(c, now) === 'active');
  const classes = cohorts.filter(c => c.budget_cap_cents > 0 && c.spent_cents > 0).slice(0, 6)
    .map(c => ({ id: c.id, name: c.name, spent_cents: c.spent_cents, cap_cents: c.budget_cap_cents, learners: c.learners }));

  const jobRows = await query<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM jobs WHERE created_at >= ? GROUP BY status', [`${from}T00:00:00.000Z`]);
  const j = (...s: string[]) => jobRows.filter(r => s.includes(r.status)).reduce((a, r) => a + r.n, 0);

  const ev = await query<{ id: string; action: string; actor_email: string | null; actor_id: string; details: string; created_at: string }>(
    `SELECT id, action, actor_email, actor_id, details, created_at FROM events
     WHERE action NOT LIKE 'job.%' AND action NOT LIKE 'credential.reveal%' ORDER BY created_at DESC LIMIT 8`);
  const recent = ev.map(e => {
    let d: Record<string, unknown> = {};
    try { d = JSON.parse(e.details) as Record<string, unknown>; } catch { /* a malformed row still gets a line */ }
    return { id: e.id, when: e.created_at, who: e.actor_email ?? e.actor_id, text: describeEvent(e.action, d) };
  });

  const learnerCount = await queryFirst<{ n: number }>(
    `SELECT COUNT(DISTINCT e.learner_email) AS n FROM enrollments e JOIN cohorts c ON c.id = e.cohort_id WHERE c.status != 'ended' AND c.starts_at <= ? AND c.ends_at >= ?`,
    [new Date(now).toISOString(), new Date(now).toISOString()]);

  return {
    days, from,
    kpis: {
      liveGpu: liveGpu.length, liveLabs: live.length,
      burnCentsPerHour: live.reduce((a, i) => a + (i.hourly_cents ?? 0), 0),
      classesRunning: running.length, learners: learnerCount?.n ?? 0,
      spendCents: Object.values(totals).reduce((a, b) => a + b, 0), launches, failedLaunches, slots,
    },
    series,
    spendByCloud: SPEND_GROUPS.map(g => ({ group: g, cents: totals[g] })).filter(x => x.cents > 0).sort((a, b) => b.cents - a.cents),
    classes,
    jobs: { succeeded: j('succeeded'), failed: j('failed', 'partial'), running: j('running', 'submitted'), queued: j('queued') },
    recent,
  };
}
