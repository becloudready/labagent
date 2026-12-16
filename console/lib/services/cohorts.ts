import { execute, executeMany, query, queryFirst } from '@/lib/db';
import { recordEvent } from '@/lib/events';
import { ownsCohort, type Actor } from '@/lib/permissions';
import type { Cohort, Instance } from '@/lib/types';
import { generateId, nowIso } from '@/lib/utils';
import { parseEmails } from '@/lib/emails';
import { notFound, ServiceError } from './errors';
import { getLab } from './labs';
import { cohortSpendCents, learnerAccess } from './instances';
import { cohortLabs, MAX_CLASS_LABS, type ClassLab } from './cohort-labs';

export interface CohortInput {
  /** The labs of the class. `lab` and `platform` (one lab) are still accepted. */
  labs?: { lab: string; platform?: string }[];
  name: string; lab?: string; platform?: string; startsAt: string; endsAt: string;
  budgetDollars: number; maxHours: number; learners: string; instructorId?: string; description?: string; departmentId?: string | null;
}

export { parseEmails };
export const MAX_LEARNERS = 500;

export async function createCohort(actor: Actor, input: CohortInput): Promise<Cohort> {
  if (actor.cRole === 'learner') throw new ServiceError('Only instructors can create cohorts.', 403);
  const name = input.name?.trim();
  if (!name || name.length > 80) throw new ServiceError('Give the cohort a name of up to 80 characters.');
  const picks = input.labs?.length ? input.labs : input.lab ? [{ lab: input.lab, platform: input.platform }] : [];
  if (picks.length === 0) throw new ServiceError('Choose at least one lab.');
  if (picks.length > MAX_CLASS_LABS) throw new ServiceError(`A cohort can have up to ${MAX_CLASS_LABS} labs.`);
  const chosen: ClassLab[] = [];
  for (const p of picks) {
    if (chosen.some(c => c.slug === p.lab)) throw new ServiceError('Each lab can be added to a cohort once.');
    const lab = await getLab(p.lab);
    const platform = p.platform || lab.platforms[0];
    if (lab.platforms.length > 0 && !lab.platforms.includes(platform)) throw new ServiceError(`${lab.title} does not run on ${platform}.`);
    chosen.push({ slug: lab.slug, title: lab.title, platform });
  }
  const [first] = chosen;                                  // the first lab is also kept in cohorts.lab_slug and cohorts.platform, for older code
  const s = Date.parse(input.startsAt), e = Date.parse(input.endsAt);
  if (Number.isNaN(s) || Number.isNaN(e)) throw new ServiceError('Enter a start and end date.');
  if (e <= s) throw new ServiceError('The end must be after the start.');
  if (!Number.isFinite(input.budgetDollars) || input.budgetDollars < 0 || input.budgetDollars > 100000) throw new ServiceError('Budget must be between 0 and 100000 dollars.');
  if (!Number.isInteger(input.maxHours) || input.maxHours < 1 || input.maxHours > 24) throw new ServiceError('Hours per session must be 1 to 24.');
  const { emails, invalid } = parseEmails(input.learners ?? '');
  if (invalid.length) throw new ServiceError(`These are not valid emails: ${invalid.slice(0, 5).join(', ')}`);
  if (emails.length > MAX_LEARNERS) throw new ServiceError(`A cohort can have up to ${MAX_LEARNERS} learners.`);
  const dept = input.departmentId || null;
  if (dept && !(await queryFirst('SELECT id FROM departments WHERE id = ?', [dept]))) throw new ServiceError('That department does not exist.');
  const instructorId = actor.cRole === 'admin' && input.instructorId ? input.instructorId : actor.id;
  const id = generateId(), now = nowIso();
  const stmts = [{ sql: `INSERT INTO cohorts (id, name, instructor_id, lab_slug, platform, starts_at, ends_at, budget_cap_cents, max_hours_per_session, status, created_at, description, department_id)
                         VALUES (?,?,?,?,?,?,?,?,?,'scheduled',?,?,?)`,
    params: [id, name, instructorId, first.slug, first.platform, new Date(s).toISOString(), new Date(e).toISOString(), Math.round(input.budgetDollars * 100), input.maxHours, now, input.description?.trim() || null, dept] }];
  chosen.forEach((c, i) => stmts.push({ sql: 'INSERT INTO cohort_labs (cohort_id, lab_slug, platform, position) VALUES (?,?,?,?)', params: [id, c.slug, c.platform, i] }));
  for (const email of emails) {
    stmts.push({ sql: 'INSERT INTO enrollments (id, cohort_id, learner_email, learner_id, created_at) VALUES (?,?,?,(SELECT id FROM users WHERE lower(email) = ?),?)',
      params: [generateId(), id, email, email, now] });
  }
  await executeMany(stmts);
  await recordEvent(actor, 'cohort.create', 'cohort', id, { lab: first.slug, labs: chosen.map(c => c.slug), platform: first.platform, learners: emails.length });
  return (await queryFirst<Cohort>('SELECT * FROM cohorts WHERE id = ?', [id]))!;
}

export type CohortState = 'scheduled' | 'active' | 'ended';
export function cohortState(c: Pick<Cohort, 'status' | 'starts_at' | 'ends_at'>, now = Date.now()): CohortState {
  if (c.status === 'ended' || now > Date.parse(c.ends_at)) return 'ended';
  return now < Date.parse(c.starts_at) ? 'scheduled' : 'active';
}

export interface CohortRow extends Cohort { lab_title: string; labs: ClassLab[]; learners: number; live: number; spent_cents: number; state: CohortState }

