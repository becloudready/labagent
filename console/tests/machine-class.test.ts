import { beforeEach, describe, expect, it } from 'vitest';
import { execute, query, queryFirst } from '@/lib/db';
import { freshDb, seedBasics, NOW } from './helpers/db';
import { syncLabs } from '@/lib/labs-sync';
import { cohortDetail, createCohort } from '@/lib/services/cohorts';
import { classChoices, myGpuLabs, setMachineClass } from '@/lib/services/lab-links';
import { listMachines } from '@/lib/services/machines';
import { myClasses } from '@/lib/services/my-classes';
import { GPU_LAB } from '@/lib/gpu';
import type { Actor } from '@/lib/permissions';

const admin: Actor = { id: 'a1', email: 'a@example.com', cRole: 'admin' };
const ins: Actor = { id: 'i1', email: 'i@example.com', cRole: 'instructor' };
const lrn = (id: string, email: string): Actor => ({ id, email, cRole: 'learner' });
const OPEN = { startsAt: '2026-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z', budgetDollars: 100, maxHours: 4 };
const gpu = { id: GPU_LAB, title: 'GPU notebooks', summary: 's', platforms: ['shadeform'], cost_tier: 'metered', params: [] };

async function machine(id: string, labs: number, lab = GPU_LAB, status = 'running') {
  await execute(`INSERT INTO instances (id, lab_slug, labagent_name, platform, status, hours, url, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [id, lab, id.replace('sync-', ''), 'shadeform', status, 4, 'https://h.example', '2099-01-01T00:00:00Z', NOW, NOW]);
  for (let n = 1; n <= labs; n++) {
    await execute("INSERT INTO credentials (id, instance_id, learner_label, kind, ciphertext, url, created_at) VALUES (?,?,?,'lab_token','sealed',?,?)",
      [`${id}-c${n}`, id, `lab-0${n}`, `https://h.example/lab-0${n}/lab`, NOW]);
  }
}
const holder = async (cred: string) => (await queryFirst<{ learner_id: string | null }>('SELECT learner_id FROM credentials WHERE id = ?', [cred]))!.learner_id;

beforeEach(async () => {
  await freshDb(); await seedBasics();
  await syncLabs(JSON.stringify({ packs: [gpu, { id: 'rag-ide', title: 'IDE', summary: 's', platforms: ['local'], cost_tier: 'metered', params: [] }] }));
});

