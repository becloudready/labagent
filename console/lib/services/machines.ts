// The Machines page: every machine the console knows about, from any source (a console launch, or `npm run sync:instances` from a laptop). Read only.
import { query, queryFirst } from '@/lib/db';
import type { Actor } from '@/lib/permissions';
import { listStudents, type Student } from '@/lib/students';
import type { Instance } from '@/lib/types';
import { ServiceError } from './errors';
import { classChoices, type ClassChoice } from './lab-links';

export interface Machine {
  id: string; name: string; lab: string; platform: string; status: string; url: string | null; ip: string | null; ssh_user: string | null;
  hourly_cents: number | null; started_at: string | null; expires_at: string | null; synced: boolean; updated_at: string; classId: string | null; labSlug: string; links: { id: string; lab: string; url: string; assignedTo: string | null; assignedName: string | null; sealed: boolean; /** When the student it is assigned to last opened it (fetched its login), or null. */ openedAt: string | null }[];
}
export interface Machines { live: Machine[]; recent: Machine[]; syncedAt: string | null; burnCentsPerHour: number; students: Student[]; classes: ClassChoice[] }

const LIVE = ['queued', 'launching', 'running', 'idle'];

export async function listMachines(actor: Actor): Promise<Machines> {
  if (actor.cRole !== 'admin') throw new ServiceError('Only an admin can see all machines', 403);
  const rows = await query<Instance>('SELECT * FROM instances ORDER BY created_at DESC LIMIT 500');
  const links = await query<{ id: string; instance_id: string; lab: string; url: string; learner_id: string | null; who: string | null; ciphertext: string }>(
    `SELECT c.id, c.instance_id, c.learner_label AS lab, c.url, c.learner_id, u.name AS who, c.ciphertext FROM credentials c LEFT JOIN users u ON u.id = c.learner_id
      WHERE c.kind = 'lab_token' AND c.url IS NOT NULL ORDER BY c.instance_id, c.learner_label`);
  // Every fetch of a login is logged as credential.reveal with who did it. Only the assigned student's own fetch counts as "opened": an admin trying the link does not.
  const opens = new Map((await query<{ credential: string | null; actor_id: string | null; at: string }>(
    `SELECT json_extract(details, '$.login_id') AS credential, actor_id, MAX(created_at) AS at FROM events WHERE action = 'credential.reveal' GROUP BY credential, actor_id`))
    .map(r => [`${r.credential}|${r.actor_id}`, r.at]));
  const m = (i: Instance): Machine => ({ links: links.filter(l => l.instance_id === i.id).map(l => ({ id: l.id, lab: l.lab, url: l.url, assignedTo: l.learner_id, assignedName: l.who, sealed: l.ciphertext.length > 0,
    openedAt: l.learner_id ? opens.get(`${l.id}|${l.learner_id}`) ?? null : null })), id: i.id, name: i.labagent_name, lab: i.lab_slug, platform: i.platform, status: i.status, url: i.url, ip: i.ip, ssh_user: i.ssh_user,
    hourly_cents: i.hourly_cents, started_at: i.started_at, expires_at: i.expires_at, synced: i.id.startsWith('sync-'), updated_at: i.updated_at, classId: i.cohort_id ?? null, labSlug: i.lab_slug });
  const live = rows.filter(i => LIVE.includes(i.status)).map(m);
  const recent = rows.filter(i => !LIVE.includes(i.status)).slice(0, 20).map(m);
  const at = await queryFirst<{ value: string }>("SELECT value FROM settings WHERE key = 'machines_synced_at'");
  return { live, recent, syncedAt: at?.value ?? null, burnCentsPerHour: live.reduce((s, x) => s + (x.hourly_cents ?? 0), 0), students: await listStudents(actor), classes: await classChoices(actor) };
}
