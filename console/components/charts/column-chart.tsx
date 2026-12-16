import { AXIS, GRID, INK, niceScale, shortDay } from '@/lib/charts';

export interface ColumnSeries { id: string; name: string; color: string }
export interface ColumnDay { day: string; values: Record<string, number> }

const H = 236, L = 48, R = 8, T = 10, B = 26;

/** The top corners rounded, the bottom square (the end that sits on the baseline or on the segment below). */
function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  const k = Math.max(0, Math.min(r, h, w / 2));
  return `M${x},${y + h} V${y + k} Q${x},${y} ${x + k},${y} H${x + w - k} Q${x + w},${y} ${x + w},${y + k} V${y + h} Z`;
}

/**
 * Columns by day, stacked when there is more than one series. Thin bars (24px at most), a 2px surface gap between segments,
 * the data end rounded to 4px, recessive grid, a legend when there are two or more series, a hover tooltip per day and a table view.
 * It is a server component: the hover text is the native SVG title, so no script ships.
 */
export function ColumnChart({ days, series, format, label, empty = 'Nothing in this period yet', width = 720 }: {
  days: ColumnDay[]; series: ColumnSeries[]; format: (n: number) => string; label: string; empty?: string;
  /** The drawing's own width. Give a narrow card a narrow drawing (about 360), so its text is not shrunk below a readable size. */
  width?: number;
}) {
  const W = width;
  const totals = days.map(d => series.reduce((a, s) => a + (d.values[s.id] ?? 0), 0));
  const max = Math.max(0, ...totals);
  if (days.length === 0 || max === 0) {
    return <div className="h-40 flex items-center justify-center text-sm text-gray-500 rounded-lg bg-gray-50" role="img" aria-label={`${label}: ${empty}`}>{empty}</div>;
  }
  const { top, ticks } = niceScale(max);
  const pw = W - L - R, ph = H - T - B, band = pw / days.length, bw = Math.min(24, band * 0.62);
  const y = (v: number) => T + ph - (v / top) * ph;
  const every = Math.max(1, Math.ceil(days.length / Math.max(3, Math.floor(pw / 80))));      // a label every ~80px
  const used = series.filter(s => days.some(d => (d.values[s.id] ?? 0) > 0));
  return (
    <figure className="m-0">
      {used.length > 1 && (
        <figcaption className="mb-2 flex flex-wrap gap-x-4 gap-y-1">
          {used.map(s => <span key={s.id} className="inline-flex items-center gap-1.5 text-xs text-gray-600"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} aria-hidden />{s.name}</span>)}
        </figcaption>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label={`${label}, ${days.length} days, highest ${format(max)}`}>
        {ticks.map(t => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke={t === 0 ? AXIS : GRID} strokeWidth={1} />
            <text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill="#6b7280" className="tabular-nums">{format(t)}</text>
          </g>
        ))}
        {days.map((d, i) => {
          const cx = L + band * i + band / 2, x = cx - bw / 2;
          let acc = 0;
          const present = series.filter(s => (d.values[s.id] ?? 0) > 0);
          return (
            <g key={d.day}>
              <title>{`${shortDay(d.day)}: ${format(totals[i])}${present.length > 1 ? ` (${present.map(s => `${s.name} ${format(d.values[s.id])}`).join(', ')})` : ''}`}</title>
              <rect x={L + band * i} y={T} width={band} height={ph} fill="transparent" />
              {present.map((s, k) => {
                const v = d.values[s.id], y1 = y(acc + v), y0 = y(acc), isTop = k === present.length - 1;
                acc += v;
                const gap = k === 0 ? 0 : 2;                                    // 2px of surface between neighbours
                const h = Math.max(1, y0 - y1 - gap);
                return isTop
                  ? <path key={s.id} d={roundedTop(x, y1, bw, h, 4)} fill={s.color} />
                  : <rect key={s.id} x={x} y={y1} width={bw} height={h} fill={s.color} />;
              })}
              {i % every === 0 && <text x={cx} y={H - 8} textAnchor="middle" fontSize={11} fill="#6b7280">{shortDay(d.day)}</text>}
            </g>
          );
        })}
      </svg>
      <details className="mt-1 text-xs text-gray-500">
        <summary className="cursor-pointer select-none hover:text-gray-700">Table view</summary>
        <div className="mt-1 max-h-56 overflow-auto">
          <table className="w-full tabular-nums" style={{ color: INK }}>
            <thead><tr className="text-left text-gray-500"><th className="font-medium py-0.5">Day</th>{used.map(s => <th key={s.id} className="font-medium text-right">{s.name}</th>)}{used.length > 1 && <th className="font-medium text-right">Total</th>}</tr></thead>
            <tbody>
              {days.map((d, i) => (
                <tr key={d.day}><td className="py-0.5">{shortDay(d.day)}</td>{used.map(s => <td key={s.id} className="text-right">{format(d.values[s.id] ?? 0)}</td>)}{used.length > 1 && <td className="text-right">{format(totals[i])}</td>}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
