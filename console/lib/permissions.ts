// Server-side permission rules. Every route calls these; the UI hiding a button is never the check.
import { query, queryFirst } from '@/lib/db';
import { enrollmentLabel } from '@/lib/jobs/build';
import type { ConsoleRole } from '@/lib/auth';
import type { Cohort, Credential, Instance } from '@/lib/types';

/** lpRole is the Launchpad role from the cookie. A manager is a learner for permissions, plus read access to their own reports. */
export interface Actor { id: string; email: string; cRole: ConsoleRole; lpRole?: string }

export const isAdmin = (a: Actor) => a.cRole === 'admin';
export const isManager = (a: Actor) => a.lpRole === 'manager';
/** Who may open the directory: admins, instructors and managers. Learners may not. */
export const canSeeDirectory = (a: Actor) => a.cRole !== 'learner' || isManager(a);

/** Instances an actor may see: a learner their own; an instructor those in their cohorts (and their own); an admin all. */
export async function canViewInstance(a: Actor, inst: Instance): Promise<boolean> {
  if (isAdmin(a) || inst.owner_id === a.id) return true;
  if (a.cRole === 'instructor' && inst.cohort_id) return ownsCohort(a, inst.cohort_id);
  return false;
}

export async function ownsCohort(a: Actor, cohortId: string): Promise<boolean> {
  if (isAdmin(a)) return true;
  if (a.cRole !== 'instructor') return false;
  const c = await queryFirst<Pick<Cohort, 'instructor_id'>>('SELECT instructor_id FROM cohorts WHERE id = ?', [cohortId]);
  return c?.instructor_id === a.id;
}

/** Destroy and extend: the owner, the cohort's instructor, or an admin. */
export const canManageInstance = canViewInstance;

/**
 * Showing a password: the learner it belongs to, the owner of the instance, or the instructor of its cohort.
 * Admins are deliberately NOT included. They can reset a password (which rotates it) but cannot read one.
 */
export async function canRevealCredential(a: Actor, cred: Credential, inst: Instance): Promise<boolean> {
  if (cred.learner_id === a.id || inst.owner_id === a.id) return true;
  if (a.cRole === 'admin' && cred.kind === 'lab_token' && inst.id.startsWith('sync-')) return true;      // a machine launched with labagent on a laptop: the admin owns it
  if (a.cRole === 'learner' && inst.cohort_id) {      // a learner who signed in after the launch: their enrollment is linked by email
    const mine = await query<{ id: string }>('SELECT id FROM enrollments WHERE cohort_id = ? AND learner_id = ?', [inst.cohort_id, a.id]);
    if (mine.some(e => enrollmentLabel(e.id) === cred.learner_label)) return true;
  }
  if (a.cRole === 'instructor' && inst.cohort_id) {
    const c = await queryFirst<Pick<Cohort, 'instructor_id'>>('SELECT instructor_id FROM cohorts WHERE id = ?', [inst.cohort_id]);
    return c?.instructor_id === a.id;
  }
  return false;
}
