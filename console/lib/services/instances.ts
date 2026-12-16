// Launch, destroy, extend and reset. Every function checks the actor's permission itself, so tests and routes share one set of rules.
import { execute, query, queryFirst } from '@/lib/db';
import { estimateCents, rateFor } from '@/lib/cost';
import { recordEvent } from '@/lib/events';
import { buildDestroyInput, buildLaunchInput, enrollmentLabel, instanceName, learnerLabel } from '@/lib/jobs/build';
import { createJob, dispatchJob } from '@/lib/jobs/service';
import { canManageInstance, canViewInstance, ownsCohort, type Actor } from '@/lib/permissions';
import { LIVE_INSTANCE_STATUSES, type Cohort, type Instance, type Lab } from '@/lib/types';
import { generateId } from '@/lib/utils';
import { GPU_LAB } from '@/lib/gpu';
import { notFound, ServiceError } from './errors';
import { getLab } from './labs';
import { cohortLabs } from './cohort-labs';
import { nowMs, runnerOf, type Deps } from './context';

const SOLO_MAX_HOURS = () => Number(process.env.SOLO_MAX_HOURS || 4);
const DEFAULT_SESSION_HOURS = () => Number(process.env.DEFAULT_SESSION_HOURS || 2);
const LIVE = LIVE_INSTANCE_STATUSES.concat(['queued']);
const inLive = `(${LIVE.map(s => `'${s}'`).join(',')})`;

export async function getInstance(id: string): Promise<Instance | null> {
  return queryFirst<Instance>('SELECT * FROM instances WHERE id = ?', [id]);
}

interface Target { lab: Lab; platform: string; owner: string | null; cohort: Cohort | null; enrollmentId: string | null; labels: Record<string, string | null>; hours: number; units: number }

async function insertAndQueue(actor: Actor, t: Target, deps?: Deps): Promise<Instance> {
  const id = generateId();
  const name = instanceName(id);
  const initial = Math.min(DEFAULT_SESSION_HOURS(), t.hours);
  const cost = estimateCents(t.platform, initial, t.units);
  const now = new Date(nowMs(deps)).toISOString();
  await execute(
    `INSERT INTO instances (id, owner_id, cohort_id, enrollment_id, lab_slug, labagent_name, platform, status, hours, initial_hours, cost_estimate_cents, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,'queued',?,?,?,?,?)`,
    [id, t.owner, t.cohort?.id ?? null, t.enrollmentId, t.lab.slug, name, t.platform, t.hours, initial, cost, now, now]);
  const input = buildLaunchInput({ lab: t.lab, platform: t.platform, name, hours: t.hours, labels: t.labels as Record<string, string> });
  const { job } = await createJob({ type: 'launch', input, runner: runnerOf(deps).id, createdBy: actor.id, instanceId: id, cohortId: t.cohort?.id ?? null }, actor);
  await recordEvent(actor, 'instance.launch', 'instance', id, { lab: t.lab.slug, platform: t.platform, cohort: t.cohort?.id ?? null });
  await dispatchJob(job.id, runnerOf(deps), actor);
  return (await getInstance(id))!;
}

/** Money already committed in a cohort (estimates), compared with its cap. */
export async function cohortSpendCents(cohortId: string): Promise<number> {
  const r = await queryFirst<{ s: number | null }>('SELECT SUM(cost_estimate_cents) AS s FROM instances WHERE cohort_id = ?', [cohortId]);
  return r?.s ?? 0;
}

export async function assertBudget(cohort: Cohort, addCents: number) {
  if (addCents <= 0) return;
  const spent = await cohortSpendCents(cohort.id);
  if (spent + addCents > cohort.budget_cap_cents) {
    throw new ServiceError(`This cohort is at its budget cap (${money(spent)} of ${money(cohort.budget_cap_cents)} used). Ask your instructor to raise it.`, 409);
  }
}
export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function activeWindow(c: Cohort, now: number) {
  if (c.status === 'ended' || now > Date.parse(c.ends_at)) throw new ServiceError('This cohort has ended.', 409);
  if (now < Date.parse(c.starts_at)) throw new ServiceError('This cohort has not started yet.', 409);
}

