// What a GPU launch would rent, before it rents it: `labagent compute offers --json`, read-only. Two views of the same data:
// - offers for one choice in the launch form (card, GPU count, location, cloud, price ceiling). The launch names one exactly, and the server checks it
//   against a fresh list again, so the browser can pick among offers but never make one up;
// - the inventory: every GPU machine on every cloud with a key here, grouped by GPU type, for the marketplace on the landing page and the form's GPU list.
import { execFile } from 'child_process';
import { childEnv } from '@/lib/worker/env';
import { allowedGpuCounts, cloudLabel, CLOUD_IDS, GPU_COUNTS, gpuCardFor, priceCapUsd, type GpuCard } from '@/lib/gpu';

export interface GpuOffer {
  cloud: string; cloudLabel: string;     // whose API rents it (shadeform, lambda, nebius)
  vendor: string | null;                 // shadeform: the datacenter company behind the offer
  region: string; regionName: string; location: string | null;
  instanceType: string;                  // the cloud's shape name, sent to labagent as is
  gpuType: string; numGpus: number; vramGb: number | null; vcpus: number | null; memoryGb: number | null; storageGb: number | null;
  interconnect: string | null; hourlyUsd: number; bootSeconds: number | null;
  kind: string;                          // what labagent rents: vm (a machine the console can launch labs on), container, ... as labagent reports it
}
export interface OfferQuery { card: GpuCard; gpus: number; location: string; cloud: string }
export interface OfferList { offers: GpuOffer[]; fetchedAt: string; warnings: string[] }
export type OfferSource = (q: OfferQuery) => Promise<OfferList>;

const TTL_MS = 60_000;
// "Fresh" still reuses a list this young, and callers asking at the same moment share one labagent run: every run calls every provider's API,
// so a page reloaded in a loop must not turn into a process per request (or the providers' rate limits).
const FRESH_MS = 20_000;
const inflight = new Map<string, Promise<unknown>>();
function once<T>(key: string, run: () => Promise<T>): Promise<T> {
  const running = inflight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const p = run().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
const SHOWN = 25;
const cache = new Map<string, { at: number; list: OfferList }>();
/** The kind of compute the console launches labs on today (the gpu-notebooks pack on a VM). Other kinds are listed, not launched. */
export const LAUNCHABLE_KIND = 'vm';
const SAFE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;          // ids labagent gets back: plain names only

const keyOf = (q: OfferQuery) => [q.card.id, q.gpus, q.location, q.cloud].join('|');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

type Doc = { status?: string; error?: string; offers?: unknown[]; fetched_at?: string; warnings?: unknown[]; searched?: unknown[]; cloud?: string };
function docOf(doc: unknown): Doc {
  const d = (doc ?? {}) as Doc;
  if (d.status && d.status !== 'ok') throw new Error(d.error || 'labagent could not list offers');
  return d;
}

/** One offer from labagent, made safe, or null: a container, a cloud the console does not rent from, or a name that is not plain. */
function toOffer(raw: unknown, docCloud?: string): (GpuOffer & { available: boolean; maxLabs: number | null }) | null {
  const o = (raw ?? {}) as Record<string, unknown>;
  const launch = (o.launch ?? {}) as Record<string, unknown>;
  const cloud = String(launch.cloud ?? o.cloud ?? docCloud ?? '');
  const instanceType = String(launch.instance_type ?? o.instance_type ?? '');
  const region = String(launch.region ?? o.region ?? '');
  const vendor = launch.vendor ?? o.vendor;
  const hourly = num(o.hourly_usd), gpus = num(o.num_gpus);
  if (hourly === null || hourly <= 0 || !gpus) return null;
  if (!CLOUD_IDS.includes(cloud) || cloud === 'auto' || !SAFE.test(instanceType) || !SAFE.test(region)) return null;
  if (vendor !== undefined && vendor !== null && !SAFE.test(String(vendor))) return null;
  return {
    cloud, cloudLabel: cloudLabel(cloud) ?? cloud, vendor: vendor ? String(vendor) : null, region, regionName: String(o.region_name ?? region),
    location: o.location ? String(o.location) : null, instanceType, gpuType: String(o.gpu_type ?? ''), numGpus: gpus, vramGb: num(o.vram_gb), vcpus: num(o.vcpus),
    memoryGb: num(o.memory_gb), storageGb: num(o.storage_gb), interconnect: o.interconnect ? String(o.interconnect) : null, hourlyUsd: hourly,
    bootSeconds: num(o.boot_seconds), kind: String(o.kind ?? 'vm'), available: o.available !== false, maxLabs: num(o.max_labs),
  };
}

const strip = (o: GpuOffer & { available: boolean; maxLabs: number | null }): GpuOffer => { const { available: _a, maxLabs: _m, ...rest } = o; void _a; void _m; return rest; };

/** The offers labagent printed for one choice, filtered and made safe. Exported for tests. */
export function parseOffers(doc: unknown, q: OfferQuery): OfferList {
  const d = docOf(doc);
  const ceiling = priceCapUsd(q.card) * q.gpus;
  const offers: GpuOffer[] = [];
  for (const raw of d.offers ?? []) {
    const o = toOffer(raw, d.cloud);
    if (!o || o.kind !== LAUNCHABLE_KIND || !o.available || o.hourlyUsd > ceiling || o.numGpus !== q.gpus) continue;
    if (o.gpuType.toLowerCase() !== q.card.instanceType.toLowerCase()) continue;       // this card, not another GPU of the same price
    offers.push(strip(o));
  }
  offers.sort((a, b) => a.hourlyUsd - b.hourlyUsd);
  return { offers: offers.slice(0, SHOWN), fetchedAt: String(d.fetched_at ?? new Date().toISOString()), warnings: (d.warnings ?? []).map(String).slice(0, 5) };
}

function runOffers(q: OfferQuery): Promise<unknown> {
  // No --gpu: labagent's family match would also return other shapes; the exact GPU type is matched above.
  const args = ['compute', 'offers', '--gpus', String(q.gpus), '--max-price', String(priceCapUsd(q.card) * q.gpus), '--json'];
  if (q.cloud !== 'auto') args.push('--cloud', q.cloud);
  if (q.location !== 'any') args.push('--location', q.location);
  return labagentJson(args);
}

function labagentJson(args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(/* turbopackIgnore: true */ process.env.LABAGENT_BIN ?? 'labagent', args, { env: childEnv(), timeout: 90_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      // labagent prints its JSON on stdout even when it fails; only a crash leaves nothing to read.
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error(err ? `labagent could not list offers (${err.message.split('\n')[0].slice(0, 160)})` : 'labagent printed no offers')); }
    });
  });
}

