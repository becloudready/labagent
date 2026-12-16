import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { NextRequest } from 'next/server';
import { execute, query, queryFirst } from '@/lib/db';
import { freshDb, seedBasics, NOW } from './helpers/db';
import { syncLabs } from '@/lib/labs-sync';
import { applyResult } from '@/lib/jobs/service';
import { buildDestroyInput, buildLaunchInput } from '@/lib/jobs/build';
import { getLab } from '@/lib/services/labs';
import { launchSelf, launchCohort, extendInstance, resetInstance, getInstance } from '@/lib/services/instances';
import { createCohort } from '@/lib/services/cohorts';
import { launchGpu, listGpuSessions, parseGpuRequest, revealGpuLinks } from '@/lib/services/gpu';
import { GPU_LAB, prettyRegion, cardById, parseInstanceType } from '@/lib/gpu';
import { inventoryFor, parseInventory, parseOffers, type GpuOffer, type Inventory, type OfferList } from '@/lib/gpu-offers';
import { gpuCardFor } from '@/lib/gpu';
import { decryptSecret } from '@/lib/crypto';
import { ServiceError } from '@/lib/services/errors';
import { POST as logout } from '@/app/api/logout/route';
import { middleware } from '../middleware';
import type { Actor } from '@/lib/permissions';
import type { Runner } from '@/lib/runners/types';
import type { Job, Lab } from '@/lib/types';

const learner: Actor = { id: 'l1', email: 'l@example.com', cRole: 'learner' };
const ins = (id = 'i1'): Actor => ({ id, email: `${id}@example.com`, cRole: 'instructor' });
const admin: Actor = { id: 'a1', email: 'a@example.com', cRole: 'admin' };

const ALL = ['cloud', 'instance_type', 'vendor', 'region', 'location', 'max_price', 'os', 'ssh_key_id', 'ssh_key_file', 'hours', 'mode', 'mig_profile', 'labs', 'image', 'tls',
  'domain', 'hostname', 'login_user', 'show_passwords', 'login_sudo'];
const pack = (names = ALL) => ({ id: GPU_LAB, title: 'GPU notebooks', summary: 's', platforms: ['shadeform'], cost_tier: 'metered', params: names.map(name => ({ name, default: null, help: '', required: false })) });
const env = { ...process.env };

function deps() {
  const submitted: string[] = [];
  const runner: Runner = { id: 'local', submit: vi.fn(async (id: string) => { submitted.push(id); return { runId: `r-${id}` }; }) };
  return { runner, submitted, now: () => Date.parse('2026-10-24T12:00:00Z') };
}
const code = (p: Promise<unknown>) => p.then(() => 0, (e: ServiceError) => e.status);
const jobOf = async (instanceId: string) => (await queryFirst<Job>('SELECT * FROM jobs WHERE instance_id = ?', [instanceId]))!;
const paramsOf = async (instanceId: string) => (JSON.parse((await jobOf(instanceId)).input) as { params: Record<string, unknown> }).params;

beforeEach(async () => {
  await freshDb(); await seedBasics();
  await syncLabs(JSON.stringify({ packs: [pack()] }));
  process.env.CREDENTIALS_PUBLIC_KEY = 'test-public-key'; process.env.GPU_SSH_KEY_ID = 'key-1'; delete process.env.GPU_MAX_HOURS; delete process.env.GPU_MAX_LIVE_PER_USER; delete process.env.GPU_PRICE_CAPS_JSON;
});
afterEach(() => { process.env = { ...env }; });

