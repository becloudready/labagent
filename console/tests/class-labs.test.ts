import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, query, queryFirst } from '@/lib/db';
import { freshDb, seedBasics, NOW } from './helpers/db';
import { syncLabs } from '@/lib/labs-sync';
import { applyResult } from '@/lib/jobs/service';
import { enrollmentLabel } from '@/lib/jobs/build';
import { cohortDetail, createCohort, listCohorts } from '@/lib/services/cohorts';
import { cohortLabs } from '@/lib/services/cohort-labs';
import { launchCohort, launchSelf, learnerAccess, listInstances } from '@/lib/services/instances';
import { launchGpu, listGpuClasses, listGpuSessions, revealGpuLinks, shareGpuWithClass } from '@/lib/services/gpu';
import { myClasses } from '@/lib/services/my-classes';
import { assignSlot, autoAssignSlots, slotTable, unassignSlot } from '@/lib/services/gpu-slots';
import { addLearners, removeLearners } from '@/lib/services/roster';
import { revealCredential } from '@/lib/credentials';
import { decryptSecret } from '@/lib/crypto';
import { GPU_LAB } from '@/lib/gpu';
import type { ServiceError } from '@/lib/services/errors';
import type { Actor } from '@/lib/permissions';
import type { Runner } from '@/lib/runners/types';
import type { Cohort, Job } from '@/lib/types';

const ins = (id = 'i1'): Actor => ({ id, email: `${id}@example.com`, cRole: 'instructor' });
const lrn = (id = 'l1'): Actor => ({ id, email: `${id === 'l1' ? 'l' : id}@example.com`, cRole: 'learner' });
const code = (p: Promise<unknown>) => p.then(() => 0, (e: ServiceError) => e.status);
const jobOf = async (instanceId: string) => (await queryFirst<Job>('SELECT * FROM jobs WHERE instance_id = ?', [instanceId]))!;
const inputOf = async (instanceId: string) => JSON.parse((await jobOf(instanceId)).input) as { params: Record<string, unknown>; meta: { labels: Record<string, string>; enrollments?: Record<string, string> } };
const env = { ...process.env };

function deps() {
  const runner: Runner = { id: 'local', submit: vi.fn(async (id: string) => ({ runId: `r-${id}` })) };
  return { runner, now: () => Date.parse('2026-10-24T12:00:00Z') };
}

const params = (names: string[]) => names.map(name => ({ name, default: null, help: '', required: false }));
const ide = (id: string) => ({ id, title: id === 'db-ide' ? 'Database IDE' : 'IDE', summary: 's', platforms: ['local', 'ec2', 'modal'], cost_tier: 'metered', params: params(['platform', 'hours', 'learners', 'show_passwords', 'image', 'profile']) });
const gpu = { id: GPU_LAB, title: 'GPU notebooks', summary: 's', platforms: ['shadeform'], cost_tier: 'metered',
  params: params(['cloud', 'instance_type', 'location', 'mode', 'labs', 'max_price', 'mig_profile', 'ssh_key_id', 'hours', 'login_user', 'show_passwords']) };
const WHEN = { startsAt: '2026-10-20T00:00:00Z', endsAt: '2026-10-30T00:00:00Z', budgetDollars: 100, maxHours: 4 };

beforeEach(async () => {
  await freshDb(); await seedBasics();
  await syncLabs(JSON.stringify({ packs: [ide('rag-ide'), ide('db-ide'), gpu] }));
  process.env.CREDENTIALS_PUBLIC_KEY = 'test-public-key'; process.env.GPU_SSH_KEY_ID = 'key-1'; delete process.env.GPU_MAX_HOURS; delete process.env.GPU_MAX_LIVE_PER_USER;
});
afterEach(() => { process.env = { ...env }; });

