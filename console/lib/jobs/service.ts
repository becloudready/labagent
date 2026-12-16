// Job lifecycle: create (idempotent), dispatch to a runner, serve the document once, apply the result.
// Nothing here talks to a cloud. All cloud work happens inside labagent, started by a Runner.
import { execute, executeMany, query, queryFirst } from '@/lib/db';
import { generateId, nowIso } from '@/lib/utils';
import { recordEvent, SYSTEM, type Actor } from '@/lib/events';
import { putText, jobLogKey } from '@/lib/objects';
import { parseEnvelope, storableEnvelope, type Envelope } from '@/lib/envelope';
import { publicKeyPem } from '@/lib/crypto';
import { scrubText } from '@/lib/secret-scan';
import type { Runner, JobDoc } from '@/lib/runners/types';
import type { Credential, Instance, Job, JobType } from '@/lib/types';
import { buildDestroyInput, enrollmentLabel } from '@/lib/jobs/build';
import { CLOUD_IDS, GPU_LAB } from '@/lib/gpu';
import { getLab } from '@/lib/services/labs';
import { OPEN_JOB_STATUSES } from '@/lib/types';
import { ServiceError } from '@/lib/services/errors';
import { shuttingDown } from '@/lib/worker/teardown';

/** Logs should never carry a password. This is the second layer: it removes anything that looks like one before the log is stored. */
export function redactLog(log: string): string {
  return scrubText(log).text;
}

export interface NewJob {
  type: JobType;
  input: Record<string, unknown>;
  runner: string;
  createdBy: string;
  instanceId?: string | null;
  cohortId?: string | null;
  dedupeKey?: string | null;
}

/** Insert a queued job. With a dedupe key, a second call while one is open returns the open job instead of a new one. */
export async function createJob(n: NewJob, actor: Actor = SYSTEM): Promise<{ job: Job; created: boolean }> {
  if ((n.type === 'launch' || n.type === 'provision') && shuttingDown()) throw new ServiceError('The console is shutting down: nothing new can be started.', 503);
  const id = crypto.randomUUID();
  const now = nowIso();
  try {
    await execute(
      `INSERT INTO jobs (id, type, input, status, runner, instance_id, cohort_id, dedupe_key, created_by, created_at, updated_at)
       VALUES (?,?,?,'queued',?,?,?,?,?,?,?)`,
      [id, n.type, JSON.stringify(n.input), n.runner, n.instanceId ?? null, n.cohortId ?? null, n.dedupeKey ?? null, n.createdBy, now, now]);
  } catch (e) {
    if (n.dedupeKey && /UNIQUE/i.test(String((e as Error).message))) {
      const open = await queryFirst<Job>(`SELECT * FROM jobs WHERE dedupe_key = ? AND status IN (${OPEN_JOB_STATUSES.map(() => '?').join(',')})`, [n.dedupeKey, ...OPEN_JOB_STATUSES]);
      if (open) return { job: open, created: false };
    }
    throw e;
  }
  await recordEvent(actor, `job.${n.type}.create`, 'job', id, { instance_id: n.instanceId ?? null, cohort_id: n.cohortId ?? null });
  return { job: (await getJob(id))!, created: true };
}

export async function getJob(id: string): Promise<Job | null> {
  return queryFirst<Job>('SELECT * FROM jobs WHERE id = ?', [id]);
}

/** The document the runner executes: stored input plus the run id and our public key. `meta` is console-only and never sent. */
export function jobDocument(job: Job, pubkey = publicKeyPem()): JobDoc {
  const { meta: _meta, ...input } = JSON.parse(job.input) as Record<string, unknown> & { meta?: unknown };
  void _meta;
  const doc = { ...input, run_id: job.id } as unknown as JobDoc;
  if (pubkey && (doc.command === 'launch' || doc.command === 'provision' || doc.command === 'reset')) doc.secrets_pubkey_pem = pubkey;
  return doc;
}

