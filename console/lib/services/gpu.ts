// GPU notebook sessions: an instructor picks a card, a memory size, where in the world and how many learners; labagent finds the machine.
// The cloud is never chosen here. Every control that spends money is in this file: who may start one, how many, for how long, at most what price.
import { notebookName } from '@/lib/features';
import { execute, executeMany, query, queryFirst } from '@/lib/db';
import { recordEvent } from '@/lib/events';
import { buildLaunchInput, enrollmentLabel, instanceName } from '@/lib/jobs/build';
import { createJob, dispatchJob } from '@/lib/jobs/service';
import { canManageInstance, ownsCohort, type Actor } from '@/lib/permissions';
import { allowedGpuCounts, cardById, GPU_CARDS, cloudLabel, CLOUD_IDS, gpuMaxHours, gpuMaxLive, GPU_COUNTS, GPU_LAB, instanceTypeFor, LOCATIONS, parseInstanceType, prettyRegion, priceCapUsd, slotCapacity, type CloudId, type GpuCard, type GpuSize } from '@/lib/gpu';
import { revealCredential } from '@/lib/credentials';
import { LIVE_INSTANCE_STATUSES, type Cohort, type Credential, type Instance } from '@/lib/types';
import { generateId } from '@/lib/utils';
import { notFound, ServiceError } from './errors';
import { publicKeyPem } from '@/lib/crypto';
import { getGpuKey } from './gpu-key';
import { activeWindow, assertBudget, getInstance } from './instances';
import { cohortLabs } from './cohort-labs';
import { cohortState } from './cohorts';
import { autoAssignSlots } from './gpu-slots';
import { getLab } from './labs';
import { nowMs, runnerOf, type Deps } from './context';
import { findInventory, findOffers, sameOffer, type GpuOffer } from '@/lib/gpu-offers';

/** `classId` starts the session for a class: one lab per enrolled learner, each in that learner's own My labs. Without it the instructor shares the links by hand. */
export interface GpuRequest {
  card?: string; size?: string; gpus?: number; learners?: number; hours?: number; location?: string; cloud?: string; classId?: string;
  /** The machine picked in the form (GET /api/gpu/offers). When given, exactly this is rented, or nothing. */
  offer?: { cloud?: string; vendor?: string | null; region?: string; instanceType?: string; hourlyUsd?: number };
}
/** `gpus` is how many GPUs the machine has (8 is a full HGX server); `learners` is how many labs to start, at most `slotCapacity(size, gpus)`. */
export interface GpuChoice { card: GpuCard; size: GpuSize; gpus: number; learners: number; hours: number; location: string; cloud: CloudId }

const LIVE = (LIVE_INSTANCE_STATUSES as string[]).concat(['queued']);
const inLive = `(${LIVE.map(s => `'${s}'`).join(',')})`;
/** The platform the GPU lab declares, used only to validate a launch. What is stored on the instance is the cloud (see launchGpu). */
const PLATFORM = 'shadeform';

/** Check what the browser sent against the presets. Nothing the client sends reaches labagent except by being one of these choices. */
export function parseGpuRequest(req: GpuRequest, env: Record<string, string | undefined> = process.env, cards: GpuCard[] = GPU_CARDS): GpuChoice {
  const card = cards.find(c => c.id === String(req.card ?? ''));
  if (!card) throw new ServiceError('Choose a GPU.', 400);
  const size = card.sizes.find(s => s.id === (req.size ?? card.sizes[0].id));
  if (!size) throw new ServiceError('Choose how much memory each notebook gets.', 400);
  const gpus = req.gpus === undefined || req.gpus === null ? 1 : Number(req.gpus);
  if (!(GPU_COUNTS as readonly number[]).includes(gpus)) throw new ServiceError('Choose a machine with 1, 2, 4 or 8 GPUs.', 400);
  const capacity = slotCapacity(size, gpus);
  const learners = Number(req.learners);
  if (!Number.isInteger(learners) || learners < 1 || learners > capacity) {
    throw new ServiceError(`This setup fits 1 to ${capacity} notebooks${gpus === 1 ? ' on one GPU' : ` on ${gpus} GPUs`}.`, 400);
  }
  const max = gpuMaxHours(env);
  const hours = Number(req.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > max) throw new ServiceError(`Choose 1 to ${max} hours. The machine is deleted when the time is up.`, 400);
  const location = String(req.location ?? 'any');
  if (!LOCATIONS.some(l => l.value === location)) throw new ServiceError('Choose a location.', 400);
  const cloud = String(req.cloud ?? 'auto');
  if (!CLOUD_IDS.includes(cloud)) throw new ServiceError('Choose a cloud provider.', 400);
  return { card, size, gpus, learners, hours, location, cloud: cloud as CloudId };
}