describe('a class with several labs', () => {
  it('keeps every lab with its own platform, and the first one in the old columns', async () => {
    const c = await createCohort(ins(), { name: 'Fall', labs: [{ lab: 'rag-ide', platform: 'local' }, { lab: 'db-ide', platform: 'modal' }, { lab: GPU_LAB }], ...WHEN, learners: 'l@example.com' });
    expect((await cohortLabs(c.id)).map(l => [l.slug, l.platform])).toEqual([['rag-ide', 'local'], ['db-ide', 'modal'], [GPU_LAB, 'shadeform']]);
    expect(await queryFirst('SELECT lab_slug, platform FROM cohorts WHERE id = ?', [c.id])).toEqual({ lab_slug: 'rag-ide', platform: 'local' });
    const row = (await listCohorts(ins())).find(r => r.id === c.id)!;
    expect(row.labs.map(l => l.title)).toEqual(['IDE', 'Database IDE', 'GPU notebooks']);
    expect(row.lab_title).toBe('IDE, Database IDE, GPU notebooks');
  });
  it('still takes one lab in the old way, and finds the lab of a class that predates the list', async () => {
    const c = await createCohort(ins(), { name: 'Old way', lab: 'rag-ide', platform: 'modal', ...WHEN, learners: '' });
    expect((await cohortLabs(c.id)).map(l => [l.slug, l.platform])).toEqual([['rag-ide', 'modal']]);
    expect((await cohortLabs('c1')).map(l => [l.slug, l.platform])).toEqual([['rag-ide', 'local']]);     // the seeded class has no cohort_labs rows
  });
  it('refuses no lab, the same lab twice, too many labs and a platform the lab does not run on', async () => {
    const mk = (labs: { lab: string; platform?: string }[]) => createCohort(ins(), { name: 'x', labs, ...WHEN, learners: '' });
    expect(await code(mk([]))).toBe(400);
    expect(await code(mk([{ lab: 'rag-ide' }, { lab: 'rag-ide' }]))).toBe(400);
    expect(await code(mk([{ lab: 'rag-ide', platform: 'shadeform' }]))).toBe(400);
    expect(await code(mk(Array.from({ length: 9 }, (_, i) => ({ lab: `lab-${i}` }))))).toBe(400);
  });
  it('lets a learner start each lab of the class, once each, on that lab\'s platform', async () => {
    const c = await createCohort(ins(), { name: 'Fall', labs: [{ lab: 'rag-ide', platform: 'local' }, { lab: 'db-ide', platform: 'modal' }], ...WHEN, learners: 'l@example.com' });
    const a = await launchSelf(lrn(), { lab: 'rag-ide', cohortId: c.id }, deps());
    const b = await launchSelf(lrn(), { lab: 'db-ide', cohortId: c.id }, deps());
    expect([a.platform, b.platform]).toEqual(['local', 'modal']);
    expect(await code(launchSelf(lrn(), { lab: 'db-ide', cohortId: c.id }, deps()))).toBe(409);          // the same lab twice
    await syncLabs(JSON.stringify({ packs: [ide('rag-ide'), ide('db-ide'), gpu, { ...ide('other-ide'), title: 'Other' }] }));
    expect(await code(launchSelf(lrn(), { lab: 'other-ide', cohortId: c.id }, deps()))).toBe(400);       // not a lab of this class
  });
  it('starts every lab of the class for everybody, or just the one named, and never twice', async () => {
    const c = await createCohort(ins(), { name: 'Fall', labs: [{ lab: 'rag-ide', platform: 'local' }, { lab: 'db-ide', platform: 'modal' }, { lab: GPU_LAB }], ...WHEN, learners: 'l@example.com\nl2@example.com' });
    expect(await launchCohort(ins(), c.id, deps(), 'db-ide')).toEqual({ queued: 2, skipped: 0 });
    expect(await launchCohort(ins(), c.id, deps())).toEqual({ queued: 2, skipped: 2 });                 // rag-ide is new, db-ide is already running; the GPU lab is skipped
    const rows = await query<{ lab_slug: string }>("SELECT lab_slug FROM instances WHERE cohort_id = ? ORDER BY lab_slug", [c.id]);
    expect(rows.map(r => r.lab_slug)).toEqual(['db-ide', 'db-ide', 'rag-ide', 'rag-ide']);
    expect(await code(launchCohort(ins(), c.id, deps(), 'nope'))).toBe(400);
    expect(await code(launchCohort(ins('i2'), c.id, deps()))).toBe(404);
  });
  it('shows a section for each lab with that lab\'s learners', async () => {
    const c = await createCohort(ins(), { name: 'Fall', labs: [{ lab: 'rag-ide', platform: 'local' }, { lab: 'db-ide', platform: 'local' }], ...WHEN, learners: 'l@example.com\nl2@example.com' });
    await launchCohort(ins(), c.id, deps(), 'db-ide');
    const d = await cohortDetail(ins(), c.id);
    expect(d.sections.map(s => s.lab.slug)).toEqual(['rag-ide', 'db-ide']);
    expect(d.sections[0].learners.every(l => l.instance === null)).toBe(true);
    expect(d.sections[1].learners.map(l => l.instance?.lab_slug)).toEqual(['db-ide', 'db-ide']);
    expect(d.learners).toBe(d.sections[0].learners);                                                      // the old fields are the first lab
  });
});

