'use client';

// Compute available now, across every provider with a key here (GET /api/gpu/inventory). Built from the data, not from a fixed list:
// tabs are the kinds labagent reports (vm, container, ...), filters are the providers, sources, regions and sizes that exist. A provider is the API
// the console calls (Shadeform, Lambda); the source is the company behind an aggregator's offer (hyperstack via Shadeform), so the same capacity
// reached two ways shows twice, at its two prices. Only what the console can launch has a Launch link.
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { api } from '@/components/client-api';
import type { Inventory, InventoryOffer } from '@/lib/gpu-offers';
import { GPU_COUNTS, LOCATIONS } from '@/lib/gpu';
import { cn } from '@/lib/utils';

const KIND_LABEL: Record<string, string> = { vm: 'GPU machines', container: 'GPU containers' };
const kindLabel = (k: string) => KIND_LABEL[k] ?? k[0].toUpperCase() + k.slice(1);
const usd = (n: number) => `$${n.toFixed(2)}`;
const perGpu = (o: InventoryOffer) => o.hourlyUsd / o.numGpus;
const CARDS_SHOWN = 8, ROWS_SHOWN = 25;

export function launchHref(o: Pick<InventoryOffer, 'cardId' | 'numGpus' | 'cloud' | 'vendor' | 'region' | 'instanceType'>): string {
  const q = new URLSearchParams({ card: o.cardId, gpus: String(o.numGpus), cloud: o.cloud, region: o.region, type: o.instanceType, ...(o.vendor ? { vendor: o.vendor } : {}) });
  return `/instructor/gpu?${q}#launch`;
}

function why(o: InventoryOffer): string {
  if (!o.available) return 'Sold out';
  if (o.kind !== 'vm') return 'Not launchable here yet';
  if (o.overCap) return 'Over the price limit';
  return 'Admins only';
}

export function ComputeMarketplace() {
  const [inv, setInv] = useState<{ at: number; data?: Inventory; error?: string } | null>(null);
  const [ask, setAsk] = useState(0);
  useEffect(() => {
    let stop = false;
    (async () => {
      const r = await api<Inventory>(`/api/gpu/inventory${ask ? '?refresh=1' : ''}`, 'GET');
      if (!stop) setInv(r.ok ? { at: ask, data: r.data } : { at: ask, error: r.error ?? 'Could not ask the providers what is available.' });
    })();
    return () => { stop = true; };
  }, [ask]);
  const loading = !inv || inv.at !== ask;

  return (
    <section aria-label="Compute available now" className="mb-6">
      <div className="flex flex-wrap items-end justify-between gap-2 mb-3">
        <div>
          <h2 className="text-lg font-semibold">Compute available now</h2>
          <p className="text-sm text-gray-500">
            {inv?.data ? <>Live from {inv.data.clouds.length} provider{inv.data.clouds.length === 1 ? '' : 's'} ({inv.data.clouds.join(', ') || 'none with a key'}), checked at {new Date(inv.data.fetchedAt).toLocaleTimeString()}.</> : 'Every provider with a key on this machine, in one place.'}
          </p>
        </div>
        <button type="button" className="text-sm text-azure hover:underline disabled:text-gray-400" disabled={loading} onClick={() => setAsk(n => n + 1)}>{loading ? 'Checking...' : 'Check again'}</button>
      </div>
      {loading && <Card><CardContent className="p-5 text-sm text-gray-500">Asking every provider what is free right now. This takes a few seconds.</CardContent></Card>}
      {!loading && inv?.error && <Card><CardContent className="p-5 text-sm text-red-600">{inv.error}</CardContent></Card>}
      {!loading && inv?.data && <Market inv={inv.data} />}
    </section>
  );
}

