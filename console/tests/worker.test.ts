import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execute, queryFirst, query } from '@/lib/db';
import { createJob, dispatchJob } from '@/lib/jobs/service';
import { getText, jobLogKey } from '@/lib/objects';
import { LocalRunner } from '@/lib/runners/local';
import { getRunner } from '@/lib/runners';
import { execLabagent, recover, runNext, type Exec } from '@/lib/worker/run';
import { childEnv } from '@/lib/worker/env';
import { drain, takeLock } from '@/lib/worker/loop';
import type { Job } from '@/lib/types';
import { addInstance, freshDb, seedBasics } from './helpers/db';

const runner = new LocalRunner();
const job = (id: string) => queryFirst<Job>('SELECT * FROM jobs WHERE id = ?', [id]);

function fakeLabagent(body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-labagent-'));
  const bin = join(dir, 'labagent');
  writeFileSync(bin, `#!/bin/sh\n# args: run --job FILE --output FILE\nJOB="$3"\nOUT="$5"\n${body}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

beforeEach(async () => { await freshDb(); await seedBasics(); });
afterEach(() => { vi.unstubAllEnvs(); });

async function queued(type: 'launch' | 'destroy' = 'launch', instanceId = 'x1') {
  const { job: j } = await createJob({ type, input: { command: type, pack: 'rag-ide', name: `lab-${instanceId}` }, runner: 'local', createdBy: 'i1', instanceId });
  await dispatchJob(j.id, runner);
  return j.id;
}

describe('LocalRunner', () => {
  it('accepts a job without running anything: the jobs table is the queue', async () => {
    expect(await runner.submit('j1', { run_id: 'j1', command: 'launch' })).toEqual({ runId: 'j1' });
    await expect(runner.submit('j1', { run_id: 'other', command: 'launch' })).rejects.toThrow(/run_id/);
    expect(getRunner().id).toBe('local');
  });
});

describe('the worker', () => {
  it('runs the oldest waiting job and applies its result', async () => {
    await addInstance('x1', 'l1', null, 'queued');
    const id = await queued();
    const exec: Exec = async doc => ({ envelope: { command: doc.command, run_id: doc.run_id, status: 'ok', summary: { outputs: { host: 'h.example.com' } } }, log: 'done' });
    expect(await runNext({ exec, runner })).toBe(id);
    expect((await job(id))!.status).toBe('succeeded');
    expect((await queryFirst<{ status: string; url: string }>("SELECT status, url FROM instances WHERE id='x1'"))).toEqual({ status: 'running', url: 'https://h.example.com' });
    expect(await runNext({ exec, runner })).toBeNull();
  });

  it('records a thrown error as a failed job instead of leaving it running', async () => {
    await addInstance('x1', 'l1');
    const id = await queued();
    await runNext({ exec: async () => { throw new Error('boom'); }, runner });
    const j = (await job(id))!;
    expect(j.status).toBe('failed');
    expect(j.result).toContain('boom');
  });

  it('saves the log while the job runs, redacted, and the final log replaces it', async () => {
    await addInstance('x1', 'l1');
    const id = await queued();
    let during: { key: string | null; text: string | null } = { key: null, text: null };
    const exec: Exec = async (doc, o) => {
      o.onLog?.('step 1: host\npassword=hunter2-secret-value\n');
      await new Promise(r => setTimeout(r, 60));
      const j = (await job(id))!;
      during = { key: j.log_key, text: await getText(jobLogKey(id)) };
      o.onLog?.('step 1: host\nstep 2: setup\n');                    // a late line: must not overwrite the final log
      return { envelope: { command: doc.command, run_id: doc.run_id, status: 'ok' }, log: 'step 1: host\nstep 2: setup\nstep 3: done\n' };
    };
    await runNext({ exec, runner, liveLogMs: 10 });
    expect(during.key).toBe(jobLogKey(id));
    expect(during.text).toContain('step 1: host');
    expect(during.text).not.toContain('hunter2-secret-value');
    await new Promise(r => setTimeout(r, 40));
    expect(await getText(jobLogKey(id))).toContain('step 3: done');
    expect((await job(id))!.status).toBe('succeeded');
  });

  it('runs jobs one after another, never two at once', async () => {
    for (const x of ['a', 'b', 'c']) { await addInstance(x, 'l1'); await queued('launch', x); }
    let live = 0, most = 0;
    const exec: Exec = async doc => { live++; most = Math.max(most, live); await new Promise(r => setTimeout(r, 10)); live--; return { envelope: { command: doc.command, status: 'ok' }, log: '' }; };
    const [a, b] = await Promise.all([drain({ exec, runner }), drain({ exec, runner })]);
    expect(a + b).toBe(3);
    expect(most).toBe(1);
  });
});

describe('recovery after a restart', () => {
  it('puts an interrupted destroy back in the queue and fails an interrupted launch', async () => {
    await addInstance('x1', 'l1', null, 'running'); await addInstance('x2', 'l1', null, 'launching');
    const d = await queued('destroy', 'x1'); const l = await queued('launch', 'x2');
    await execute("UPDATE jobs SET status='running', fetched_at=? WHERE id IN (?,?)", [new Date().toISOString(), d, l]);
    expect(await recover({ runner })).toEqual({ requeued: 1, failed: 1, dispatched: 0 });
    expect((await job(d))!).toMatchObject({ status: 'submitted', fetched_at: null });
    expect((await job(l))!.status).toBe('failed');
    expect((await queryFirst<{ status: string }>("SELECT status FROM instances WHERE id='x2'"))!.status).toBe('failed');
  });
  it('dispatches jobs that were created but never handed over', async () => {
    await addInstance('x1', 'l1');
    const { job: j } = await createJob({ type: 'launch', input: { command: 'launch' }, runner: 'local', createdBy: 'i1', instanceId: 'x1' });
    expect((await recover({ runner })).dispatched).toBe(1);
    expect((await job(j.id))!.status).toBe('submitted');
  });
});

describe('the labagent process', () => {
  const opts = (bin: string) => ({ bin, timeoutMs: 10_000, tmpRoot: mkdtempSync(join(tmpdir(), 'jobs-')) });
  const doc = { run_id: 'job-1', command: 'launch', learners: [{ learner_id: 'l1', username: 'student1' }] };

  it('runs labagent with the job file, reads the result, and removes the job file afterwards', async () => {
    const o = opts(fakeLabagent(`stat -f %Lp "$JOB" 2>/dev/null || stat -c %a "$JOB"; echo '{"command":"launch","status":"ok"}' > "$OUT"`));
    const r = await execLabagent(doc, o);
    expect(r.envelope.status).toBe('ok');
    expect(r.log.trim()).toBe('600');                 // the roster file was readable by its owner only
    expect(readdirSync(o.tmpRoot)).toEqual([]);
  });
  it('turns a crash with no result into a failed envelope and keeps the log', async () => {
    const r = await execLabagent(doc, opts(fakeLabagent('echo "something broke" >&2; exit 2')));
    expect(r.envelope).toMatchObject({ status: 'failed', error: expect.stringMatching(/no result/) });
    expect(r.log).toContain('something broke');
  });
  it('reports a missing binary', async () => {
    const r = await execLabagent(doc, opts('/nonexistent/labagent'));
    expect(r.envelope.error).toMatch(/could not start labagent/);
  });
  it('stops a job that runs too long', async () => {
    const r = await execLabagent(doc, { ...opts(fakeLabagent('sleep 5')), timeoutMs: 200 });
    expect(r.envelope).toMatchObject({ status: 'failed', error: expect.stringMatching(/stopped after/) });
  });
  it('never hands the console secrets to labagent', async () => {
    vi.stubEnv('JWT_SECRET', 'j'.repeat(40)); vi.stubEnv('CREDENTIALS_PRIVATE_KEY', 'PRIVATE'); vi.stubEnv('CONSOLE_ADMIN_PASSWORD', 'p'.repeat(20));
    vi.stubEnv('SHADEFORM_API_KEY', 'sk'); vi.stubEnv('LABAGENT_ALLOWED_ACCOUNTS', '123456789012');
    const r = await execLabagent(doc, opts(fakeLabagent(`env > "$OUT.env"; cp "$OUT.env" /dev/stderr; echo '{"command":"launch","status":"ok"}' > "$OUT"`)));
    expect(r.log).toContain('SHADEFORM_API_KEY=sk');
    expect(r.log).toContain('LABAGENT_ALLOWED_ACCOUNTS=');
    for (const k of ['JWT_SECRET', 'CREDENTIALS_PRIVATE_KEY', 'CONSOLE_ADMIN_PASSWORD']) expect(r.log).not.toContain(`${k}=`);
  });
});

describe('childEnv', () => {
  it('passes cloud logins and labagent settings, nothing else', () => {
    const env = childEnv({ PATH: '/bin', HOME: '/h', AWS_REGION: 'us-east-1', NEBIUS_PROJECT_ID: 'p', JWT_SECRET: 'x', RESEND_API_KEY: 'r', LABAGENT_HOME: '/d', RANDOM: 'y', CONSOLE_DATA_DIR: '/d' });
    expect(Object.keys(env).sort()).toEqual(['AWS_REGION', 'HOME', 'LABAGENT_HOME', 'NEBIUS_PROJECT_ID', 'NO_COLOR', 'PATH', 'PYTHONUNBUFFERED']);
  });
});

describe('the worker lock', () => {
  it('lets one process hold it, and takes over a lock left by a process that is gone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lock-'));
    takeLock(dir);
    takeLock(dir);                                         // the same process again is fine
    expect(readFileSync(join(dir, 'worker.lock'), 'utf-8')).toBe(String(process.pid));
    writeFileSync(join(dir, 'worker.lock'), '999999');      // no such process
    takeLock(dir);
    expect(existsSync(join(dir, 'worker.lock'))).toBe(true);
    writeFileSync(join(dir, 'worker.lock'), '1');           // pid 1 is always alive
    expect(() => takeLock(dir)).toThrow(/another console process/);
  });
});

it('keeps unrelated rows alone', async () => {
  expect(await query("SELECT id FROM jobs")).toEqual([]);
});
