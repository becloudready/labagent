import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, query, queryFirst } from '@/lib/db';
import { addInstance, freshDb, seedBasics, NOW } from './helpers/db';
import { syncLabs } from '@/lib/labs-sync';
import { enrollmentLabel } from '@/lib/jobs/build';
import { createCohort, listCohorts, MAX_LEARNERS } from '@/lib/services/cohorts';
import { launchCohort, launchSelf } from '@/lib/services/instances';
import { addLearners, cohortRoster, removeLearner, removeLearners } from '@/lib/services/roster';
import type { ServiceError } from '@/lib/services/errors';
import type { Actor } from '@/lib/permissions';
import type { Runner } from '@/lib/runners/types';

const ins = (id = 'i1'): Actor => ({ id, email: `${id}@example.com`, cRole: 'instructor' });
const adm = (): Actor => ({ id: 'a1', email: 'a@example.com', cRole: 'admin' });
const lrn = (id = 'l1'): Actor => ({ id, email: `${id === 'l1' ? 'l' : id}@example.com`, cRole: 'learner' });
const code = (p: Promise<unknown>) => p.then(() => 0, (e: ServiceError) => e.status);
const env = { ...process.env };
const CLOCK = Date.parse('2026-10-24T12:00:00Z');

function deps() {
  const runner: Runner = { id: 'local', submit: vi.fn(async (id: string) => ({ runId: `r-${id}` })) };
  return { runner, now: () => CLOCK };
}

const params = (names: string[]) => names.map(name => ({ name, default: null, help: '', required: false }));
const ide = { id: 'rag-ide', title: 'IDE', summary: 's', platforms: ['local', 'ec2', 'modal'], cost_tier: 'metered', params: params(['platform', 'hours', 'learners', 'show_passwords', 'image', 'profile']) };
const WHEN = { startsAt: '2026-10-20T00:00:00Z', endsAt: '2026-10-30T00:00:00Z', budgetDollars: 100, maxHours: 4 };
const mk = (learners = 'l@example.com', who = ins()) => createCohort(who, { name: 'Fall', labs: [{ lab: 'rag-ide', platform: 'local' }], ...WHEN, learners });
const emails = async (id: string) => (await cohortRoster(adm(), id)).map(r => r.email);

beforeEach(async () => {
  await freshDb(); await seedBasics();
  await syncLabs(JSON.stringify({ packs: [ide] }));
  process.env.CREDENTIALS_PUBLIC_KEY = 'test-public-key';
});
afterEach(() => { process.env = { ...env }; });

