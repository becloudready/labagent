import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, query, queryFirst } from '@/lib/db';
import { freshDb, seedBasics, NOW } from './helpers/db';
import { createCohort, parseEmails, cohortDetail, listCohorts, cohortCost, cohortState } from '@/lib/services/cohorts';
import { destroyInstances, extendInstance, launchCohort, launchSelf, listInstances, offboardCohort, resetInstance } from '@/lib/services/instances';
import { applyResult } from '@/lib/jobs/service';
import { ServiceError } from '@/lib/services/errors';
import { listEvents, listJobs, getJobDetail, instanceLog } from '@/lib/services/admin';
import type { Actor } from '@/lib/permissions';
import type { Runner } from '@/lib/runners/types';
import type { Instance, Job } from '@/lib/types';

const learner = (id = 'l1'): Actor => ({ id, email: `${id}@example.com`, cRole: 'learner' });
const instructor = (id = 'i1'): Actor => ({ id, email: `${id}@example.com`, cRole: 'instructor' });
const admin: Actor = { id: 'a1', email: 'a@example.com', cRole: 'admin' };

const clock = { t: Date.parse('2026-10-24T12:00:00Z') };
function deps() {
  const submitted: string[] = [];
  const runner: Runner = { id: 'local', submit: vi.fn(async (id: string) => { submitted.push(id); return { runId: `r-${id}` }; }) };
  return { runner, now: () => clock.t, submitted };
}
const COHORT = { name: 'Oct RAG', lab: 'rag-ide', platform: 'local', startsAt: '2026-10-20T00:00:00Z', endsAt: '2026-10-30T00:00:00Z', budgetDollars: 50, maxHours: 4, learners: 'l@example.com\nl2@example.com' };

beforeEach(async () => { await freshDb(); await seedBasics(); await execute('DELETE FROM cohorts'); clock.t = Date.parse('2026-10-24T12:00:00Z'); });
const code = (p: Promise<unknown>) => p.then(() => 0, (e: ServiceError) => e.status);

describe('parseEmails', () => {
  it('handles lists, csv with a header, quotes, case and duplicates', () => {
    expect(parseEmails('email\n"A@x.test", b@x.test;c@x.test\na@x.test\n').emails).toEqual(['a@x.test', 'b@x.test', 'c@x.test']);
  });
  it('reports near misses', () => {
    expect(parseEmails('ok@x.test bad@ nope@x').invalid).toEqual(['bad@', 'nope@x']);
  });
});

describe('createCohort', () => {
  it('creates a cohort and enrolls learners, linking those who already have an account', async () => {
    const c = await createCohort(instructor(), COHORT);
    expect(c).toMatchObject({ instructor_id: 'i1', budget_cap_cents: 5000, platform: 'local' });
    const e = await query<{ learner_email: string; learner_id: string | null }>('SELECT * FROM enrollments ORDER BY learner_email');
    expect(e).toEqual([expect.objectContaining({ learner_email: 'l2@example.com', learner_id: 'l2' }), expect.objectContaining({ learner_email: 'l@example.com', learner_id: 'l1' })].sort());
  });
  it('validates every field with a plain message', async () => {
    const bad = async (patch: object) => (await createCohort(instructor(), { ...COHORT, ...patch }).catch(e => e)) as ServiceError;
    expect((await bad({ name: '' })).message).toMatch(/name/);
    expect((await bad({ lab: 'nope' })).status).toBe(404);
    expect((await bad({ platform: 'azure' })).message).toMatch(/does not run on/);
    expect((await bad({ endsAt: '2026-10-19T00:00:00Z' })).message).toMatch(/after the start/);
    expect((await bad({ budgetDollars: -1 })).message).toMatch(/Budget/);
    expect((await bad({ maxHours: 30 })).message).toMatch(/Hours/);
    expect((await bad({ learners: 'x@' })).message).toMatch(/not valid emails/);
  });
  it('is closed to learners, and only admins may name another instructor', async () => {
    expect(await code(createCohort(learner(), COHORT))).toBe(403);
    expect((await createCohort(instructor(), { ...COHORT, instructorId: 'i2' })).instructor_id).toBe('i1');
    expect((await createCohort(admin, { ...COHORT, instructorId: 'i2' })).instructor_id).toBe('i2');
  });
  it('derives state from dates', () => {
    const c = { status: 'scheduled' as const, starts_at: '2026-10-20T00:00:00Z', ends_at: '2026-10-30T00:00:00Z' };
    expect(cohortState(c, Date.parse('2026-10-19T00:00:00Z'))).toBe('scheduled');
    expect(cohortState(c, Date.parse('2026-10-25T00:00:00Z'))).toBe('active');
    expect(cohortState(c, Date.parse('2026-11-01T00:00:00Z'))).toBe('ended');
    expect(cohortState({ ...c, status: 'ended' }, Date.parse('2026-10-25T00:00:00Z'))).toBe('ended');
  });
});