describe('what the form may send', () => {
  const ok = { card: 'h100', size: '1g.10gb', learners: 7, hours: 4, location: 'any' };
  it('accepts a preset choice and fills the size in for a card that has one', () => {
    expect(parseGpuRequest(ok).card.instanceType).toBe('H100');
    expect(parseGpuRequest({ card: 'rtx5090', learners: 4, hours: 2, location: 'europe' }).size.id).toBe('shared');
  });
  it.each([
    [{ card: 'a100' }, /Choose a GPU/],
    [{ size: '7g.80gb' }, /memory/],
    [{ learners: 8 }, /1 to 7/], [{ learners: 0 }, /1 to 7/], [{ learners: 1.5 }, /1 to 7/],
    [{ size: '3g.40gb', learners: 3 }, /1 to 2/],
    [{ hours: 9 }, /1 to 8 hours/], [{ hours: 0 }, /hours/],
    [{ location: 'mars' }, /location/],
  ])('refuses %j', (patch, message) => {
    expect(() => parseGpuRequest({ ...ok, ...patch })).toThrow(message);
  });
  it('lets an operator lower the hours cap', () => {
    expect(() => parseGpuRequest({ ...ok, hours: 5 }, { GPU_MAX_HOURS: '4' })).toThrow(/1 to 4 hours/);
  });
});

describe('the machine shown before launching', () => {
  const h100 = cardById('h100')!;
  const raw = (o: Record<string, unknown>) => ({ instance_type: 'H100', vendor: 'massedcompute', region: 'desmoines-usa-1', region_name: 'US, Des Moines, IA', gpu_type: 'H100',
    num_gpus: 1, vram_gb: 80, vcpus: 20, memory_gb: 128, kind: 'vm', hourly_usd: 3.13, available: true, launch: { cloud: 'shadeform', instance_type: 'H100', vendor: 'massedcompute', region: 'desmoines-usa-1' }, ...o });
  it('keeps only machines the form allows, cheapest first, with plain ids', () => {
    const doc = { status: 'ok', cloud: 'shadeform', fetched_at: '2026-12-16T19:16:48Z', offers: [
      raw({ hourly_usd: 4.29, vendor: 'lambdalabs', launch: { cloud: 'shadeform', instance_type: 'H100', vendor: 'lambdalabs', region: 'saltlakecity-usa-1' } }),
      raw({}),
      raw({ hourly_usd: 9.5 }),                                           // over the $5 ceiling
      raw({ num_gpus: 8 }),                                               // not the GPU count asked for
      raw({ available: false, hourly_usd: 1 }),                           // sold out
      raw({ launch: { cloud: 'shadeform', instance_type: 'H100; rm -rf /', region: 'x' } }),   // not a plain name: never sent to labagent
      raw({ launch: { cloud: 'aws', instance_type: 'H100', region: 'us-east-1' } }),            // not a GPU cloud the console knows
    ] };
    const list = parseOffers(doc, { card: h100, gpus: 1, location: 'any', cloud: 'shadeform' });
    expect(list.offers.map(o => [o.vendor, o.hourlyUsd])).toEqual([['massedcompute', 3.13], ['lambdalabs', 4.29]]);
    expect(list.offers[0]).toMatchObject({ cloud: 'shadeform', cloudLabel: 'Shadeform', region: 'desmoines-usa-1', regionName: 'US, Des Moines, IA', instanceType: 'H100', vcpus: 20, memoryGb: 128 });
    expect(() => parseOffers({ status: 'error', error: 'no key' }, { card: h100, gpus: 1, location: 'any', cloud: 'auto' })).toThrow(/no key/);
  });
  it('finds the card behind a cloud shape name', () => {
    expect(parseInstanceType('H100_sxm5')).toMatchObject({ card: { id: 'h100' }, gpus: 1 });
    expect(parseInstanceType('H100_sxm5x8')).toMatchObject({ card: { id: 'h100' }, gpus: 8 });
    expect(parseInstanceType('H100x2').gpus).toBe(2);
  });
});

