// Which student a GPU lab belongs to, and what a student sees. One credentials row (kind lab_token) is one JupyterLab; learner_id is who it is assigned to.
import { execute, query, queryFirst } from '@/lib/db';
import { recordEvent } from '@/lib/events';
import type { Actor } from '@/lib/permissions';
import { ServiceError } from './errors';
import { cohortLabs } from './cohort-labs';
import { cohortState } from './cohorts';
import type { Cohort } from '@/lib/types';

export const SYNC_INSTANCE = /^sync-/;
const LIVE = "('queued','launching','running','idle')";

/** Admin only. userId null takes the lab back. Only labs reported from a laptop (sync) can be assigned this way. */
export async function assignLab(actor: Actor, credentialId: string, userId: string | null): Promise<{ id: string; assigned_to: string | null }> {
  if (actor.cRole !== 'admin') throw new ServiceError('Only an admin can assign labs', 403);
  const cred = await queryFirst<{ id: string; instance_id: string; learner_label: string }>("SELECT id, instance_id, learner_label FROM credentials WHERE id = ? AND kind = 'lab_token'", [credentialId]);
  if (!cred || !SYNC_INSTANCE.test(cred.instance_id)) throw new ServiceError('Lab not found', 404);
  if (userId !== null) {
    const u = await queryFirst<{ id: string; email: string }>("SELECT id, email FROM users WHERE id = ? AND role = 'learner'", [userId]);
    if (!u) throw new ServiceError('Choose a student from the list', 400);
  }
  await execute('UPDATE credentials SET learner_id = ? WHERE id = ?', [userId, credentialId]);
  await recordEvent(actor, userId ? 'lab.assign' : 'lab.unassign', 'instance', cred.instance_id, { lab: cred.learner_label, student: userId });
  return { id: credentialId, assigned_to: userId };
}

export interface ClassChoice { id: string; name: string; labs: string[] }

/** Classes a machine could be given to: not ended, newest first, each with the labs it has. */
export async function classChoices(actor: Actor): Promise<ClassChoice[]> {
  if (actor.cRole !== 'admin') throw new ServiceError('Only an admin can do this', 403);
  const rows = (await query<Cohort>('SELECT * FROM cohorts ORDER BY starts_at DESC LIMIT 200')).filter(c => cohortState(c) !== 'ended');
  return Promise.all(rows.map(async c => ({ id: c.id, name: c.name, labs: (await cohortLabs(c.id)).map(l => l.slug) })));
}

export interface ClassLink { class_id: string | null; assigned: number; without: number; free: number }

/**
 * Admin only. Says which class a machine reported from a laptop (sync) is for, so its learners see the class's lab as ready and open their own notebook from
 * My classes. Each enrolled learner who can sign in and has no notebook on this machine yet gets the next free one, in order of their emails; nobody's
 * existing notebook is moved. classId null takes the machine out of its class and leaves every assignment as it is.
 * `without` is how many enrolled learners still have no notebook (not signed up yet, or the machine is full); `free` is how many notebooks are left.
 */
