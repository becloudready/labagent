import { beforeEach, describe, expect, it, vi } from 'vitest';
import { query, queryFirst, execute } from '@/lib/db';
import { addInstance, freshDb, seedBasics } from './helpers/db';
import { applyResult, claimJobDocument, createJob, dispatchJob, jobDocument, redactLog } from '@/lib/jobs/service';
import { buildDestroyInput, buildLaunchInput, instanceName, learnerLabel } from '@/lib/jobs/build';
import { getText } from '@/lib/objects';
import type { Lab, Instance, Job } from '@/lib/types';
import type { Runner } from '@/lib/runners/types';

const PUB = '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----';
const ok = (outputs: object, secrets: object[] = []) => ({ command: 'launch', status: 'ok', summary: { outputs }, secrets });

beforeEach(async () => { await freshDb(); await seedBasics(); process.env.CREDENTIALS_PUBLIC_KEY = PUB; });

async function launchJob(extra: Record<string, unknown> = {}) {
  await addInstance('inst1', 'l1', 'c1');
  const lab = (await queryFirst<{ params: string; platforms: string }>("SELECT * FROM labs WHERE slug='rag-ide'"))!;
  const input = buildLaunchInput({ lab: { slug: 'rag-ide', platforms: JSON.parse(lab.platforms), params: JSON.parse(lab.params) } as Lab,
    platform: 'local', name: 'lab-inst1', hours: 4, labels: { ul1: 'l1' }, ...extra });
  return (await createJob({ type: 'launch', input, runner: 'local', createdBy: 'l1', instanceId: 'inst1', cohortId: 'c1' })).job;
}

describe('building job input', () => {
  const lab = { slug: 'rag-ide', platforms: ['local', 'ec2'], params: [{ name: 'platform' }, { name: 'hours' }, { name: 'learners' }, { name: 'show_passwords' }] } as unknown as Lab;
  it('passes only declared parameters and always silences password printing', () => {
    const i = buildLaunchInput({ lab, platform: 'ec2', name: 'lab-1', hours: 6, labels: { ua: 'a', ub: 'b' } });
    expect(i.params).toEqual({ platform: 'ec2', hours: 6, learners: 'ua,ub', show_passwords: 'no' });
    expect(i.meta.labels).toEqual({ ua: 'a', ub: 'b' });
  });
  it('rejects other platforms, bad hours, bad names, and unsafe or unknown extras', () => {
    const b = { lab, platform: 'local', name: 'lab-1', hours: 4, labels: {} };
    expect(() => buildLaunchInput({ ...b, platform: 'modal' })).toThrow(/does not run on/);
    expect(() => buildLaunchInput({ ...b, hours: 0 })).toThrow(/hours/);
    expect(() => buildLaunchInput({ ...b, hours: 25 })).toThrow(/hours/);
    expect(() => buildLaunchInput({ ...b, name: 'Bad Name' })).toThrow(/name/);
    expect(() => buildLaunchInput({ ...b, extra: { nope: 1 } })).toThrow(/unknown parameter/);
    expect(() => buildLaunchInput({ ...b, extra: { image: '/etc' } })).toThrow();
  });
  it('destroy carries the platform and nothing else', () => {
    expect(buildDestroyInput(lab, 'lab-1', 'ec2')).toMatchObject({ command: 'destroy', pack: 'rag-ide', params: { platform: 'ec2' } });
  });
  it('makes valid names and labels', () => {
    expect(instanceName('AbC-123_xyz0987654321')).toMatch(/^lab-[a-z0-9]{1,10}$/);
    expect(learnerLabel('USER-1234-abcd-5678')).toBe('uuser1234');
    expect(learnerLabel('a@bcom.test')).not.toContain('@');
  });
});

