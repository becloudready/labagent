// What an instructor can choose for a GPU notebook session. Safe to import from the browser: no server code here.
// The cloud is deliberately absent. Learning labs care about the card, its memory, where it is and what it costs, not whose datacentre it is.
export const GPU_LAB = 'gpu-notebooks';

/** labagent's instance kind for a lab slug. A slug is the kind's `store`, which labagent never changes; anything else is passed through as the kind id. */
export const LAB_KIND: Record<string, string> = { 'gpu-notebooks': 'vm', 'gpu-notebooks-container': 'container' };

export const LOCATIONS = [
  { value: 'any', label: 'Anywhere (cheapest)' },
  { value: 'europe', label: 'Europe' },
  { value: 'north-america', label: 'North America' },
  { value: 'asia-pacific', label: 'Asia Pacific' },
] as const;
export type Location = (typeof LOCATIONS)[number]['value'];

/**
 * Whose datacentre the machine comes from. "auto" is the default: labagent asks every cloud that has a key and takes the cheapest machine of the card.
 * The id is what labagent's `cloud` parameter takes, and it is what the console stores and passes back on destroy.
 */
export const CLOUDS = [
  { value: 'auto', label: 'Cheapest (automatic)' },
  { value: 'shadeform', label: 'Shadeform' },
  { value: 'lambda', label: 'Lambda' },
  { value: 'nebius', label: 'Nebius' },
] as const;
export type CloudId = (typeof CLOUDS)[number]['value'];
export const CLOUD_IDS: string[] = CLOUDS.map(c => c.value);
export const cloudLabel = (id: string | null | undefined): string | null => CLOUDS.find(c => c.value === id)?.label ?? null;

/** One way to cut a card up. For a MIG card each learner gets a hardware-isolated slice; a shared card has one size and no isolation. */
export interface GpuSize { id: string; memory: string; perCard: number }

export interface GpuCard {
  id: string; name: string; memory: string; instanceType: string;
  mode: 'mig' | 'shared';
  sizes: GpuSize[];
  /** Most dollars per hour the console will pay for one machine. labagent ignores dearer offers. */
  capUsd: number;
  note: string;
}

export const GPU_CARDS: GpuCard[] = [
  { id: 'h100', name: 'NVIDIA H100', memory: '80 GB', instanceType: 'H100', mode: 'mig', capUsd: 5,
    sizes: [{ id: '1g.10gb', memory: '10 GB', perCard: 7 }, { id: '2g.20gb', memory: '20 GB', perCard: 3 }, { id: '3g.40gb', memory: '40 GB', perCard: 2 }],
    note: 'Each notebook gets its own slice of the card. One cannot see or slow down another.' },
  { id: 'rtx5090', name: 'NVIDIA RTX 5090', memory: '32 GB', instanceType: 'RTX5090', mode: 'shared', capUsd: 1.5,
    sizes: [{ id: 'shared', memory: '32 GB, shared', perCard: 8 }],
    note: 'This card cannot be split. Every notebook shares all 32 GB with no isolation, so keep the number small: one notebook can use it all and make the others run out of memory.' },
];

export function cardById(id: string): GpuCard | undefined { return GPU_CARDS.find(c => c.id === id); }

/** Most dollars per GPU-hour for a GPU that has no preset, unless GPU_PRICE_CAPS_JSON names it. */
export const DEFAULT_CAP_USD = 6;
const NOT_CUDA = /^(MI\d|Gaudi|Inferentia|Trainium|TPU)/i;      // the labs are CUDA containers: AMD and other accelerators cannot run them

/**
 * The card for a GPU type a cloud offers. H100 and RTX 5090 keep their presets. Any other GPU labagent can split into MIG slices (it reports how many
 * fit) gives one slice per learner, and labagent picks the smallest slice (mig_profile=auto). Anything else is shared, with no isolation.
 * Null for an accelerator the labs cannot run on.
 */
