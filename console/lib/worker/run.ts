// Runs queued jobs on this machine, one at a time: `labagent instance create|delete --job <file> --output <file>`, then the result is applied.
// The jobs table is the queue (status 'submitted', not yet fetched), so a restart loses nothing; recover() deals with a job that was running when it stopped.
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execute, query } from '@/lib/db';
import { recordEvent, SYSTEM } from '@/lib/events';
import { applyResult, claimJobDocument, dispatchJob, saveRunningLog } from '@/lib/jobs/service';
import { parseEnvelope, type Envelope } from '@/lib/envelope';
import { getRunner } from '@/lib/runners';
import type { JobDoc, Runner } from '@/lib/runners/types';
import type { Job } from '@/lib/types';
import { LAB_KIND } from '@/lib/gpu';
import { childEnv } from './env';

export interface Exec { (doc: JobDoc, opts: { bin: string; timeoutMs: number; tmpRoot: string; onLog?: (log: string) => void }): Promise<{ envelope: Envelope; log: string }> }

export interface WorkerOptions {
  bin?: string;              // labagent executable (LABAGENT_BIN, default "labagent" on PATH)
  timeoutMs?: number;        // a job running longer is stopped (LABAGENT_JOB_TIMEOUT_MIN, default 90)
  tmpRoot?: string;          // where job files are written for the length of one job
  exec?: Exec;               // tests replace the process
  runner?: Runner;
  liveLogMs?: number;        // how often the log so far is saved while a job runs
}

const LOG_MAX = 200_000;

const failed = (doc: JobDoc, error: string): Envelope => ({ command: doc.command, run_id: doc.run_id, status: 'failed', error });

/**
 * The console stores a job as {command: launch | destroy, pack: lab slug, ...}. labagent 0.4.4 takes the verb on its command line and the job as
 * {run_id, kind, name, params, mode?, secrets_pubkey_pem?}. Translated here, at the one place labagent is run, so jobs queued before an upgrade still run.
 */
export function labagentJob(doc: JobDoc): { verb: 'create' | 'delete'; file: Record<string, unknown> } | { error: string } {
  const verb = doc.command === 'launch' ? 'create' : doc.command === 'destroy' ? 'delete' : null;
  if (!verb) return { error: `labagent has no ${String(doc.command).slice(0, 40)} command: only instances are created and deleted` };
  if (!doc.pack) return { error: 'the job names no lab' };
  // Every console lab is a JupyterLab, and labagent's own default is a plain VM (app none): a launch asks for jupyter unless the job says otherwise.
  const params = verb === 'create' ? { app: 'jupyter', ...(doc.params ?? {}) } : (doc.params ?? {});
  const file: Record<string, unknown> = { run_id: doc.run_id, kind: LAB_KIND[doc.pack] ?? doc.pack, name: doc.name, params };
  if (doc.mode) file.mode = doc.mode;
  if (doc.secrets_pubkey_pem) file.secrets_pubkey_pem = doc.secrets_pubkey_pem;
  return { verb, file };
}

/** One labagent process. The job file holds the roster: it is 0600 in a 0700 directory and removed as soon as the process ends. */
export const execLabagent: Exec = async (doc, { bin, timeoutMs, tmpRoot, onLog }) => {
  await fs.promises.mkdir(tmpRoot, { recursive: true, mode: 0o700 });
  const dir = await fs.promises.mkdtemp(path.join(tmpRoot, 'job-'));
  const jobFile = path.join(dir, 'job.json'), outFile = path.join(dir, 'result.json');
  const job = labagentJob(doc);
  try {
    if ('error' in job) return { envelope: failed(doc, job.error), log: '' };
    await fs.promises.writeFile(jobFile, JSON.stringify(job.file), { mode: 0o600 });
    const { code, log, timedOut, spawnError } = await new Promise<{ code: number | null; log: string; timedOut: boolean; spawnError?: string }>(resolve => {
      let log = '', timedOut = false, done = false;
      // Its own process group, so a timeout stops everything labagent started (tofu, ssh), not only labagent: a child left behind would keep running
      // against the cloud and hold the output pipes open.
      const child = spawn(bin, ['instance', job.verb, '--job', jobFile, '--output', outFile], { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], cwd: dir, detached: true });
      const killGroup = (sig: NodeJS.Signals) => { try { if (child.pid) process.kill(-child.pid, sig); } catch { /* already gone */ } };
      const keep = (d: Buffer) => { log = (log + d.toString()).slice(-LOG_MAX); onLog?.(log); };
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      const timer = setTimeout(() => { timedOut = true; killGroup('SIGTERM'); setTimeout(() => killGroup('SIGKILL'), 30_000).unref(); }, timeoutMs);
      const finish = (r: { code: number | null; spawnError?: string }) => { if (done) return; done = true; clearTimeout(timer); resolve({ ...r, log, timedOut }); };
      child.on('error', e => finish({ code: null, spawnError: e.message }));
      child.on('close', c => finish({ code: c }));
    });
    if (spawnError) return { envelope: failed(doc, `could not start labagent: ${spawnError}`), log };
    let envelope: Envelope;
    try { envelope = parseEnvelope(JSON.parse(await fs.promises.readFile(outFile, 'utf-8'))); }
    catch { envelope = failed(doc, timedOut ? `stopped after ${Math.round(timeoutMs / 60_000)} minutes` : `labagent produced no result (exit ${code ?? 'signal'})`); }
    if (timedOut && envelope.status === 'ok') envelope = failed(doc, `stopped after ${Math.round(timeoutMs / 60_000)} minutes`);
    return { envelope, log };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
};