describe('giving a synced machine to a cohort', () => {
  it('makes the cohort lab ready for its learners and gives each a notebook, in order of their emails', async () => {
    const c = await createCohort(ins, { name: 'Workshop', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l2@example.com, l@example.com' });
    await machine('sync-vm', 3);
    expect((await myClasses(lrn('l1', 'l@example.com'))).classes[0].labs[0].state).toBe('not_started');

    expect(await setMachineClass(admin, 'sync-vm', c.id)).toEqual({ class_id: c.id, assigned: 2, without: 0, free: 1 });
    expect(await holder('sync-vm-c1')).toBe('l2');          // l2@example.com sorts before l@example.com
    expect(await holder('sync-vm-c2')).toBe('l1');
    const mine = (await myClasses(lrn('l1', 'l@example.com'))).classes[0].labs[0];
    expect(mine).toMatchObject({ state: 'ready', credentialId: 'sync-vm-c2', url: 'https://h.example/lab-02/lab' });
    expect((await myClasses(lrn('l2', 'l2@example.com'))).classes[0].labs[0].credentialId).toBe('sync-vm-c1');
    expect((await myGpuLabs(lrn('l1', 'l@example.com'))).map(l => l.lab)).toEqual(['lab-02']);
    expect((await listMachines(admin)).live[0]).toMatchObject({ classId: c.id, labSlug: GPU_LAB });
  });

  it('keeps a notebook someone already has, and choosing the cohort again changes nothing', async () => {
    const c = await createCohort(ins, { name: 'Workshop', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l@example.com, l2@example.com' });
    await machine('sync-vm', 3);
    await execute("UPDATE credentials SET learner_id = 'l1' WHERE id = 'sync-vm-c3'");
    expect(await setMachineClass(admin, 'sync-vm', c.id)).toMatchObject({ assigned: 1, without: 0, free: 1 });
    expect([await holder('sync-vm-c1'), await holder('sync-vm-c3')]).toEqual(['l2', 'l1']);
    expect(await setMachineClass(admin, 'sync-vm', c.id)).toMatchObject({ assigned: 0, without: 0, free: 1 });
  });

  it('a cohort spread over two machines: one notebook per learner, and each learner and the cohort page see the right machine', async () => {
    const c = await createCohort(ins, { name: 'Workshop', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l2@example.com, l@example.com' });
    await machine('sync-vm', 1);
    await machine('sync-vm2', 2);
    await setMachineClass(admin, 'sync-vm', c.id);
    expect(await holder('sync-vm-c1')).toBe('l2');
    await setMachineClass(admin, 'sync-vm2', c.id);
    expect([await holder('sync-vm2-c1'), await holder('sync-vm2-c2')]).toEqual(['l1', null]);     // l2 already has one on the first machine
    expect((await myClasses(lrn('l1', 'l@example.com'))).classes[0].labs[0]).toMatchObject({ state: 'ready', credentialId: 'sync-vm2-c1' });
    expect((await myClasses(lrn('l2', 'l2@example.com'))).classes[0].labs[0]).toMatchObject({ state: 'ready', credentialId: 'sync-vm-c1' });
    const rows = (await cohortDetail(admin, c.id)).learners;
    expect(Object.fromEntries(rows.map(r => [r.email, r.credential_id]))).toEqual({ 'l2@example.com': 'sync-vm-c1', 'l@example.com': 'sync-vm2-c1' });
  });

  it('says how many learners are left without one: the machine is full, or the person has no sign-in yet', async () => {
    const c = await createCohort(ins, { name: 'Workshop', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l@example.com, l2@example.com, new@example.com' });
    await machine('sync-vm', 1);
    expect(await setMachineClass(admin, 'sync-vm', c.id)).toEqual({ class_id: c.id, assigned: 1, without: 2, free: 0 });
  });

  it('taking it out of the cohort keeps the notebooks assigned and the cohort lab goes back to not started', async () => {
    const c = await createCohort(ins, { name: 'Workshop', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l@example.com' });
    await machine('sync-vm', 2);
    await setMachineClass(admin, 'sync-vm', c.id);
    expect(await setMachineClass(admin, 'sync-vm', null)).toMatchObject({ class_id: null, free: 1 });
    expect(await holder('sync-vm-c1')).toBe('l1');
    expect((await myClasses(lrn('l1', 'l@example.com'))).classes[0].labs[0].state).toBe('not_started');
  });

  it('refuses a cohort without that lab, an ended cohort, a machine that is gone, a console-launched machine, and anyone but an admin', async () => {
    const other = await createCohort(ins, { name: 'IDE cohort', labs: [{ lab: 'rag-ide', platform: 'local' }], ...OPEN, learners: '' });
    const c = await createCohort(ins, { name: 'Workshop', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l@example.com' });
    await machine('sync-vm', 1); await machine('sync-dead', 1, GPU_LAB, 'destroyed'); await machine('console-made', 1);
    await expect(setMachineClass(admin, 'sync-vm', other.id)).rejects.toThrow(/does not have this lab/);
    await expect(setMachineClass(admin, 'sync-dead', c.id)).rejects.toThrow(/no longer running/);
    await expect(setMachineClass(admin, 'console-made', c.id)).rejects.toThrow(/not found/i);
    await expect(setMachineClass(admin, 'sync-vm', 'nope')).rejects.toThrow(/not found/i);
    await expect(setMachineClass(ins, 'sync-vm', c.id)).rejects.toThrow(/admin/);
    await execute("UPDATE cohorts SET status = 'ended' WHERE id = ?", [c.id]);
    await expect(setMachineClass(admin, 'sync-vm', c.id)).rejects.toThrow(/ended/);
    expect((await classChoices(admin)).map(x => x.name)).not.toContain('Workshop');
    expect(await query('SELECT id FROM instances WHERE cohort_id IS NOT NULL')).toEqual([]);
  });

  it('a sync afterwards does not undo it', async () => {
    const { buildRows, toSqlScript } = await import('@/lib/sync-instances');
    const c = await createCohort(ins, { name: 'Workshop', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l@example.com' });
    const entries = { vm: { name: 'vm', pack: GPU_LAB, params: { cloud: 'shadeform' }, created_at: NOW, ttl_minutes: 120 } };
    const states = { [`${GPU_LAB}/vm`]: { cloud: 'shadeform', ready: true, base_url: 'https://h.example', ip: '1.2.3.4', ssh_user: 'u', hourly_cents: 250 } };
    const links = { [`${GPU_LAB}/vm`]: [{ lab: 'lab-01', url: 'https://h.example/lab-01/lab', ciphertext: 'sealed' }] };
    const sync = async () => { for (const sql of toSqlScript(buildRows(entries, states, links), NOW).split('\n').filter(Boolean)) await execute(sql, []); };
    await sync();
    const id = (await queryFirst<{ id: string }>("SELECT id FROM instances WHERE id LIKE 'sync-%'"))!.id;
    await setMachineClass(admin, id, c.id);
    await sync();
    expect(await queryFirst('SELECT cohort_id FROM instances WHERE id = ?', [id])).toEqual({ cohort_id: c.id });
    expect((await query<{ learner_id: string | null }>('SELECT learner_id FROM credentials WHERE instance_id = ?', [id]))[0].learner_id).toBe('l1');
  });
});

describe('a cohort named in the launch file', () => {
  const entry = (cls: string | undefined) => ({ vm: { name: 'vm', pack: GPU_LAB, params: { cloud: 'shadeform' }, created_at: NOW, ttl_minutes: 120, ...(cls ? { class: cls } : {}) } });
  const states = { [`${GPU_LAB}/vm`]: { cloud: 'shadeform', ready: true, base_url: 'https://h.example', ip: '1.2.3.4', ssh_user: 'u', hourly_cents: 250 } };
  const links = { [`${GPU_LAB}/vm`]: ['lab-01', 'lab-02', 'lab-03'].map(lab => ({ lab, url: `https://h.example/${lab}/lab`, ciphertext: 'sealed' })) };
  const sync = async (cls?: string) => {
    const { buildRows, toSqlScript } = await import('@/lib/sync-instances');
    const sql = toSqlScript(buildRows(entry(cls), states, links), '2026-06-01T00:00:00Z');
    for (const line of sql.split('\n').filter(Boolean)) await execute(line, []);
    return sql;
  };
  const holders = async () => (await query<{ learner_id: string | null }>("SELECT learner_id FROM credentials WHERE instance_id = 'sync-vm' ORDER BY learner_label")).map(r => r.learner_id);
  const classOf = async () => (await queryFirst<{ cohort_id: string | null }>("SELECT cohort_id FROM instances WHERE id = 'sync-vm'"))!.cohort_id;

  it('attaches the machine to that cohort on sync and gives each enrolled learner a notebook; syncing again changes nothing', async () => {
    const c = await createCohort(ins, { name: 'Text to SQL Workshop', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l@example.com, l2@example.com, later@example.com' });
    await sync('text to sql workshop');                                    // the name is matched without regard to case
    expect(await classOf()).toBe(c.id);
    expect(await holders()).toEqual(['l2', 'l1', null]);                   // by email; later@example.com has no sign-in yet, so one stays free
    expect((await myClasses(lrn('l1', 'l@example.com'))).classes[0].labs[0]).toMatchObject({ state: 'ready', credentialId: 'sync-vm:lab-02' });
    await sync('text to sql workshop');
    expect(await holders()).toEqual(['l2', 'l1', null]);
    // the third person gets a sign-in later: the next sync gives them the free notebook
    await execute("INSERT INTO users (id,email,name,launchpad_role,role,first_seen_at,last_seen_at) VALUES ('l3','later@example.com','L','learner','learner',?,?)", [NOW, NOW]);
    await sync('text to sql workshop');
    expect(await holders()).toEqual(['l2', 'l1', 'l3']);
  });

  it('a second machine for the same cohort gives notebooks only to learners who have none yet', async () => {
    const c = await createCohort(ins, { name: 'Workshop', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l@example.com, l2@example.com' });
    const { buildRows, toSqlScript } = await import('@/lib/sync-instances');
    const two = { ...entry('Workshop'), vm2: { ...entry('Workshop').vm, name: 'vm2' } };
    const st = { ...states, [`${GPU_LAB}/vm2`]: states[`${GPU_LAB}/vm`] };
    const ln = { [`${GPU_LAB}/vm`]: links[`${GPU_LAB}/vm`].slice(0, 1), [`${GPU_LAB}/vm2`]: links[`${GPU_LAB}/vm`] };
    const run = async () => { for (const line of toSqlScript(buildRows(two, st, ln), '2026-06-01T00:00:00Z').split('\n').filter(Boolean)) await execute(line, []); };
    await run();
    const on = async (id: string) => (await query<{ learner_id: string | null }>('SELECT learner_id FROM credentials WHERE instance_id = ? ORDER BY learner_label', [id])).map(r => r.learner_id);
    expect(await on('sync-vm')).toEqual(['l2']);
    expect(await on('sync-vm2')).toEqual(['l1', null, null]);                                  // l2 is not given a second notebook
    await run();
    expect([await on('sync-vm'), await on('sync-vm2')]).toEqual([['l2'], ['l1', null, null]]);
    expect((await queryFirst<{ cohort_id: string }>("SELECT cohort_id FROM instances WHERE id = 'sync-vm2'"))!.cohort_id).toBe(c.id);
  });

  it('a name that matches no cohort, a cohort without this lab or an ended cohort leaves the machine alone', async () => {
    await createCohort(ins, { name: 'IDE only', labs: [{ lab: 'rag-ide', platform: 'local' }], ...OPEN, learners: 'l@example.com' });
    const ended = await createCohort(ins, { name: 'Old', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l@example.com' });
    await execute("UPDATE cohorts SET status = 'ended' WHERE id = ?", [ended.id]);
    for (const name of ['No such cohort', 'IDE only', 'Old']) { await sync(name); expect(await classOf()).toBeNull(); expect(await holders()).toEqual([null, null, null]); }
  });

  it('no cohort in the launch keeps a cohort chosen in the console, and never assigns by itself', async () => {
    const c = await createCohort(ins, { name: 'Workshop', labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l@example.com' });
    await sync();
    expect(await classOf()).toBeNull();
    await setMachineClass(admin, 'sync-vm', c.id);
    await execute("UPDATE credentials SET learner_id = NULL WHERE instance_id = 'sync-vm'");
    const sql = await sync();
    expect(sql).not.toContain('cohort_id =');
    expect(await classOf()).toBe(c.id);
    expect(await holders()).toEqual([null, null, null]);
  });

  it('a cohort name cannot break out of the SQL', async () => {
    const c = await createCohort(ins, { name: "O'Brien's cohort", labs: [{ lab: GPU_LAB }], ...OPEN, learners: 'l@example.com' });
    await sync("O'Brien's cohort");
    expect(await classOf()).toBe(c.id);
    await sync("x'; DELETE FROM users; --");
    expect((await query('SELECT id FROM users')).length).toBeGreaterThan(3);
  });
});