export async function dispatchJob(jobId: string, runner: Runner, actor: Actor = SYSTEM): Promise<Job> {
  const job = await getJob(jobId);
  if (!job) throw new Error('job not found');
  if (job.status !== 'queued') return job;                 // already dispatched: safe to call twice
  try {
    const { runId } = await runner.submit(job.id, jobDocument(job));
    await execute("UPDATE jobs SET status='submitted', runner_run_id=?, updated_at=? WHERE id=? AND status='queued'", [runId, nowIso(), job.id]);
    if (job.instance_id && job.type === 'launch') await execute("UPDATE instances SET status='launching', updated_at=? WHERE id=? AND status='queued'", [nowIso(), job.instance_id]);
    await recordEvent(actor, 'job.dispatch', 'job', job.id, { runner: runner.id });
  } catch (e) {
    await failJob(job, `could not start the job: ${(e as Error).message.slice(0, 200)}`, true);       // it never ran, so it rented nothing
  }
  return (await getJob(jobId))!;
}

async function failJob(job: Job, message: string, neverRan = false): Promise<void> {
  const now = nowIso();
  await execute("UPDATE jobs SET status='failed', result=?, updated_at=?, finished_at=? WHERE id=? AND status IN ('queued','submitted','running')",
    [JSON.stringify({ command: job.type, status: 'failed', error: message, secrets_count: 0 }), now, now, job.id]);
  if (job.instance_id && job.type === 'launch') {
    await execute("UPDATE instances SET status='failed', released_at=?, updated_at=? WHERE id=? AND status IN ('queued','launching')", [neverRan ? now : null, now, job.instance_id]);
  }
  await recordEvent(SYSTEM, 'job.failed', 'job', job.id, { error: message });
}

/** The runner fetches the document once. Returns null if it was already fetched or the job is not waiting for it. */
export async function claimJobDocument(jobId: string): Promise<JobDoc | null> {
  const r = await execute("UPDATE jobs SET fetched_at=?, status='running', updated_at=? WHERE id=? AND fetched_at IS NULL AND status IN ('submitted','queued')", [nowIso(), nowIso(), jobId]);
  if (!r.changes) return null;
  const job = await getJob(jobId);
  return job ? jobDocument(job) : null;
}

/** Output text the console will show a learner: an address or a user name, never anything long or with markup. */
const ipText = (v: unknown): string | null => typeof v === 'string' && /^[0-9a-fA-F.:]{3,45}$/.test(v.trim()) ? v.trim() : null;
const shortText = (v: unknown): string | null => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(v.trim()) ? v.trim() : null;

export interface ApplyResult { applied: boolean; job: Job | null; followUp?: string }

/** The label a credential is filed under. A GPU lab started for a class is filed under its learner's enrollment, so it finds them even before they first sign in. */
function labelOf(meta: { enrollments?: Record<string, string> }, user: string): string {
  const enrollment = meta.enrollments?.[user];
  return enrollment ? enrollmentLabel(enrollment) : user;
}

/** The log so far of a job that is still running, so people can watch it: redacted like the final log, which replaces it when the job ends. */
export async function saveRunningLog(jobId: string, log: string): Promise<void> {
  const key = jobLogKey(jobId);
  await putText(key, redactLog(log).slice(-200_000));
  await execute("UPDATE jobs SET log_key = ? WHERE id = ? AND status = 'running' AND log_key IS NULL", [key, jobId]);
}

