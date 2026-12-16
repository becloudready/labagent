import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execute, query, queryFirst } from '@/lib/db';
import { freshDb, seedBasics, NOW } from './helpers/db';
import { syncLabs } from '@/lib/labs-sync';
import { createCohort, MAX_GUIDE, setCohortGuide } from '@/lib/services/cohorts';
import { labState, myClasses } from '@/lib/services/my-classes';
import { GPU_LAB } from '@/lib/gpu';
import type { Actor } from '@/lib/permissions';

const ins: Actor = { id: 'i1', email: 'i@example.com', cRole: 'instructor' };
const lrn = (id = 'l1'): Actor => ({ id, email: `${id === 'l1' ? 'l' : id}@example.com`, cRole: 'learner' });
const env = { ...process.env };

const params = (names: string[]) => names.map(name => ({ name, default: null, help: '', required: false }));
const ide = (id: string, title: string) => ({ id, title, summary: 's', platforms: ['local', 'ec2', 'modal'], cost_tier: 'metered', params: params(['platform', 'hours', 'learners', 'show_passwords', 'image', 'profile']) });
const gpu = { id: GPU_LAB, title: 'GPU notebooks', summary: 's', platforms: ['shadeform'], cost_tier: 'metered', params: params(['cloud', 'instance_type', 'location', 'mode', 'labs', 'max_price', 'hours']) };
const OPEN = { startsAt: '2026-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z', budgetDollars: 100, maxHours: 4 };