/** The card a request names: a preset, or a GPU the clouds set up here have free right now (never one the browser made up). */
export async function resolveCards(cardId: unknown, deps?: Deps): Promise<GpuCard[]> {
  if (cardById(String(cardId ?? ''))) return GPU_CARDS;
  let inv;
  try { inv = await (deps?.inventory ?? findInventory)(); }
  catch (e) { throw new ServiceError(`Could not ask the clouds which GPUs are free: ${(e as Error).message}`, 502); }
  const found = inv.cards.map(c => c.card).filter(c => c.id === String(cardId ?? ''));
  if (!found.length) throw new ServiceError('That GPU is not offered by the clouds set up here right now. Pick one from the list.', 400);
  return [...GPU_CARDS, ...found];
}

/** Start a GPU notebook session. Instructors and admins only: it costs real money and a learner has no budget cap to protect. */
export async function launchGpu(actor: Actor, req: GpuRequest, deps?: Deps): Promise<Instance> {
  if (actor.cRole === 'learner') throw new ServiceError('Only instructors can start GPU labs.', 403);
  // For a class the number of labs is the number of people enrolled. Everything else about the request is checked as usual.
  let cohort: Cohort | null = null;
  let enrolled: { id: string; learner_id: string | null }[] = [];
  if (req.classId) {
    cohort = await queryFirst<Cohort>('SELECT * FROM cohorts WHERE id = ?', [req.classId]);
    if (!cohort || !(await ownsCohort(actor, cohort.id))) throw notFound();
    activeWindow(cohort, nowMs(deps));
    if (!(await cohortLabs(cohort.id)).some(l => l.slug === GPU_LAB)) throw new ServiceError('This cohort does not have the GPU lab. Add it to the cohort first.', 400);
    enrolled = await query('SELECT id, learner_id FROM enrollments WHERE cohort_id = ? ORDER BY learner_email', [cohort.id]);
    if (enrolled.length === 0) throw new ServiceError('Nobody is enrolled in this cohort yet. Add learners first.', 400);
    const running = await queryFirst('SELECT id FROM instances WHERE cohort_id = ? AND lab_slug = ? AND status IN ' + inLive, [cohort.id, GPU_LAB]);
    if (running) throw new ServiceError('This cohort already has a GPU session running. Destroy it to start another.', 409);
  }
  const c = parseGpuRequest({ ...req, learners: cohort ? 1 : req.learners }, process.env, await resolveCards(req.card, deps));
  if (cohort) {
    const capacity = slotCapacity(c.size, c.gpus);
    if (enrolled.length > capacity) throw new ServiceError(`This cohort has ${enrolled.length} learners but this setup fits ${capacity}. Pick more GPUs or a card with more slices.`, 400);
    if (c.hours > cohort.max_hours_per_session) throw new ServiceError(`This cohort allows sessions of up to ${cohort.max_hours_per_session} hours.`, 400);
    c.learners = capacity;           // every slot is started, so a learner added later can be given one from the slot table
  }
  if (!allowedGpuCounts(actor.cRole).includes(c.gpus)) throw new ServiceError(`Only an admin can start a machine with ${c.gpus} GPUs.`, 403);
  // Every learner's login is a token only labagent knows. It reaches the console sealed to this key; without the key the machine would be rented and
  // running with nobody able to log in, so refuse before anything is created.
  if (!publicKeyPem()) throw new ServiceError('The console cannot receive lab logins: CREDENTIALS_PUBLIC_KEY is not set, so a GPU lab started now would bill with nobody able to open it. An admin needs to set it.', 409);
  const lab = await getLab(GPU_LAB).catch(() => { throw new ServiceError('GPU labs are not available yet: the lab list has no GPU lab. An admin needs to sync it from labagent.', 409); });

  const live = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM instances WHERE owner_id = ? AND lab_slug = ? AND status IN ${inLive}`, [actor.id, GPU_LAB]);
  const limit = gpuMaxLive();
  if ((live[0]?.n ?? 0) >= limit) throw new ServiceError(`You already have ${limit} GPU session${limit === 1 ? '' : 's'} running. Destroy one before starting another.`, 409);

  // One key serves every cloud: with no id set here, labagent finds the key in the account by the fingerprint of the private file on the runner, and
  // refuses before renting anything if it is not there. An id set by an admin picks a different key. Either way the cloud's own default key is never used.
  const key = await getGpuKey();

  // The exact machine, when one was picked: checked against a fresh offer list, so a request can only name something the form could have shown,
  // and refused if it is gone or dearer than the price the person saw.
  let picked: GpuOffer | null = null;
  if (req.offer) {
    const want = { cloud: String(req.offer.cloud ?? ''), vendor: req.offer.vendor ? String(req.offer.vendor) : null, region: String(req.offer.region ?? ''), instanceType: String(req.offer.instanceType ?? '') };
    const source = deps?.offers ?? ((q: Parameters<typeof findOffers>[0]) => findOffers(q, true));
    let list;
    try { list = await source({ card: c.card, gpus: c.gpus, location: c.location, cloud: c.cloud }); }
    catch (e) { throw new ServiceError(`Could not check the machine with the cloud: ${(e as Error).message}`, 502); }
    picked = list.offers.find(o => sameOffer(o, want)) ?? null;
    if (!picked) throw new ServiceError('That machine is no longer offered. The list has been refreshed: pick again.', 409);
    const shown = Number(req.offer.hourlyUsd);
    if (Number.isFinite(shown) && picked.hourlyUsd > shown + 0.005) throw new ServiceError(`The price of that machine went up to $${picked.hourlyUsd.toFixed(2)} an hour. Check it and launch again.`, 409);
  }

  const id = generateId();
  const name = instanceName(id);
  const cap = priceCapUsd(c.card) * c.gpus;           // the ceiling is per GPU; the machine has several
  const extra: Record<string, unknown> = {
    instance_type: instanceTypeFor(c.card, c.gpus), location: c.location, cloud: c.cloud, mode: c.card.mode, labs: c.learners, max_price: cap,
    login_user: '',                                   // no shared shell account: a shared sudo password would be root for every learner
  };
  if (picked) {                                       // that machine and no other: labagent rents exactly this cloud, shape, vendor and region
    Object.assign(extra, { cloud: picked.cloud, instance_type: picked.instanceType, region: picked.region });
    delete extra.location;                            // labagent picks by location only when vendor and region are left out
    if (picked.vendor) extra.vendor = picked.vendor;
  }
  if (c.card.mode === 'mig') extra.mig_profile = c.size.id;
  if (key.id) extra.ssh_key_id = key.id;
  // The pack names its labs lab-01, lab-02, ... in order. Hand them out to the enrolled learners in the same order, so each link lands in its learner's My labs.
  const labName = (i: number) => `lab-${String(i + 1).padStart(2, '0')}`;
  const labels: Record<string, string> = {}, enrollments: Record<string, string> = {};
  enrolled.forEach((e, i) => { enrollments[labName(i)] = e.id; if (e.learner_id) labels[labName(i)] = e.learner_id; });
  let input;
  try { input = buildLaunchInput({ lab, platform: PLATFORM, name, hours: c.hours, labels, extra, enrollments: cohort ? enrollments : undefined }); }
  catch (e) {
    if (/unknown parameter/.test((e as Error).message)) throw new ServiceError('The GPU lab in the catalog is out of date. An admin needs to sync the lab list from labagent.', 409);
    throw e;
  }

  // What was chosen, for the session list: a cloud's shape name (H100_sxm5, or an 8-GPU name) does not always say the card or the GPU count. Console-only.
  (input.meta as Record<string, unknown>).gpu = { card: c.card.id, gpus: c.gpus, name: c.card.name, memory: c.size.memory };
  const now = new Date(nowMs(deps)).toISOString();
  const worst = Math.round((picked ? picked.hourlyUsd : cap) * 100 * c.hours);   // the picked machine's price, else the ceiling; the real price replaces it
  if (cohort) await assertBudget(cohort, worst);
  await execute(
    `INSERT INTO instances (id, owner_id, cohort_id, enrollment_id, lab_slug, labagent_name, platform, status, hours, initial_hours, cost_estimate_cents, created_at, updated_at)
     VALUES (?,?,?,NULL,?,?,?,'queued',?,?,?,?,?)`,
    [id, actor.id, cohort?.id ?? null, GPU_LAB, name, picked?.cloud ?? c.cloud, c.hours, c.hours, worst, now, now]);      // platform = the cloud, or "auto" until the launch says which one it took
  const { job } = await createJob({ type: 'launch', input, runner: runnerOf(deps).id, createdBy: actor.id, instanceId: id, cohortId: cohort?.id ?? null }, actor);
  await recordEvent(actor, 'instance.launch', 'instance', id, { lab: GPU_LAB, card: c.card.id, size: c.size.id, gpus: c.gpus, learners: c.learners, hours: c.hours, location: c.location, cloud: c.cloud, cohort: cohort?.id ?? null,
    ...(picked ? { offer: { cloud: picked.cloud, vendor: picked.vendor, region: picked.region, instance_type: picked.instanceType, hourly_usd: picked.hourlyUsd } } : {}) });
  await dispatchJob(job.id, runnerOf(deps), actor);
  return (await getInstance(id))!;
}

/**
 * Give a session that is already running to a class, for when it was started without one. The machine is not touched: each enrolled learner takes one
 * of the session's logins (lab-01, lab-02, ... in the order of their emails, as when a session is started for a class), so the link shows up in their My classes.
 * Refused when the class does not fit the session, so nobody is left without a login.
 */
export async function shareGpuWithClass(actor: Actor, instanceId: string, classId: string, deps?: Deps): Promise<{ assigned: number }> {
  const inst = await getInstance(instanceId);
  if (!inst || inst.lab_slug !== GPU_LAB || !(await canManageInstance(actor, inst))) throw notFound();
  const cohort = await queryFirst<Cohort>('SELECT * FROM cohorts WHERE id = ?', [classId]);
  if (!cohort || !(await ownsCohort(actor, cohort.id))) throw notFound();
  if (inst.cohort_id) throw new ServiceError('This session already belongs to a cohort.', 409);
  if (!['running', 'idle'].includes(inst.status)) throw new ServiceError('The session can be given to a cohort once it is running.', 409);
  if (cohortState(cohort, nowMs(deps)) !== 'active') throw new ServiceError('This cohort is not running now.', 409);
  if (!(await cohortLabs(cohort.id)).some(l => l.slug === GPU_LAB)) throw new ServiceError('This cohort does not have the GPU lab. Add it to the cohort first.', 400);
  if (await queryFirst('SELECT id FROM instances WHERE cohort_id = ? AND lab_slug = ? AND status IN ' + inLive, [cohort.id, GPU_LAB])) throw new ServiceError('This cohort already has a GPU session running. Destroy it to give it another.', 409);
  if (inst.hours > cohort.max_hours_per_session) throw new ServiceError(`This cohort allows sessions of up to ${cohort.max_hours_per_session} hours and this one is ${inst.hours}.`, 400);
  const enrolled = Number((await queryFirst<{ n: number }>('SELECT COUNT(*) AS n FROM enrollments WHERE cohort_id = ?', [cohort.id]))?.n ?? 0);
  if (enrolled === 0) throw new ServiceError('Nobody is enrolled in this cohort yet. Add learners first.', 400);
  const slots = Number((await queryFirst<{ n: number }>("SELECT COUNT(*) AS n FROM credentials WHERE instance_id = ? AND url IS NOT NULL AND retired_at IS NULL AND learner_label LIKE 'lab-%'", [instanceId]))?.n ?? 0);
  if (enrolled > slots) throw new ServiceError(`This session has ${slots} free login${slots === 1 ? '' : 's'} and the cohort has ${enrolled} learners. Start a session for the cohort instead.`, 400);
  await assertBudget(cohort, inst.cost_estimate_cents);
  await executeMany([
    { sql: 'UPDATE instances SET cohort_id = ?, updated_at = ? WHERE id = ?', params: [cohort.id, new Date(nowMs(deps)).toISOString(), instanceId] },
    { sql: 'UPDATE jobs SET cohort_id = ? WHERE instance_id = ?', params: [cohort.id, instanceId] },
  ]);
  const { assigned } = await autoAssignSlots(actor, instanceId);              // every learner of the class takes the next free slot, in order of their emails
  await recordEvent(actor, 'instance.share', 'instance', instanceId, { cohort: cohort.id, learners: assigned });
  return { assigned };
}

/** `label` is lab-01 for a session shared by hand, and the learner's email when the session was started for a class. */
export interface GpuLab { label: string; url: string | null }
export interface GpuSession {
  id: string; status: Instance['status']; destroying: boolean; owner_id: string | null; owner_email: string | null;
  card: string; gpus: number; memory: string; learners: number; location: string; region: string | null;
  /** Slots given to a learner, of all the slots the session has. */
  slots_assigned: number;
  cloud: string | null;
  hours: number; started_at: string | null; expires_at: string | null; created_at: string;
  cost_estimate_cents: number; hourly_cents: number | null; error: string | null; labs: GpuLab[];
  /** The class this session was started for, if any. */
  class_id: string | null; class_name: string | null;
  /** A failed session whose machine is known to be gone, so nothing is billing. */
  released: boolean;
}

interface Row extends Instance { owner_email: string | null; class_name: string | null; destroying: number; launch_input: string | null; launch_result: string | null }

/** Sessions the actor may see, newest first: an instructor their own, an admin everyone's. Destroyed ones are left out. */
export async function listGpuSessions(actor: Actor): Promise<GpuSession[]> {
  if (actor.cRole === 'learner') return [];
  const own = actor.cRole === 'admin' ? '' : 'AND i.owner_id = ?';
  const rows = await query<Row>(
    `SELECT i.*, u.email AS owner_email, c.name AS class_name,
       EXISTS (SELECT 1 FROM jobs j WHERE j.instance_id = i.id AND j.type='destroy' AND j.status IN ('queued','submitted','running')) AS destroying,
       (SELECT j.input FROM jobs j WHERE j.instance_id = i.id AND j.type='launch' ORDER BY j.created_at DESC LIMIT 1) AS launch_input,
       (SELECT j.result FROM jobs j WHERE j.instance_id = i.id AND j.type='launch' ORDER BY j.created_at DESC LIMIT 1) AS launch_result
     FROM instances i LEFT JOIN users u ON u.id = i.owner_id LEFT JOIN cohorts c ON c.id = i.cohort_id
     WHERE i.lab_slug = ? AND i.status != 'destroyed' ${own} ORDER BY i.created_at DESC`, actor.cRole === 'admin' ? [GPU_LAB] : [GPU_LAB, actor.id]);
  const labs = rows.length
    ? await query<Pick<Credential, 'instance_id' | 'learner_label' | 'url'> & { retired_at: string | null }>(
        `SELECT instance_id, learner_label, url, retired_at FROM credentials WHERE instance_id IN (${rows.map(() => '?').join(',')}) ORDER BY learner_label`, rows.map(r => r.id))
    : [];
  const names = await learnerNames(rows.map(r => r.cohort_id));
  return rows.map(r => {
    const launchInput = safeJson(r.launch_input) as { params?: Record<string, unknown>; meta?: { gpu?: { card?: string; gpus?: number; name?: string; memory?: string } } } | null;
    const params = launchInput?.params ?? {};
    const result = safeJson(r.launch_result) as { error?: string; summary?: { outputs?: { region?: string; cloud?: string; hourly_cents?: number } } } | null;
    const parsed = parseInstanceType(params.instance_type);
    const chosen = launchInput?.meta?.gpu;
    const card = (chosen?.card ? cardById(chosen.card) : undefined) ?? parsed.card;
    const gpus = Number(chosen?.gpus) || parsed.gpus;
    const size = card?.sizes.find(s => s.id === (card.mode === 'mig' ? params.mig_profile : 'shared'));
    return {
      id: r.id, status: r.status, destroying: !!r.destroying, owner_id: r.owner_id, owner_email: r.owner_email,
      card: card?.name ?? chosen?.name ?? String(params.instance_type ?? 'GPU'), gpus, memory: size?.memory ?? chosen?.memory ?? '',
      slots_assigned: labs.filter(l => l.instance_id === r.id && l.url && !l.retired_at && !/^lab-\d+$/.test(l.learner_label)).length,
      learners: Number(params.labs) || 0, location: LOCATIONS.find(l => l.value === params.location)?.label ?? String(params.location ?? ''),
      region: prettyRegion(result?.summary?.outputs?.region), cloud: cloudLabel(r.platform !== 'auto' ? r.platform : result?.summary?.outputs?.cloud), hours: r.hours, started_at: r.started_at, expires_at: r.expires_at, created_at: r.created_at,
      cost_estimate_cents: r.cost_estimate_cents, hourly_cents: r.hourly_cents ?? null,
      error: r.status === 'failed' && typeof result?.error === 'string' ? result.error.slice(0, 400) : null,
      released: !!r.released_at,
      labs: labs.filter(l => l.instance_id === r.id).map(l => ({ label: names.get(l.learner_label) ?? l.learner_label, url: l.url })).sort((a, b) => a.label.localeCompare(b.label)),
      class_id: r.cohort_id, class_name: r.class_name,
    };
  });
}

/** enrollment label (what a class session files a credential under) to the learner's email, for the classes given. */
async function learnerNames(cohortIds: (string | null)[]): Promise<Map<string, string>> {
  const ids = [...new Set(cohortIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return new Map();
  const rows = await query<{ id: string; learner_email: string }>(`SELECT id, learner_email FROM enrollments WHERE cohort_id IN (${ids.map(() => '?').join(',')})`, ids);
  return new Map(rows.map(e => [enrollmentLabel(e.id), e.learner_email]));
}

/** The classes an instructor can start a GPU session for: theirs (an admin: all), running now, with the GPU lab, and no GPU session already. */
export async function listGpuClasses(actor: Actor, deps?: Deps): Promise<{ id: string; name: string; learners: number; maxHours: number }[]> {
  if (actor.cRole === 'learner') return [];
  const own = actor.cRole === 'admin' ? '' : 'AND c.instructor_id = ?';
  const rows = await query<Cohort & { learners: number }>(
    `SELECT c.*, (SELECT COUNT(*) FROM enrollments e WHERE e.cohort_id = c.id) AS learners FROM cohorts c WHERE c.status != 'ended' ${own} ORDER BY c.starts_at DESC`,
    actor.cRole === 'admin' ? [] : [actor.id]);
  const out: { id: string; name: string; learners: number; maxHours: number }[] = [];
  for (const c of rows) {
    if (cohortState(c, nowMs(deps)) !== 'active' || c.learners < 1) continue;
    if (!(await cohortLabs(c.id)).some(l => l.slug === GPU_LAB)) continue;
    const running = await queryFirst('SELECT id FROM instances WHERE cohort_id = ? AND lab_slug = ? AND status IN ' + inLive, [c.id, GPU_LAB]);
    if (!running) out.push({ id: c.id, name: c.name, learners: c.learners, maxHours: c.max_hours_per_session });
  }
  return out;
}

function safeJson(text: string | null): { params?: unknown } & Record<string, unknown> | null {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/**
 * Every learner's link for a running session, each with its own token: the link is the login.
 * Each token goes through revealCredential, so the same permission rule and the same audit entry apply as for a single password.
 */
export async function revealGpuLinks(actor: Actor, instanceId: string, decrypt?: (ciphertext: string) => Promise<string>): Promise<{ links: { lab: string; url: string }[] }> {
  const inst = await getInstance(instanceId);
  if (!inst || inst.lab_slug !== GPU_LAB || !(await canManageInstance(actor, inst))) throw notFound();
  if (inst.owner_id !== actor.id) throw new ServiceError('Only the person who started the session can see its links.', 403);     // an admin can destroy it, not read it
  if (!['running', 'idle'].includes(inst.status)) throw new ServiceError('The links are available once the session is running.', 409);
  const creds = await query<Credential>('SELECT * FROM credentials WHERE instance_id = ? ORDER BY learner_label', [instanceId]);
  const names = await learnerNames([inst.cohort_id]);
  const links: { lab: string; url: string }[] = [];
  for (const c of creds) {
    if (!c.url) continue;
    const token = await revealCredential(actor, c.id, decrypt);
    links.push({ lab: names.get(c.learner_label) ?? notebookName(c.learner_label), url: `${c.url}?token=${encodeURIComponent(token)}` });
  }
  return { links: links.sort((a, b) => a.lab.localeCompare(b.lab, undefined, { numeric: true })) };     // Notebook 2 before Notebook 10
}
