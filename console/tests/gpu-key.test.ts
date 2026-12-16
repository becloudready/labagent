import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, query, queryFirst } from '@/lib/db';
import { freshDb, seedBasics } from './helpers/db';
import { syncLabs } from '@/lib/labs-sync';
import { applyResult } from '@/lib/jobs/service';
import { runCleanup } from '@/lib/cron/cleanup';
import { launchGpu, listGpuSessions } from '@/lib/services/gpu';
import { getGpuKey, gpuKeyPanel, setGpuKey } from '@/lib/services/gpu-key';
import { getInstance } from '@/lib/services/instances';
import { instanceLog } from '@/lib/services/admin';
import { GPU_LAB } from '@/lib/gpu';
import { ServiceError } from '@/lib/services/errors';
import type { Actor } from '@/lib/permissions';
import type { Runner } from '@/lib/runners/types';
import type { EventRow, Job } from '@/lib/types';

const learner: Actor = { id: 'l1', email: 'l@example.com', cRole: 'learner' };
const instructor: Actor = { id: 'i1', email: 'i@example.com', cRole: 'instructor' };
const admin: Actor = { id: 'a1', email: 'a@example.com', cRole: 'admin' };
const env = { ...process.env };

const names = ['cloud', 'instance_type', 'vendor', 'region', 'location', 'max_price', 'os', 'ssh_key_id', 'ssh_key_file', 'hours', 'mode', 'mig_profile', 'labs', 'image', 'tls',
  'domain', 'hostname', 'login_user', 'show_passwords', 'login_sudo'];
const gpuPack = { id: GPU_LAB, title: 'GPU notebooks', summary: 's', platforms: ['shadeform'], cost_tier: 'metered', params: names.map(name => ({ name, default: null, help: '', required: false })) };

const T0 = Date.parse('2026-10-24T12:00:00Z');
const submitted: string[] = [];
const runner = (): Runner => ({ id: 'local', submit: vi.fn(async (id: string) => { submitted.push(id); return { runId: `r-${id}` }; }) });
const deps = () => ({ runner: runner(), now: () => T0 });
const code = (p: Promise<unknown>) => p.then(() => 0, (e: ServiceError) => e.status);
const launchJob = async (id: string) => (await queryFirst<Job>("SELECT * FROM jobs WHERE instance_id = ? AND type = 'launch'", [id]))!;
const destroyJobs = (id: string) => query<Job>("SELECT * FROM jobs WHERE instance_id = ? AND type = 'destroy'", [id]);
const start = () => launchGpu(instructor, { card: 'h100', size: '1g.10gb', learners: 2, hours: 2, location: 'any' }, deps());
const failed = (extra: Record<string, unknown> = {}) => ({ command: 'launch:gpu-notebooks', status: 'failed', error: "step 'setup' failed: cannot log in to the VM over ssh", ...extra });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0);
  await freshDb(); await seedBasics();
  await syncLabs(JSON.stringify({ packs: [gpuPack] }));
  delete process.env.GPU_SSH_KEY_ID; process.env.CREDENTIALS_PUBLIC_KEY = 'test-public-key'; submitted.length = 0;
});
afterEach(() => { vi.useRealTimers(); process.env = { ...env }; });