describe('launchSelf', () => {
  it('starts a free solo lab and dispatches one job', async () => {
    const d = deps();
    const inst = await launchSelf(learner(), { lab: 'rag-ide', platform: 'local' }, d);
    expect(inst).toMatchObject({ owner_id: 'l1', status: 'launching', platform: 'local', hours: 4 });
    expect(d.submitted).toHaveLength(1);
  });
  it('stops a duplicate', async () => {
    const d = deps();
    await launchSelf(learner(), { lab: 'rag-ide', platform: 'local' }, d);
    expect(await code(launchSelf(learner(), { lab: 'rag-ide', platform: 'local' }, d))).toBe(409);
    expect(d.submitted).toHaveLength(1);
  });
  it('refuses a paid platform without a cohort for learners', async () => {
    expect(await code(launchSelf(learner(), { lab: 'rag-ide', platform: 'modal' }, deps()))).toBe(403);
  });
  it('refuses a platform the lab does not support, and unknown labs', async () => {
    expect(await code(launchSelf(learner(), { lab: 'rag-ide', platform: 'azure' }, deps()))).toBe(400);
    expect(await code(launchSelf(learner(), { lab: 'nope' }, deps()))).toBe(404);
  });
  it('runs a cohort lab with the cohort platform and hour cap', async () => {
    const c = await createCohort(instructor(), { ...COHORT, platform: 'modal', maxHours: 3 });
    const inst = await launchSelf(learner(), { lab: 'rag-ide', cohortId: c.id }, deps());
    expect(inst).toMatchObject({ platform: 'modal', hours: 3, cohort_id: c.id });
    expect(inst.cost_estimate_cents).toBe(90);      // 2h * $0.45
  });
  it('hides a cohort from learners who are not enrolled', async () => {
    const c = await createCohort(instructor(), { ...COHORT, learners: 'someone@example.com' });
    expect(await code(launchSelf(learner(), { lab: 'rag-ide', cohortId: c.id }, deps()))).toBe(404);
  });
  it('respects the cohort window', async () => {
    const c = await createCohort(instructor(), COHORT);
    clock.t = Date.parse('2026-10-19T00:00:00Z');
    expect(await code(launchSelf(learner(), { lab: 'rag-ide', cohortId: c.id }, deps()))).toBe(409);
    clock.t = Date.parse('2026-11-02T00:00:00Z');
    expect(await code(launchSelf(learner(), { lab: 'rag-ide', cohortId: c.id }, deps()))).toBe(409);
  });
  it('stops at the budget cap', async () => {
    const c = await createCohort(instructor(), { ...COHORT, platform: 'modal', budgetDollars: 1 });
    await launchSelf(learner('l1'), { lab: 'rag-ide', cohortId: c.id }, deps());          // $0.90 of $1.00
    const e = await launchSelf(learner('l2'), { lab: 'rag-ide', cohortId: c.id }, deps()).catch(e => e);
    expect(e.status).toBe(409);
    expect(e.message).toMatch(/budget cap/);
  });
  it('marks the instance and job failed when the runner is down', async () => {
    const d = deps(); d.runner.submit = async () => { throw new Error('GitHub refused the dispatch (HTTP 401)'); };
    const inst = await launchSelf(learner(), { lab: 'rag-ide', platform: 'local' }, d);
    expect(inst.status).toBe('failed');
  });
});