/** A learner starts their own lab, either inside a cohort they are enrolled in or on their own. */
export async function launchSelf(actor: Actor, req: { lab: string; platform?: string; cohortId?: string }, deps?: Deps): Promise<Instance> {
  if (req.lab === GPU_LAB) throw new ServiceError('GPU labs are started from the GPU instances page, by an instructor.', 403);
  const lab = await getLab(req.lab);
  let cohort: Cohort | null = null, enrollmentId: string | null = null, platform = req.platform || lab.platforms[0] || '';
  let hours = SOLO_MAX_HOURS();
  if (req.cohortId) {
    cohort = await queryFirst<Cohort>('SELECT * FROM cohorts WHERE id = ?', [req.cohortId]);
    const enr = cohort ? await queryFirst<{ id: string }>('SELECT id FROM enrollments WHERE cohort_id = ? AND learner_id = ?', [cohort.id, actor.id]) : null;
    if (!cohort || (!enr && actor.cRole === 'learner')) throw notFound();
    const inClass = (await cohortLabs(cohort.id)).find(l => l.slug === lab.slug);
    if (!inClass) throw new ServiceError('That lab is not part of this cohort.', 400);
    activeWindow(cohort, nowMs(deps));
    platform = inClass.platform; hours = cohort.max_hours_per_session; enrollmentId = enr?.id ?? null;
  } else if (actor.cRole === 'learner' && rateFor(platform) > 0) {
    // Without a cohort there is no budget cap, so learners may only start free labs on their own.
    throw new ServiceError('This lab costs money to run. Join a cohort to use it.', 403);
  }
  if (lab.platforms.length > 0 && !lab.platforms.includes(platform)) throw new ServiceError(`${lab.title} does not run on ${platform}.`, 400);
  const dup = enrollmentId
    ? await queryFirst('SELECT id FROM instances WHERE enrollment_id = ? AND lab_slug = ? AND status IN ' + inLive, [enrollmentId, lab.slug])
    : await queryFirst('SELECT id FROM instances WHERE owner_id = ? AND lab_slug = ? AND cohort_id IS NULL AND status IN ' + inLive, [actor.id, lab.slug]);
  if (dup) throw new ServiceError('You already have this lab running.', 409);
  if (cohort) await assertBudget(cohort, estimateCents(platform, Math.min(DEFAULT_SESSION_HOURS(), hours), 1));
  return insertAndQueue(actor, { lab, platform, owner: actor.id, cohort, enrollmentId, hours, units: 1, labels: { [learnerLabel(actor.id)]: actor.id } }, deps);
}

/**
 * An instructor starts labs for a class: every lab it has, or just `only`. Shared EC2 labs get one box for everyone; other platforms get one lab per learner.
 * GPU labs are not started here: they are one rented machine for the whole class, started from the GPU instances page.
 */
export async function launchCohort(actor: Actor, cohortId: string, deps?: Deps, only?: string): Promise<{ queued: number; skipped: number }> {
  const cohort = await queryFirst<Cohort>('SELECT * FROM cohorts WHERE id = ?', [cohortId]);
  if (!cohort || !(await ownsCohort(actor, cohortId))) throw notFound();
  activeWindow(cohort, nowMs(deps));
  const all = await cohortLabs(cohortId);
  if (only === GPU_LAB) throw new ServiceError('GPU labs are started from the GPU instances page, for the whole cohort at once.', 400);
  if (only && !all.some(l => l.slug === only)) throw new ServiceError('That lab is not part of this cohort.', 400);
  const todoLabs = all.filter(l => (only ? l.slug === only : l.slug !== GPU_LAB));
  if (todoLabs.length === 0) throw new ServiceError('This cohort only has GPU labs. Start them from the GPU instances page.', 400);
  const enrolled = await query<{ id: string; learner_id: string | null }>('SELECT id, learner_id FROM enrollments WHERE cohort_id = ? ORDER BY learner_email', [cohortId]);
  let queued = 0, skipped = 0;
  for (const cl of todoLabs) {
    const lab = await getLab(cl.slug);
    const live = new Set((await query<{ enrollment_id: string | null }>('SELECT enrollment_id FROM instances WHERE cohort_id = ? AND lab_slug = ? AND status IN ' + inLive, [cohortId, cl.slug])).map(r => r.enrollment_id));
    let n = 0;
    if (cl.platform === 'ec2') {
      const sharedLive = await queryFirst('SELECT id FROM instances WHERE cohort_id = ? AND lab_slug = ? AND enrollment_id IS NULL AND status IN ' + inLive, [cohortId, cl.slug]);
      if (!sharedLive && enrolled.length > 0) {
        await assertBudget(cohort, estimateCents('ec2', Math.min(DEFAULT_SESSION_HOURS(), cohort.max_hours_per_session), 1));
        await insertAndQueue(actor, { lab, platform: 'ec2', owner: null, cohort, enrollmentId: null, hours: cohort.max_hours_per_session, units: 1,
          labels: Object.fromEntries(enrolled.map(e => [enrollmentLabel(e.id), e.learner_id])) }, deps);
        n = enrolled.length;
      }
    } else {
      for (const e of enrolled.filter(x => !live.has(x.id))) {
        await assertBudget(cohort, estimateCents(cl.platform, Math.min(DEFAULT_SESSION_HOURS(), cohort.max_hours_per_session), 1));
        await insertAndQueue(actor, { lab, platform: cl.platform, owner: e.learner_id, cohort, enrollmentId: e.id, hours: cohort.max_hours_per_session, units: 1,
          labels: { [enrollmentLabel(e.id)]: e.learner_id } }, deps);
        n++;
      }
    }
    queued += n; skipped += enrolled.length - n;
  }
  await recordEvent(actor, 'cohort.launch', 'cohort', cohortId, { queued, lab: only ?? null });
  return { queued, skipped };
}