export function gpuCardFor(gpuType: string, vramGb: number | null, migPerGpu: number | null): GpuCard | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,40}$/.test(gpuType) || NOT_CUDA.test(gpuType)) return null;
  const preset = GPU_CARDS.find(c => c.instanceType.toLowerCase() === gpuType.toLowerCase());
  if (preset) return preset;
  const id = gpuType.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const name = gpuType.replace(/_/g, ' ');
  const memory = vramGb ? `${vramGb} GB` : 'memory unknown';
  if (migPerGpu && migPerGpu > 1) {
    return { id, name, memory, instanceType: gpuType, mode: 'mig', capUsd: DEFAULT_CAP_USD, sizes: [{ id: 'auto', memory: 'smallest slice', perCard: migPerGpu }],
      note: 'Each notebook gets its own slice of the card, the smallest this GPU offers. One cannot see or slow down another.' };
  }
  return { id, name, memory, instanceType: gpuType, mode: 'shared', capUsd: DEFAULT_CAP_USD, sizes: [{ id: 'shared', memory: `${memory}, shared`, perCard: 4 }],
    note: 'This card is not split. Every notebook shares its memory with no isolation, so keep the number small: one notebook can use it all.' };
}

/** How many GPUs of the card go on one machine. Eight is a full HGX server. */
export const GPU_COUNTS = [1, 2, 4, 8] as const;
export const gpuCountLabel = (n: number): string => (n === 1 ? '1 GPU' : n === 8 ? '8 GPUs (full HGX machine)' : `${n} GPUs`);
/** The shape name labagent takes on every cloud: H100 is one GPU, H100x8 is eight. */
export function instanceTypeFor(card: GpuCard, gpus: number): string { return gpus === 1 ? card.instanceType : `${card.instanceType}x${gpus}`; }
/** The other way round, for a session that was started earlier. */
export function parseInstanceType(shape: unknown): { card: GpuCard | undefined; gpus: number } {
  const m = /^(.*?)(?:x(\d+))?$/.exec(String(shape ?? ''));
  const base = (m?.[1] ?? '').toLowerCase();
  // A cloud's own shape names start with the card (H100_sxm5, H100_pcie), so the card is found by that prefix as well.
  const card = GPU_CARDS.find(c => c.instanceType.toLowerCase() === base) ?? GPU_CARDS.find(c => base.startsWith(c.instanceType.toLowerCase() + '_'));
  return { card, gpus: m?.[2] ? Number(m[2]) : 1 };
}
/** Slots (one lab each) on a machine: what the card gives per GPU, times the GPUs. */
export const slotCapacity = (size: GpuSize, gpus: number): number => size.perCard * gpus;

type Env = Record<string, string | undefined>;

/** Hours a session may run. The cloud deletes the machine at this point whatever happens to the console. */
export function gpuMaxHours(env: Env = process.env): number {
  const n = Number(env.GPU_MAX_HOURS);
  return Number.isInteger(n) && n >= 1 && n <= 24 ? n : 8;
}

/** The machine sizes a person may start. An admin may take a full HGX; an instructor is held to GPU_MAX_GPUS_INSTRUCTOR (default 2), because one machine costs real money. */
export function allowedGpuCounts(cRole: string, env: Env = process.env): number[] {
  if (cRole === 'admin') return [...GPU_COUNTS];
  const n = Number(env.GPU_MAX_GPUS_INSTRUCTOR);
  const max = Number.isInteger(n) && n >= 1 && n <= 8 ? n : 2;
  return GPU_COUNTS.filter(c => c <= max);
}

/** Live GPU sessions one person may have at once. */
export function gpuMaxLive(env: Env = process.env): number {
  const n = Number(env.GPU_MAX_LIVE_PER_USER);
  return Number.isInteger(n) && n >= 1 && n <= 20 ? n : 2;
}

/** Price ceiling per card in dollars per hour. GPU_PRICE_CAPS_JSON overrides, e.g. {"h100":5,"rtx5090":2}. */
export function priceCapUsd(card: GpuCard, env: Env = process.env): number {
  if (env.GPU_PRICE_CAPS_JSON) {
    try {
      const v = (JSON.parse(env.GPU_PRICE_CAPS_JSON) as Record<string, unknown>)[card.id];
      if (typeof v === 'number' && v > 0 && v <= 100) return v;
    } catch { /* keep the default */ }
  }
  return card.capUsd;
}

/** 'paris-france-1' becomes 'Paris, France'. Display only. */
export function prettyRegion(region: string | null | undefined): string | null {
  if (!region) return null;
  const parts = region.split('-').filter(Boolean);
  if (/^\d+$/.test(parts[parts.length - 1] ?? '')) parts.pop();
  if (parts.length === 0) return null;
  const cap = (s: string) => (s.length <= 3 ? s.toUpperCase() : s[0].toUpperCase() + s.slice(1));
  const country = parts.length > 1 ? parts.pop()! : null;
  return [parts.map(cap).join(' '), country ? cap(country) : null].filter(Boolean).join(', ');
}