describe('a GPU session started for a class', () => {
  let pem: string;
  const seal = async (text: string, pub: CryptoKey) => Buffer.from(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pub, new TextEncoder().encode(text))).toString('base64');
  const dec = (c: string) => decryptSecret(c, pem);
  const form = { card: 'h100', size: '1g.10gb', hours: 2, location: 'any' };
  const mkClass = (learners = 'l@example.com\nnew.person@example.com', extra: Partial<Parameters<typeof createCohort>[1]> = {}) =>
    createCohort(ins(), { name: 'GPU class', labs: [{ lab: 'rag-ide', platform: 'local' }, { lab: GPU_LAB }], ...WHEN, learners, ...extra });

  async function running(c: Cohort) {
    const kp = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
    pem = `-----BEGIN ${"PRIVATE"} KEY-----\n${Buffer.from(new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey))).toString('base64')}\n-----END PRIVATE KEY-----`;
    const inst = await launchGpu(ins(), { ...form, classId: c.id }, deps());
    await applyResult((await jobOf(inst.id)).id, { command: 'launch', status: 'ok', summary: { outputs: { hourly_cents: 250, labs: { 'lab-01': { url: 'https://h/lab-01/lab' }, 'lab-02': { url: 'https://h/lab-02/lab' } } } },
      secrets: [{ user: 'lab-01', kind: 'ide_password', ciphertext: await seal('tok-first', kp.publicKey) }, { user: 'lab-02', kind: 'ide_password', ciphertext: await seal('tok-second', kp.publicKey) }] });
    return inst;
  }

  it('makes one lab per enrolled learner, in order, tied to the class and to each enrollment', async () => {
    const c = await mkClass();
    const inst = await launchGpu(ins(), { ...form, learners: 1, classId: c.id }, deps());       // the number sent by the browser is ignored: the class decides
    expect(inst).toMatchObject({ cohort_id: c.id, enrollment_id: null, owner_id: 'i1', lab_slug: GPU_LAB });
    const input = await inputOf(inst.id);
    expect(input.params.labs).toBe(7);                                                              // every slot of the card is started, so a learner added later can be given one
    const enr = await query<{ id: string; learner_email: string }>('SELECT id, learner_email FROM enrollments WHERE cohort_id = ? ORDER BY learner_email', [c.id]);
    expect(input.meta.enrollments).toEqual({ 'lab-01': enr[0].id, 'lab-02': enr[1].id });
    expect(input.meta.labels).toEqual({ 'lab-01': 'l1' });                                         // only the learner who has signed in has a user id yet
  });
  it('files each login under its learner, so it reaches them even if they sign in later', async () => {
    const c = await mkClass();
    const inst = await running(c);
    const enr = await query<{ id: string; learner_email: string; learner_id: string | null }>('SELECT id, learner_email, learner_id FROM enrollments WHERE cohort_id = ? ORDER BY learner_email', [c.id]);
    const creds = await query<{ learner_label: string; learner_id: string | null; url: string }>('SELECT learner_label, learner_id, url FROM credentials WHERE instance_id = ? ORDER BY url', [inst.id]);
    expect(creds).toEqual([{ learner_label: enrollmentLabel(enr[0].id), learner_id: 'l1', url: 'https://h/lab-01/lab' }, { learner_label: enrollmentLabel(enr[1].id), learner_id: null, url: 'https://h/lab-02/lab' }]);

    // l1 gets their own token; l2 is not enrolled and gets none
    const mine = await learnerAccess(inst.id, { learnerId: 'l1', enrollmentId: enr[0].id });
    expect(mine.url).toBe('https://h/lab-01/lab');
    expect(await revealCredential(lrn(), mine.credentialId!, dec)).toBe('tok-first');
    expect(await code(revealCredential(lrn('l2'), mine.credentialId!, dec))).not.toBe(0);

    // the second learner signs in after the launch: the enrollment is linked by email, and their label finds their own token and only theirs
    await execute("INSERT INTO users (id,email,name,launchpad_role,role,first_seen_at,last_seen_at) VALUES ('l3','new.person@example.com','l3','learner','learner',?,?)", [NOW, NOW]);
    await execute('UPDATE enrollments SET learner_id = ? WHERE id = ?', ['l3', enr[1].id]);
    const theirs = await learnerAccess(inst.id, { learnerId: 'l3', enrollmentId: enr[1].id });
    expect(await revealCredential(lrn('l3'), theirs.credentialId!, dec)).toBe('tok-second');
    expect(await code(revealCredential(lrn('l3'), mine.credentialId!, dec))).not.toBe(0);
  });
  it('shows the session to the enrolled learners only, and the links with their emails', async () => {
    const c = await mkClass();
    const inst = await running(c);
    expect((await listInstances(lrn())).map(i => i.id)).toEqual([inst.id]);
    expect(await listInstances(lrn('l2'))).toEqual([]);
    const [s] = await listGpuSessions(ins());
    expect(s).toMatchObject({ class_id: c.id, class_name: 'GPU class', learners: 7, gpus: 1, slots_assigned: 2 });
    expect(s.labs.map(l => l.label)).toEqual(['l@example.com', 'new.person@example.com']);
    const links = await revealGpuLinks(ins(), inst.id, dec);
    expect(links.links.map(l => l.lab)).toEqual(['l@example.com', 'new.person@example.com']);
    expect(links.links[0].url).toBe('https://h/lab-01/lab?token=tok-first');
  });
  it('appears in the class page under the GPU lab, with each learner\'s own link', async () => {
    const c = await mkClass();
    const inst = await running(c);
    const gpuSection = (await cohortDetail(ins(), c.id)).sections.find(s => s.lab.slug === GPU_LAB)!;
    expect(gpuSection.learners.map(l => [l.email, l.instance?.id, l.url])).toEqual([['l@example.com', inst.id, 'https://h/lab-01/lab'], ['new.person@example.com', inst.id, 'https://h/lab-02/lab']]);
    expect(gpuSection.learners.every(l => l.credential_id)).toBe(true);
  });
  it('refuses a class that is not the instructor\'s, has no GPU lab, nobody enrolled, too many learners, too many hours or a second session', async () => {
    const c = await mkClass();
    expect(await code(launchGpu(ins('i2'), { ...form, classId: c.id }, deps()))).toBe(404);
    expect(await code(launchGpu(ins(), { ...form, classId: 'nope' }, deps()))).toBe(404);
    const plain = await mkClass('l@example.com', { name: 'No GPU', labs: [{ lab: 'rag-ide', platform: 'local' }] });
    expect(await code(launchGpu(ins(), { ...form, classId: plain.id }, deps()))).toBe(400);
    const empty = await mkClass('', { name: 'Empty' });
    expect(await code(launchGpu(ins(), { ...form, classId: empty.id }, deps()))).toBe(400);
    const big = await mkClass(Array.from({ length: 8 }, (_, i) => `p${i}@example.com`).join('\n'), { name: 'Big' });
    expect(await code(launchGpu(ins(), { ...form, classId: big.id }, deps()))).toBe(400);                                           // 8 learners, 7 slices
    expect(await code(launchGpu(ins(), { ...form, hours: 5, classId: c.id }, deps()))).toBe(400);                                   // the class allows 4 hours
    await launchGpu(ins(), { ...form, classId: c.id }, deps());
    expect(await code(launchGpu(ins(), { ...form, classId: c.id }, deps()))).toBe(409);
  });
  it('respects the class budget and its dates', async () => {
    const poor = await mkClass('l@example.com', { name: 'Poor', budgetDollars: 5 });
    expect(await code(launchGpu(ins(), { ...form, classId: poor.id }, deps()))).toBe(409);        // 2 h at up to $4/h is more than $5
    const past = await mkClass('l@example.com', { name: 'Past', startsAt: '2026-09-01T00:00:00Z', endsAt: '2026-09-10T00:00:00Z' });
    expect(await code(launchGpu(ins(), { ...form, classId: past.id }, deps()))).toBe(409);
  });
  it('is offered only for classes that can take it now', async () => {
    const c = await mkClass();
    await mkClass('l@example.com', { name: 'No GPU', labs: [{ lab: 'rag-ide', platform: 'local' }] });
    await mkClass('', { name: 'Empty' });
    expect(await listGpuClasses(ins(), deps())).toEqual([{ id: c.id, name: 'GPU class', learners: 2, maxHours: 4 }]);
    expect(await listGpuClasses(ins('i2'), deps())).toEqual([]);
    expect(await listGpuClasses(lrn(), deps())).toEqual([]);
    await launchGpu(ins(), { ...form, classId: c.id }, deps());
    expect(await listGpuClasses(ins(), deps())).toEqual([]);                                       // one session per class
  });
});

