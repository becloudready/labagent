import { executeMany, query, queryFirst } from '@/lib/db';
import { recordEvent } from '@/lib/events';
import { ownsCohort, type Actor } from '@/lib/permissions';
import type { Cohort } from '@/lib/types';
import { generateId, nowIso } from '@/lib/utils';
import { notFound, ServiceError } from './errors';
import { cohortState, MAX_LEARNERS, parseEmails } from './cohorts';
import { nowMs, type Deps } from './context';
import { destroyInstances } from './instances';
import { slotHolders, withdrawLogins } from './gpu-slots';

/**
 * Who is in a class, and what they hold: `own_lab` is true while a lab that is theirs alone (their own machine) is not destroyed, `slot` is the GPU slot
 * they were given, and `opened` is when they last fetched its login.
 */
export interface RosterRow {
  enrollment_id: string; email: string; name: string | null; signed_in: boolean;
  own_lab: boolean; slot: string | null; opened_at: string | null;
}

async function ownedCohort(actor: Actor, cohortId: string): Promise<Cohort> {
  if (!(await ownsCohort(actor, cohortId))) throw notFound();
  const c = await queryFirst<Cohort>('SELECT * FROM cohorts WHERE id = ?', [cohortId]);
  if (!c) throw notFound();
  return c;
}

export async function cohortRoster(actor: Actor, cohortId: string): Promise<RosterRow[]> {
  await ownedCohort(actor, cohortId);
  const rows = await query<{ id: string; learner_email: string; learner_id: string | null; name: string | null }>(
    'SELECT e.id, e.learner_email, e.learner_id, u.name FROM enrollments e LEFT JOIN users u ON u.id = e.learner_id WHERE e.cohort_id = ? ORDER BY e.learner_email', [cohortId]);
  const own = new Set((await query<{ enrollment_id: string }>("SELECT DISTINCT enrollment_id FROM instances WHERE cohort_id = ? AND enrollment_id IS NOT NULL AND status != 'destroyed'", [cohortId])).map(r => r.enrollment_id));
  const held = await slotHolders(cohortId);
  return rows.map(r => ({ enrollment_id: r.id, email: r.learner_email, name: r.name, signed_in: !!r.learner_id,
    own_lab: own.has(r.id), slot: held.get(r.id)?.slot ?? null, opened_at: held.get(r.id)?.openedAt ?? null }));
}

export interface AddResult { added: string[]; already: string[]; total: number }

/** Enrol more learners in a class that exists: a pasted list or a CSV, the same format as when the class is created. Safe to repeat. */
export async function addLearners(actor: Actor, cohortId: string, text: string, deps?: Deps): Promise<AddResult> {
  const cohort = await ownedCohort(actor, cohortId);
  if (cohortState(cohort, nowMs(deps)) === 'ended') throw new ServiceError('This cohort has ended. Create a new cohort instead.', 409);
  const { emails, invalid } = parseEmails(typeof text === 'string' ? text : '');
  if (invalid.length) throw new ServiceError(`These are not valid emails: ${invalid.slice(0, 5).join(', ')}`);
  if (emails.length === 0) throw new ServiceError('Enter at least one email address.');
  const have = new Set((await query<{ learner_email: string }>('SELECT learner_email FROM enrollments WHERE cohort_id = ?', [cohortId])).map(r => r.learner_email.toLowerCase()));
  const added = emails.filter(e => !have.has(e)), already = emails.filter(e => have.has(e));
  if (have.size + added.length > MAX_LEARNERS) throw new ServiceError(`A cohort can have up to ${MAX_LEARNERS} learners.`);
  const now = nowIso();
  await executeMany(added.map(email => ({
    sql: 'INSERT INTO enrollments (id, cohort_id, learner_email, learner_id, created_at) VALUES (?,?,?,(SELECT id FROM users WHERE lower(email) = ?),?)',
    params: [generateId(), cohortId, email, email, now] })));
  if (added.length) await recordEvent(actor, 'cohort.learners.add', 'cohort', cohortId, { added: added.length });
  return { added, already, total: have.size + added.length };
}