describe('the GPU SSH key', () => {
  it('refuses to start a GPU lab when the console has no key to receive lab logins, and rents nothing', async () => {
    delete process.env.CREDENTIALS_PUBLIC_KEY;                  // without it labagent cannot hand the tokens back: the learner links would have no login
    expect(await code(start())).toBe(409);
    expect(await query('SELECT id FROM instances')).toEqual([]);
    expect(await query('SELECT id FROM jobs')).toEqual([]);
    expect(submitted).toEqual([]);
  });

  it('launches with no key id set and sends none: labagent finds the one shared key by its fingerprint', async () => {
    expect(await getGpuKey()).toEqual({ id: null, source: 'none' });
    const inst = await start();
    const params = (JSON.parse((await launchJob(inst.id)).input) as { params: Record<string, unknown> }).params;
    expect(params).not.toHaveProperty('ssh_key_id');            // ids differ per cloud: the runner's key file decides, and labagent checks it before renting
    expect(submitted).toHaveLength(1);
  });

  it('uses GPU_SSH_KEY_ID when nothing is set on the page, and says that is where it came from', async () => {
    process.env.GPU_SSH_KEY_ID = 'env-key';
    expect(await getGpuKey()).toEqual({ id: 'env-key', source: 'env' });
    const inst = await start();
    expect((JSON.parse((await launchJob(inst.id)).input) as { params: Record<string, unknown> }).params.ssh_key_id).toBe('env-key');
  });

  it('lets an admin set it, which beats the environment, and records who changed what', async () => {
    process.env.GPU_SSH_KEY_ID = 'env-key';
    expect(await setGpuKey(admin, '  key-9  ')).toEqual({ id: 'key-9', source: 'setting' });
    const inst = await start();
    expect((JSON.parse((await launchJob(inst.id)).input) as { params: Record<string, unknown> }).params.ssh_key_id).toBe('key-9');
    const e = (await query<EventRow>("SELECT * FROM events WHERE action = 'gpu.key.set'"))[0];
    expect(e).toMatchObject({ actor_id: 'a1' });
    expect(JSON.parse(e.details)).toEqual({ from: 'env-key', to: 'key-9', source: 'setting' });
  });

  it('falls back to the environment when an admin clears it', async () => {
    process.env.GPU_SSH_KEY_ID = 'env-key';
    await setGpuKey(admin, 'key-9');
    expect(await setGpuKey(admin, '')).toEqual({ id: 'env-key', source: 'env' });
    delete process.env.GPU_SSH_KEY_ID;
    expect(await getGpuKey()).toEqual({ id: null, source: 'none' });
  });

  it.each([[instructor], [learner]])('is not for %j to change', async actor => {
    expect(await code(setGpuKey(actor, 'key-9'))).toBe(403);
    expect(await getGpuKey()).toEqual({ id: null, source: 'none' });
  });

  it.each(['a b', 'key;rm', '../x', '-flag', 'k'.repeat(81), '$(id)'])('refuses %j as a key id', async bad => {
    expect(await code(setGpuKey(admin, bad))).toBe(400);
  });

  it('ignores a malformed GPU_SSH_KEY_ID instead of passing it on to labagent', async () => {
    process.env.GPU_SSH_KEY_ID = 'x y; reboot';
    expect(await getGpuKey()).toEqual({ id: null, source: 'none' });
  });
});

describe('what an admin sees about the key', () => {
  it('is shown to admins only', async () => {
    expect(await gpuKeyPanel(instructor)).toBeNull();
    expect(await gpuKeyPanel(learner)).toBeNull();
    expect(await gpuKeyPanel(admin)).toEqual({ key: { id: null, source: 'none' }, envKeyId: null, lastCheck: null });
  });

  it('reports the key the last launch used, its fingerprint and whether the private file matched, and never why a launch failed', async () => {
    await setGpuKey(admin, 'key-1');
    const inst = await start();
    await applyResult((await launchJob(inst.id)).id, {
      command: 'launch:gpu-notebooks', status: 'failed', error: "step 'setup' failed: cannot log in to the VM over ssh. Is ssh_key_file the private half of ssh_key_id (labagent-console, SHA256:abc)?",
      summary: { outputs: { ssh_key_id: 'key-1', ssh_key_name: 'labagent-console', ssh_key_fingerprint: 'SHA256:abc', ssh_key_verified: true }, cleanup: { action: 'deleted', host_id: 'inst-1' } } });
    const p = (await gpuKeyPanel(admin))!;
    expect(p.key).toEqual({ id: 'key-1', source: 'setting' });
    expect(p.lastCheck).toMatchObject({ keyId: 'key-1', name: 'labagent-console', fingerprint: 'SHA256:abc', verified: true });
    expect(JSON.stringify(p)).not.toMatch(/cannot log in|step 'setup'/);                                       // the reason is in the session's log, not here
  });

  it('shows nothing for a launch that never used a key, and keeps the last real use when a later launch fails early', async () => {
    await setGpuKey(admin, 'key-1');
    const first = await start();
    await applyResult((await launchJob(first.id)).id, failed({ error: "step 'preflight' failed: the SSH key file x is not the private half of key y", summary: { cleanup: { action: 'nothing' } } }));
    expect((await gpuKeyPanel(admin))!.lastCheck).toBeNull();                                                 // an old result with no key facts says nothing about the key
    const second = await start();
    await applyResult((await launchJob(second.id)).id, { command: 'launch', status: 'ok', summary: { outputs: { ssh_key_id: 'key-1', ssh_key_name: 'n', ssh_key_fingerprint: 'SHA256:abc', ssh_key_verified: false, labs: {} } } });
    const third = await start();
    await applyResult((await launchJob(third.id)).id, failed({ summary: { cleanup: { action: 'nothing' } } }));
    expect((await gpuKeyPanel(admin))!.lastCheck).toMatchObject({ keyId: 'key-1', verified: false });
  });

  it('carries nothing but ids, names and fingerprints', async () => {
    await setGpuKey(admin, 'key-1');
    const inst = await start();
    await applyResult((await launchJob(inst.id)).id, { command: 'launch', status: 'ok', summary: { outputs: { ssh_key_id: 'key-1', ssh_key_name: 'n', ssh_key_fingerprint: 'SHA256:abc', ssh_key_verified: false, labs: {} } } });
    expect(Object.keys((await gpuKeyPanel(admin))!.lastCheck!).sort()).toEqual(['at', 'fingerprint', 'keyId', 'name', 'verified']);
  });
});