/** Apply a runner's result. Safe to call twice: a finished job is left alone. Secrets become ciphertext rows, never job fields. */
export async function applyResult(jobId: string, rawEnvelope: unknown, log?: string, actor: Actor = SYSTEM): Promise<ApplyResult> {
  const job = await getJob(jobId);
  if (!job) return { applied: false, job: null };
  if (!OPEN_JOB_STATUSES.includes(job.status)) return { applied: false, job };
  let env: Envelope;
  try { env = parseEnvelope(rawEnvelope); } catch { await failJob(job, 'the runner returned something that is not a labagent result'); return { applied: true, job: await getJob(jobId) }; }

  const now = nowIso();
  const meta = (JSON.parse(job.input) as { meta?: { labels?: Record<string, string>; enrollments?: Record<string, string>; relaunch?: Record<string, unknown> } }).meta ?? {};
  const stmts: { sql: string; params: unknown[] }[] = [];
  let destroyNow: Instance | null = null;
  const status = env.status === 'ok' ? 'succeeded' : env.status;
  const logKey = log ? jobLogKey(job.id) : null;
  if (log && logKey) await putText(logKey, redactLog(log).slice(0, 200_000));

  // Last line of defence: the envelope should hold no secrets, but if one slipped in (a step that logged a token into an error), remove it.
  const cleaned = scrubText(JSON.stringify(storableEnvelope(env)));
  stmts.push({ sql: 'UPDATE jobs SET status=?, result=?, log_key=?, updated_at=?, finished_at=? WHERE id=?',
    params: [status, cleaned.text, logKey, now, now, job.id] });

  if (job.instance_id) {
    const inst = await queryFirst<Instance>('SELECT * FROM instances WHERE id = ?', [job.instance_id]);
    if (inst && job.type === 'launch') {
      if (env.status === 'ok') {
        const learners = env.summary?.outputs?.learners ?? {};
        const urls = Object.values(learners).map(l => l.url).filter(Boolean) as string[];
        const links = { ...(env.summary?.outputs?.labs ?? {}), ...learners };       // per-lab links (GPU notebooks) or per-learner ones
        const host = env.summary?.outputs?.host;
        const url = urls.length === 1 ? urls[0] : host ? `https://${host}` : (env.summary?.outputs?.app_url ?? env.summary?.outputs?.url ?? env.summary?.outputs?.workspace_url ?? null);
        const ip = ipText(env.summary?.outputs?.ip ?? env.summary?.outputs?.public_ip), sshUser = shortText(env.summary?.outputs?.ssh_user);
        stmts.push({ sql: 'UPDATE instances SET credential_id = NULL WHERE id = ?', params: [inst.id] });     // before the delete: foreign key
        stmts.push({ sql: 'DELETE FROM credentials WHERE instance_id = ?', params: [inst.id] });
        let firstCred: string | null = null;
        for (const s of env.secrets ?? []) {
          const cid = generateId();
          firstCred ??= cid;
          stmts.push({ sql: 'INSERT INTO credentials (id, instance_id, learner_label, learner_id, url, kind, ciphertext, created_at, slot) VALUES (?,?,?,?,?,?,?,?,?)',
            params: [cid, inst.id, labelOf(meta, s.user), meta.labels?.[s.user] ?? null, links[s.user]?.url ?? null, s.kind, s.ciphertext, now, links[s.user]?.url ? s.user : null] });
        }
        stmts.push({ sql: "UPDATE instances SET status='running', url=?, ip=?, ssh_user=?, credential_id=?, started_at=?, expires_at=?, updated_at=? WHERE id=?",
          params: [url, ip, sshUser, firstCred, now, new Date(Date.now() + Math.min(inst.initial_hours, inst.hours) * 3600_000).toISOString(), now, inst.id] });
        // A GPU lab started on "auto" learns here which cloud labagent took. Destroy goes to that cloud from now on.
        const cloud = env.summary?.outputs?.cloud;
        if (inst.lab_slug === GPU_LAB && typeof cloud === 'string' && cloud !== 'auto' && CLOUD_IDS.includes(cloud)) {
          stmts.push({ sql: 'UPDATE instances SET platform = ? WHERE id = ?', params: [cloud, inst.id] });
        }
        // A pack that knows its price (GPU machines) reports it. From then on the estimate is the real rate times the hours the machine may run.
        const rate = env.summary?.outputs?.hourly_cents;
        if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && rate < 1_000_000) {
          stmts.push({ sql: 'UPDATE instances SET hourly_cents=?, cost_estimate_cents=? WHERE id=?', params: [Math.round(rate), Math.round(rate * inst.hours), inst.id] });
        }
      } else {
        // A failed launch may have created resources. Keep its credentials so the owner can still reach a half-built lab, and mark it failed.
        for (const s of env.secrets ?? []) {
          stmts.push({ sql: 'INSERT INTO credentials (id, instance_id, learner_label, learner_id, url, kind, ciphertext, created_at) VALUES (?,?,?,?,?,?,?,?)',
            params: [generateId(), inst.id, labelOf(meta, s.user), meta.labels?.[s.user] ?? null, null, s.kind, s.ciphertext, now] });
        }
        // A failed GPU launch costs money for every minute the machine lives. labagent deletes what it rented and says so (summary.cleanup). If it did not
        // say so (it was killed, or the delete failed), the console sends its own destroy right now instead of waiting for the sweep.
        const gpu = inst.lab_slug === GPU_LAB;
        const gone = ['deleted', 'nothing'].includes(String(env.summary?.cleanup?.action));
        stmts.push({ sql: "UPDATE instances SET status='failed', released_at=?, updated_at=? WHERE id=?", params: [gpu && gone ? now : null, now, inst.id] });
        destroyNow = gpu && !gone ? inst : null;
      }
    }
    if (inst && job.type === 'destroy' && env.status === 'ok') {
      stmts.push({ sql: 'UPDATE instances SET credential_id = NULL WHERE id = ?', params: [inst.id] });
      stmts.push({ sql: 'DELETE FROM credentials WHERE instance_id = ?', params: [inst.id] });
      // A reset is destroy then launch: the instance goes back to queued instead of destroyed, and the launch is created below.
      stmts.push({ sql: "UPDATE instances SET status=?, url=NULL, ip=NULL, ssh_user=NULL, credential_id=NULL, started_at=NULL, expires_at=NULL, updated_at=? WHERE id=?", params: [meta.relaunch ? 'queued' : 'destroyed', now, inst.id] });
    }
  }
  await executeMany(stmts);
  await recordEvent(actor, 'job.result', 'job', job.id, { status, secrets: env.secrets?.length ?? 0 });
  if (cleaned.found.length) await recordEvent(SYSTEM, 'job.result.scrubbed', 'job', job.id, { kinds: cleaned.found });
  let followUp: string | undefined;
  if (job.type === 'destroy' && env.status === 'ok' && meta.relaunch && job.instance_id) {
    const next = await createJob({ type: 'launch', input: meta.relaunch, runner: job.runner, createdBy: job.created_by, instanceId: job.instance_id, cohortId: job.cohort_id }, actor);
    followUp = next.job.id;      // the caller dispatches it: this module never holds a runner
  }
  if (destroyNow && job.type === 'launch') {
    const lab = await getLab(destroyNow.lab_slug).catch(() => null);
    const d = await createJob({ type: 'destroy', input: buildDestroyInput(lab ?? { slug: destroyNow.lab_slug, params: [] }, destroyNow.labagent_name, destroyNow.platform),
      runner: job.runner, createdBy: 'system', instanceId: destroyNow.id, cohortId: destroyNow.cohort_id, dedupeKey: `destroy:${destroyNow.id}` }, SYSTEM);
    await recordEvent(SYSTEM, 'instance.destroy', 'instance', destroyNow.id, { reason: 'launch_failed' });
    followUp = d.job.id;
  }
  return { applied: true, job: await getJob(jobId), followUp };
}

export async function listCredentials(instanceId: string): Promise<Credential[]> {
  return query<Credential>('SELECT * FROM credentials WHERE instance_id = ? ORDER BY learner_label', [instanceId]);
}