export async function setMachineClass(actor: Actor, instanceId: string, classId: string | null): Promise<ClassLink> {
  if (actor.cRole !== 'admin') throw new ServiceError('Only an admin can do this', 403);
  const inst = await queryFirst<{ id: string; lab_slug: string; status: string }>('SELECT id, lab_slug, status FROM instances WHERE id = ?', [instanceId]);
  if (!inst || !SYNC_INSTANCE.test(inst.id)) throw new ServiceError('Machine not found', 404);
  const now = new Date().toISOString();
  const freeCount = async () => Number((await queryFirst<{ n: number }>("SELECT COUNT(*) AS n FROM credentials WHERE instance_id = ? AND kind = 'lab_token' AND url IS NOT NULL AND learner_id IS NULL", [instanceId]))?.n ?? 0);
  if (classId === null) {
    await execute('UPDATE instances SET cohort_id = NULL, updated_at = ? WHERE id = ?', [now, instanceId]);
    await recordEvent(actor, 'machine.class', 'instance', instanceId, { class: null });
    return { class_id: null, assigned: 0, without: 0, free: await freeCount() };
  }
  if (!['queued', 'launching', 'running', 'idle'].includes(inst.status)) throw new ServiceError('This machine is no longer running.', 409);
  const cohort = await queryFirst<Cohort>('SELECT * FROM cohorts WHERE id = ?', [classId]);
  if (!cohort) throw new ServiceError('Cohort not found', 404);
  if (cohortState(cohort) === 'ended') throw new ServiceError('This cohort has ended.', 409);
  if (!(await cohortLabs(cohort.id)).some(l => l.slug === inst.lab_slug)) throw new ServiceError('This cohort does not have this lab. Add the lab to the cohort first.', 400);
  await execute('UPDATE instances SET cohort_id = ?, updated_at = ? WHERE id = ?', [cohort.id, now, instanceId]);

  // Enrolled learners who have a user (so can sign in), by email. An enrollment made before the person was added has no learner_id yet: match it by email.
  const learners = await query<{ id: string }>(
    `SELECT DISTINCT u.id, lower(u.email) AS e FROM enrollments en JOIN users u ON (u.id = en.learner_id OR lower(u.email) = lower(en.learner_email))
      WHERE en.cohort_id = ? AND u.role = 'learner' ORDER BY e`, [cohort.id]);
  await execute("UPDATE enrollments SET learner_id = (SELECT u.id FROM users u WHERE lower(u.email) = lower(enrollments.learner_email) AND u.role = 'learner') WHERE cohort_id = ? AND learner_id IS NULL", [cohort.id]);
  const total = Number((await queryFirst<{ n: number }>('SELECT COUNT(*) AS n FROM enrollments WHERE cohort_id = ?', [cohort.id]))?.n ?? 0);
  // A learner who already holds a notebook on this machine, or on another live machine of the same cohort, does not get a second one.
  const has = new Set((await query<{ learner_id: string }>(
    `SELECT c.learner_id FROM credentials c JOIN instances i ON i.id = c.instance_id WHERE c.kind = 'lab_token' AND c.learner_id IS NOT NULL AND c.retired_at IS NULL
       AND (c.instance_id = ? OR (i.cohort_id = ? AND i.status != 'destroyed'))`, [instanceId, cohort.id])).map(r => r.learner_id));
  const free = await query<{ id: string }>("SELECT id FROM credentials WHERE instance_id = ? AND kind = 'lab_token' AND url IS NOT NULL AND learner_id IS NULL ORDER BY learner_label", [instanceId]);
  let assigned = 0;
  for (const l of learners) {
    if (has.has(l.id)) continue;
    const slot = free.shift();
    if (!slot) break;
    await execute('UPDATE credentials SET learner_id = ? WHERE id = ? AND learner_id IS NULL', [l.id, slot.id]);
    has.add(l.id); assigned++;
  }
  const withNotebook = learners.filter(l => has.has(l.id)).length;
  await recordEvent(actor, 'machine.class', 'instance', instanceId, { class: cohort.id, assigned });
  return { class_id: cohort.id, assigned, without: total - withNotebook, free: free.length };
}

export interface MyLab { credentialId: string; lab: string; url: string; machine: string; platform: string; status: string; expires_at: string | null; ip: string | null; ssh_user: string | null; sealed: boolean }

/** The labs assigned to this person on machines that are still alive. */
export async function myGpuLabs(actor: Actor): Promise<MyLab[]> {
  const rows = await query<{ id: string; learner_label: string; url: string | null; labagent_name: string; platform: string; status: string; expires_at: string | null; ip: string | null; ssh_user: string | null; ciphertext: string }>(
    `SELECT c.id, c.learner_label, c.url, i.labagent_name, i.platform, i.status, i.expires_at, i.ip, i.ssh_user, c.ciphertext
       FROM credentials c JOIN instances i ON i.id = c.instance_id
      WHERE c.learner_id = ? AND c.kind = 'lab_token' AND i.status IN ${LIVE} ORDER BY i.created_at DESC, c.learner_label`, [actor.id]);
  return rows.filter(r => r.url).map(r => ({ credentialId: r.id, lab: r.learner_label, url: r.url as string, machine: r.labagent_name, platform: r.platform, status: r.status,
    expires_at: r.expires_at, ip: r.ip, ssh_user: r.ssh_user, sealed: r.ciphertext.length > 0 }));
}