describe('createJob', () => {
  it('is idempotent per dedupe key while a job is open', async () => {
    await addInstance('i9', 'l1');
    const mk = () => createJob({ type: 'destroy', input: { command: 'destroy' }, runner: 'local', createdBy: 'system', instanceId: 'i9', dedupeKey: 'destroy:i9' });
    const a = await mk(); const b = await mk();
    expect(a.created).toBe(true); expect(b.created).toBe(false); expect(b.job.id).toBe(a.job.id);
    await execute("UPDATE jobs SET status='succeeded' WHERE id=?", [a.job.id]);
    expect((await mk()).created).toBe(true);
  });
  it('audits job creation', async () => {
    await launchJob();
    expect((await query('SELECT action FROM events')).map(e => (e as { action: string }).action)).toContain('job.launch.create');
  });
});

describe('job document', () => {
  it('adds run_id and the public key, and drops console-only meta', async () => {
    const job = await launchJob();
    const doc = jobDocument(job);
    expect(doc).toMatchObject({ run_id: job.id, command: 'launch', pack: 'rag-ide', secrets_pubkey_pem: PUB });
    expect(JSON.stringify(doc)).not.toContain('labels');
  });
  it('is served once', async () => {
    const job = await launchJob();
    await execute("UPDATE jobs SET status='submitted' WHERE id=?", [job.id]);
    expect(await claimJobDocument(job.id)).not.toBeNull();
    expect(await claimJobDocument(job.id)).toBeNull();
    expect((await queryFirst<Job>('SELECT * FROM jobs WHERE id=?', [job.id]))!.status).toBe('running');
  });
  it('is not served for a job that was never dispatched or has finished', async () => {
    const job = await launchJob();
    await execute("UPDATE jobs SET status='succeeded' WHERE id=?", [job.id]);
    expect(await claimJobDocument(job.id)).toBeNull();
  });
});

