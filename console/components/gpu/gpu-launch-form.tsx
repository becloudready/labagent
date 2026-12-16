'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Cpu } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';
import { CLOUDS, gpuCountLabel, LOCATIONS, slotCapacity } from '@/lib/gpu';
import { cn } from '@/lib/utils';
import type { GpuOffer, Inventory, OfferList } from '@/lib/gpu-offers';

/** `counts` are the machine sizes this person may rent (GPUs per machine); an admin gets all, a trainer fewer. `caps` is the price cap per GPU-hour. */
export interface FormLimits { maxHours: number; liveLeft: number; caps: Record<string, number>; counts: number[] }
export interface FormClass { id: string; name: string; learners: number; maxHours: number }

/** A machine picked elsewhere (the marketplace on the landing page): the form opens on it. Anything not on offer any more is ignored. */
export interface FormInitial { card?: string; gpus?: number; cloud?: string; vendor?: string; region?: string; type?: string }
type FormProps = { limits: FormLimits; ready?: boolean; classes?: FormClass[]; initialClass?: string; initial?: FormInitial };

/**
 * The launch form, built from what the clouds set up here have free right now (GET /api/gpu/inventory): only GPUs someone offers, only machine sizes
 * that exist, only clouds that have a key. Nothing to pick means nothing is offered, and the form says so instead of failing at launch.
 */
