// The scheduled sweep. Safe to run as often as you like: every action is idempotent (destroy jobs carry a dedupe key, status updates are conditional).
import { execute, query } from '@/lib/db';
import { recordEvent, SYSTEM } from '@/lib/events';
import { buildDestroyInput } from '@/lib/jobs/build';
import { createJob, dispatchJob } from '@/lib/jobs/service';
import { getLab } from '@/lib/services/labs';
import type { Runner } from '@/lib/runners/types';
import { GPU_LAB } from '@/lib/gpu';
import type { Instance } from '@/lib/types';
import { nowIso } from '@/lib/utils';

export interface CleanupOptions {
  runner?: () => Runner;
  now?: () => number;
  maxPerRun?: number;          // destroy jobs queued per run, so one bad day cannot flood the runner
  failedGraceMin?: number;     // a failed launch may have left resources: destroy it after this long
  jobTimeoutMin?: number;      // a job with no result after this long is marked failed
}

export interface CleanupReport {
  cohortsEnded: number; jobsTimedOut: number; destroyQueued: number; destroyReused: number; destroyDeferred: number;
  reasons: Record<string, number>; runnerError?: string;
}

const LIVE_OR_PENDING = "('queued','launching','running','idle','failed','stopped')";

type Row = Instance & { cohort_status: string | null; cohort_ends: string | null; cohort_cap: number | null; cohort_spent: number | null };

export function reasonFor(i: Row, nowMs: number, failedGraceMin: number): string | null {
  if (i.cohort_id && (i.cohort_status === 'ended' || (i.cohort_ends && Date.parse(i.cohort_ends) <= nowMs))) return 'cohort_ended';
  if (i.cohort_id && i.cohort_cap !== null && (i.cohort_spent ?? 0) > i.cohort_cap) return 'over_budget';
  if (i.expires_at && Date.parse(i.expires_at) <= nowMs && ['running', 'idle', 'launching'].includes(i.status)) return 'expired';
  // A failed GPU launch may have left a machine that bills by the hour: no grace period unless it is known to be gone.
  if (i.status === 'failed' && nowMs - Date.parse(i.updated_at) >= (i.lab_slug === GPU_LAB && !i.released_at ? 0 : failedGraceMin) * 60_000) return 'failed_cleanup';
  return null;
}

export async function runCleanup(opts: CleanupOptions = {}): Promise<CleanupReport> {
  const nowMs = (opts.now ?? Date.now)();
  const now = new Date(nowMs).toISOString();
  const report: CleanupReport = { cohortsEnded: 0, jobsTimedOut: 0, destroyQueued: 0, destroyReused: 0, destroyDeferred: 0, reasons: {} };

  // 1. Close cohorts whose end date has passed.
  const ended = await execute("UPDATE cohorts SET status='ended' WHERE status != 'ended' AND ends_at <= ?", [now]);
  report.cohortsEnded = ended.changes ?? 0;

  // 2. Jobs that never reported back. Marking them failed frees their dedupe key, so a destroy can be queued again.
  const cutoff = new Date(nowMs - (opts.jobTimeoutMin ?? 120) * 60_000).toISOString();
  const stuck = await query<{ id: string; instance_id: string | null; type: string }>(
    "SELECT id, instance_id, type FROM jobs WHERE status IN ('submitted','running','queued') AND created_at <= ?", [cutoff]);
  for (const j of stuck) {
    const r = await execute("UPDATE jobs SET status='failed', result=?, updated_at=?, finished_at=? WHERE id=? AND status IN ('submitted','running','queued')",
      [JSON.stringify({ command: j.type, status: 'failed', error: 'timed out: no result from the runner', secrets_count: 0 }), now, now, j.id]);
    if (r.changes) {
      report.jobsTimedOut++;
      if (j.instance_id && j.type === 'launch') await execute("UPDATE instances SET status='failed', updated_at=? WHERE id=? AND status IN ('queued','launching')", [now, j.instance_id]);
      await recordEvent(SYSTEM, 'job.timeout', 'job', j.id, {});
    }
  }

  // 3. Instances that should not exist any more.
  const rows = await query<Row>(
    `SELECT i.*, c.status AS cohort_status, c.ends_at AS cohort_ends, c.budget_cap_cents AS cohort_cap,
       (SELECT COALESCE(SUM(x.cost_estimate_cents),0) FROM instances x WHERE x.cohort_id = c.id) AS cohort_spent
     FROM instances i LEFT JOIN cohorts c ON c.id = i.cohort_id
     WHERE i.status IN ${LIVE_OR_PENDING} ORDER BY i.created_at`);
  const due = rows.map(i => ({ i, reason: reasonFor(i, nowMs, opts.failedGraceMin ?? 30) })).filter((x): x is { i: Row; reason: string } => !!x.reason);
  if (due.length === 0) { await recordEvent(SYSTEM, 'cleanup.run', 'system', null, { ...report }); return report; }

  let runner: Runner;
  try { runner = (opts.runner ?? (await import('@/lib/runners')).getRunner)(); }
  catch (e) {
    report.runnerError = (e as Error).message.slice(0, 200);
    report.destroyDeferred = due.length;
    await recordEvent(SYSTEM, 'cleanup.run', 'system', null, { ...report });
    return report;
  }

  const max = opts.maxPerRun ?? 50;
  for (const { i, reason } of due) {
    if (reason === 'failed_cleanup' && i.released_at) {          // the machine is already gone: no job to run, just stop listing the failure
      await execute("UPDATE instances SET status='destroyed', updated_at=? WHERE id=? AND status='failed'", [now, i.id]);
      await recordEvent(SYSTEM, 'instance.destroy', 'instance', i.id, { reason: 'failed_released' });
      continue;
    }
    if (report.destroyQueued >= max) { report.destroyDeferred++; continue; }
    const lab = await getLab(i.lab_slug).catch(() => null);
    const input = buildDestroyInput(lab ?? { slug: i.lab_slug, params: [] }, i.labagent_name, i.platform);
    const { job, created } = await createJob({ type: 'destroy', input, runner: runner.id, createdBy: 'system', instanceId: i.id, cohortId: i.cohort_id, dedupeKey: `destroy:${i.id}` });
    if (!created) { report.destroyReused++; continue; }
    report.reasons[reason] = (report.reasons[reason] ?? 0) + 1;
    await recordEvent(SYSTEM, 'instance.destroy', 'instance', i.id, { reason });
    await dispatchJob(job.id, runner, SYSTEM);
    report.destroyQueued++;
  }
  await recordEvent(SYSTEM, 'cleanup.run', 'system', null, { ...report });
  return report;
}
export { nowIso };