describe('adding learners to a cohort that exists', () => {
  it('enrols new emails, skips the ones already in, and links people who have signed in before', async () => {
    const c = await mk('l@example.com');
    const r = await addLearners(ins(), c.id, 'L@Example.com, l2@example.com\nnew.person@example.com;', deps());
    expect(r).toEqual({ added: ['l2@example.com', 'new.person@example.com'], already: ['l@example.com'], total: 3 });
    expect(await emails(c.id)).toEqual(['l2@example.com', 'l@example.com', 'new.person@example.com']);
    const rows = await query<{ learner_email: string; learner_id: string | null }>('SELECT learner_email, learner_id FROM enrollments WHERE cohort_id = ? ORDER BY learner_email', [c.id]);
    expect(rows).toEqual([{ learner_email: 'l2@example.com', learner_id: 'l2' }, { learner_email: 'l@example.com', learner_id: 'l1' }, { learner_email: 'new.person@example.com', learner_id: null }]);
    expect((await listCohorts(ins())).find(x => x.id === c.id)!.learners).toBe(3);
  });
  it('is safe to repeat and records one event per change', async () => {
    const c = await mk('');
    await addLearners(ins(), c.id, 'a@x.test', deps());
    expect((await addLearners(ins(), c.id, 'a@x.test', deps())).added).toEqual([]);
    expect(await query("SELECT id FROM events WHERE action = 'cohort.learners.add'")).toHaveLength(1);
  });
  it('refuses a bad list, an empty list, a cohort that has ended and too many learners', async () => {
    const c = await mk('');
    expect(await code(addLearners(ins(), c.id, 'ok@x.test, bob@', deps()))).toBe(400);
    expect(await code(addLearners(ins(), c.id, '  \n ', deps()))).toBe(400);
    expect(await code(addLearners(ins(), c.id, 'late@x.test', { now: () => Date.parse('2026-11-01T00:00:00Z') }))).toBe(409);
    expect(await emails(c.id)).toEqual([]);
    const many = Array.from({ length: MAX_LEARNERS }, (_, i) => `p${i}@x.test`).join('\n');
    await addLearners(ins(), c.id, many, deps());
    expect(await code(addLearners(ins(), c.id, 'one.more@x.test', deps()))).toBe(400);
    expect((await addLearners(ins(), c.id, 'p1@x.test', deps())).added).toEqual([]);                  // someone already in does not count against the cap
  });
  it('is for the cohort\'s own instructor or an admin, never a learner or another instructor', async () => {
    const c = await mk('');
    expect(await code(addLearners(ins('i2'), c.id, 'a@x.test', deps()))).toBe(404);
    expect(await code(addLearners(lrn(), c.id, 'a@x.test', deps()))).toBe(404);
    expect(await code(cohortRoster(ins('i2'), c.id))).toBe(404);
    expect(await code(addLearners(adm(), c.id, 'a@x.test', deps()))).toBe(0);
  });
  it('lets the new learner start the labs of the cohort, and Launch all covers only the people who have none', async () => {
    const c = await mk('l@example.com');
    expect(await launchCohort(ins(), c.id, deps())).toEqual({ queued: 1, skipped: 0 });
    await addLearners(ins(), c.id, 'l2@example.com', deps());
    expect(await launchCohort(ins(), c.id, deps())).toEqual({ queued: 1, skipped: 1 });
    const owners = await query<{ owner_id: string }>('SELECT owner_id FROM instances WHERE cohort_id = ? ORDER BY owner_id', [c.id]);
    expect(owners.map(o => o.owner_id)).toEqual(['l1', 'l2']);
  });
  it('lets a learner who signs in later open the cohort they were put in before', async () => {
    const c = await mk('');
    await addLearners(ins(), c.id, 'new.person@example.com', deps());
    await execute("INSERT INTO users (id,email,name,launchpad_role,role,first_seen_at,last_seen_at) VALUES ('n1','new.person@example.com','n','learner','learner',?,?)", [NOW, NOW]);
    const { ensureUser } = await import('@/lib/users');
    await ensureUser({ id: 'n1', email: 'new.person@example.com', role: 'learner', first_name: 'N', last_name: '' } as Parameters<typeof ensureUser>[0]);
    const inst = await launchSelf(lrn('n1'), { lab: 'rag-ide', cohortId: c.id }, deps());
    expect(inst.cohort_id).toBe(c.id);
  });
});