function options(o: WorkerOptions) {
  const min = Number(process.env.LABAGENT_JOB_TIMEOUT_MIN);
  return {
    bin: o.bin ?? process.env.LABAGENT_BIN ?? 'labagent',
    timeoutMs: o.timeoutMs ?? (Number.isFinite(min) && min > 0 ? min : 90) * 60_000,
    tmpRoot: o.tmpRoot ?? path.join(process.env.CONSOLE_DATA_DIR ?? os.tmpdir(), 'tmp'),
    exec: o.exec ?? execLabagent,
    runner: o.runner ?? getRunner(),
    liveLogMs: o.liveLogMs ?? 3000,
  };
}

/** Run the oldest waiting job, if any. Returns its id, or null when there was nothing to do. */
export async function runNext(o: WorkerOptions = {}): Promise<string | null> {
  const opts = options(o);
  const next = await query<{ id: string }>("SELECT id FROM jobs WHERE status = 'submitted' AND fetched_at IS NULL ORDER BY created_at, id LIMIT 1");
  if (!next.length) return null;
  const id = next[0].id;
  const doc = await claimJobDocument(id);          // atomic: only one caller gets it
  if (!doc) return id;
  let envelope: Envelope, log = '';
  // The log so far is saved every few seconds, so the job page and the GPU Logs window show progress during a 20-minute launch.
  let latest = '', timer: NodeJS.Timeout | null = null, saving: Promise<void> = Promise.resolve();
  const save = () => { timer = null; const text = latest; saving = saving.then(() => saveRunningLog(id, text)).catch(() => { /* the final log still lands */ }); };
  const onLog = (text: string) => { latest = text; if (!timer) timer = setTimeout(save, opts.liveLogMs); };
  try { ({ envelope, log } = await opts.exec(doc, { bin: opts.bin, timeoutMs: opts.timeoutMs, tmpRoot: opts.tmpRoot, onLog })); }
  catch (e) { envelope = failed(doc, `the worker failed: ${(e as Error).message.slice(0, 200)}`); }
  if (timer) clearTimeout(timer);
  await saving;                                    // the final log below must not be overwritten by a late save
  const r = await applyResult(id, envelope, log);
  if (r.followUp) await dispatchJob(r.followUp, opts.runner);
  return id;
}

export interface Recovery { requeued: number; failed: number; dispatched: number }

/**
 * At start. A job left 'running' was cut off when the process stopped:
 * - a destroy is put back in the queue (labagent's destroy is idempotent and its state is on disk);
 * - anything else is failed. A failed GPU launch queues its own destroy (applyResult), and the sweep destroys other failed launches after its grace period.
 * Jobs left 'queued' were never handed to the runner: they are dispatched now.
 */
export async function recover(o: WorkerOptions = {}): Promise<Recovery> {
  const opts = options(o);
  const rep: Recovery = { requeued: 0, failed: 0, dispatched: 0 };
  for (const j of await query<Pick<Job, 'id' | 'type'>>("SELECT id, type FROM jobs WHERE status = 'running' ORDER BY created_at")) {
    if (j.type === 'destroy') {
      const r = await execute("UPDATE jobs SET status='submitted', fetched_at=NULL, updated_at=? WHERE id=? AND status='running'", [new Date().toISOString(), j.id]);
      if (r.changes) { rep.requeued++; await recordEvent(SYSTEM, 'job.requeued', 'job', j.id, { reason: 'restart' }); }
      continue;
    }
    const r = await applyResult(j.id, { command: j.type, run_id: j.id, status: 'failed', error: 'the console stopped while this job was running' });
    if (r.applied) rep.failed++;
    if (r.followUp) await dispatchJob(r.followUp, opts.runner);
  }
  for (const j of await query<{ id: string }>("SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at")) {
    await dispatchJob(j.id, opts.runner);
    rep.dispatched++;
  }
  return rep;
}
