// Colors and small helpers shared by the chart components.
//
// Series colors are the first three slots of the reference categorical palette, checked with the dataviz validator
// (`validate_palette.js "#2a78d6,#eb6834,#1baf7a" --mode light --pairs all`): lightness band, chroma, CVD separation and the
// normal-vision floor all pass. The aqua slot is under 3:1 against the surface, so every chart that uses it also ships a visible
// legend and a table view (that is the relief the validator asks for). The console has no dark mode, so only light values exist.
// Color follows the entity, never its rank: Nebius is always blue, Lambda always orange, Shadeform always aqua.
export const SURFACE = '#ffffff';
export const INK = '#1a1a19';
export const GRID = '#e5e7eb';
export const AXIS = '#9ca3af';

export const SERIES = {
  nebius: '#2a78d6',
  lambda: '#eb6834',
  shadeform: '#1baf7a',
  other: '#9ca3af',                 // folded entities: neutral, never a generated hue
} as const;
export type SeriesId = keyof typeof SERIES;

/** Status colors are reserved for states (they always travel with an icon and a label). */
export const STATUS = { good: '#0ca30c', warn: '#fab219', idle: '#d1d5db', bad: '#d03b3b', accent: '#2a78d6', track: '#cde2fb' } as const;
export type Tone = 'good' | 'warn' | 'idle' | 'bad';

/** The text color that reads on a fill: near-black on light fills, white on dark ones. */
export function inkOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const lin = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const l = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return l > 0.28 ? INK : '#ffffff';
}

/** A tidy upper bound and tick list for an axis starting at zero. */
export function niceScale(max: number, ticks = 4): { top: number; ticks: number[] } {
  if (!(max > 0)) return { top: 1, ticks: [0, 1] };
  const raw = max / ticks, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? raw;
  const top = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = 0; v <= top + step / 1000; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return { top, ticks: out };
}

export const dollars = (cents: number, compact = false): string => {
  const d = cents / 100, big = Math.abs(d) >= 1000;
  if (compact && big) return `$${(d / 1000).toFixed(Math.abs(d) >= 10000 ? 0 : 1)}K`;
  // Whole dollars from $1,000 up and for round amounts; cents only where they still matter.
  return `$${d.toLocaleString('en-US', { minimumFractionDigits: big || d % 1 === 0 ? 0 : 2, maximumFractionDigits: big ? 0 : 2 })}`;
};

/** "2026-11-05" -> "Nov 5". The input is a UTC day, so no timezone shift. */
export function shortDay(day: string): string {
  const [, m, d] = day.split('-').map(Number);
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${d}`;
}