export function GpuLaunchForm(props: FormProps) {
  const [inv, setInv] = useState<{ at: number; data?: Inventory; error?: string } | null>(null);
  const [ask, setAsk] = useState(0);
  useEffect(() => {
    let stop = false;
    (async () => {
      const r = await api<Inventory>(`/api/gpu/inventory${ask ? '?refresh=1' : ''}`, 'GET');
      if (!stop) setInv(r.ok ? { at: ask, data: r.data } : { at: ask, error: r.error ?? 'Could not ask the clouds which GPUs are free.' });
    })();
    return () => { stop = true; };
  }, [ask]);
  const loading = !inv || inv.at !== ask;
  const again = <button type="button" className="text-azure hover:underline disabled:text-gray-400" disabled={loading} onClick={() => setAsk(n => n + 1)}>Check again</button>;

  if (loading) return <Card><CardContent className="p-5 text-sm text-gray-500">Asking the clouds set up here which GPUs are free right now...</CardContent></Card>;
  if (inv.error) return <Card><CardContent className="p-5 text-sm text-red-600">{inv.error} {again}</CardContent></Card>;
  const data = inv.data!;
  const launchable = data.cards.filter(c => c.offers > 0);
  if (launchable.length === 0) {
    return (
      <Card><CardContent className="p-5 text-sm text-amber-700">
        {data.clouds.length === 0
          ? <>No GPU cloud has a key set here, so there is nothing to launch. Run <code className="font-mono">labagent compute ssh-key-add --cloud all</code> after adding a key to <code className="font-mono">~/.labagent/credentials</code>, then <code className="font-mono">./labagent-console up</code>.</>
          : <>No GPU is free right now on {data.clouds.join(', ')} within the price limits. </>} {again}
        {data.warnings.length > 0 && <ul className="mt-2 text-xs text-gray-500 list-disc ml-5">{data.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
      </CardContent></Card>
    );
  }
  return <LaunchForm key={data.fetchedAt} {...props} inventory={{ ...data, cards: launchable }} onRecheck={() => setAsk(n => n + 1)} />;
}

function LaunchForm({ limits, ready = true, classes = [], initialClass = '', initial, inventory, onRecheck }: FormProps & { inventory: Inventory; onRecheck: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const cards = inventory.cards;
  const countsOf = (id: string) => cards.find(x => x.card.id === id)?.counts ?? [1];
  const first = cards.find(x => x.card.id === initial?.card) ?? cards[0];
  const [cardId, setCardId] = useState(first.card.id);
  const entry = cards.find(x => x.card.id === cardId) ?? cards[0];
  const card = entry.card;
  const [sizeId, setSizeId] = useState(card.sizes[0].id);
  const size = card.sizes.find(s => s.id === sizeId) ?? card.sizes[0];
  const [gpus, setGpus] = useState(() => {                                          // arriving from a class: start on the machine that has a slot for each learner
    const c = classes.find(x => x.id === initialClass);
    const counts = countsOf(first.card.id);
    if (c) return counts.find(g => first.card.sizes[0].perCard * g >= c.learners) ?? counts[counts.length - 1];
    return initial?.gpus && counts.includes(initial.gpus) ? initial.gpus : counts[0];
  });
  const [learners, setLearners] = useState(String(card.sizes[0].perCard));
  const [location, setLocation] = useState('any');
  const [cloud, setCloud] = useState(initial?.cloud && inventory.clouds.includes(initial.cloud) ? initial.cloud : 'auto');
  const clouds = CLOUDS.filter(c => c.value === 'auto' || inventory.clouds.includes(c.value));        // only clouds with a key here
  const [hours, setHours] = useState(String(Math.min(4, limits.maxHours)));
  const [busy, setBusy] = useState(false);
  // The exact machines these choices would rent, from the clouds right now. Launch rents the one picked here, or nothing.
  const [reload, setReload] = useState(0);
  const query = `${cardId}|${gpus}|${location}|${cloud}|${reload}`;          // the list belongs to these choices; a change means a new list
  const [res, setRes] = useState<{ query: string; list?: OfferList; error?: string } | null>(null);
  const [pick, setPick] = useState<{ query: string; idx: number }>({ query: '', idx: 0 });
  useEffect(() => {
    let stop = false;
    const q = new URLSearchParams({ card: cardId, gpus: String(gpus), location, cloud, ...(reload ? { refresh: '1' } : {}) });
    const t = setTimeout(async () => {
      const r = await api<OfferList>(`/api/gpu/offers?${q}`, 'GET');
      if (!stop) setRes(r.ok ? { query, list: r.data } : { query, error: r.error ?? 'Could not ask the clouds for machines.' });
    }, 300);
    return () => { stop = true; clearTimeout(t); };
  }, [query, cardId, gpus, location, cloud, reload]);
  const offers = !res || res.query !== query ? { state: 'loading' as const } : res.error ? { state: 'error' as const, error: res.error } : { state: 'ok' as const, list: res.list };
  const [firstQuery] = useState(query);
  // Opened on a machine from the marketplace: select it once its list is in, if it is still offered; otherwise the cheapest, as usual.
  const wanted = query === firstQuery && initial?.type && offers.state === 'ok'
    ? (offers.list?.offers ?? []).findIndex(o => o.instanceType === initial.type && o.region === initial.region && (o.vendor ?? '') === (initial.vendor ?? '') && o.cloud === initial.cloud) : -1;
  const offerIdx = pick.query === query ? pick.idx : Math.max(wanted, 0);
  const setOfferIdx = (idx: number) => setPick({ query, idx });
  const offer: GpuOffer | null = offers.state === 'ok' ? offers.list?.offers[offerIdx] ?? null : null;
  // Started for a class: one lab per enrolled learner, each landing in that learner's My classes. Without a class the instructor shares the links by hand.
  const [classId, setClassId] = useState(classes.some(c => c.id === initialClass) ? initialClass : '');
  const cls = classes.find(c => c.id === classId) ?? null;
  const maxHours = cls ? Math.min(limits.maxHours, cls.maxHours) : limits.maxHours;

  /** The smallest machine this person may rent that has a slot for each of `n` learners, or the largest allowed one. */
  const fit = (n: number, perCard: number, counts = countsOf(cardId)) => counts.find(g => perCard * g >= n) ?? counts[counts.length - 1];

  function pickCard(id: string) {
    const next = cards.find(x => x.card.id === id)!.card;
    setCardId(id); setSizeId(next.sizes[0].id); setGpus(countsOf(id)[0]);
    setLearners(String(next.mode === 'shared' ? 4 : next.sizes[0].perCard));      // a shared card starts small: there is no isolation to protect the others
    if (cls) setGpus(fit(cls.learners, next.sizes[0].perCard, countsOf(id)));
  }
  function pickSize(id: string) {
    const per = card.sizes.find(s => s.id === id)?.perCard ?? 1;
    setSizeId(id);
    setLearners(String(per * gpus));
    if (cls) setGpus(fit(cls.learners, per));
  }
  function pickGpus(g: number) { setGpus(g); setLearners(String(slotCapacity(size, g))); }
  function pickClass(id: string) {
    setClassId(id);
    const c = classes.find(x => x.id === id);
    if (!c) return;
    if (Number(hours) > c.maxHours) setHours(String(Math.min(c.maxHours, limits.maxHours)));
    setGpus(fit(c.learners, size.perCard));                                       // a class of 50 starts on the machine that has 50 slots
  }

  const capacity = slotCapacity(size, gpus);
  const n = cls ? cls.learners : Number(learners);
  const valid = Number.isInteger(n) && n >= 1 && n <= capacity;
  const hoursOk = Number(hours) <= maxHours;
  const cap = entry.capUsd;                                                         // per GPU-hour, as the server applies it
  const worst = (offer ? offer.hourlyUsd : cap * gpus) * Number(hours);

  async function launch() {
    if (!valid) { toast('error', cls ? `${cls.name} has ${cls.learners} learners but this setup fits ${capacity}. Pick a bigger machine.` : `This setup fits 1 to ${capacity} notebooks.`); return; }
    setBusy(true);
    const r = await api('/api/gpu', 'POST', { card: card.id, size: size.id, gpus, learners: n, hours: Number(hours), location, cloud, ...(cls ? { classId: cls.id } : {}),
      ...(offer ? { offer: { cloud: offer.cloud, vendor: offer.vendor, region: offer.region, instanceType: offer.instanceType, hourlyUsd: offer.hourlyUsd } } : {}) });
    setBusy(false);
    if (!r.ok) { toast('error', r.error ?? 'Could not start the GPU instance.'); setReload(n => n + 1); return; }      // gone or dearer: show the list as it is now
    toast('success', 'Finding a machine. This takes about 10 to 20 minutes.');
    router.refresh();
  }

  return (
    <Card>
      <CardContent className="p-5 flex flex-col gap-5">
        <div>
          <div className="flex items-center justify-between mb-2">
            <p className="text-sm font-medium text-gray-700">GPU</p>
            <p className="text-xs text-gray-500">Free now on {inventory.clouds.join(', ')}, checked at {new Date(inventory.fetchedAt).toLocaleTimeString()}. <button type="button" className="text-azure hover:underline" onClick={onRecheck}>Check again</button></p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cards.map(({ card: c, fromUsdPerGpu, offers: count, counts }) => (
              <button key={c.id} type="button" onClick={() => pickCard(c.id)} aria-pressed={c.id === cardId}
                className={cn('text-left rounded-xl border p-4 transition-colors focus:outline-none focus:ring-2 focus:ring-azure',
                  c.id === cardId ? 'border-azure bg-azure-50' : 'border-gray-300 bg-white hover:bg-gray-50')}>
                <span className="flex items-center gap-2 font-semibold text-gray-900"><Cpu className="w-4 h-4" />{c.name}</span>
                <span className="block text-sm text-gray-600 mt-1">{c.memory} memory{c.mode === 'mig' ? ', split per notebook' : ', shared by every notebook'}</span>
                <span className="block text-xs text-gray-500 mt-1">from ${(fromUsdPerGpu ?? 0).toFixed(2)} per GPU-hour, {count} offer{count === 1 ? '' : 's'}, {counts.map(n => `${n}`).join('/')} GPU{counts.length === 1 && counts[0] === 1 ? '' : 's'}</span>
              </button>
            ))}
          </div>
          <p className={cn('text-xs mt-2', card.mode === 'shared' ? 'text-amber-700' : 'text-gray-500')}>{card.note}</p>
        </div>

        {classes.length > 0 && (
          <Select label="Start for" value={classId} onChange={e => pickClass(e.target.value)}
            options={[{ value: '', label: 'No cohort (students will not see it; I share the links myself)' }, ...classes.map(c => ({ value: c.id, label: `${c.name} (${c.learners} learner${c.learners === 1 ? '' : 's'}, each gets a link in My cohorts)` }))]} />
        )}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {entry.counts.length > 1 && (
            <Select label="Machine size" value={String(gpus)} onChange={e => pickGpus(Number(e.target.value))}
              options={entry.counts.map(g => ({ value: String(g), label: `${g === 8 ? '8 GPUs, full HGX' : gpuCountLabel(g)} (${slotCapacity(size, g)} notebooks)` }))} />
          )}
          {card.mode === 'mig'
            ? <Select label="Memory per notebook" value={sizeId} onChange={e => pickSize(e.target.value)} options={card.sizes.map(s => ({ value: s.id, label: s.memory }))} />
            : <Input label="Memory per notebook" value="32 GB, shared" readOnly disabled />}
          {cls
            ? <Input label="Learners" value={String(cls.learners)} readOnly disabled hint="Everyone enrolled in the cohort" error={!valid ? `This machine fits ${capacity}. Pick a bigger one.` : undefined} />
            : <Input label="Notebooks" type="number" min={1} max={size.perCard} value={learners} onChange={e => setLearners(e.target.value)}
                hint={`One JupyterLab each, up to ${capacity} on ${gpus === 1 ? 'one GPU' : `${gpus} GPUs`}`} error={learners !== '' && !valid ? `1 to ${capacity}` : undefined} />}
          <Select label="Cloud provider" value={cloud} onChange={e => setCloud(e.target.value)} options={clouds.map(c => ({ value: c.value, label: c.label }))} />
          <Select label="Location" value={location} onChange={e => setLocation(e.target.value)} options={LOCATIONS.map(l => ({ value: l.value, label: l.label }))} />
          <Select label="Hours" value={hours} onChange={e => setHours(e.target.value)}
            options={Array.from({ length: maxHours }, (_, k) => String(k + 1)).map(h => ({ value: h, label: `${h} hour${h === '1' ? '' : 's'}` }))} />
        </div>

        <section aria-label="Machine" className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-gray-700">Machine</p>
            <button type="button" className="text-xs text-azure hover:underline disabled:text-gray-400" disabled={offers.state === 'loading'} onClick={() => setReload(n => n + 1)}>Refresh prices</button>
          </div>
          {offers.state === 'loading' && <p className="text-sm text-gray-500">Asking the clouds what is free right now...</p>}
          {offers.state === 'error' && <p className="text-sm text-red-600">{offers.error}</p>}
          {offers.state === 'ok' && offers.list && offers.list.offers.length === 0 && (
            <p className="text-sm text-amber-700">No {gpus === 1 ? '' : `${gpus}-GPU `}{card.name} machine is free {location === 'any' ? 'anywhere' : 'there'} at up to ${(cap * gpus).toFixed(2)} an hour right now. Try another location or cloud, or refresh in a few minutes.</p>
          )}
          {offers.state === 'ok' && offers.list && offers.list.offers.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full text-sm text-left">
                <thead className="bg-gray-50 text-xs uppercase text-gray-500"><tr>
                  <th className="py-2 pl-3 pr-2 font-medium"><span className="sr-only">Pick</span></th><th className="py-2 pr-3 font-medium">Provider</th><th className="py-2 pr-3 font-medium">Region</th>
                  <th className="py-2 pr-3 font-medium">Instance type</th><th className="py-2 pr-3 font-medium">Machine</th><th className="py-2 pr-3 font-medium text-right">Price</th>
                </tr></thead>
                <tbody>
                  {offers.list.offers.map((o, k) => (
                    <tr key={`${o.cloud}-${o.vendor}-${o.region}-${o.instanceType}`} onClick={() => setOfferIdx(k)}
                      className={cn('border-t border-gray-100 cursor-pointer', k === offerIdx ? 'bg-azure-50' : 'hover:bg-gray-50')}>
                      <td className="py-2 pl-3 pr-2"><input type="radio" name="offer" checked={k === offerIdx} onChange={() => setOfferIdx(k)} aria-label={`${o.cloudLabel} ${o.vendor ?? ''} ${o.regionName} ${o.instanceType}`} /></td>
                      <td className="py-2 pr-3"><div className="font-medium text-gray-900">{o.cloudLabel}</div>{o.vendor && <div className="text-xs text-gray-500">via {o.vendor}</div>}</td>
                      <td className="py-2 pr-3"><div>{o.regionName}</div><div className="text-xs font-mono text-gray-500">{o.region}</div></td>
                      <td className="py-2 pr-3 font-mono text-xs">{o.instanceType}</td>
                      <td className="py-2 pr-3 text-xs text-gray-600">{[`${o.numGpus} x ${o.gpuType}${o.vramGb ? ` ${o.vramGb} GB` : ''}`, o.vcpus ? `${o.vcpus} vCPU` : null, o.memoryGb ? `${o.memoryGb} GB RAM` : null, o.storageGb ? `${o.storageGb} GB disk` : null, o.bootSeconds ? `ready in ~${Math.round(o.bootSeconds / 60)} min` : null].filter(Boolean).join(', ')}</td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap"><span className="font-medium text-gray-900">${o.hourlyUsd.toFixed(2)}</span><span className="text-xs text-gray-500">/h</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {offers.state === 'ok' && offers.list && <p className="text-xs text-gray-500">Prices from the clouds at {new Date(offers.list.fetchedAt).toLocaleTimeString()}. Launch rents the machine picked here, or nothing if it has gone or its price went up.</p>}
        </section>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4">
          <p className="text-sm text-gray-600">
            {valid ? n : '?'} notebook{n === 1 ? '' : 's'} on {gpus === 1 ? 'one' : gpus} {card.name}{gpus === 1 ? '' : 's'}{gpus === 8 ? ' (a full HGX machine)' : ''}, {size.memory}{card.mode === 'mig' ? ' each' : ''}, for {hours} h.{' '}
            <span className="text-gray-900 font-medium">Costs at most ${worst.toFixed(2)}</span>
            <span className="text-gray-500">{offer
              ? <> (${offer.hourlyUsd.toFixed(2)} an hour for {offer.instanceType} from {offer.cloudLabel}{offer.vendor ? ` via ${offer.vendor}` : ''} in {offer.regionName}). </>
              : <> (up to ${(cap * gpus).toFixed(2)} an hour). </>}
              {offer?.cloud === 'shadeform' ? 'Shadeform deletes the machine when the time is up.' : 'On Lambda and Nebius the console deletes the machine when the time is up.'}</span>
          </p>
          <Button size="lg" onClick={launch} loading={busy} disabled={!ready || !valid || !hoursOk || limits.liveLeft < 1 || !offer}>Launch</Button>
        </div>
        {limits.liveLeft < 1 && <p className="text-xs text-amber-700">You have the most GPU instances running that is allowed. Destroy one to start another.</p>}
      </CardContent>
    </Card>
  );
}