/** Queue a destroy for each instance the actor may manage. Safe to repeat: an open destroy job for the same instance is reused. */
export async function destroyInstances(actor: Actor, ids: string[], deps?: Deps): Promise<{ queued: number; skipped: number }> {
  let queued = 0, skipped = 0;
  for (const id of ids) {
    const inst = await getInstance(id);
    if (!inst || !(await canManageInstance(actor, inst))) throw notFound();
    if (inst.status === 'destroyed') { skipped++; continue; }
    const lab = await getLab(inst.lab_slug).catch(() => null);
    const input = buildDestroyInput(lab ?? { slug: inst.lab_slug, params: [] }, inst.labagent_name, inst.platform);
    const { job, created } = await createJob({ type: 'destroy', input, runner: runnerOf(deps).id, createdBy: actor.id, instanceId: inst.id, cohortId: inst.cohort_id, dedupeKey: `destroy:${inst.id}` }, actor);
    if (created) {
      await recordEvent(actor, 'instance.destroy', 'instance', inst.id, {});
      await dispatchJob(job.id, runnerOf(deps), actor);
      queued++;
    } else skipped++;
  }
  return { queued, skipped };
}

/** Move the console's expiry later, never past the hard cap that labagent set in the cloud at launch. */
export async function extendInstance(actor: Actor, id: string, addHours: number, deps?: Deps): Promise<Instance> {
  const inst = await getInstance(id);
  if (!inst || !(await canManageInstance(actor, inst))) throw notFound();
  if (!Number.isInteger(addHours) || addHours < 1 || addHours > 8) throw new ServiceError('Add 1 to 8 hours.', 400);
  if (inst.lab_slug === GPU_LAB) throw new ServiceError('A GPU session cannot be extended: the cloud deletes the machine at the time you chose. Start a new one.', 409);
  if (!['running', 'idle'].includes(inst.status) || !inst.started_at || !inst.expires_at) throw new ServiceError('Only a running lab can be extended.', 409);
  const hardStop = Date.parse(inst.started_at) + inst.hours * 3600_000;
  const next = Math.max(Date.parse(inst.expires_at), nowMs(deps)) + addHours * 3600_000;
  if (next > hardStop) {
    const room = Math.floor((hardStop - Math.max(Date.parse(inst.expires_at), nowMs(deps))) / 3600_000);
    throw new ServiceError(`This lab can run for ${inst.hours} hours in total. ${room > 0 ? `You can add ${room} more.` : 'There is no time left to add.'}`, 409);
  }
  if (inst.cohort_id) {
    const c = await queryFirst<Cohort>('SELECT * FROM cohorts WHERE id = ?', [inst.cohort_id]);
    if (c) await assertBudget(c, estimateCents(inst.platform, addHours, 1));
  }
  await execute('UPDATE instances SET expires_at = ?, cost_estimate_cents = cost_estimate_cents + ?, updated_at = ? WHERE id = ?',
    [new Date(next).toISOString(), estimateCents(inst.platform, addHours, 1), new Date(nowMs(deps)).toISOString(), id]);
  await recordEvent(actor, 'instance.extend', 'instance', id, { hours: addHours });
  return (await getInstance(id))!;
}

/**
 * New password for a learner. Web IDE passwords are set when the lab starts, so this destroys the lab (keeping the learner's files)
 * and starts it again. The relaunch is queued when the destroy finishes.
 */