describe('a failed GPU launch never keeps billing', () => {
  beforeEach(async () => { process.env.GPU_SSH_KEY_ID = 'key-1'; });

  it.each([['deleted'], ['nothing']])('trusts labagent when it says the machine is %s: no second destroy', async action => {
    const inst = await start();
    const r = await applyResult((await launchJob(inst.id)).id, failed({ summary: { cleanup: { action, host_id: 'inst-1' } } }));
    expect(r.followUp).toBeUndefined();
    expect(await destroyJobs(inst.id)).toEqual([]);
    expect(await getInstance(inst.id)).toMatchObject({ status: 'failed', released_at: expect.any(String) });
    expect((await listGpuSessions(instructor))[0]).toMatchObject({ status: 'failed', released: true });
  });

  it.each([
    ['labagent could not delete it', { summary: { cleanup: { action: 'failed', host_id: 'inst-1', detail: 'cloud is down' } } }],
    ['labagent left it on purpose', { summary: { cleanup: { action: 'kept', host_id: 'inst-1' } } }],
    ['labagent said nothing (it was killed)', {}],
  ])('sends its own destroy at once when %s', async (_why, extra) => {
    const inst = await start();
    const r = await applyResult((await launchJob(inst.id)).id, failed(extra));
    const [d] = await destroyJobs(inst.id);
    expect(d).toMatchObject({ type: 'destroy', status: 'queued', dedupe_key: `destroy:${inst.id}`, runner: 'local' });
    expect(r.followUp).toBe(d.id);                                                                              // the caller dispatches it, as for a relaunch
    expect(JSON.parse(d.input)).toMatchObject({ command: 'destroy', pack: GPU_LAB, name: inst.labagent_name });
    expect(await getInstance(inst.id)).toMatchObject({ status: 'failed', released_at: null });
    expect((await listGpuSessions(instructor))[0]).toMatchObject({ released: false });
    expect((await query<EventRow>("SELECT details FROM events WHERE action = 'instance.destroy'")).map(e => JSON.parse(e.details).reason)).toEqual(['launch_failed']);
  });

  it('does not queue it twice when the same result arrives twice', async () => {
    const inst = await start();
    const id = (await launchJob(inst.id)).id;
    await applyResult(id, failed());
    const again = await applyResult(id, failed());
    expect(again.applied).toBe(false);
    expect(await destroyJobs(inst.id)).toHaveLength(1);
  });

  it('leaves other labs alone: a failed launch of a cohort lab still waits for the sweep', async () => {
    await execute("INSERT INTO instances (id, owner_id, lab_slug, labagent_name, platform, status, hours, created_at, updated_at) VALUES ('x1','l1','rag-ide','lab-x1','local','launching',4,?,?)", [new Date(T0).toISOString(), new Date(T0).toISOString()]);
    await execute("INSERT INTO jobs (id, type, input, status, runner, instance_id, created_by, created_at, updated_at) VALUES ('jx','launch','{}','running','local','x1','l1',?,?)", [new Date(T0).toISOString(), new Date(T0).toISOString()]);
    const r = await applyResult('jx', { command: 'launch', status: 'failed', error: 'boom' });
    expect(r.followUp).toBeUndefined();
    expect(await destroyJobs('x1')).toEqual([]);
    expect(await getInstance('x1')).toMatchObject({ status: 'failed', released_at: null });
  });

  it('knows that a launch the runner never started rented nothing', async () => {
    const bad: Runner = { id: 'local', submit: async () => { throw new Error('no runner'); } };
    const inst = await launchGpu(instructor, { card: 'h100', size: '1g.10gb', learners: 1, hours: 1, location: 'any' }, { runner: bad, now: () => T0 });
    expect(await getInstance(inst.id)).toMatchObject({ status: 'failed', released_at: expect.any(String) });
  });
});