let n = 0;
async function instance(o: { cohort: string | null; lab: string; owner?: string | null; enrollment?: string | null; status?: string; url?: string | null; ip?: string | null; user?: string | null; at?: string }) {
  const id = `inst${++n}`;
  await execute(`INSERT INTO instances (id, owner_id, cohort_id, enrollment_id, lab_slug, labagent_name, platform, status, hours, url, ip, ssh_user, expires_at, created_at, updated_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, o.owner ?? null, o.cohort, o.enrollment ?? null, o.lab, `lab-${id}`, 'local', o.status ?? 'running', 4, o.url ?? null, o.ip ?? null, o.user ?? null, '2099-01-01T00:00:00Z', o.at ?? NOW, o.at ?? NOW]);
  return id;
}
const enrollmentOf = async (cohort: string, email: string) => (await queryFirst<{ id: string }>('SELECT id FROM enrollments WHERE cohort_id = ? AND learner_email = ?', [cohort, email]))!.id;

beforeEach(async () => {
  await freshDb(); await seedBasics();
  await syncLabs(JSON.stringify({ packs: [ide('rag-ide', 'IDE'), ide('db-ide', 'Database IDE'), gpu] }));
  process.env.CREDENTIALS_PUBLIC_KEY = 'test-public-key';
});
afterEach(() => { process.env = { ...env }; });

describe('what a learner sees of their classes', () => {
  it('shows every class they are in with all of its labs before anything is started, and nothing of other classes', async () => {
    const mine = await createCohort(ins, { name: 'Fall', labs: [{ lab: 'rag-ide', platform: 'local' }, { lab: GPU_LAB }], ...OPEN, learners: 'l@example.com' });
    await createCohort(ins, { name: 'Not mine', labs: [{ lab: 'db-ide', platform: 'local' }], ...OPEN, learners: 'l2@example.com' });
    const { classes, other } = await myClasses(lrn());
    expect(classes.map(c => c.name)).toEqual(['Fall']);
    expect(classes[0].id).toBe(mine.id);
    expect(classes[0].state).toBe('active');
    expect(classes[0].labs.map(l => [l.lab.title, l.state, l.instance])).toEqual([['IDE', 'not_started', null], ['GPU notebooks', 'not_started', null]]);
    expect(other).toEqual([]);
  });

  it('shows how to sign in once a lab runs: their own lab, or the shared one of the class, and not another learner\'s', async () => {
    const c = await createCohort(ins, { name: 'Fall', labs: [{ lab: 'rag-ide', platform: 'local' }, { lab: 'db-ide', platform: 'local' }, { lab: GPU_LAB }], ...OPEN, learners: 'l@example.com\nl2@example.com' });
    const mineEnr = await enrollmentOf(c.id, 'l@example.com'), otherEnr = await enrollmentOf(c.id, 'l2@example.com');
    await instance({ cohort: c.id, lab: 'rag-ide', owner: 'l1', enrollment: mineEnr, url: 'https://ide.example/mine', ip: '10.0.0.5', user: 'dev' });
    await instance({ cohort: c.id, lab: 'rag-ide', owner: 'l2', enrollment: otherEnr, url: 'https://ide.example/other' });
    await instance({ cohort: c.id, lab: GPU_LAB, owner: 'a1', status: 'running', url: 'https://gpu.example:8888/' });         // one shared machine, no enrollment
    const { classes } = await myClasses(lrn());
    const byLab = Object.fromEntries(classes[0].labs.map(l => [l.lab.slug, l]));
    expect(byLab['rag-ide'].state).toBe('ready');
    expect(byLab['rag-ide'].instance?.url).toBe('https://ide.example/mine');
    expect(byLab['rag-ide'].instance?.ip).toBe('10.0.0.5');
    expect(byLab['rag-ide'].instance?.ssh_user).toBe('dev');
    expect(byLab['db-ide'].state).toBe('not_started');                                       // the trainer has not started this one
    expect(byLab[GPU_LAB].state).toBe('ready');
    expect(byLab[GPU_LAB].url).toBe('https://gpu.example:8888/');
    const theirs = await myClasses(lrn('l2'));
    expect(theirs.classes[0].labs.find(l => l.lab.slug === 'rag-ide')?.instance?.url).toBe('https://ide.example/other');
  });

  it('reports each state in plain terms, and prefers the lab that works over an older one that was shut down', async () => {
    const c = await createCohort(ins, { name: 'Fall', labs: [{ lab: 'rag-ide', platform: 'local' }, { lab: 'db-ide', platform: 'local' }], ...OPEN, learners: 'l@example.com' });
    const e = await enrollmentOf(c.id, 'l@example.com');
    await instance({ cohort: c.id, lab: 'rag-ide', owner: 'l1', enrollment: e, status: 'destroyed', at: '2026-10-01T00:00:00Z' });
    await instance({ cohort: c.id, lab: 'rag-ide', owner: 'l1', enrollment: e, status: 'launching', at: '2026-10-02T00:00:00Z' });
    await instance({ cohort: c.id, lab: 'db-ide', owner: 'l1', enrollment: e, status: 'failed' });
    let labs = (await myClasses(lrn())).classes[0].labs;
    expect(labs.map(l => l.state)).toEqual(['preparing', 'failed']);
    await execute("UPDATE instances SET status = 'running' WHERE status = 'launching'");
    await execute("UPDATE instances SET status = 'destroyed' WHERE status = 'failed'");
    labs = (await myClasses(lrn())).classes[0].labs;
    expect(labs.map(l => l.state)).toEqual(['ready', 'finished']);
  });

  it('lists a class that has ended after the ones that are running, and labs started outside any class apart', async () => {
    await createCohort(ins, { name: 'Current', lab: 'rag-ide', platform: 'local', ...OPEN, learners: 'l@example.com' });
    await execute("INSERT INTO cohorts (id,name,instructor_id,lab_slug,platform,starts_at,ends_at,created_at) VALUES ('old','Aaa old','i1','rag-ide','local','2026-01-01T00:00:00Z','2026-02-01T00:00:00Z',?)", [NOW]);
    await execute("INSERT INTO enrollments (id,cohort_id,learner_email,learner_id,created_at) VALUES ('oe','old','l@example.com','l1',?)", [NOW]);
    await instance({ cohort: null, lab: 'db-ide', owner: 'l1', url: 'https://solo.example/' });
    await instance({ cohort: null, lab: 'db-ide', owner: 'l1', status: 'destroyed' });
    const { classes, other } = await myClasses(lrn());
    expect(classes.map(c => [c.name, c.state])).toEqual([['Current', 'active'], ['Aaa old', 'ended']]);
    expect(other.map(o => [o.lab.title, o.state, o.instance?.url])).toEqual([['Database IDE', 'ready', 'https://solo.example/']]);   // the destroyed one is not listed
  });

  it('knows which instance states mean what', () => {
    const s = (status: string, destroying = false) => labState({ status, destroying } as never);
    expect([s('queued'), s('launching'), s('running'), s('idle'), s('failed'), s('destroyed'), s('stopped'), s('running', true)])
      .toEqual(['preparing', 'preparing', 'ready', 'ready', 'failed', 'finished', 'finished', 'finished']);
    expect(labState(null)).toBe('not_started');
  });
});

describe('the sign-in guide students read on their class card', () => {
  const code = (p: Promise<unknown>) => p.then(() => 0, (e: { status: number }) => e.status);
  const mk = () => createCohort(ins, { name: 'Fall', labs: [{ lab: 'rag-ide', platform: 'local' }], ...OPEN, learners: 'l@example.com' });

  it('is written by the class owner, kept with its line breaks, and shown to the learners of that class only', async () => {
    const c = await mk();
    const other = await createCohort(ins, { name: 'Other', labs: [{ lab: 'rag-ide', platform: 'local' }], ...OPEN, learners: 'l2@example.com' });
    expect(await setCohortGuide(ins, c.id, '  1. Click Open.\n2. Start with Start-here.ipynb.  ')).toEqual({ guide: '1. Click Open.\n2. Start with Start-here.ipynb.' });
    expect((await myClasses(lrn())).classes[0].description).toBe('1. Click Open.\n2. Start with Start-here.ipynb.');
    expect((await myClasses(lrn('l2'))).classes[0].description).toBeNull();                      // the other class has none
    expect(other.id).not.toBe(c.id);
  });

  it('can be cleared, is refused for someone who does not own the class, and has a length limit', async () => {
    const c = await mk();
    await setCohortGuide(ins, c.id, 'x');
    expect(await setCohortGuide(ins, c.id, '   ')).toEqual({ guide: null });
    expect((await myClasses(lrn())).classes[0].description).toBeNull();
    expect(await code(setCohortGuide({ ...ins, id: 'i2', email: 'i2@example.com' }, c.id, 'mine now'))).toBe(404);
    expect(await code(setCohortGuide(lrn(), c.id, 'sneaky'))).toBe(404);
    expect(await code(setCohortGuide(ins, c.id, 'x'.repeat(MAX_GUIDE + 1)))).toBe(400);
    expect(await setCohortGuide(ins, c.id, 'x'.repeat(MAX_GUIDE))).toMatchObject({ guide: 'x'.repeat(MAX_GUIDE) });
    const logged = await query<{ details: string }>("SELECT details FROM events WHERE action = 'cohort.guide'");
    expect(logged.map(r => (JSON.parse(r.details) as { chars: number }).chars).sort((x, y) => x - y)).toEqual([0, 1, MAX_GUIDE]);      // refused attempts log nothing; the text itself is never logged
    expect(logged.every(r => !r.details.includes('xxx'))).toBe(true);
  });
});