export async function listCohorts(actor: Actor): Promise<CohortRow[]> {
  if (actor.cRole === 'learner') throw notFound();
  const rows = await query<Cohort & { lab_title: string; learners: number; live: number; spent_cents: number }>(
    `SELECT c.*, l.title AS lab_title,
       (SELECT COUNT(*) FROM enrollments e WHERE e.cohort_id = c.id) AS learners,
       (SELECT COUNT(*) FROM instances i WHERE i.cohort_id = c.id AND i.status IN ('launching','running','idle')) AS live,
       COALESCE((SELECT SUM(cost_estimate_cents) FROM instances i WHERE i.cohort_id = c.id), 0) AS spent_cents
     FROM cohorts c JOIN labs l ON l.slug = c.lab_slug
     ${actor.cRole === 'admin' ? '' : 'WHERE c.instructor_id = ?'} ORDER BY c.starts_at DESC`, actor.cRole === 'admin' ? [] : [actor.id]);
  return Promise.all(rows.map(async r => {
    const labs = await cohortLabs(r.id);
    return { ...r, labs, lab_title: labs.map(l => l.title).join(', '), state: cohortState(r) };
  }));
}

export interface LearnerRow {
  enrollment_id: string; email: string; learner_id: string | null; name: string | null;
  instance: (Instance & { destroying: boolean }) | null; credential_id: string | null; url: string | null;
}

/** One lab of a class: who has it running, and the shared box if the lab runs one for everybody. */
export interface LabSection { lab: ClassLab; learners: LearnerRow[]; shared: Instance | null }

export async function cohortDetail(actor: Actor, id: string): Promise<{ cohort: CohortRow; learners: LearnerRow[]; shared: Instance | null; sections: LabSection[] }> {
  if (!(await ownsCohort(actor, id))) throw notFound();
  const cohort = (await listCohorts(actor)).find(c => c.id === id);
  if (!cohort) throw notFound();
  const enr = await query<{ id: string; learner_email: string; learner_id: string | null; name: string | null }>(
    'SELECT e.id, e.learner_email, e.learner_id, u.name FROM enrollments e LEFT JOIN users u ON u.id = e.learner_id WHERE e.cohort_id = ? ORDER BY e.learner_email', [id]);
  const insts = await query<Instance & { destroying: number }>(
    `SELECT i.*, EXISTS (SELECT 1 FROM jobs j WHERE j.instance_id = i.id AND j.type='destroy' AND j.status IN ('queued','submitted','running')) AS destroying
     FROM instances i WHERE i.cohort_id = ? AND i.status != 'destroyed' ORDER BY i.created_at DESC`, [id]);
  const sections: LabSection[] = [];
  for (const lab of cohort.labs) {
    const byEnr = new Map<string, Instance & { destroying: boolean }>();
    const sharedAll: Instance[] = [];
    for (const i of insts.filter(x => x.lab_slug === lab.slug)) {
      if (i.enrollment_id) { if (!byEnr.has(i.enrollment_id)) byEnr.set(i.enrollment_id, { ...i, destroying: !!i.destroying }); }
      else sharedAll.push(i);
    }
    const shared: Instance | null = sharedAll[0] ?? null;
    const learners: LearnerRow[] = [];
    for (const e of enr) {
      let instance: (Instance & { destroying: boolean }) | null = byEnr.get(e.id) ?? null;
      let access: { credentialId: string | null; url: string | null } = { credentialId: null, url: null };
      if (instance) access = await learnerAccess(instance.id, { learnerId: e.learner_id, enrollmentId: e.id });
      else {
        // A cohort can run several shared machines, each holding some learners' notebooks: use the one that holds this learner's.
        for (const s of sharedAll) {
          const a = await learnerAccess(s.id, { learnerId: e.learner_id, enrollmentId: e.id });
          if (a.credentialId) { instance = { ...s, destroying: false }; access = a; break; }
        }
        if (!instance && shared) instance = { ...shared, destroying: false };
      }
      learners.push({ enrollment_id: e.id, email: e.learner_email, learner_id: e.learner_id, name: e.name, instance,
        credential_id: access.credentialId ?? instance?.credential_id ?? null, url: access.url ?? instance?.url ?? null });
    }
    sections.push({ lab, learners, shared });
  }
  return { cohort, learners: sections[0]?.learners ?? [], shared: sections[0]?.shared ?? null, sections };
}

export async function cohortCost(actor: Actor) {
  const rows = await listCohorts(actor);
  return rows.map(r => ({ id: r.id, name: r.name, state: r.state, spent_cents: r.spent_cents, cap_cents: r.budget_cap_cents,
    pct: r.budget_cap_cents > 0 ? Math.min(100, Math.round((r.spent_cents / r.budget_cap_cents) * 100)) : (r.spent_cents > 0 ? 100 : 0) }));
}

/** The instructions students see on the class card: how to sign in, what to do first. Plain text, line breaks kept. */
export const MAX_GUIDE = 4000;
export async function setCohortGuide(actor: Actor, id: string, text: unknown): Promise<{ guide: string | null }> {
  if (!(await ownsCohort(actor, id))) throw notFound();
  const t = typeof text === 'string' ? text.trim() : '';
  if (t.length > MAX_GUIDE) throw new ServiceError(`Keep the instructions under ${MAX_GUIDE} characters.`);
  await execute('UPDATE cohorts SET description = ? WHERE id = ?', [t || null, id]);
  await recordEvent(actor, 'cohort.guide', 'cohort', id, { chars: t.length });
  return { guide: t || null };
}

export { cohortSpendCents, execute };