describe('the GPUs offered in the form come from the clouds', () => {
  const o = (gpu: string, n: number, usd: number, extra: Record<string, unknown> = {}) => ({ instance_type: gpu, gpu_type: gpu, num_gpus: n, vram_gb: 80, hourly_usd: usd, available: true,
    kind: 'vm', region: 'r1', launch: { cloud: 'shadeform', instance_type: gpu, vendor: 'v', region: 'r1' }, ...extra });
  it('lists only GPUs someone has free now, with the sizes that exist, and leaves out what the labs cannot use', () => {
    const inv = parseInventory({ status: 'ok', cloud: 'all', searched: ['shadeform', 'lambda'], offers: [
      o('H100', 1, 2.7, { max_labs: 7 }), o('H100', 8, 30, { max_labs: 56 }), o('H100', 2, 5.5, { max_labs: 14, available: false }),
      o('A100_80G', 1, 1.4, { max_labs: 7 }), o('L40S', 1, 0.9), o('B200', 1, 9.9),          // B200 above the $6 default ceiling
      o('MI300X', 1, 2), o('H100', 1, 1, { kind: 'container' }),                               // AMD, and a container: the labs cannot use either
    ] }, {});
    expect(inv.clouds).toEqual(['shadeform', 'lambda']);
    const live = inv.cards.filter(c => c.offers > 0);
    expect(live.map(c => [c.card.id, c.counts, c.card.mode])).toEqual([['h100', [1, 8], 'mig'], ['a100-80g', [1], 'mig'], ['l40s', [1], 'shared']]);
    expect(live[1].card.sizes).toEqual([{ id: 'auto', memory: 'smallest slice', perCard: 7 }]);
    expect(live[0].fromUsdPerGpu).toBe(2.7);
    expect(live[0].sizes).toEqual({ 1: 'launchable', 2: 'listed', 4: 'none', 8: 'launchable' });     // the 2-GPU machine is sold out
    // Listed but not launchable: over the ceiling, or a kind of compute the console does not launch labs on yet. AMD is not listed at all.
    const b200 = inv.cards.find(c => c.card.id === 'b200')!;
    expect([b200.offers, b200.bestUsdPerGpu, b200.sizes[1]]).toEqual([0, 9.9, 'listed']);
    expect(inv.offers.find(o => o.kind === 'container')).toMatchObject({ gpuType: 'H100', launchable: false });
    expect(inv.kinds).toEqual(['vm', 'container']);
    expect(inv.cards.some(c => c.card.id.startsWith('mi300'))).toBe(false);
    expect(inventoryFor(inv, 'instructor').cards[0].counts).toEqual([1]);                       // a trainer may not rent the 8-GPU machine
  });
  it('builds a card for a GPU without a preset, and none for a name that is not plain', () => {
    expect(gpuCardFor('H100', 80, 7)?.id).toBe('h100');
    expect(gpuCardFor('H200', 141, 7)).toMatchObject({ id: 'h200', mode: 'mig', capUsd: 6 });
    expect(gpuCardFor('A10', 24, null)).toMatchObject({ id: 'a10', mode: 'shared' });
    expect(gpuCardFor('x; rm', 1, null)).toBeNull();
  });
  it('launches a GPU from the inventory and refuses one that nobody offers', async () => {
    const inv: Inventory = parseInventory({ status: 'ok', cloud: 'shadeform', offers: [o('A100_80G', 1, 1.4, { max_labs: 7 })] }, {});
    const offer: GpuOffer = { cloud: 'shadeform', cloudLabel: 'Shadeform', vendor: 'v', region: 'r1', regionName: 'r1', instanceType: 'A100_80G', gpuType: 'A100_80G', numGpus: 1,
      vramGb: 80, vcpus: null, memoryGb: null, storageGb: null, interconnect: null, hourlyUsd: 1.4, bootSeconds: null, location: null, kind: 'vm' };
    const d = { ...deps(), inventory: async () => inv, offers: async () => ({ offers: [offer], fetchedAt: NOW, warnings: [] }) };
    const inst = await launchGpu(ins(), { card: 'a100-80g', size: 'auto', learners: 7, hours: 1, location: 'any', offer: { ...offer } }, d);
    expect(await paramsOf(inst.id)).toMatchObject({ instance_type: 'A100_80G', mode: 'mig', mig_profile: 'auto', labs: 7 });
    expect((await listGpuSessions(ins())).find(s => s.id === inst.id)).toMatchObject({ card: 'A100 80G', gpus: 1 });
    await expect(launchGpu(ins('i2'), { card: 'b200', learners: 1, hours: 1, location: 'any' }, d)).rejects.toThrow(/not offered/);
  });
});

