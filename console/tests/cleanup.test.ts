import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, query, queryFirst } from '@/lib/db';
import { freshDb, seedBasics } from './helpers/db';
import { runCleanup } from '@/lib/cron/cleanup';
import type { Runner } from '@/lib/runners/types';
import type { Instance, Job } from '@/lib/types';

const T0 = Date.parse('2026-10-24T12:00:00Z');
const iso = (offsetMin: number) => new Date(T0 + offsetMin * 60_000).toISOString();
const submitted: string[] = [];
const runner = (): Runner => ({ id: 'local', submit: vi.fn(async (id: string) => { submitted.push(id); return { runId: `r-${id}` }; }) });
const run = (o: Parameters<typeof runCleanup>[0] = {}) => runCleanup({ runner, now: () => T0, ...o });

async function inst(id: string, o: { status?: string; expires?: string | null; cohort?: string | null; updated?: string; cost?: number } = {}) {
  await execute(`INSERT INTO instances (id, owner_id, cohort_id, lab_slug, labagent_name, platform, status, hours, started_at, expires_at, cost_estimate_cents, created_at, updated_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, 'l1', o.cohort ?? null, 'rag-ide', `lab-${id}`, 'local', o.status ?? 'running', 4, iso(-60), o.expires === undefined ? iso(60) : o.expires, o.cost ?? 0, iso(-60), o.updated ?? iso(-60)]);
}
const destroyJobs = () => query<Job>("SELECT * FROM jobs WHERE type='destroy' ORDER BY created_at");

// Rows are stamped with the real clock by the services, the cron uses the injected one: pin both to the same moment.
afterEach(() => { vi.useRealTimers(); });
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0);
  await freshDb(); await seedBasics(); submitted.length = 0;
  await execute('DELETE FROM cohorts');
  await execute("INSERT INTO cohorts (id,name,instructor_id,lab_slug,platform,starts_at,ends_at,budget_cap_cents,created_at) VALUES ('c1','Oct','i1','rag-ide','local',?,?,500,?)", [iso(-1000), iso(1000), iso(-1000)]);
});

describe('cleanup cron', () => {
  it('destroys expired labs only', async () => {
    await inst('old', { expires: iso(-1) }); await inst('fresh', { expires: iso(30) });
    const r = await run();
    expect(r).toMatchObject({ destroyQueued: 1, reasons: { expired: 1 } });
    expect((await destroyJobs()).map(j => j.instance_id)).toEqual(['old']);
    expect(submitted).toHaveLength(1);
  });
  it('is idempotent: running again queues nothing new while the destroy is open', async () => {
    await inst('old', { expires: iso(-1) });
    await run();
    const again = await run();
    expect(again).toMatchObject({ destroyQueued: 0, destroyReused: 1 });
    expect(await destroyJobs()).toHaveLength(1);
    expect(submitted).toHaveLength(1);
  });
  it('retries after a failed destroy, once the earlier job is finished', async () => {
    await inst('old', { expires: iso(-1) });
    await run();
    await execute("UPDATE jobs SET status='failed', finished_at=? WHERE type='destroy'", [iso(0)]);
    expect((await run()).destroyQueued).toBe(1);
    expect(await destroyJobs()).toHaveLength(2);
  });
  it('destroys everything in a cohort whose end date passed, and closes the cohort', async () => {
    await execute("UPDATE cohorts SET ends_at=? WHERE id='c1'", [iso(-5)]);
    await inst('a', { cohort: 'c1' }); await inst('b', { cohort: 'c1', status: 'idle' }); await inst('solo');
    const r = await run();
    expect(r).toMatchObject({ cohortsEnded: 1, destroyQueued: 2, reasons: { cohort_ended: 2 } });
    expect((await queryFirst<{ status: string }>("SELECT status FROM cohorts WHERE id='c1'"))!.status).toBe('ended');
  });
  it('destroys cohort labs when spend is over the cap, but not when it is exactly at the cap', async () => {
    await inst('a', { cohort: 'c1', cost: 300 }); await inst('b', { cohort: 'c1', cost: 200 });      // 500 of 500
    expect((await run()).destroyQueued).toBe(0);
    await execute("UPDATE instances SET cost_estimate_cents = 250 WHERE id='b'");                      // 550 of 500
    const r = await run();
    expect(r.reasons).toEqual({ over_budget: 2 });
  });
  it('cleans up failed launches after the grace period', async () => {
    await inst('recent', { status: 'failed', updated: iso(-5) }); await inst('stale', { status: 'failed', updated: iso(-45) });
    const r = await run();
    expect(r.reasons).toEqual({ failed_cleanup: 1 });
    expect((await destroyJobs())[0].instance_id).toBe('stale');
  });
  it('leaves destroyed and healthy labs alone', async () => {
    await inst('gone', { status: 'destroyed', expires: iso(-100) }); await inst('ok');
    expect(await run()).toMatchObject({ destroyQueued: 0 });
    expect(await destroyJobs()).toHaveLength(0);
  });
  it('times out jobs that never reported back and frees their instances', async () => {
    await inst('stuck', { status: 'launching', expires: null });
    await execute("INSERT INTO jobs (id,type,status,runner,instance_id,created_by,created_at,updated_at) VALUES ('j1','launch','submitted','local','stuck','l1',?,?)", [iso(-180), iso(-180)]);
    const r = await run();
    expect(r.jobsTimedOut).toBe(1);
    expect((await queryFirst<Job>("SELECT * FROM jobs WHERE id='j1'"))!.status).toBe('failed');
    expect((await queryFirst<Instance>("SELECT * FROM instances WHERE id='stuck'"))!.status).toBe('failed');
  });
  it('caps how many destroys one run queues, and finishes the rest next time', async () => {
    for (const id of ['a', 'b', 'c']) await inst(id, { expires: iso(-1) });
    expect(await run({ maxPerRun: 2 })).toMatchObject({ destroyQueued: 2, destroyDeferred: 1 });
    expect(await run({ maxPerRun: 2 })).toMatchObject({ destroyQueued: 1, destroyReused: 2 });
  });
  it('does not throw when the runner is not configured, and says what it skipped', async () => {
    await inst('old', { expires: iso(-1) });
    const r = await run({ runner: () => { throw new Error('runner not available'); } });
    expect(r).toMatchObject({ destroyQueued: 0, destroyDeferred: 1 });
    expect(r.runnerError).toMatch(/not available/);
  });
  it('writes a cleanup.run audit event each time', async () => {
    await run(); await run();
    expect((await query("SELECT id FROM events WHERE action='cleanup.run'")).length).toBe(2);
  });
});
