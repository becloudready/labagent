import { query, queryFirst } from '@/lib/db';
import { getText } from '@/lib/objects';
import type { Actor } from '@/lib/permissions';
import type { EventRow, Job } from '@/lib/types';
import { forbidden, notFound } from './errors';

const adminOnly = (a: Actor) => { if (a.cRole !== 'admin') throw forbidden(); };

export interface JobFilters { status?: string; type?: string; runner?: string; q?: string; limit?: number; offset?: number }

export async function listJobs(actor: Actor, f: JobFilters = {}) {
  adminOnly(actor);
  const where: string[] = [], params: unknown[] = [];
  if (f.status) { where.push('status = ?'); params.push(f.status); }
  if (f.type) { where.push('type = ?'); params.push(f.type); }
  if (f.runner) { where.push('runner = ?'); params.push(f.runner); }
  if (f.q) { where.push('(id LIKE ? OR instance_id LIKE ? OR cohort_id LIKE ?)'); params.push(`%${f.q}%`, `%${f.q}%`, `%${f.q}%`); }
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  return query<Job>(`SELECT id, type, status, runner, runner_run_id, instance_id, cohort_id, created_by, created_at, finished_at, log_key
                     FROM jobs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...params, limit, f.offset ?? 0]);
}

/** A job with its stored result (secrets already removed) and, if asked, its log. Reads of other people's jobs are admin only. */
export async function getJobDetail(actor: Actor, id: string) {
  adminOnly(actor);
  const job = await queryFirst<Job>('SELECT * FROM jobs WHERE id = ?', [id]);
  if (!job) throw notFound();
  return { ...job, input: JSON.parse(job.input), result: job.result ? JSON.parse(job.result) : null };
}

export async function getJobLog(actor: Actor, id: string): Promise<string> {
  adminOnly(actor);
  const job = await queryFirst<Pick<Job, 'log_key'>>('SELECT log_key FROM jobs WHERE id = ?', [id]);
  if (!job) throw notFound();
  return job.log_key ? (await getText(job.log_key)) ?? '' : '';
}

/** The last job log for an instance, for the person who owns it or manages it. */
/** The log of an instance's newest job, or (with `type`) of its newest job of that type: a destroy queued after a failed launch must not hide the launch log. */
export async function instanceLog(actor: Actor, instanceId: string, type?: 'launch' | 'destroy'): Promise<{ status: string | null; log: string }> {
  const { getInstance } = await import('./instances');
  const { canViewInstance } = await import('@/lib/permissions');
  const inst = await getInstance(instanceId);
  if (!inst || !(await canViewInstance(actor, inst))) throw notFound();
  const job = await queryFirst<Pick<Job, 'status' | 'log_key' | 'result'>>(
    `SELECT status, log_key, result FROM jobs WHERE instance_id = ? ${type ? 'AND type = ?' : ''} ORDER BY created_at DESC LIMIT 1`, type ? [instanceId, type] : [instanceId]);
  if (!job) return { status: null, log: '' };
  const text = job.log_key ? (await getText(job.log_key)) ?? '' : '';
  const err = job.result ? (JSON.parse(job.result) as { error?: string }).error : undefined;
  return { status: job.status, log: text || (err ? `Error: ${err}` : '') };
}

export interface EventFilters { action?: string; entityType?: string; actor?: string; from?: string; to?: string; limit?: number; offset?: number }

export async function listEvents(actor: Actor, f: EventFilters = {}): Promise<EventRow[]> {
  adminOnly(actor);
  const where: string[] = [], params: unknown[] = [];
  if (f.action) { where.push('action LIKE ?'); params.push(`${f.action}%`); }
  if (f.entityType) { where.push('entity_type = ?'); params.push(f.entityType); }
  if (f.actor) { where.push('(actor_email LIKE ? OR actor_id = ?)'); params.push(`%${f.actor}%`, f.actor); }
  if (f.from) { where.push('created_at >= ?'); params.push(f.from); }
  if (f.to) { where.push('created_at <= ?'); params.push(f.to.length === 10 ? `${f.to}T23:59:59.999Z` : f.to); }
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 500);
  return query<EventRow>(`SELECT * FROM events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...params, limit, f.offset ?? 0]);
}