describe('launchGpu', () => {
  it('queues one launch that names the card, the place and the cloud (the cheapest by default)', async () => {
    const d = deps();
    const inst = await launchGpu(ins(), { card: 'h100', size: '2g.20gb', learners: 3, hours: 4, location: 'europe' }, d);
    expect(inst).toMatchObject({ owner_id: 'i1', lab_slug: GPU_LAB, status: 'launching', hours: 4, initial_hours: 4, cohort_id: null, hourly_cents: null });
    expect(inst.cost_estimate_cents).toBe(2000);                      // the ceiling of $5.00/h for 4 hours, until the real price is known
    expect(inst.platform).toBe('auto');                                // the cloud is not known until labagent says which one it took
    const p = await paramsOf(inst.id);
    expect(p).toEqual({ hours: 4, show_passwords: 'no', instance_type: 'H100', location: 'europe', cloud: 'auto', mode: 'mig', labs: 3, max_price: 5, login_user: '', mig_profile: '2g.20gb', ssh_key_id: 'key-1' });
    for (const k of ['vendor', 'region', 'os', 'image', 'ssh_key_file', 'profile']) expect(p).not.toHaveProperty(k);
    expect(d.submitted).toEqual([(await jobOf(inst.id)).id]);
  });

  it('rents exactly the machine picked in the form, after checking it is still offered at that price', async () => {
    const offer: GpuOffer = { cloud: 'shadeform', cloudLabel: 'Shadeform', vendor: 'massedcompute', region: 'desmoines-usa-1', regionName: 'US, Des Moines, IA', instanceType: 'H100_sxm5',
      gpuType: 'H100', numGpus: 1, vramGb: 80, vcpus: 20, memoryGb: 128, storageGb: null, interconnect: null, hourlyUsd: 3.13, bootSeconds: null, location: null, kind: 'vm' };
    const asked: unknown[] = [];
    const list = (o: GpuOffer[]): OfferList => ({ offers: o, fetchedAt: NOW, warnings: [] });
    const d = { ...deps(), offers: async (q: unknown) => { asked.push(q); return list([offer]); } };
    const pick = { cloud: 'shadeform', vendor: 'massedcompute', region: 'desmoines-usa-1', instanceType: 'H100_sxm5', hourlyUsd: 3.13 };
    const inst = await launchGpu(ins(), { card: 'h100', size: '1g.10gb', learners: 1, hours: 2, location: 'north-america', offer: pick }, d);
    const p = await paramsOf(inst.id);
    expect(p).toMatchObject({ cloud: 'shadeform', instance_type: 'H100_sxm5', vendor: 'massedcompute', region: 'desmoines-usa-1' });
    expect(p).not.toHaveProperty('location');                       // with vendor and region set, labagent picks nothing itself
    expect(inst.platform).toBe('shadeform');
    expect(inst.cost_estimate_cents).toBe(626);                      // $3.13 for 2 hours, not the ceiling
    expect(asked).toHaveLength(1);
    // Something the list does not have (a bigger machine typed into the request) is refused, and nothing is rented.
    await expect(launchGpu(ins('i2'), { card: 'h100', size: '1g.10gb', learners: 1, hours: 2, location: 'any', offer: { ...pick, instanceType: 'B200x8' } }, d)).rejects.toMatchObject({ status: 409 });
    // Still offered, but dearer than what the person saw.
    const dearer = { ...deps(), offers: async () => list([{ ...offer, hourlyUsd: 3.9 }]) };
    await expect(launchGpu(ins('i3'), { card: 'h100', size: '1g.10gb', learners: 1, hours: 2, location: 'any', offer: pick }, dearer)).rejects.toThrow(/went up to \$3\.90/);
    expect(await query("SELECT id FROM instances WHERE owner_id IN ('i2','i3')")).toEqual([]);
  });

  it('passes the cloud an admin picks, refuses one that is not offered, and remembers which cloud was taken for destroy', async () => {
    const d = deps();
    const nebius = await launchGpu(ins(), { card: 'h100', size: '1g.10gb', learners: 1, hours: 1, location: 'any', cloud: 'nebius' }, d);
    expect(await paramsOf(nebius.id)).toMatchObject({ cloud: 'nebius' });
    expect(nebius.platform).toBe('nebius');
    await expect(launchGpu(ins(), { card: 'h100', size: '1g.10gb', learners: 1, hours: 1, location: 'any', cloud: 'aws' }, d)).rejects.toMatchObject({ status: 400 });
    // "auto" learns the real cloud from the launch result, and the destroy job then names it
    const auto = await launchGpu(ins(), { card: 'h100', size: '1g.10gb', learners: 1, hours: 1, location: 'any' }, d);
    expect(buildDestroyInput(await getLab(GPU_LAB), auto.labagent_name, auto.platform).params).toEqual({ cloud: 'auto' });      // not known yet: labagent looks in every cloud
    await applyResult((await jobOf(auto.id)).id, { command: 'launch', status: 'ok', summary: { outputs: { cloud: 'lambda', hourly_cents: 329, ip: '203.0.113.9', ssh_user: 'ubuntu', labs: { 'lab-01': { url: 'https://h/lab-01/lab' } } } } });
    const after = (await getInstance(auto.id))!;
    expect(after).toMatchObject({ platform: 'lambda', ip: '203.0.113.9', ssh_user: 'ubuntu' });
    expect(buildDestroyInput(await getLab(GPU_LAB), after.labagent_name, after.platform).params).toEqual({ cloud: 'lambda' });
  });

  it('puts an RTX in shared mode, with no slice size and a lower price ceiling', async () => {
    const inst = await launchGpu(ins(), { card: 'rtx5090', learners: 4, hours: 2, location: 'any' }, deps());
    expect(await paramsOf(inst.id)).toMatchObject({ instance_type: 'RTX5090', mode: 'shared', labs: 4, max_price: 1.5, location: 'any' });
    expect(await paramsOf(inst.id)).not.toHaveProperty('mig_profile');
  });

  it('uses the configured SSH key and price caps, and only those', async () => {
    process.env.GPU_SSH_KEY_ID = 'key-123';
    process.env.GPU_PRICE_CAPS_JSON = '{"h100":6,"rtx5090":"free"}';
    const a = await launchGpu(ins(), { card: 'h100', size: '1g.10gb', learners: 1, hours: 1, location: 'any' }, deps());
    expect(await paramsOf(a.id)).toMatchObject({ ssh_key_id: 'key-123', max_price: 6 });
    const b = await launchGpu(ins(), { card: 'rtx5090', learners: 1, hours: 1, location: 'any' }, deps());
    expect((await paramsOf(b.id)).max_price).toBe(1.5);               // a bad override is ignored, never trusted
  });

  it('is closed to learners and writes nothing', async () => {
    expect(await code(launchGpu(learner, { card: 'h100', learners: 1, hours: 1, location: 'any' }, deps()))).toBe(403);
    expect(await query('SELECT id FROM instances')).toEqual([]);
    expect(await query('SELECT id FROM jobs')).toEqual([]);
  });

  it('stops at the number of live sessions one person may have, and frees the slot when one is destroyed', async () => {
    const go = () => launchGpu(ins(), { card: 'h100', size: '1g.10gb', learners: 1, hours: 1, location: 'any' }, deps());
    const first = await go(); await go();
    expect(await code(go())).toBe(409);
    expect(await code(launchGpu(ins('i2'), { card: 'h100', learners: 1, hours: 1, location: 'any' }, deps()))).toBe(0);      // someone else is not affected
    await execute("UPDATE instances SET status='destroyed' WHERE id = ?", [first.id]);
    expect(await code(go())).toBe(0);
    process.env.GPU_MAX_LIVE_PER_USER = '1';
    expect(await code(go())).toBe(409);
  });

  it('says plainly when the lab list has no GPU lab, or an old one', async () => {
    await syncLabs(JSON.stringify({ packs: [pack(ALL.filter(n => n !== 'location'))] }));
    await expect(launchGpu(ins(), { card: 'h100', learners: 1, hours: 1, location: 'any' }, deps())).rejects.toThrow(/out of date/);
    await syncLabs(JSON.stringify({ packs: [{ ...pack(), id: 'other' }] }));
    await expect(launchGpu(ins(), { card: 'h100', learners: 1, hours: 1, location: 'any' }, deps())).rejects.toThrow(/not available yet/);
    expect(await query('SELECT id FROM instances')).toEqual([]);
  });

  it('keeps the SSH key file path out of reach of any console launch', () => {
    const lab = { slug: 'x', platforms: [], params: [{ name: 'ssh_key_file' }] } as unknown as Lab;
    expect(() => buildLaunchInput({ lab, platform: 'x', name: 'lab-1', hours: 1, labels: {}, extra: { ssh_key_file: '/etc/passwd' } })).toThrow(/cannot be set/);
  });
});