describe('the sweep and failed GPU sessions', () => {
  const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
  const run = () => runCleanup({ runner, now: () => T0 });
  const add = (id: string, o: { lab?: string; released?: string | null; updated?: string } = {}) => execute(
    "INSERT INTO instances (id, owner_id, lab_slug, labagent_name, platform, status, hours, released_at, created_at, updated_at) VALUES (?,?,?,?,?,'failed',4,?,?,?)",
    [id, 'i1', o.lab ?? GPU_LAB, `lab-${id}`, 'shadeform', o.released ?? null, iso(-90), o.updated ?? iso(-1)]);

  it('destroys a failed GPU session at once unless its machine is known to be gone', async () => {
    await add('g1');                                                                                          // failed one minute ago, machine status unknown
    const r = await run();
    expect(r).toMatchObject({ destroyQueued: 1, reasons: { failed_cleanup: 1 } });
    expect((await destroyJobs('g1')).length).toBe(1);
  });

  it('only stops listing a failed session whose machine is gone, after the usual wait, and runs no job for it', async () => {
    await add('g2', { released: iso(-1), updated: iso(-1) });
    expect(await run()).toMatchObject({ destroyQueued: 0 });
    expect(await getInstance('g2')).toMatchObject({ status: 'failed' });                                      // still on the page, so the instructor can read why
    await execute("UPDATE instances SET updated_at = ? WHERE id = 'g2'", [iso(-31)]);
    expect(await run()).toMatchObject({ destroyQueued: 0 });
    expect(await getInstance('g2')).toMatchObject({ status: 'destroyed' });
    expect(await destroyJobs('g2')).toEqual([]);
    expect(submitted).toEqual([]);
  });

  it('keeps the old wait for a failed launch of any other lab', async () => {
    await add('o1', { lab: 'rag-ide', updated: iso(-1) });
    expect(await run()).toMatchObject({ destroyQueued: 0 });
    await execute("UPDATE instances SET updated_at = ? WHERE id = 'o1'", [iso(-31)]);
    expect(await run()).toMatchObject({ destroyQueued: 1 });
  });
});

describe('the log under a session\'s Status', () => {
  it('is the launch log even after a destroy has been queued behind it', async () => {
    process.env.GPU_SSH_KEY_ID = 'key-1';
    const inst = await start();
    vi.setSystemTime(T0 + 60_000);                                                                           // the destroy is created a minute after the launch
    await applyResult((await launchJob(inst.id)).id, failed());                                              // not confirmed deleted: the console queues a destroy
    expect(await destroyJobs(inst.id)).toHaveLength(1);
    expect(await instanceLog(instructor, inst.id, 'launch')).toMatchObject({ status: 'failed', log: expect.stringContaining('cannot log in to the VM over ssh') });
    expect((await instanceLog(instructor, inst.id)).status).toBe('queued');                                  // without a type it is still the newest job, as before
    expect(await instanceLog(instructor, inst.id, 'destroy')).toMatchObject({ status: 'queued' });
  });
  it('is for people who may view the session, and nobody else', async () => {
    process.env.GPU_SSH_KEY_ID = 'key-1';
    const inst = await start();
    expect(await code(instanceLog(learner, inst.id, 'launch'))).toBe(404);
  });
});