/** Offers for the form, at most a minute old. `fresh` skips the cache (the server's own check before renting). */
export async function findOffers(q: OfferQuery, fresh = false): Promise<OfferList> {
  const k = keyOf(q), hit = cache.get(k);
  if (hit && Date.now() - hit.at < (fresh ? FRESH_MS : TTL_MS)) return hit.list;
  const list = parseOffers(await once(`offers|${k}`, () => runOffers(q)), q);
  cache.set(k, { at: Date.now(), list });
  return list;
}

/** The offer the browser picked, if it is still on the list. Matched on everything labagent is told, so nothing else can be rented. */
export function sameOffer(a: Pick<GpuOffer, 'cloud' | 'vendor' | 'region' | 'instanceType'>, b: Pick<GpuOffer, 'cloud' | 'vendor' | 'region' | 'instanceType'>): boolean {
  return a.cloud === b.cloud && (a.vendor ?? null) === (b.vendor ?? null) && a.region === b.region && a.instanceType === b.instanceType;
}

// ---- inventory: every GPU machine on the clouds set up here, free or sold out ---------------------------------------------------------------------

/** One machine in the inventory. `launchable`: free now, within the price ceiling, and a size this person may rent. */
export interface InventoryOffer extends GpuOffer { cardId: string; available: boolean; overCap: boolean; launchable: boolean }
export type SizeState = 'launchable' | 'listed' | 'none';
export interface InventoryCard {
  card: GpuCard;
  vramGb: number | null;
  counts: number[];                      // GPUs per machine that can be launched now
  sizes: Record<string, SizeState>;      // 1, 2, 4, 8: launchable now, listed (sold out, over the ceiling or not allowed), or not offered at all
  fromUsdPerGpu: number | null;          // the cheapest launchable price per GPU-hour
  bestUsdPerGpu: number;                 // the cheapest listed price per GPU-hour, free or not
  offers: number;                        // launchable machines
  capUsd: number;                        // the ceiling per GPU-hour that applies to this card
  clouds: string[];
}
export interface Inventory { cards: InventoryCard[]; offers: InventoryOffer[]; clouds: string[]; kinds: string[]; fetchedAt: string; warnings: string[] }
export type InventorySource = () => Promise<Inventory>;