describe('a GPU session started without a class, given to one afterwards', () => {
  const form = { card: 'h100', size: '1g.10gb', hours: 2, location: 'any' };
  const mkClass = (learners = 'l@example.com\nnew.person@example.com', extra: Partial<Parameters<typeof createCohort>[1]> = {}) =>
    createCohort(ins(), { name: 'GPU class', labs: [{ lab: 'rag-ide', platform: 'local' }, { lab: GPU_LAB }], ...WHEN, learners, ...extra });

  /** A session with `slots` logins that belong to nobody, the way a session started with "No class" ends up. */
  async function loose(slots: number, finish = true) {
    const kp = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
    const seal = async (t: string) => Buffer.from(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, kp.publicKey, new TextEncoder().encode(t))).toString('base64');
    const inst = await launchGpu(ins(), { ...form, learners: slots }, deps());
    if (!finish) return inst;
    const names = Array.from({ length: slots }, (_, i) => `lab-${String(i + 1).padStart(2, '0')}`);
    await applyResult((await jobOf(inst.id)).id, { command: 'launch', status: 'ok', summary: { outputs: { hourly_cents: 250, labs: Object.fromEntries(names.map(n => [n, { url: `https://h/${n}/lab` }])) } },
      secrets: await Promise.all(names.map(async n => ({ user: n, kind: 'ide_password', ciphertext: await seal(`tok-${n}`) }))) });
    return inst;
  }

  it('hands one login to each enrolled learner and ties the session to the class, without touching the machine', async () => {
    const c = await mkClass();
    const inst = await loose(3);
    expect(await myClasses(lrn())).toMatchObject({ classes: [{ labs: [{ state: 'not_started' }, { state: 'not_started' }] }] });           // nothing for the learner yet
    expect(await shareGpuWithClass(ins(), inst.id, c.id, deps())).toEqual({ assigned: 2 });
    expect(await queryFirst('SELECT cohort_id FROM instances WHERE id = ?', [inst.id])).toEqual({ cohort_id: c.id });
    const enr = await query<{ id: string; learner_id: string | null }>('SELECT id, learner_id FROM enrollments WHERE cohort_id = ? ORDER BY learner_email', [c.id]);   // l@ then new.person@
    const creds = await query<{ learner_label: string; learner_id: string | null; url: string }>('SELECT learner_label, learner_id, url FROM credentials WHERE instance_id = ? ORDER BY url', [inst.id]);
    expect(creds.map(x => [x.url, x.learner_label, x.learner_id])).toEqual([
      ['https://h/lab-01/lab', enrollmentLabel(enr[0].id), enr[0].learner_id], ['https://h/lab-02/lab', enrollmentLabel(enr[1].id), enr[1].learner_id], ['https://h/lab-03/lab', 'lab-03', null]]);
    const mine = (await myClasses(lrn())).classes[0].labs.find(l => l.lab.slug === GPU_LAB)!;
    expect(mine.state).toBe('ready');
    expect(mine.url).toBe('https://h/lab-01/lab');
    expect(mine.credentialId).toBeTruthy();
    expect((await myClasses(lrn('l2'))).classes).toEqual([]);                                  // someone outside the class sees nothing
  });

  it('refuses what would leave someone without a login or break a rule of the class', async () => {
    process.env.GPU_MAX_LIVE_PER_USER = '5';
    const c = await mkClass();
    const inst = await loose(3);
    expect(await code(shareGpuWithClass(ins('i2'), inst.id, c.id, deps()))).toBe(404);                  // another trainer's session and class
    expect(await code(shareGpuWithClass(ins(), inst.id, 'nope', deps()))).toBe(404);
    expect(await code(shareGpuWithClass(lrn(), inst.id, c.id, deps()))).toBe(404);
    const big = await mkClass('a@example.com\nb@example.com\nc@example.com\nd@example.com');
    expect(await code(shareGpuWithClass(ins(), inst.id, big.id, deps()))).toBe(400);                    // 4 learners, 3 logins
    const plain = await createCohort(ins(), { name: 'No GPU', lab: 'rag-ide', platform: 'local', ...WHEN, learners: 'l@example.com' });
    expect(await code(shareGpuWithClass(ins(), inst.id, plain.id, deps()))).toBe(400);                  // the class has no GPU lab
    const slow = await createCohort(ins(), { name: 'Short', labs: [{ lab: GPU_LAB }], ...WHEN, maxHours: 1, learners: 'l@example.com' });
    expect(await code(shareGpuWithClass(ins(), inst.id, slow.id, deps()))).toBe(400);                   // the session is 2 hours, the class allows 1
    const starting = await loose(2, false);
    expect(await code(shareGpuWithClass(ins(), starting.id, c.id, deps()))).toBe(409);                  // not running yet
    expect(await shareGpuWithClass(ins(), inst.id, c.id, deps())).toEqual({ assigned: 2 });
    expect(await code(shareGpuWithClass(ins(), inst.id, c.id, deps()))).toBe(409);                      // already given
    const other = await loose(3);
    expect(await code(shareGpuWithClass(ins(), other.id, c.id, deps()))).toBe(409);                     // the class has a session now
  });
});