describe('the result of a GPU launch', () => {
  const ok = (extra = {}) => ({
    command: 'launch:gpu-notebooks', status: 'ok',
    summary: { outputs: { hourly_cents: 273, region: 'paris-france-1', ip: '203.0.113.7', labs: { 'lab-01': { url: 'https://203-0-113-7.sslip.io/lab-01/lab' }, 'lab-02': { url: 'https://203-0-113-7.sslip.io/lab-02/lab' } }, ...extra } },
    secrets: [{ user: 'lab-01', kind: 'ide_password', ciphertext: 'QUFB' }, { user: 'lab-02', kind: 'ide_password', ciphertext: 'QkJC' }],
  });

  it('stores one sealed login per lab with its own link, the real price, and no single page link', async () => {
    const inst = await launchGpu(ins(), { card: 'h100', size: '1g.10gb', learners: 2, hours: 4, location: 'europe' }, deps());
    await applyResult((await jobOf(inst.id)).id, ok());
    const after = (await getInstance(inst.id))!;
    expect(after).toMatchObject({ status: 'running', url: null, hourly_cents: 273, cost_estimate_cents: 1092 });
    expect(Math.abs(Date.parse(after.expires_at!) - Date.parse(after.started_at!) - 4 * 3600_000)).toBeLessThan(1000);       // the hours chosen, nothing more
    const creds = await query<{ learner_label: string; url: string; ciphertext: string }>('SELECT learner_label, url, ciphertext FROM credentials WHERE instance_id = ? ORDER BY learner_label', [inst.id]);
    expect(creds.map(c => [c.learner_label, c.url, c.ciphertext])).toEqual([
      ['lab-01', 'https://203-0-113-7.sslip.io/lab-01/lab', 'QUFB'], ['lab-02', 'https://203-0-113-7.sslip.io/lab-02/lab', 'QkJC']]);
    expect(JSON.stringify(await query('SELECT result FROM jobs'))).not.toContain('QUFB');          // ciphertext lives only in credentials
  });

  it('ignores a price that is not a sane number', async () => {
    for (const rate of [-5, 0, 'free', Number.NaN, 5e9]) {
      const inst = await launchGpu(ins('i2'), { card: 'h100', size: '1g.10gb', learners: 1, hours: 1, location: 'any' }, deps());
      await applyResult((await jobOf(inst.id)).id, ok({ hourly_cents: rate }));
      expect(((await getInstance(inst.id))!).hourly_cents).toBeNull();
      await execute("UPDATE instances SET status='destroyed' WHERE id = ?", [inst.id]);
    }
  });

  it('does not touch the price of a lab that reports none', async () => {
    await execute("INSERT INTO instances (id, owner_id, lab_slug, labagent_name, platform, status, hours, cost_estimate_cents, created_at, updated_at) VALUES ('x1','l1','rag-ide','lab-x1','local','launching',4,77,?,?)", [NOW, NOW]);
    await execute("INSERT INTO jobs (id, type, input, status, runner, instance_id, created_by, created_at, updated_at) VALUES ('j1','launch','{}','running','local','x1','l1',?,?)", [NOW, NOW]);
    await applyResult('j1', { command: 'launch', status: 'ok', summary: { outputs: {} } });
    expect(await getInstance('x1')).toMatchObject({ cost_estimate_cents: 77, hourly_cents: null });
  });
});

