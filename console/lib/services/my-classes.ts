import { query } from '@/lib/db';
import type { Actor } from '@/lib/permissions';
import type { Cohort } from '@/lib/types';
import { cohortLabs, type ClassLab } from './cohort-labs';
import { cohortState, type CohortState } from './cohorts';
import { learnerAccess, listInstances, type MyInstance } from './instances';

/**
 * Where one lab of a learner's class stands, in the words the learner needs:
 * not_started (the trainer has not started it), preparing, ready (sign-in details are shown), failed, finished (shut down).
 */
export type LabState = 'not_started' | 'preparing' | 'ready' | 'failed' | 'finished';

export interface MyClassLab { lab: ClassLab; state: LabState; instance: MyInstance | null; credentialId: string | null; url: string | null }
export interface MyClass { id: string; name: string; description: string | null; starts_at: string; ends_at: string; state: CohortState; labs: MyClassLab[] }
export interface MyClasses { classes: MyClass[]; other: MyClassLab[] }

export function labState(i: Pick<MyInstance, 'status' | 'destroying'> | null): LabState {
  if (!i) return 'not_started';
  if (i.destroying) return 'finished';
  if (i.status === 'running' || i.status === 'idle') return 'ready';
  if (i.status === 'queued' || i.status === 'launching') return 'preparing';
  if (i.status === 'failed') return 'failed';
  return 'finished';
}

const RANK: Record<LabState, number> = { ready: 0, preparing: 1, failed: 2, finished: 3, not_started: 4 };

/**
 * The classes a learner is enrolled in, each with every lab the class has, whether or not the trainer has started it yet.
 * Labs the learner started outside any class are listed apart.
 */
export async function myClasses(me: Actor): Promise<MyClasses> {
  const enrolled = await query<Cohort & { enrollment_id: string }>(
    'SELECT c.*, e.id AS enrollment_id FROM enrollments e JOIN cohorts c ON c.id = e.cohort_id WHERE e.learner_id = ?', [me.id]);
  const instances = await listInstances(me, { includeDestroyed: true });                       // newest first; only this learner's own and their classes' shared labs

  const access = async (i: MyInstance, enrollmentId: string | null) => {
    const a = await learnerAccess(i.id, { learnerId: me.id, enrollmentId });
    return { credentialId: a.credentialId ?? (i.owner_id === me.id ? i.credential_id : null), url: a.url ?? i.url };
  };
  const build = async (lab: ClassLab, candidates: MyInstance[], enrollmentId: string | null): Promise<MyClassLab> => {
    // Several runs of the same lab can exist (an old one destroyed, a new one starting): show the one that matters most to the learner.
    const ranked = [...candidates].sort((a, b) => RANK[labState(a)] - RANK[labState(b)]);
    // A cohort can run several machines at once, each holding some of the learners' notebooks: show the one that holds this learner's.
    for (const i of ranked.filter(c => labState(c) === 'ready')) {
      const a = await access(i, enrollmentId);
      if (a.credentialId) return { lab, state: 'ready', instance: i, credentialId: a.credentialId, url: a.url };
    }
    const best = ranked[0] ?? null;
    const state = labState(best);
    const a = best && state === 'ready' ? await access(best, enrollmentId) : { credentialId: null, url: null };
    return { lab, state, instance: best, credentialId: a.credentialId, url: a.url };
  };

  const classes: MyClass[] = [];
  for (const c of enrolled) {
    const labs = await Promise.all((await cohortLabs(c.id)).map(lab =>
      build(lab, instances.filter(i => i.cohort_id === c.id && i.lab_slug === lab.slug && (i.enrollment_id === null || i.enrollment_id === c.enrollment_id)), c.enrollment_id)));
    classes.push({ id: c.id, name: c.name, description: c.description, starts_at: c.starts_at, ends_at: c.ends_at, state: cohortState(c), labs });
  }
  const order: Record<CohortState, number> = { active: 0, scheduled: 1, ended: 2 };
  classes.sort((a, b) => order[a.state] - order[b.state] || a.starts_at.localeCompare(b.starts_at) || a.name.localeCompare(b.name));

  const own = instances.filter(i => i.cohort_id === null && i.owner_id === me.id && i.status !== 'destroyed');
  const other = await Promise.all(own.map(i => build({ slug: i.lab_slug, title: i.lab_title, platform: i.platform }, [i], null)));
  return { classes, other };
}