describe('removing a learner from a cohort', () => {
  const idOf = async (cohortId: string, email: string) => (await queryFirst<{ id: string }>('SELECT id FROM enrollments WHERE cohort_id = ? AND learner_email = ?', [cohortId, email]))!.id;

  it('takes out a learner who has nothing running, and they can no longer start the cohort lab', async () => {
    const c = await mk('l@example.com\nl2@example.com');
    expect(await removeLearner(ins(), c.id, await idOf(c.id, 'l@example.com'))).toEqual({ removed: 'l@example.com' });
    expect(await emails(c.id)).toEqual(['l2@example.com']);
    expect(await code(launchSelf(lrn(), { lab: 'rag-ide', cohortId: c.id }, deps()))).not.toBe(0);
    expect(await query("SELECT id FROM events WHERE action = 'cohort.learners.remove'")).toHaveLength(1);
  });
  it('keeps a learner whose own lab is running while it is destroyed, then removes them, keeping the lab in the history and the spend', async () => {
    const c = await mk('l@example.com\nl2@example.com');
    await launchCohort(ins(), c.id, deps());
    const e = await idOf(c.id, 'l@example.com'), e2 = await idOf(c.id, 'l2@example.com');
    expect((await cohortRoster(ins(), c.id)).map(r => r.own_lab)).toEqual([true, true]);
    const first = await removeLearners(ins(), c.id, [e, e2], deps());
    expect(first).toMatchObject({ removed: [], waiting: ['l@example.com', 'l2@example.com'] });
    expect(await query("SELECT id FROM jobs WHERE type = 'destroy'")).toHaveLength(2);          // the machines are being destroyed, nothing is left running unmanaged
    expect(await code(removeLearner(ins(), c.id, e, deps()))).toBe(409);
    expect(await emails(c.id)).toEqual(['l2@example.com', 'l@example.com'].sort());
    await execute("UPDATE instances SET status = 'destroyed', cost_estimate_cents = 120 WHERE cohort_id = ?", [c.id]);          // the destroy jobs finished
    expect((await cohortRoster(ins(), c.id)).map(r => r.own_lab)).toEqual([false, false]);
    expect(await removeLearners(ins(), c.id, [e, e2], deps())).toMatchObject({ removed: ['l@example.com', 'l2@example.com'], waiting: [] });
    expect(await emails(c.id)).toEqual([]);
    expect(await query('SELECT owner_id, enrollment_id, cost_estimate_cents FROM instances WHERE cohort_id = ? ORDER BY owner_id', [c.id])).toEqual([
      { owner_id: 'l1', enrollment_id: null, cost_estimate_cents: 120 }, { owner_id: 'l2', enrollment_id: null, cost_estimate_cents: 120 }]);
    expect((await listCohorts(ins())).find(x => x.id === c.id)!.spent_cents).toBe(240);
  });
  it('removes several learners at once, leaves a shared box running, and withdraws their login on it', async () => {
    const c = await mk('l@example.com\nnew.person@example.com\nkeep@example.com');
    await addInstance('shared1', null, c.id, 'running');
    for (const [email, learnerId] of [['l@example.com', 'l1'], ['new.person@example.com', null]] as const) {
      const e = await idOf(c.id, email);
      await execute("INSERT INTO credentials (id, instance_id, learner_label, learner_id, url, kind, ciphertext, created_at) VALUES (?,?,?,?,?,?,?,?)",
        [`cred-${e}`, 'shared1', enrollmentLabel(e), learnerId, 'https://h/x', 'ide_password', 'ct', NOW]);
    }
    const ids = [await idOf(c.id, 'l@example.com'), await idOf(c.id, 'new.person@example.com'), 'not-in-this-class', await idOf(c.id, 'l@example.com')];
    const r = await removeLearners(ins(), c.id, ids, deps());
    expect(r).toEqual({ removed: ['l@example.com', 'new.person@example.com'], waiting: [], freed: 0, retired: 0 });
    expect(await emails(c.id)).toEqual(['keep@example.com']);
    expect(await queryFirst("SELECT status FROM instances WHERE id = 'shared1'")).toEqual({ status: 'running' });             // the machine is left to the instructor
    expect(await query('SELECT learner_id, learner_label FROM credentials ORDER BY id')).toEqual([
      { learner_id: null, learner_label: expect.stringMatching(/^removed:/) }, { learner_id: null, learner_label: expect.stringMatching(/^removed:/) }]);
    expect(await query("SELECT id FROM events WHERE action = 'cohort.learners.remove'")).toHaveLength(1);                    // one entry for the batch
    expect(await code(removeLearners(ins(), c.id, [], deps()))).toBe(400);
    expect(await code(removeLearners(ins(), c.id, ['nope'], deps()))).toBe(404);
  });
  it('only removes from the cohort it was asked about, and only for its instructor or an admin', async () => {
    const a = await mk('l@example.com'), b = await mk('l@example.com');
    const eb = await idOf(b.id, 'l@example.com');
    expect(await code(removeLearner(ins(), a.id, eb, deps()))).toBe(404);                      // an enrollment of another class
    expect(await code(removeLearner(ins('i2'), b.id, eb))).toBe(404);
    expect(await code(removeLearner(lrn(), b.id, eb))).toBe(404);
    expect(await code(removeLearner(ins(), a.id, 'nope'))).toBe(404);
    expect(await emails(b.id)).toEqual(['l@example.com']);
    expect(await code(removeLearner(adm(), b.id, eb))).toBe(0);
  });
});
