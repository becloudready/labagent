import type { Lab } from '@/lib/types';
import { CLOUD_IDS } from '@/lib/gpu';

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;

export function instanceName(instanceId: string): string {
  return `lab-${instanceId.replace(/[^a-z0-9]/g, '').slice(0, 10)}`;
}

/** A short, stable labagent user label for a console user. Never an email. */
export function learnerLabel(userId: string): string {
  return `u${userId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8)}`;
}

/** The labagent user label for an enrolled learner. Stable before the learner has ever signed in. */
export function enrollmentLabel(enrollmentId: string): string {
  return `e${enrollmentId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8)}`;
}

export interface LaunchRequest {
  lab: Lab; platform: string; name: string; hours: number; labels: Record<string, string>; extra?: Record<string, unknown>;
  /** GPU labs started for a class: the pack's lab name (lab-01) to the enrollment it belongs to, so the link reaches a learner who has not signed in yet. */
  enrollments?: Record<string, string>;
}

/** Job input for a launch. Only parameters the lab declares are passed through, so a client cannot inject others. */
export function buildLaunchInput(r: LaunchRequest) {
  if (!NAME_RE.test(r.name)) throw new Error('invalid instance name');
  if (r.lab.platforms.length > 0 && !r.lab.platforms.includes(r.platform)) throw new Error(`${r.lab.slug} does not run on ${r.platform}`);
  if (!Number.isInteger(r.hours) || r.hours < 1 || r.hours > 24) throw new Error('hours must be 1 to 24');
  const declared = new Set(r.lab.params.map(p => p.name));
  const params: Record<string, unknown> = {};
  if (declared.has('platform')) params.platform = r.platform;
  if (declared.has('hours')) params.hours = r.hours;
  // labagent prints passwords to stderr in some modes. Logs are stored, so the console always turns that off.
  if (declared.has('show_passwords')) params.show_passwords = 'no';
  if (declared.has('learners')) params.learners = Object.keys(r.labels).join(',');
  for (const [k, v] of Object.entries(r.extra ?? {})) {
    if (!declared.has(k)) throw new Error(`unknown parameter ${k}`);
    if (k === 'image' || k === 'profile' || k === 'ssh_key_file') throw new Error(`parameter ${k} cannot be set from the console`);
    params[k] = v;
  }
  return { command: 'launch', pack: r.lab.slug, name: r.name, params, meta: { labels: r.labels, ...(r.enrollments ? { enrollments: r.enrollments } : {}) } };
}

/** Destroy needs the same `platform` the launch used: labagent picks its teardown steps from it. */
export function buildDestroyInput(lab: Pick<Lab, 'slug' | 'params'>, name: string, platform: string) {
  if (!NAME_RE.test(name)) throw new Error('invalid instance name');
  const params: Record<string, unknown> = lab.params.some(p => p.name === 'platform') ? { platform } : {};
  // A GPU lab stores the cloud it runs in (or "auto" while that is not known yet) where other labs store their platform. labagent deletes in that cloud,
  // and with "auto" looks for the machine by name in every cloud that has a key.
  if (lab.params.some(p => p.name === 'cloud') && CLOUD_IDS.includes(platform)) params.cloud = platform;
  return { command: 'destroy', pack: lab.slug, name, params, meta: {} };
}