describe('the session list', () => {
  async function running() {
    const inst = await launchGpu(ins(), { card: 'h100', size: '1g.10gb', learners: 2, hours: 4, location: 'north-america' }, deps());
    await applyResult((await jobOf(inst.id)).id, { command: 'launch', status: 'ok', summary: { outputs: { region: 'desmoines-usa-1', hourly_cents: 250, labs: { 'lab-01': { url: 'https://h/lab-01/lab' } } } }, secrets: [{ user: 'lab-01', kind: 'ide_password', ciphertext: 'QUFB' }] });
    return inst;
  }

  it('describes a session by card, memory, learners and place, never by cloud', async () => {
    await running();
    const [s] = await listGpuSessions(ins());
    expect(s).toMatchObject({ card: 'NVIDIA H100', memory: '10 GB', learners: 2, location: 'North America', region: 'Desmoines, USA', hourly_cents: 250, status: 'running' });
    expect(s.labs).toEqual([{ label: 'lab-01', url: 'https://h/lab-01/lab' }]);
    expect(JSON.stringify(s).toLowerCase()).not.toMatch(/shadeform|massedcompute|scaleway/);
  });
  it('shows an instructor their own sessions, an admin everyone, and a learner none', async () => {
    await running();
    expect(await listGpuSessions(ins('i2'))).toEqual([]);
    expect(await listGpuSessions(admin)).toHaveLength(1);
    expect((await listGpuSessions(admin))[0].owner_email).toBe('i@example.com');
    expect(await listGpuSessions(learner)).toEqual([]);
  });
  it('leaves destroyed sessions out and shows why a failed one failed', async () => {
    const inst = await launchGpu(ins(), { card: 'h100', learners: 1, hours: 1, location: 'europe' }, deps());
    await applyResult((await jobOf(inst.id)).id, { command: 'launch', status: 'failed', error: 'no H100 is available in Europe at $4.00/h or less right now' });
    expect((await listGpuSessions(ins()))[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('no H100 is available in Europe') });
    await execute("UPDATE instances SET status='destroyed'");
    expect(await listGpuSessions(ins())).toEqual([]);
  });
  it('turns a region slug into something readable', () => {
    expect(prettyRegion('paris-france-1')).toBe('Paris, France');
    expect(prettyRegion('oslo-norway-3')).toBe('Oslo, Norway');
    expect(prettyRegion('montreal-canada-2')).toBe('Montreal, Canada');
    expect(prettyRegion('')).toBeNull();
    expect(prettyRegion(null)).toBeNull();
  });
});