export async function resetInstance(actor: Actor, id: string, deps?: Deps): Promise<{ queued: boolean }> {
  const inst = await getInstance(id);
  if (!inst || !(await canManageInstance(actor, inst))) throw notFound();
  if (inst.status === 'destroyed') throw new ServiceError('This lab is already destroyed.', 409);
  if (inst.lab_slug === GPU_LAB) throw new ServiceError('A GPU session cannot be reset. Destroy it and start a new one.', 409);
  const lab = await getLab(inst.lab_slug);
  const launch = (await query<{ input: string }>("SELECT input FROM jobs WHERE instance_id = ? AND type='launch' ORDER BY created_at DESC LIMIT 1", [id]))[0];
  if (!launch) throw new ServiceError('No launch record for this lab.', 409);
  const relaunch = JSON.parse(launch.input);
  const destroy = buildDestroyInput(lab, inst.labagent_name, inst.platform);
  if (lab.params.some(p => p.name === 'keep_work')) (destroy.params as Record<string, unknown>).keep_work = true;
  const { job, created } = await createJob({ type: 'destroy', input: { ...destroy, meta: { relaunch } }, runner: runnerOf(deps).id, createdBy: actor.id,
    instanceId: id, cohortId: inst.cohort_id, dedupeKey: `destroy:${id}` }, actor);
  if (created) {
    await recordEvent(actor, 'instance.reset', 'instance', id, {});
    await dispatchJob(job.id, runnerOf(deps), actor);
  }
  return { queued: created };
}

/** End a cohort: destroy every lab it still has and close it. */
export async function offboardCohort(actor: Actor, cohortId: string, deps?: Deps): Promise<{ queued: number; skipped: number }> {
  if (!(await ownsCohort(actor, cohortId))) throw notFound();
  const ids = (await query<{ id: string }>("SELECT id FROM instances WHERE cohort_id = ? AND status != 'destroyed'", [cohortId])).map(r => r.id);
  const r = await destroyInstances(actor, ids, deps);
  await execute("UPDATE cohorts SET status='ended' WHERE id = ?", [cohortId]);
  await recordEvent(actor, 'cohort.offboard', 'cohort', cohortId, r);
  return r;
}

export interface MyInstance extends Instance { lab_title: string; destroying: boolean; last_job_id: string | null; last_job_status: string | null }

/** What the actor can see, newest first. Learners see their own and those in their enrollments; instructors add their cohorts. */
export async function listInstances(actor: Actor, opts: { cohortId?: string; includeDestroyed?: boolean } = {}): Promise<MyInstance[]> {
  const where: string[] = [], params: unknown[] = [];
  if (!opts.includeDestroyed) where.push("i.status != 'destroyed'");
  if (opts.cohortId) { where.push('i.cohort_id = ?'); params.push(opts.cohortId); }
  if (actor.cRole === 'learner') {
    where.push('(i.owner_id = ? OR (i.cohort_id IS NOT NULL AND i.enrollment_id IS NULL AND i.cohort_id IN (SELECT cohort_id FROM enrollments WHERE learner_id = ?)))');
    params.push(actor.id, actor.id);
  } else if (actor.cRole === 'instructor') {
    where.push('(i.owner_id = ? OR i.cohort_id IN (SELECT id FROM cohorts WHERE instructor_id = ?))');
    params.push(actor.id, actor.id);
  }
  return query<MyInstance>(
    `SELECT i.*, l.title AS lab_title,
       EXISTS (SELECT 1 FROM jobs j WHERE j.instance_id = i.id AND j.type='destroy' AND j.status IN ('queued','submitted','running')) AS destroying,
       (SELECT j.id FROM jobs j WHERE j.instance_id = i.id ORDER BY j.created_at DESC LIMIT 1) AS last_job_id,
       (SELECT j.status FROM jobs j WHERE j.instance_id = i.id ORDER BY j.created_at DESC LIMIT 1) AS last_job_status
     FROM instances i JOIN labs l ON l.slug = i.lab_slug
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.created_at DESC`, params);
}

/** A learner's own sign-in details for an instance: their credential id and their own URL (a shared box has one URL per learner). */
export async function learnerAccess(instanceId: string, who: { learnerId?: string | null; enrollmentId?: string | null }): Promise<{ credentialId: string | null; url: string | null }> {
  const row = await queryFirst<{ id: string; url: string | null }>(
    'SELECT id, url FROM credentials WHERE instance_id = ? AND ((? IS NOT NULL AND learner_id = ?) OR (? IS NOT NULL AND learner_label = ?)) LIMIT 1',
    [instanceId, who.learnerId ?? null, who.learnerId ?? null, who.enrollmentId ? enrollmentLabel(who.enrollmentId) : null, who.enrollmentId ? enrollmentLabel(who.enrollmentId) : null]);
  return { credentialId: row?.id ?? null, url: row?.url ?? null };
}

export { canViewInstance };