const INVENTORY_TTL_MS = 5 * 60_000;
let inventoryCache: { at: number; inv: Inventory } | null = null;

/** Every offer, with its card. Exported for tests: `inventoryFor` turns it into what one person may launch. */
export function parseInventory(doc: unknown, env: Record<string, string | undefined> = process.env, cRole = 'admin'): Inventory {
  const d = docOf(doc);
  const rows = (d.offers ?? []).map(r => toOffer(r, d.cloud)).filter((o): o is NonNullable<ReturnType<typeof toOffer>> => !!o);
  const byType = new Map<string, typeof rows>();
  for (const o of rows) byType.set(o.gpuType, [...(byType.get(o.gpuType) ?? []), o]);
  const offers: InventoryOffer[] = [];
  const cards: Omit<InventoryCard, 'counts' | 'sizes' | 'fromUsdPerGpu' | 'offers' | 'clouds'>[] = [];
  for (const [type, list] of byType) {
    const vram = Math.max(0, ...list.map(o => o.vramGb ?? 0)) || null;
    const ml = list.find(o => o.maxLabs && o.numGpus);
    const card = gpuCardFor(type, vram, ml ? Math.round(ml.maxLabs! / ml.numGpus) : null);
    if (!card) continue;                                                   // not a GPU the labs can run on
    const cap = priceCapUsd(card, env);
    cards.push({ card, vramGb: vram, capUsd: cap, bestUsdPerGpu: Math.min(...list.map(o => o.hourlyUsd / o.numGpus)) });
    for (const o of list) {
      const overCap = o.hourlyUsd > cap * o.numGpus;
      offers.push({ ...strip(o), cardId: card.id, available: o.available, overCap, launchable: false });
    }
  }
  offers.sort((a, b) => Number(b.available) - Number(a.available) || a.hourlyUsd / a.numGpus - b.hourlyUsd / b.numGpus);
  const searched = (d.searched ?? (d.cloud && d.cloud !== 'all' ? [d.cloud] : [])).map(String).filter(c => CLOUD_IDS.includes(c));
  const kinds = [...new Set(offers.map(o => o.kind))].sort((a, b) => Number(b === LAUNCHABLE_KIND) - Number(a === LAUNCHABLE_KIND) || a.localeCompare(b));
  const all: Inventory = { cards: cards.map(c => ({ ...c, counts: [], sizes: {}, fromUsdPerGpu: null, offers: 0, clouds: [] })), offers, clouds: searched, kinds,
    fetchedAt: String(d.fetched_at ?? new Date().toISOString()), warnings: (d.warnings ?? []).map(String).slice(0, 5) };
  return inventoryFor(all, cRole);
}

/** Every GPU machine on the clouds whose keys are set here, free or sold out, at most five minutes old (before `inventoryFor`). */
export async function findInventory(fresh = false): Promise<Inventory> {
  if (inventoryCache && Date.now() - inventoryCache.at < (fresh ? FRESH_MS : INVENTORY_TTL_MS)) return inventoryCache.inv;
  const inv = parseInventory(await once('inventory', () => labagentJson(['compute', 'offers', '--all', '--json'])));
  inventoryCache = { at: Date.now(), inv };
  return inv;
}

/** The inventory as one person may use it: what they can launch now, per machine and per card. Cards with a launchable size come first. */
export function inventoryFor(inv: Inventory, cRole: string): Inventory {
  const allowed = allowedGpuCounts(cRole);
  const offers = inv.offers.map(o => ({ ...o, launchable: o.kind === LAUNCHABLE_KIND && o.available && !o.overCap && allowed.includes(o.numGpus) }));
  const cards = inv.cards.map(c => {
    const mine = offers.filter(o => o.cardId === c.card.id);
    const live = mine.filter(o => o.launchable);
    const counts = [...new Set(live.map(o => o.numGpus))].sort((a, b) => a - b);
    const sizes: Record<string, SizeState> = {};
    for (const n of GPU_COUNTS) sizes[n] = counts.includes(n) ? 'launchable' : mine.some(o => o.numGpus === n) ? 'listed' : 'none';
    return { ...c, counts, sizes, offers: live.length, fromUsdPerGpu: live.length ? Math.min(...live.map(o => o.hourlyUsd / o.numGpus)) : null,
      clouds: [...new Set(live.map(o => o.cloud))].sort() };
  });
  cards.sort((a, b) => Number(b.offers > 0) - Number(a.offers > 0) || b.offers - a.offers || a.card.name.localeCompare(b.card.name));
  return { ...inv, cards, offers };
}
