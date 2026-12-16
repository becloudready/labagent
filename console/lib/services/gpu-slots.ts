// A GPU session is a pool of slots, one JupyterLab each, and every slot has its own login. This file is who holds which slot:
// the instructor gives a slot to a learner of the class, takes it back, or lets the console fill the free ones in order.
//
// A slot is free, assigned or retired. Taking a slot back from someone who never opened it makes it free again. Taking it back from someone who did
// open it retires it: their login still works on the machine, so handing the slot to another person would put two people in one lab. A retired slot
// is not given out again; it goes away with the machine.
import { executeMany, query, queryFirst } from '@/lib/db';
import { recordEvent } from '@/lib/events';
import { enrollmentLabel } from '@/lib/jobs/build';
import { canManageInstance, type Actor } from '@/lib/permissions';
import { GPU_LAB } from '@/lib/gpu';
import type { Instance } from '@/lib/types';
import { nowIso } from '@/lib/utils';
import { notFound, ServiceError } from './errors';
import { getInstance } from './instances';

export type SlotState = 'free' | 'assigned' | 'retired';
export interface Slot {
  credentialId: string; slot: string; url: string | null; state: SlotState;
  enrollmentId: string | null; email: string | null; name: string | null;
  /** The last time the person holding the slot fetched its login (pressed Open or Copy sign-in link). */
  openedAt: string | null;
}
export interface Waiting { enrollmentId: string; email: string; name: string | null }
export interface SlotCounts { total: number; free: number; assigned: number; opened: number; retired: number }
export interface SlotTable {
  sessionId: string; status: Instance['status']; classId: string | null; className: string | null;
  slots: Slot[]; /** Learners of the class who hold no slot yet. */ waiting: Waiting[]; counts: SlotCounts;
}

interface CredRow { id: string; instance_id: string; learner_label: string; learner_id: string | null; url: string | null; slot: string | null; retired_at: string | null }
interface EnrollRow { id: string; learner_email: string; learner_id: string | null; name: string | null }

const SLOT_NAME = /^lab-\d+$/;
const byName = new Intl.Collator('en', { numeric: true });

/** The pool name of a login: stored when the session was launched, else read from its address (.../lab-03/lab). */
export function slotName(c: Pick<CredRow, 'id' | 'slot' | 'url' | 'learner_label'>): string {
  return c.slot || /\/(lab-\d+)\/lab\/?$/.exec(c.url ?? '')?.[1] || (SLOT_NAME.test(c.learner_label) ? c.learner_label : c.id.slice(0, 6));
}

/** Who fetched which login, and when: (credential, person) -> last time. Every fetch is logged as credential.reveal. */
async function reveals(instanceIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!instanceIds.length) return out;
  const rows = await query<{ actor_id: string | null; credential: string | null; at: string }>(
    `SELECT actor_id, json_extract(details, '$.login_id') AS credential, MAX(created_at) AS at FROM events
     WHERE action = 'credential.reveal' AND entity_id IN (${instanceIds.map(() => '?').join(',')}) GROUP BY actor_id, credential`, instanceIds);
  for (const r of rows) if (r.actor_id && r.credential) out.set(`${r.credential}|${r.actor_id}`, r.at);
  return out;
}

async function enrollments(cohortId: string): Promise<EnrollRow[]> {
  return query<EnrollRow>('SELECT e.id, e.learner_email, e.learner_id, u.name FROM enrollments e LEFT JOIN users u ON u.id = e.learner_id WHERE e.cohort_id = ? ORDER BY e.learner_email', [cohortId]);
}

async function sessionOf(actor: Actor, instanceId: string): Promise<Instance> {
  const inst = await getInstance(instanceId);
  if (!inst || inst.lab_slug !== GPU_LAB || !(await canManageInstance(actor, inst))) throw notFound();
  return inst;
}