describe('notebook links', () => {
  let pem: string;
  const seal = async (text: string, pub: CryptoKey) => Buffer.from(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pub, new TextEncoder().encode(text))).toString('base64');
  async function session(status = 'running') {
    const kp = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
    pem = `-----BEGIN ${"PRIVATE"} KEY-----\n${Buffer.from(new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey))).toString('base64')}\n-----END PRIVATE KEY-----`;
    const inst = await launchGpu(ins(), { card: 'h100', size: '1g.10gb', learners: 2, hours: 4, location: 'any' }, deps());
    await applyResult((await jobOf(inst.id)).id, { command: 'launch', status: 'ok', summary: { outputs: { labs: { 'lab-01': { url: 'https://h/lab-01/lab' }, 'lab-02': { url: 'https://h/lab-02/lab' } } } },
      secrets: [{ user: 'lab-01', kind: 'ide_password', ciphertext: await seal('tok one/+', kp.publicKey) }, { user: 'lab-02', kind: 'ide_password', ciphertext: await seal('tok2', kp.publicKey) }] });
    if (status !== 'running') await execute('UPDATE instances SET status = ? WHERE id = ?', [status, inst.id]);
    return inst;
  }
  const dec = (c: string) => decryptSecret(c, pem);

  it('gives the owner every link with its own token, URL-encoded, and audits each one', async () => {
    const inst = await session();
    expect(await revealGpuLinks(ins(), inst.id, dec)).toEqual({ links: [
      { lab: 'Notebook 1', url: 'https://h/lab-01/lab?token=tok%20one%2F%2B' }, { lab: 'Notebook 2', url: 'https://h/lab-02/lab?token=tok2' }] });
    const events = await query<{ action: string; details: string }>("SELECT action, details FROM events WHERE action = 'credential.reveal'");
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain('tok2');
  });
  it('is not for an admin, another instructor, a learner, or a session that is not running', async () => {
    const inst = await session();
    expect(await code(revealGpuLinks(admin, inst.id, dec))).toBe(403);           // an admin may destroy it, not read the logins
    expect(await code(revealGpuLinks(ins('i2'), inst.id, dec))).toBe(404);
    expect(await code(revealGpuLinks(learner, inst.id, dec))).toBe(404);
    const waiting = await session('launching');
    expect(await code(revealGpuLinks(ins(), waiting.id, dec))).toBe(409);
    expect(await code(revealGpuLinks(ins(), 'nope', dec))).toBe(404);
  });
  it('does not work on a lab that is not a GPU session', async () => {
    await execute("INSERT INTO instances (id, owner_id, lab_slug, labagent_name, platform, status, hours, created_at, updated_at) VALUES ('x1','i1','rag-ide','lab-x1','local','running',4,?,?)", [NOW, NOW]);
    expect(await code(revealGpuLinks(ins(), 'x1', async () => 'x'))).toBe(404);
  });
});