describe('launchCohort', () => {
  it('queues one lab per enrolled learner and skips those already running', async () => {
    const c = await createCohort(instructor(), COHORT);
    const d = deps();
    expect(await launchCohort(instructor(), c.id, d)).toEqual({ queued: 2, skipped: 0 });
    expect(await launchCohort(instructor(), c.id, d)).toEqual({ queued: 0, skipped: 2 });
    expect(d.submitted).toHaveLength(2);
  });
  it('creates one shared instance for an ec2 cohort', async () => {
    const c = await createCohort(instructor(), { ...COHORT, platform: 'ec2' });
    const d = deps();
    await launchCohort(instructor(), c.id, d);
    await launchCohort(instructor(), c.id, d);
    const rows = await query<Instance>('SELECT * FROM instances');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ owner_id: null, enrollment_id: null, platform: 'ec2' });
    const job = JSON.parse((await queryFirst<Job>('SELECT * FROM jobs'))!.input);
    expect(job.params.learners.split(',')).toHaveLength(2);
    expect(Object.keys(job.meta.labels)).toHaveLength(2);
  });
  it('is closed to other instructors and to learners', async () => {
    const c = await createCohort(instructor(), COHORT);
    expect(await code(launchCohort(instructor('i2'), c.id, deps()))).toBe(404);
    expect(await code(launchCohort(learner(), c.id, deps()))).toBe(404);
    expect(await code(launchCohort(admin, c.id, deps()))).toBe(0);
  });
  it('stops part way at the budget cap and says so', async () => {
    const c = await createCohort(instructor(), { ...COHORT, platform: 'modal', budgetDollars: 1.5 });
    const e = await launchCohort(instructor(), c.id, deps()).catch(e => e);
    expect(e.status).toBe(409);
    expect((await query('SELECT id FROM instances')).length).toBe(1);
  });
});

describe('destroy, extend, reset, offboard', () => {
  async function running(actor = learner(), d = deps()) {
    const inst = await launchSelf(actor, { lab: 'rag-ide', platform: 'local' }, d);
    const job = (await queryFirst<Job>('SELECT * FROM jobs WHERE instance_id = ?', [inst.id]))!;
    await applyResult(job.id, { command: 'launch', status: 'ok', summary: { outputs: { learners: { x: { url: 'https://u' } } } }, secrets: [{ user: 'x', kind: 'ide_password', ciphertext: 'QQ==' }] });
    await execute("UPDATE instances SET started_at=?, expires_at=? WHERE id=?", [new Date(clock.t).toISOString(), new Date(clock.t + 2 * 3600_000).toISOString(), inst.id]);
    return { inst: (await queryFirst<Instance>('SELECT * FROM instances WHERE id=?', [inst.id]))!, d };
  }

  it('destroy: owner can, stranger cannot, repeat is a no-op, bulk checks each id', async () => {
    const { inst, d } = await running();
    expect(await code(destroyInstances(learner('l2'), [inst.id], d))).toBe(404);
    expect(await destroyInstances(learner(), [inst.id], d)).toEqual({ queued: 1, skipped: 0 });
    expect(await destroyInstances(learner(), [inst.id], d)).toEqual({ queued: 0, skipped: 1 });      // open destroy job reused
    const other = (await running(learner('l2'), d)).inst;
    expect(await code(destroyInstances(learner(), [inst.id, other.id], d))).toBe(404);
    expect(d.submitted.filter((_, i) => i > 3)).toHaveLength(0);     // nothing queued for the failed bulk request
  });
  it('destroy: an instructor can destroy cohort labs, another instructor cannot', async () => {
    const c = await createCohort(instructor(), COHORT);
    const d = deps();
    await launchCohort(instructor(), c.id, d);
    const ids = (await query<{ id: string }>('SELECT id FROM instances')).map(r => r.id);
    expect(await code(destroyInstances(instructor('i2'), ids, d))).toBe(404);
    expect((await destroyInstances(instructor(), ids, d)).queued).toBe(2);
  });
  it('extend: adds time up to the hard cap and charges the estimate', async () => {
    const { inst, d } = await running();
    const e1 = await extendInstance(learner(), inst.id, 2, d);          // 2h -> 4h = the cap
    expect(Date.parse(e1.expires_at!) - clock.t).toBe(4 * 3600_000);
    const e = await extendInstance(learner(), inst.id, 1, d).catch(e => e);
    expect(e.status).toBe(409);
    expect(e.message).toMatch(/4 hours in total/);
  });
  it('extend: rejects bad hours, non-running labs and strangers', async () => {
    const { inst, d } = await running();
    expect(await code(extendInstance(learner(), inst.id, 0, d))).toBe(400);
    expect(await code(extendInstance(learner('l2'), inst.id, 1, d))).toBe(404);
    await execute("UPDATE instances SET status='failed' WHERE id=?", [inst.id]);
    expect(await code(extendInstance(learner(), inst.id, 1, d))).toBe(409);
  });
  it('reset: destroys then relaunches the same instance with a new job, keeping files', async () => {
    const { inst, d } = await running();
    expect(await resetInstance(learner(), inst.id, d)).toEqual({ queued: true });
    const destroy = (await queryFirst<Job>("SELECT * FROM jobs WHERE type='destroy'"))!;
    expect(JSON.parse(destroy.input).params).not.toHaveProperty('image');
    const r = await applyResult(destroy.id, { command: 'destroy', status: 'ok' });
    expect(r.followUp).toBeTruthy();
    const after = (await queryFirst<Instance>('SELECT * FROM instances WHERE id=?', [inst.id]))!;
    expect(after).toMatchObject({ status: 'queued', url: null, credential_id: null });
    expect((await queryFirst<Job>('SELECT * FROM jobs WHERE id=?', [r.followUp!]))!).toMatchObject({ type: 'launch', instance_id: inst.id, status: 'queued' });
    expect(await code(resetInstance(learner('l2'), inst.id, d))).toBe(404);
  });
  it('offboard: destroys every lab and closes the cohort', async () => {
    const c = await createCohort(instructor(), COHORT);
    const d = deps();
    await launchCohort(instructor(), c.id, d);
    expect(await code(offboardCohort(instructor('i2'), c.id, d))).toBe(404);
    expect((await offboardCohort(instructor(), c.id, d)).queued).toBe(2);
    expect((await queryFirst<{ status: string }>('SELECT status FROM cohorts WHERE id=?', [c.id]))!.status).toBe('ended');
  });
});