describe('dispatchJob', () => {
  const runner = (submit: Runner['submit']): Runner => ({ id: 'local', submit });
  it('submits once and marks job submitted and instance launching', async () => {
    const job = await launchJob();
    const submit = vi.fn(async () => ({ runId: 'r-1' }));
    const out = await dispatchJob(job.id, runner(submit));
    expect(out).toMatchObject({ status: 'submitted', runner_run_id: 'r-1' });
    expect((await queryFirst<Instance>("SELECT * FROM instances WHERE id='inst1'"))!.status).toBe('launching');
    await dispatchJob(job.id, runner(submit));
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it('fails the job and instance when the runner refuses, with the reason', async () => {
    const job = await launchJob();
    const out = await dispatchJob(job.id, runner(async () => { throw new Error('GitHub refused the dispatch (HTTP 404)'); }));
    expect(out.status).toBe('failed');
    expect(out.result).toContain('HTTP 404');
    expect((await queryFirst<Instance>("SELECT * FROM instances WHERE id='inst1'"))!.status).toBe('failed');
  });
});

describe('applyResult', () => {
  it('launch ok: instance running with URL, expiry, and ciphertext stored apart from the job result', async () => {
    const job = await launchJob();
    const env = ok({ learners: { ul1: { url: 'https://lab.example/ul1' } } }, [{ user: 'ul1', kind: 'ide_password', ciphertext: 'Q0lQSEVS' }]);
    const r = await applyResult(job.id, env, 'step 1\nstep 2');
    expect(r.applied).toBe(true);
    const inst = (await queryFirst<Instance>("SELECT * FROM instances WHERE id='inst1'"))!;
    expect(inst).toMatchObject({ status: 'running', url: 'https://lab.example/ul1' });
    expect(Date.parse(inst.expires_at!) - Date.now()).toBeGreaterThan(1.9 * 3600_000);   // first session is initial_hours (2), not the 4h hard cap
    expect(Date.parse(inst.expires_at!) - Date.now()).toBeLessThan(2.1 * 3600_000);
    const cred = (await queryFirst<{ ciphertext: string; learner_id: string; id: string }>('SELECT * FROM credentials'))!;
    expect(cred).toMatchObject({ ciphertext: 'Q0lQSEVS', learner_id: 'l1' });
    expect(inst.credential_id).toBe(cred.id);
    const stored = (await queryFirst<Job>('SELECT * FROM jobs WHERE id=?', [job.id]))!;
    expect(stored.status).toBe('succeeded');
    expect(stored.result).not.toContain('Q0lQSEVS');
    expect(JSON.parse(stored.result!).secrets_count).toBe(1);
    expect(await getText(stored.log_key!)).toBe('step 1\nstep 2');
  });
  it('shared host: uses https://host when there are several learners', async () => {
    const job = await launchJob();
    await applyResult(job.id, ok({ host: '1-2-3-4.sslip.io', learners: { a: { url: 'u1' }, b: { url: 'u2' } } }));
    expect((await queryFirst<Instance>("SELECT * FROM instances WHERE id='inst1'"))!.url).toBe('https://1-2-3-4.sslip.io');
  });
  it('launch failed: instance failed, passwords already minted are kept', async () => {
    const job = await launchJob();
    await applyResult(job.id, { command: 'launch', status: 'failed', error: 'boom', secrets: [{ user: 'ul1', kind: 'ide_password', ciphertext: 'Q0M=' }] });
    expect((await queryFirst<Instance>("SELECT * FROM instances WHERE id='inst1'"))!.status).toBe('failed');
    expect((await query('SELECT id FROM credentials')).length).toBe(1);
    expect((await queryFirst<Job>('SELECT * FROM jobs WHERE id=?', [job.id]))!.status).toBe('failed');
  });
  it('destroy ok: destroyed, URL and credentials removed', async () => {
    const l = await launchJob();
    await applyResult(l.id, ok({ learners: { ul1: { url: 'u' } } }, [{ user: 'ul1', kind: 'ide_password', ciphertext: 'Q0M=' }]));
    const d = (await createJob({ type: 'destroy', input: { command: 'destroy', pack: 'rag-ide', name: 'lab-inst1', params: {} }, runner: 'local', createdBy: 'l1', instanceId: 'inst1' })).job;
    await applyResult(d.id, { command: 'destroy', status: 'ok' });
    expect((await queryFirst<Instance>("SELECT * FROM instances WHERE id='inst1'"))).toMatchObject({ status: 'destroyed', url: null, expires_at: null });
    expect((await query('SELECT id FROM credentials')).length).toBe(0);
  });
  it('destroy failed: the instance keeps its status so cleanup retries it', async () => {
    const l = await launchJob();
    await applyResult(l.id, ok({ learners: { ul1: { url: 'u' } } }));
    const d = (await createJob({ type: 'destroy', input: { command: 'destroy' }, runner: 'local', createdBy: 'system', instanceId: 'inst1' })).job;
    await applyResult(d.id, { command: 'destroy', status: 'failed', error: 'x' });
    expect((await queryFirst<Instance>("SELECT * FROM instances WHERE id='inst1'"))!.status).toBe('running');
  });
  it('is idempotent: a second callback changes nothing', async () => {
    const job = await launchJob();
    await applyResult(job.id, ok({ learners: { ul1: { url: 'u1' } } }, [{ user: 'ul1', kind: 'k', ciphertext: 'QQ==' }]));
    const again = await applyResult(job.id, ok({ learners: { ul1: { url: 'OTHER' } } }, [{ user: 'ul1', kind: 'k', ciphertext: 'Qg==' }]));
    expect(again.applied).toBe(false);
    expect((await query('SELECT id FROM credentials')).length).toBe(1);
    expect((await queryFirst<Instance>("SELECT * FROM instances WHERE id='inst1'"))!.url).toBe('u1');
  });
  it('rejects garbage as a failed job rather than crashing', async () => {
    const job = await launchJob();
    await applyResult(job.id, { hello: 'world' });
    expect((await queryFirst<Job>('SELECT * FROM jobs WHERE id=?', [job.id]))!.status).toBe('failed');
  });
  it('ignores a result for an unknown job', async () => {
    expect((await applyResult('nope', ok({}))).job).toBeNull();
  });
});

describe('log redaction', () => {
  it('removes passwords, provider keys and bearer tokens', () => {
    const out = redactLog('ana: https://x   password: Sup3rSecret!\nGROQ gsk_abcdefghijklmnopqrstuv\nAuthorization: Bearer abcdefghijklmnop1234567890\nfine line');
    expect(out).not.toMatch(/Sup3rSecret|gsk_abc|abcdefghijklmnop1234567890/);
    expect(out).toContain('fine line');
  });
});