/** The slots of one session and who holds each. */
export async function slotTable(actor: Actor, instanceId: string): Promise<SlotTable> {
  const inst = await sessionOf(actor, instanceId);
  const creds = await query<CredRow>('SELECT id, instance_id, learner_label, learner_id, url, slot, retired_at FROM credentials WHERE instance_id = ? AND url IS NOT NULL', [instanceId]);
  const enr = inst.cohort_id ? await enrollments(inst.cohort_id) : [];
  const byLabel = new Map(enr.map(e => [enrollmentLabel(e.id), e]));
  const seen = await reveals([instanceId]);
  const cls = inst.cohort_id ? await queryFirst<{ name: string }>('SELECT name FROM cohorts WHERE id = ?', [inst.cohort_id]) : null;

  const slots: Slot[] = creds.map(c => {
    const holder = c.retired_at ? null : byLabel.get(c.learner_label) ?? null;
    const state: SlotState = c.retired_at ? 'retired' : SLOT_NAME.test(c.learner_label) ? 'free' : holder ? 'assigned' : 'retired';     // a holder that no longer exists: do not reuse
    return {
      credentialId: c.id, slot: slotName(c), url: c.url, state, enrollmentId: holder?.id ?? null, email: holder?.learner_email ?? null, name: holder?.name ?? null,
      openedAt: holder?.learner_id ? seen.get(`${c.id}|${holder.learner_id}`) ?? null : null,
    };
  }).sort((a, b) => byName.compare(a.slot, b.slot));
  const holding = new Set(slots.map(s => s.enrollmentId).filter(Boolean));
  const waiting = enr.filter(e => !holding.has(e.id)).map(e => ({ enrollmentId: e.id, email: e.learner_email, name: e.name }));
  const count = (f: (s: Slot) => boolean) => slots.filter(f).length;
  return { sessionId: instanceId, status: inst.status, classId: inst.cohort_id, className: cls?.name ?? null, slots, waiting,
    counts: { total: slots.length, free: count(s => s.state === 'free'), assigned: count(s => s.state === 'assigned'), opened: count(s => !!s.openedAt), retired: count(s => s.state === 'retired') } };
}

function assertAssignable(inst: Instance) {
  if (!inst.cohort_id) throw new ServiceError('Give this session to a cohort first. Slots are handed to the learners of a cohort.', 409);
  if (!['running', 'idle'].includes(inst.status)) throw new ServiceError('Slots can be handed out once the session is running.', 409);
}

const assignSql = 'UPDATE credentials SET learner_label = ?, learner_id = ? WHERE id = ? AND retired_at IS NULL';

/** Give one slot to one learner of the class. */
export async function assignSlot(actor: Actor, instanceId: string, input: { slot: string; enrollmentId: string }): Promise<{ slot: string; email: string }> {
  const inst = await sessionOf(actor, instanceId);
  assertAssignable(inst);
  const t = await slotTable(actor, instanceId);
  const target = t.slots.find(s => s.slot === input.slot);
  if (!target) throw notFound();
  const learner = t.waiting.find(w => w.enrollmentId === input.enrollmentId);
  if (!learner) {
    const holds = t.slots.find(s => s.enrollmentId === input.enrollmentId);
    if (holds) throw new ServiceError(`${holds.email} already has ${holds.slot}. Take it back first to give them another.`, 409);
    throw notFound();                                                                // not a learner of this class
  }
  if (target.state !== 'free') throw new ServiceError(target.state === 'retired' ? `${target.slot} cannot be given out again: its login was opened. It goes away when the machine is destroyed.` : `${target.slot} already belongs to ${target.email}.`, 409);
  const e = await queryFirst<{ learner_id: string | null }>('SELECT learner_id FROM enrollments WHERE id = ?', [learner.enrollmentId]);
  await executeMany([{ sql: assignSql, params: [enrollmentLabel(learner.enrollmentId), e?.learner_id ?? null, target.credentialId] }]);
  await recordEvent(actor, 'gpu.slot.assign', 'instance', instanceId, { slot: target.slot, learner: learner.email });
  return { slot: target.slot, email: learner.email };
}

/** Take a slot back. Free again if its holder never opened it; retired if they did. */
export async function unassignSlot(actor: Actor, instanceId: string, slot: string): Promise<{ slot: string; state: 'free' | 'retired' }> {
  await sessionOf(actor, instanceId);
  const t = await slotTable(actor, instanceId);
  const target = t.slots.find(s => s.slot === slot);
  if (!target) throw notFound();
  if (target.state !== 'assigned') throw new ServiceError(`${slot} is not given to anyone.`, 409);
  const retire = !!target.openedAt;
  await executeMany([{
    sql: retire ? 'UPDATE credentials SET learner_label = ?, learner_id = NULL, retired_at = ? WHERE id = ?' : 'UPDATE credentials SET learner_label = ?, learner_id = NULL WHERE id = ?',
    params: retire ? [target.slot, nowIso(), target.credentialId] : [target.slot, target.credentialId] }]);
  await recordEvent(actor, 'gpu.slot.unassign', 'instance', instanceId, { slot: target.slot, learner: target.email, retired: retire });
  return { slot: target.slot, state: retire ? 'retired' : 'free' };
}