describe('GPU labs stay out of the paths made for other labs', () => {
  it('cannot be started as a catalog lab, in a cohort, extended or reset', async () => {
    expect(await code(launchSelf(ins(), { lab: GPU_LAB }, deps()))).toBe(403);
    // A class may include the GPU lab, but launching "all" of its labs skips it: one rented machine serves the whole class and starts from the GPU page.
    const c = await createCohort(ins(), { name: 'x', labs: [{ lab: GPU_LAB }], startsAt: '2026-10-20T00:00:00Z', endsAt: '2026-10-30T00:00:00Z', budgetDollars: 5, maxHours: 4, learners: 'l@example.com' });
    expect(await code(launchCohort(ins(), c.id, deps()))).toBe(400);
    expect(await code(launchCohort(ins(), c.id, deps(), GPU_LAB))).toBe(400);
    const inst = await launchGpu(ins(), { card: 'h100', learners: 1, hours: 2, location: 'any' }, deps());
    await applyResult((await jobOf(inst.id)).id, { command: 'launch', status: 'ok', summary: { outputs: {} } });
    expect(await code(extendInstance(ins(), inst.id, 1, deps()))).toBe(409);
    expect(await code(resetInstance(ins(), inst.id, deps()))).toBe(409);
  });
});

describe('signing out', () => {
  const post = (headers: Record<string, string> = {}) => logout(new Request('https://labs.example.com/api/logout', { method: 'POST', headers }));

  it('clears the session cookie the way it was set, and goes to the sign-in page', async () => {
    process.env.SESSION_COOKIE_DOMAIN = '.example.com';
    const res = await post({ origin: 'https://labs.example.com' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://labs.example.com/login');      // this app's own page
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^lms_session=;/);
    expect(cookie).toMatch(/Max-Age=0/i);
    expect(cookie).toMatch(/Domain=\.example\.com/i);
    expect(cookie).toMatch(/Path=\//);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
  it('works without a session and from a form with no origin header, but not from another site', async () => {
    expect((await post()).status).toBe(303);
    expect((await post({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post({ origin: 'not a url' })).status).toBe(403);
    expect((await post({ origin: 'https://labs.example.com', host: 'labs.example.com' })).status).toBe(303);        // behind a proxy the URL host can differ
    expect((await post({ origin: 'https://labs.example.com', 'sec-fetch-site': 'same-origin' })).status).toBe(303);
  });
  it('is reachable when the session has expired', async () => {
    process.env.JWT_SECRET = 'x'.repeat(40);
    const res = await middleware(new NextRequest('http://localhost/api/logout', { method: 'POST', headers: { cookie: 'lms_session=expired.or.broken' } }));
    expect(res.status).toBe(200);
  });
  it('is offered on every page that uses the shell', () => {
    const shell = readFileSync('components/layout/shell.tsx', 'utf-8');
    expect(shell.match(/action="\/api\/logout" method="post"/g)).toHaveLength(2);
    expect(shell).toMatch(/Sign out/);
    expect(shell).toMatch(/href: '\/instructor\/gpu'/);
  });
});
