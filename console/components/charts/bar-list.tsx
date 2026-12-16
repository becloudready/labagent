import { STATUS } from '@/lib/charts';

export interface BarRow { name: string; value: number; max: number; text: string; hint?: string }

/**
 * Horizontal meters, one per row: a name, a thin 8px bar and the amounts printed in text. The track is a lighter step of the
 * fill's own hue, so the state reads across the whole bar; the fill moves from the accent to amber to red as it nears the cap.
 * The severity is also spelled out in words, never color alone.
 */
export function BarList({ rows, label }: { rows: BarRow[]; label: string }) {
  if (rows.length === 0) return <p className="text-sm text-gray-500">Nothing to show yet.</p>;
  return (
    <ul className="m-0 p-0 list-none flex flex-col gap-3" aria-label={label}>
      {rows.map(r => {
        const used = r.max > 0 ? r.value / r.max : 0, pct = Math.min(100, Math.round(used * 100));
        const fill = used >= 1 ? STATUS.bad : used >= 0.8 ? STATUS.warn : STATUS.accent;
        const word = used >= 1 ? 'at the cap' : used >= 0.8 ? 'near the cap' : '';
        return (
          <li key={r.name} title={r.hint}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-gray-800 truncate">{r.name}</span>
              <span className="text-gray-600 tabular-nums shrink-0">{r.text}{word && <span className="ml-1.5 text-xs text-gray-500">({word})</span>}</span>
            </div>
            <div className="mt-1 h-2 rounded-full overflow-hidden" style={{ background: STATUS.track }} role="img" aria-label={`${r.name}: ${pct}% of the cap`}>
              <div className="h-full rounded-full" style={{ width: `${pct}%`, background: fill }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