/** Give every waiting learner the next free slot, in order of their emails. Stops when the slots run out. */
export async function autoAssignSlots(actor: Actor, instanceId: string): Promise<{ assigned: number; stillWaiting: number }> {
  const inst = await sessionOf(actor, instanceId);
  assertAssignable(inst);
  const t = await slotTable(actor, instanceId);
  const free = t.slots.filter(s => s.state === 'free');
  const n = Math.min(free.length, t.waiting.length);
  if (n > 0) {
    const ids = await query<{ id: string; learner_id: string | null }>(
      `SELECT id, learner_id FROM enrollments WHERE id IN (${t.waiting.slice(0, n).map(() => '?').join(',')})`, t.waiting.slice(0, n).map(w => w.enrollmentId));
    const lid = new Map(ids.map(r => [r.id, r.learner_id]));
    await executeMany(t.waiting.slice(0, n).map((w, i) => ({ sql: assignSql, params: [enrollmentLabel(w.enrollmentId), lid.get(w.enrollmentId) ?? null, free[i].credentialId] })));
    await recordEvent(actor, 'gpu.slot.assign', 'instance', instanceId, { assigned: n });
  }
  return { assigned: n, stillWaiting: t.waiting.length - n };
}

/**
 * Take a learner off every login they hold in a class's shared sessions (a GPU slot, a shared box). Returns the statements, so the caller can apply
 * them together with removing the learner. A slot whose login the learner opened is retired; one they never opened is freed.
 */
export async function withdrawLogins(cohortId: string, e: { id: string; learner_id: string | null }): Promise<{ stmts: { sql: string; params: unknown[] }[]; freed: number; retired: number }> {
  const creds = await query<CredRow & { lab_slug: string }>(
    `SELECT c.id, c.instance_id, c.learner_label, c.learner_id, c.url, c.slot, c.retired_at, i.lab_slug FROM credentials c JOIN instances i ON i.id = c.instance_id
     WHERE i.cohort_id = ? AND i.enrollment_id IS NULL AND i.status != 'destroyed' AND (c.learner_label = ? OR (? IS NOT NULL AND c.learner_id = ?))`,
    [cohortId, enrollmentLabel(e.id), e.learner_id, e.learner_id]);
  const seen = await reveals([...new Set(creds.map(c => c.instance_id))]);
  const now = nowIso();
  const stmts: { sql: string; params: unknown[] }[] = [];
  let freed = 0, retired = 0;
  for (const c of creds) {
    if (c.lab_slug === GPU_LAB && c.url) {
      const opened = !!c.learner_id && seen.has(`${c.id}|${c.learner_id}`);
      if (opened) { retired++; stmts.push({ sql: 'UPDATE credentials SET learner_label = ?, learner_id = NULL, retired_at = ? WHERE id = ?', params: [slotName(c), now, c.id] }); }
      else { freed++; stmts.push({ sql: 'UPDATE credentials SET learner_label = ?, learner_id = NULL WHERE id = ?', params: [slotName(c), c.id] }); }
    } else {
      stmts.push({ sql: "UPDATE credentials SET learner_label = 'removed:' || learner_label, learner_id = NULL WHERE id = ?", params: [c.id] });     // another shared lab: the person can no longer reveal it
    }
  }
  return { stmts, freed, retired };
}

/** Which slot each learner of a class holds in the class's live GPU session, and whether they opened it. For the class page. */
export async function slotHolders(cohortId: string): Promise<Map<string, { slot: string; openedAt: string | null }>> {
  const out = new Map<string, { slot: string; openedAt: string | null }>();
  const creds = await query<CredRow>(
    `SELECT c.id, c.instance_id, c.learner_label, c.learner_id, c.url, c.slot, c.retired_at FROM credentials c JOIN instances i ON i.id = c.instance_id
     WHERE i.cohort_id = ? AND i.lab_slug = ? AND i.status != 'destroyed' AND c.url IS NOT NULL AND c.retired_at IS NULL`, [cohortId, GPU_LAB]);
  if (!creds.length) return out;
  const enr = await enrollments(cohortId);
  const byLabel = new Map(enr.map(e => [enrollmentLabel(e.id), e]));
  const seen = await reveals([...new Set(creds.map(c => c.instance_id))]);
  for (const c of creds) {
    const e = byLabel.get(c.learner_label);
    if (e) out.set(e.id, { slot: slotName(c), openedAt: e.learner_id ? seen.get(`${c.id}|${e.learner_id}`) ?? null : null });
  }
  return out;
}