export interface RemoveResult {
  /** Emails taken out of the class. */ removed: string[];
  /** Emails that stay for now: a lab of their own is still running, so it is being destroyed. Remove them again once it is gone. */ waiting: string[];
  /** GPU slots given back to the pool, and slots retired because the person had opened them. */ freed: number; retired: number;
}

/**
 * Take learners out of a class, however many at once. A learner's GPU slot or other shared login is withdrawn, but the shared machine is left running:
 * destroy it when you choose, on the GPU instances page. A slot the person opened is retired rather than reused, because its login still works on the machine.
 * A learner with a machine of their own (not a shared one) stays in the list while it is destroyed, so no machine is left behind that nobody manages:
 * the destroy is queued here and they can be removed a minute later. Their finished labs stay in the history and the spend of the class.
 */
export async function removeLearners(actor: Actor, cohortId: string, enrollmentIds: string[], deps?: Deps): Promise<RemoveResult> {
  await ownedCohort(actor, cohortId);
  const ids = [...new Set(enrollmentIds.filter(x => typeof x === 'string' && x))];
  if (ids.length === 0) throw new ServiceError('Choose who to remove.');
  if (ids.length > MAX_LEARNERS) throw new ServiceError(`Remove up to ${MAX_LEARNERS} learners at a time.`);
  const marks = ids.map(() => '?').join(',');
  const rows = await query<{ id: string; learner_email: string; learner_id: string | null }>(`SELECT id, learner_email, learner_id FROM enrollments WHERE cohort_id = ? AND id IN (${marks})`, [cohortId, ...ids]);
  if (rows.length === 0) throw notFound();
  const own = await query<{ id: string; enrollment_id: string }>(`SELECT id, enrollment_id FROM instances WHERE enrollment_id IN (${rows.map(() => '?').join(',')}) AND status != 'destroyed'`, rows.map(r => r.id));
  if (own.length) await destroyInstances(actor, own.map(i => i.id), deps);
  const stuck = new Set(own.map(i => i.enrollment_id));

  const removed: string[] = [], waiting: string[] = [];
  const stmts: { sql: string; params: unknown[] }[] = [];
  let freed = 0, retired = 0;
  for (const e of rows) {
    if (stuck.has(e.id)) { waiting.push(e.learner_email); continue; }
    const w = await withdrawLogins(cohortId, e);
    stmts.push(...w.stmts); freed += w.freed; retired += w.retired;
    stmts.push({ sql: 'UPDATE instances SET enrollment_id = NULL WHERE enrollment_id = ?', params: [e.id] });      // only destroyed rows are left; they keep their owner and cost
    stmts.push({ sql: 'DELETE FROM enrollments WHERE id = ?', params: [e.id] });
    removed.push(e.learner_email);
  }
  if (stmts.length) await executeMany(stmts);
  await recordEvent(actor, 'cohort.learners.remove', 'cohort', cohortId, { removed: removed.length, waiting: waiting.length, freed, retired });
  const byEmail = new Intl.Collator('en').compare;
  return { removed: removed.sort(byEmail), waiting: waiting.sort(byEmail), freed, retired };        // the database gives rows in no promised order; the answer should not depend on it
}

/** One learner: the same as removing them in a batch of one. Refused (409) while a lab of their own is still being destroyed. */
export async function removeLearner(actor: Actor, cohortId: string, enrollmentId: string, deps?: Deps): Promise<{ removed: string }> {
  const r = await removeLearners(actor, cohortId, [enrollmentId], deps);
  if (r.waiting.length) throw new ServiceError(`${r.waiting[0]} has a lab of their own running. It is being destroyed now: remove them again in a minute.`, 409);
  return { removed: r.removed[0] };
}