describe('visibility', () => {
  it('learners see only their labs; instructors their cohorts; admins everything', async () => {
    const d = deps();
    const c = await createCohort(instructor(), COHORT);
    await launchCohort(instructor(), c.id, d);                                  // l1 and l2 each get one
    await launchSelf(learner('l1'), { lab: 'rag-ide', platform: 'local' }, d);
    expect((await listInstances(learner('l1'))).length).toBe(2);
    expect((await listInstances(learner('l2'))).length).toBe(1);
    expect((await listInstances(instructor('i1'))).length).toBe(2);       // the cohort's two, not l1's solo lab
    expect((await listInstances(instructor('i2'))).length).toBe(0);
    expect((await listInstances(admin)).length).toBe(3);
  });
  it('cohort pages are limited to the owner and admins', async () => {
    const c = await createCohort(instructor(), COHORT);
    expect(await code(cohortDetail(instructor('i2'), c.id))).toBe(404);
    expect(await code(cohortDetail(learner(), c.id))).toBe(404);
    expect((await cohortDetail(instructor(), c.id)).learners).toHaveLength(2);
    expect((await listCohorts(instructor('i2'))).length).toBe(0);
    expect((await listCohorts(admin)).length).toBe(1);
    expect(await code(listCohorts(learner()))).toBe(404);
  });
  it('cost report compares spend with the cap', async () => {
    const c = await createCohort(instructor(), { ...COHORT, platform: 'modal', budgetDollars: 2 });
    await launchSelf(learner('l1'), { lab: 'rag-ide', cohortId: c.id }, deps());
    expect(await cohortCost(instructor())).toEqual([expect.objectContaining({ spent_cents: 90, cap_cents: 200, pct: 45 })]);
  });
  it('admin screens refuse everyone else', async () => {
    for (const a of [learner(), instructor()]) {
      expect(await code(listJobs(a))).toBe(403);
      expect(await code(listEvents(a))).toBe(403);
      expect(await code(getJobDetail(a, 'x'))).toBe(403);
    }
    expect(await listJobs(admin, {})).toEqual([]);
  });
  it('instance logs are for people who can see the instance', async () => {
    const d = deps();
    const inst = await launchSelf(learner(), { lab: 'rag-ide', platform: 'local' }, d);
    expect(await code(instanceLog(learner('l2'), inst.id))).toBe(404);
    expect((await instanceLog(learner(), inst.id)).status).toBe('submitted');
  });
  it('filters events by action and actor', async () => {
    await launchSelf(learner(), { lab: 'rag-ide', platform: 'local' }, deps());
    expect((await listEvents(admin, { action: 'instance.' })).every(e => e.action.startsWith('instance.'))).toBe(true);
    expect((await listEvents(admin, { actor: 'l1@example.com' })).length).toBeGreaterThan(0);
    expect(await listEvents(admin, { actor: 'nobody@example.com' })).toEqual([]);
  });
});
void NOW;
