import { CheckCircle2, Circle, Clock, XCircle } from 'lucide-react';
import { inkOn, STATUS, type Tone } from '@/lib/charts';

export interface Segment { name: string; value: number; tone: Tone }

const ICON = { good: CheckCircle2, warn: Clock, idle: Circle, bad: XCircle } as const;

/**
 * One whole split into parts: a tall segmented bar (28px, 4px corners, 2px gaps). Each block prints its share when it is wide
 * enough; the legend names the parts in block order and repeats no numbers; the table view carries every amount.
 * Status colors always come with an icon and a name in the legend, never color alone.
 */
export function SegmentBar({ label, total, segments, empty = 'Nothing yet' }: { label: string; total?: number; segments: Segment[]; empty?: string }) {
  const sum = total ?? segments.reduce((a, s) => a + s.value, 0);
  const parts = segments.filter(s => s.value > 0);
  const pct = (v: number) => (sum > 0 ? (v / sum) * 100 : 0);
  const summary = `${label}: ${segments.map(s => `${s.value} ${s.name}`).join(', ')}${sum ? ` of ${sum}` : ''}`;
  return (
    <figure className="m-0">
      {sum === 0 || parts.length === 0
        ? <div className="h-7 rounded bg-gray-100 text-xs text-gray-500 flex items-center px-3" role="img" aria-label={`${label}: ${empty}`}>{empty}</div>
        : (
          <div className="flex h-7 gap-0.5" role="img" aria-label={summary}>
            {parts.map(s => {
              const fill = STATUS[s.tone], share = pct(s.value);
              return (
                <div key={s.name} tabIndex={0} title={`${s.name}: ${s.value} (${Math.round(share)}%)`}
                  className="rounded overflow-hidden flex items-center px-2 text-xs font-semibold tabular-nums focus-visible:outline-2"
                  style={{ width: `${share}%`, background: fill, color: inkOn(fill), minWidth: 4 }}>
                  {share >= 9 ? `${Math.round(share)}%` : null}
                </div>
              );
            })}
          </div>
        )}
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {parts.map(s => {
          const Icon = ICON[s.tone];
          return (
            <span key={s.name} className="inline-flex items-center gap-1.5 text-xs text-gray-600">
              <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: STATUS[s.tone] }} aria-hidden />
              <Icon className="w-3 h-3 text-gray-400" aria-hidden />{s.name}
            </span>
          );
        })}
      </figcaption>
      <details className="mt-2 text-xs text-gray-500">
        <summary className="cursor-pointer select-none hover:text-gray-700">Table view</summary>
        <table className="mt-1 w-full max-w-xs">
          <tbody>
            {segments.map(s => (
              <tr key={s.name}><th scope="row" className="text-left font-normal py-0.5">{s.name}</th><td className="text-right tabular-nums">{s.value}</td><td className="text-right tabular-nums w-14">{Math.round(pct(s.value))}%</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