function Market({ inv }: { inv: Inventory }) {
  const [kind, setKind] = useState(inv.kinds[0] ?? 'vm');
  const [allCards, setAllCards] = useState(false);
  const [f, setF] = useState({ text: '', card: '', gpus: '', cloud: '', vendor: '', location: '', interconnect: '', availability: 'now', sort: 'gpu' });
  const [rows, setRows] = useState(ROWS_SHOWN);
  const set = (k: keyof typeof f, v: string) => { setF(x => ({ ...x, [k]: v })); setRows(ROWS_SHOWN); };
  const cardOf = useMemo(() => new Map(inv.cards.map(c => [c.card.id, c])), [inv]);
  const ofKind = inv.offers.filter(o => o.kind === kind);

  // GPU types for this kind: the cheapest free price, the cheapest listed one, and which sizes exist.
  const types = useMemo(() => {
    const m = new Map<string, InventoryOffer[]>();
    for (const o of ofKind) m.set(o.cardId, [...(m.get(o.cardId) ?? []), o]);
    return [...m.entries()].map(([id, list]) => {
      const free = list.filter(o => o.available);
      const size = (n: number) => list.some(o => o.numGpus === n && o.launchable) ? 'launchable' : list.some(o => o.numGpus === n && o.available) ? 'free' : list.some(o => o.numGpus === n) ? 'listed' : 'none';
      return { id, name: cardOf.get(id)?.card.name ?? id, vram: cardOf.get(id)?.vramGb ?? null, list,
        now: free.length ? Math.min(...free.map(perGpu)) : null, best: Math.min(...list.map(perGpu)), launchable: list.filter(o => o.launchable),
        sizes: Object.fromEntries(GPU_COUNTS.map(n => [n, size(n)])) as Record<number, string> };
    }).sort((a, b) => Number(b.now !== null) - Number(a.now !== null) || b.launchable.length - a.launchable.length || a.name.localeCompare(b.name));
  }, [ofKind, cardOf]);

  const options = (key: (o: InventoryOffer) => string | null) => [...new Set(ofKind.map(key).filter((x): x is string => !!x))].sort();
  const text = f.text.trim().toLowerCase();
  const shown = ofKind
    .filter(o => (!f.card || o.cardId === f.card) && (!f.gpus || o.numGpus === Number(f.gpus)) && (!f.cloud || o.cloud === f.cloud) && (!f.vendor || o.vendor === f.vendor)
      && (!f.location || o.location === f.location) && (!f.interconnect || o.interconnect === f.interconnect) && (f.availability === 'all' || o.available))
    .filter(o => !text || [cardOf.get(o.cardId)?.card.name, o.gpuType, o.cloudLabel, o.vendor, o.regionName, o.region, o.instanceType].join(' ').toLowerCase().includes(text))
    .sort((a, b) => (f.sort === 'hour' ? a.hourlyUsd - b.hourlyUsd : perGpu(a) - perGpu(b)));
  const select = (label: string, key: keyof typeof f, opts: { value: string; label: string }[]) => (
    <label className="text-sm">
      <span className="sr-only">{label}</span>
      <select aria-label={label} value={f[key]} onChange={e => set(key, e.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
        {opts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );

  return (
    <>
      {inv.kinds.length > 1 && (
        <div role="tablist" className="flex gap-1 border-b border-gray-200 mb-4">
          {inv.kinds.map(k => (
            <button key={k} role="tab" type="button" aria-selected={k === kind} onClick={() => { setKind(k); set('card', ''); }}
              className={cn('px-4 py-2 text-sm -mb-px border-b-2', k === kind ? 'border-azure text-gray-900 font-medium' : 'border-transparent text-gray-500 hover:text-gray-800')}>
              {kindLabel(k)} <span className="text-xs text-gray-400">{inv.offers.filter(o => o.kind === k && o.available).length}</span>
            </button>
          ))}
        </div>
      )}
      {kind !== 'vm' && <p className="text-xs text-amber-700 mb-3">{kindLabel(kind)} are listed so you can compare prices. The console launches labs on GPU machines only, for now.</p>}

      <h3 className="font-medium mb-2">GPU types</h3>
      {types.length === 0 ? <p className="text-sm text-gray-500 mb-4">Nothing listed.</p> : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 mb-2">
          {(allCards ? types : types.slice(0, CARDS_SHOWN)).map(t => (
            <div key={t.id} role="group" aria-label={t.name}
              className={cn('rounded-xl border bg-white p-4 cursor-pointer transition-colors', f.card === t.id ? 'border-azure ring-1 ring-azure' : 'border-gray-200 hover:border-gray-300')}
              onClick={() => set('card', f.card === t.id ? '' : t.id)}>
              <div className="flex items-baseline justify-between mb-2">
                <span className="text-lg font-semibold text-gray-900">{t.name.replace(/^NVIDIA /, '')}</span>
                <span className="text-xs font-semibold tracking-wide text-gray-400">NVIDIA</span>
              </div>
              <dl className="text-sm grid grid-cols-[1fr_auto] gap-y-1">
                <dt className="text-gray-500">VRAM</dt><dd className="font-mono text-right">{t.vram ? `${t.vram} GB` : '-'}</dd>
                <dt className="text-gray-500">Available price</dt>
                <dd className="font-mono text-right">{t.now !== null
                  ? <><span className="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-1.5 align-middle" />{usd(t.now)}/gpu/h</>
                  : <><span className="inline-block w-2 h-2 rounded-full bg-gray-300 mr-1.5 align-middle" /><span className="text-gray-500 font-sans">Not available</span></>}</dd>
                <dt className="text-gray-500">Best price</dt><dd className="font-mono text-right">{usd(t.best)}/gpu/h</dd>
              </dl>
              <div className="flex items-center justify-between mt-3">
                <span className="text-sm text-gray-500 whitespace-nowrap">GPUs</span>
                <div className="flex gap-1.5" onClick={e => e.stopPropagation()}>
                  {GPU_COUNTS.map(n => {
                    const s = t.sizes[n];
                    const offer = s === 'launchable' ? t.launchable.filter(o => o.numGpus === n).sort((a, b) => a.hourlyUsd - b.hourlyUsd)[0] : null;
                    const cls = cn('w-8 h-8 inline-flex items-center justify-center rounded-md border text-sm',
                      s === 'launchable' ? 'border-emerald-400 bg-emerald-50 text-gray-900 hover:bg-emerald-100' : s === 'none' ? 'border-gray-100 text-gray-300' : 'border-gray-200 text-gray-700');
                    const title = s === 'launchable' ? `Launch the cheapest ${n}-GPU ${t.name}` : s === 'free' ? `${n} GPUs: free, but not launchable here` : s === 'listed' ? `${n} GPUs: sold out right now` : `No ${n}-GPU machine listed`;
                    return offer ? <Link key={n} href={launchHref(offer)} className={cls} title={title} aria-label={title}>{n}</Link>
                      : <span key={n} className={cls} title={title}>{n}</span>;
                  })}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {types.length > CARDS_SHOWN && <button type="button" className="text-sm text-azure hover:underline mb-4" onClick={() => setAllCards(x => !x)}>{allCards ? 'Show fewer' : `Show all ${types.length} GPU types`}</button>}

      <h3 className="font-medium mt-4 mb-1">Available machines</h3>
      <p className="text-sm text-gray-500 mb-3">Every matching machine across providers. A green size above, or Launch on a row, opens the launch form with that machine already picked.</p>
      <div className="relative mb-2">
        <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input type="search" aria-label="Search GPUs, providers, regions" placeholder="Search GPUs, providers, sources, regions" value={f.text} onChange={e => set('text', e.target.value)}
          className="w-full rounded-lg border border-gray-300 bg-white pl-9 pr-3 py-2 text-sm" />
      </div>
      <div className="flex flex-wrap gap-2 mb-3">
        {select('GPU', 'card', [{ value: '', label: 'GPU: all' }, ...types.map(t => ({ value: t.id, label: t.name }))])}
        {select('Num GPUs', 'gpus', [{ value: '', label: 'Num GPUs: any' }, ...options(o => String(o.numGpus)).sort((a, b) => Number(a) - Number(b)).map(v => ({ value: v, label: `${v} GPU${v === '1' ? '' : 's'}` }))])}
        {select('Provider', 'cloud', [{ value: '', label: 'Provider: all' }, ...options(o => o.cloud).map(v => ({ value: v, label: ofKind.find(o => o.cloud === v)?.cloudLabel ?? v }))])}
        {select('Source', 'vendor', [{ value: '', label: 'Source: all' }, ...options(o => o.vendor).map(v => ({ value: v, label: v }))])}
        {select('Region', 'location', [{ value: '', label: 'Region: all' }, ...options(o => o.location).map(v => ({ value: v, label: LOCATIONS.find(l => l.value === v)?.label ?? v }))])}
        {select('Interconnect', 'interconnect', [{ value: '', label: 'Interconnect: any' }, ...options(o => o.interconnect).map(v => ({ value: v, label: v }))])}
        {select('Availability', 'availability', [{ value: 'now', label: 'Available now' }, { value: 'all', label: 'Including sold out' }])}
        {select('Pricing', 'sort', [{ value: 'gpu', label: 'Cheapest per GPU-hour' }, { value: 'hour', label: 'Cheapest per hour' }])}
      </div>
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50 text-xs uppercase text-gray-500"><tr>
            {['GPU', 'Provider', 'Region', 'Instance type', 'Machine', 'Price', ''].map(h => <th key={h} className="py-2 px-3 font-medium">{h}</th>)}
          </tr></thead>
          <tbody>
            {shown.slice(0, rows).map(o => (
              <tr key={`${o.kind}-${o.cloud}-${o.vendor}-${o.region}-${o.instanceType}`} className="border-t border-gray-100">
                <td className="py-2 px-3"><div className="font-medium text-gray-900">{o.numGpus} x {cardOf.get(o.cardId)?.card.name ?? o.gpuType}</div>{o.vramGb && <div className="text-xs text-gray-500">{o.vramGb} GB each</div>}</td>
                <td className="py-2 px-3"><div className="text-gray-900">{o.cloudLabel}</div>{o.vendor && <div className="text-xs text-gray-500">via {o.vendor}</div>}</td>
                <td className="py-2 px-3"><div>{o.regionName}</div><div className="text-xs font-mono text-gray-500">{o.region}</div></td>
                <td className="py-2 px-3 font-mono text-xs">{o.instanceType}{o.interconnect && <div className="text-gray-500 font-sans">{o.interconnect}</div>}</td>
                <td className="py-2 px-3 text-xs text-gray-600">{[o.vcpus ? `${o.vcpus} vCPU` : null, o.memoryGb ? `${o.memoryGb} GB RAM` : null, o.storageGb ? `${o.storageGb} GB disk` : null].filter(Boolean).join(', ') || '-'}</td>
                <td className="py-2 px-3 whitespace-nowrap"><div className="font-medium text-gray-900">{usd(o.hourlyUsd)}/h</div><div className="text-xs text-gray-500">{usd(perGpu(o))}/gpu/h</div></td>
                <td className="py-2 px-3 whitespace-nowrap text-right">{o.launchable
                  ? <Link href={launchHref(o)} className="text-azure hover:underline font-medium">Launch</Link>
                  : <span className="text-xs text-gray-400">{why(o)}</span>}</td>
              </tr>
            ))}
            {shown.length === 0 && <tr><td colSpan={7} className="py-6 px-3 text-center text-gray-500">Nothing matches.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between mt-2 text-xs text-gray-500">
        <span>{Math.min(rows, shown.length)} of {shown.length} shown</span>
        {shown.length > rows && <button type="button" className="text-azure hover:underline" onClick={() => setRows(r => r + 50)}>Show more</button>}
      </div>
      {inv.warnings.length > 0 && (
        <details className="mt-3 text-xs text-gray-500"><summary className="cursor-pointer">{inv.warnings.length} provider note{inv.warnings.length === 1 ? '' : 's'}</summary>
          <ul className="list-disc ml-5 mt-1">{inv.warnings.map(w => <li key={w}>{w}</li>)}</ul></details>
      )}
    </>
  );
}