describe('the slots of a GPU session, and who holds them', () => {
  const form = { card: 'h100', size: '1g.10gb', hours: 2, location: 'any' };
  const adm = (): Actor => ({ id: 'a1', email: 'a@example.com', cRole: 'admin' });
  const mkClass = (learners = 'l@example.com\nnew.person@example.com') => createCohort(ins(), { name: 'GPU class', labs: [{ lab: GPU_LAB }], ...WHEN, learners });
  const idOf = async (cohort: string, email: string) => (await queryFirst<{ id: string }>('SELECT id FROM enrollments WHERE cohort_id = ? AND learner_email = ?', [cohort, email]))!.id;
  /** A session started for the class, up and running with `slots` logins. */
  async function session(c: Cohort, slots = 7) {
    const names = Array.from({ length: slots }, (_, i) => `lab-${String(i + 1).padStart(2, '0')}`);
    const inst = await launchGpu(ins(), { ...form, classId: c.id }, deps());
    await applyResult((await jobOf(inst.id)).id, { command: 'launch', status: 'ok', summary: { outputs: { hourly_cents: 250, labs: Object.fromEntries(names.map(n => [n, { url: `https://h/${n}/lab` }])) } },
      secrets: names.map(n => ({ user: n, kind: 'ide_password', ciphertext: `ct-${n}` })) });
    return inst;
  }
  /** The learner pressed Open: through the real reveal, so the event is written (and scrubbed) the way production writes it. */
  const opened = async (_instanceId: string, credentialId: string, actorId: string) => {
    await revealCredential({ id: actorId, email: `${actorId}@example.com`, cRole: 'learner' }, credentialId, async () => 'token');
  };

  beforeEach(() => { process.env.GPU_MAX_LIVE_PER_USER = '5'; });

  it('starts every slot for a class: the learners take the first, the rest are free', async () => {
    const c = await mkClass();
    const inst = await session(c);
    const t = await slotTable(ins(), inst.id);
    expect(t.counts).toEqual({ total: 7, free: 5, assigned: 2, opened: 0, retired: 0 });
    expect(t.slots.slice(0, 3).map(s => [s.slot, s.state, s.email])).toEqual([['lab-01', 'assigned', 'l@example.com'], ['lab-02', 'assigned', 'new.person@example.com'], ['lab-03', 'free', null]]);
    expect(t.waiting).toEqual([]);
    expect(t.className).toBe('GPU class');
    expect(await code(slotTable(ins('i2'), inst.id))).toBe(404);                 // another trainer's session
    expect(await code(slotTable(lrn(), inst.id))).toBe(404);
  });

  it('lets the instructor give a free slot to a learner who joined later, and shows it to them', async () => {
    const c = await mkClass();
    const inst = await session(c);
    await addLearners(ins(), c.id, 'late@example.com', deps());
    let t = await slotTable(ins(), inst.id);
    expect(t.waiting.map(w => w.email)).toEqual(['late@example.com']);
    const late = t.waiting[0].enrollmentId;
    expect(await assignSlot(ins(), inst.id, { slot: 'lab-05', enrollmentId: late })).toEqual({ slot: 'lab-05', email: 'late@example.com' });
    t = await slotTable(ins(), inst.id);
    expect(t.slots.find(s => s.slot === 'lab-05')).toMatchObject({ state: 'assigned', email: 'late@example.com' });
    expect(t.counts).toMatchObject({ assigned: 3, free: 4 });
    expect(t.waiting).toEqual([]);
    expect(await code(assignSlot(ins(), inst.id, { slot: 'lab-06', enrollmentId: late }))).toBe(409);                       // one slot each
    const other = await idOf(c.id, 'l@example.com');
    expect(await code(assignSlot(ins(), inst.id, { slot: 'lab-06', enrollmentId: other }))).toBe(409);                      // l@ already holds lab-01
    expect(await code(assignSlot(ins(), inst.id, { slot: 'lab-99', enrollmentId: late }))).toBe(404);
    expect(await code(assignSlot(ins('i2'), inst.id, { slot: 'lab-06', enrollmentId: late }))).toBe(404);
  });

  it('gives the waiting learners the next free slots in order, and stops when the slots run out', async () => {
    const c = await mkClass('a@example.com');
    const inst = await session(c, 3);                                                             // 3 logins only: a@ takes lab-01, 2 are free
    await addLearners(ins(), c.id, 'b@example.com\nc@example.com\nd@example.com', deps());
    expect(await autoAssignSlots(ins(), inst.id)).toEqual({ assigned: 2, stillWaiting: 1 });
    const t = await slotTable(ins(), inst.id);
    expect(t.slots.map(s => s.email)).toEqual(['a@example.com', 'b@example.com', 'c@example.com']);
    expect(t.waiting.map(w => w.email)).toEqual(['d@example.com']);
  });

  it('takes a slot back: free again if the person never opened it, retired if they did, and a retired slot is not reused', async () => {
    const c = await mkClass();
    const inst = await session(c);
    const t0 = await slotTable(ins(), inst.id);
    expect(await unassignSlot(ins(), inst.id, 'lab-02')).toEqual({ slot: 'lab-02', state: 'free' });                      // new.person never opened it
    const sealed = t0.slots[0];                                                                    // l@ holds lab-01 and opens it
    await opened(inst.id, sealed.credentialId, 'l1');
    expect((await slotTable(ins(), inst.id)).slots[0].openedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect((await slotTable(ins(), inst.id)).counts.opened).toBe(1);
    expect(await unassignSlot(ins(), inst.id, 'lab-01')).toEqual({ slot: 'lab-01', state: 'retired' });
    const t = await slotTable(ins(), inst.id);
    expect(t.counts).toEqual({ total: 7, free: 6, assigned: 0, opened: 0, retired: 1 });
    const waiting = t.waiting.map(w => w.enrollmentId);
    expect(await code(assignSlot(ins(), inst.id, { slot: 'lab-01', enrollmentId: waiting[0] }))).toBe(409);               // its login was opened
    expect(await code(unassignSlot(ins(), inst.id, 'lab-01'))).toBe(409);                                                    // nobody holds it
    expect(await autoAssignSlots(ins(), inst.id)).toEqual({ assigned: 2, stillWaiting: 0 });
    expect((await slotTable(ins(), inst.id)).slots.filter(s => s.state === 'assigned').map(s => s.slot)).toEqual(['lab-02', 'lab-03']);       // skips the retired lab-01
  });

  it('removes learners from the class while the GPU machine runs: slots go back to the pool, or are retired if opened', async () => {
    const c = await mkClass('a@example.com\nb@example.com\nkeep@example.com');
    const inst = await session(c);
    const t0 = await slotTable(ins(), inst.id);
    const a = await idOf(c.id, 'a@example.com'), b = await idOf(c.id, 'b@example.com');
    await execute("UPDATE enrollments SET learner_id = 'l1' WHERE id = ?", [a]);                    // a@ signed in after the launch, and opened the slot they hold
    await execute("UPDATE credentials SET learner_id = 'l1' WHERE id = ?", [t0.slots[0].credentialId]);
    await opened(inst.id, t0.slots[0].credentialId, 'l1');
    const r = await removeLearners(ins(), c.id, [a, b], deps());
    expect({ ...r, removed: [...r.removed].sort() }).toEqual({ removed: ['a@example.com', 'b@example.com'], waiting: [], freed: 1, retired: 1 });
    expect(await queryFirst('SELECT status FROM instances WHERE id = ?', [inst.id])).toEqual({ status: 'running' });          // the machine is destroyed later, on the GPU page
    const t = await slotTable(ins(), inst.id);
    expect(t.counts).toMatchObject({ assigned: 1, free: 5, retired: 1 });
    expect(t.slots.find(s => s.slot === 'lab-01')?.state).toBe('retired');
    expect(t.slots.find(s => s.slot === 'lab-02')?.state).toBe('free');
    expect(await myClasses(lrn())).toMatchObject({ classes: [] });                                  // a@ is out: the class no longer shows for them
  });

  it('starts a full HGX for an admin: eight GPUs, every slot, a price ceiling for the machine', async () => {
    const c = await createCohort(ins(), { name: 'Big', labs: [{ lab: GPU_LAB }], ...WHEN, maxHours: 4, learners: Array.from({ length: 50 }, (_, i) => `s${String(i).padStart(2, '0')}@example.com`).join('\n') });
    const big = { ...form, gpus: 8, hours: 2 };
    expect(await code(launchGpu(ins(), { ...big, classId: c.id }, deps()))).toBe(403);               // an instructor cannot start eight GPUs
    expect(await code(launchGpu(adm(), { ...big, gpus: 3, classId: c.id }, deps()))).toBe(400);
    const inst = await launchGpu(adm(), { ...big, classId: c.id }, deps());
    const input = await inputOf(inst.id);
    expect(input.params).toMatchObject({ instance_type: 'H100x8', labs: 56, mig_profile: '1g.10gb', max_price: 40 });         // 8 GPUs x 7 slots; $5 an hour per GPU
    const enr = Object.keys(input.meta.enrollments ?? {});
    expect(enr).toHaveLength(50);
    expect(enr[0]).toBe('lab-01'); expect(enr[49]).toBe('lab-50');
    const [s] = await listGpuSessions(adm());
    expect(s).toMatchObject({ gpus: 8, card: 'NVIDIA H100', learners: 56 });
    const tooMany = await createCohort(ins(), { name: 'Too big', labs: [{ lab: GPU_LAB }], ...WHEN, learners: Array.from({ length: 57 }, (_, i) => `t${String(i).padStart(2, '0')}@example.com`).join('\n') });
    expect(await code(launchGpu(adm(), { ...big, classId: tooMany.id }, deps()))).toBe(400);
  });
});
