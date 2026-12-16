'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input, Select, TextArea } from '@/components/ui/input';
import { TableFileInput } from '@/components/ui/table-file-input';
import { parseEmails } from '@/lib/emails';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

export interface FormLab { slug: string; title: string; platforms: string[] }
/** The GPU lab is one rented machine for the whole class: it is chosen here but started from the GPU instances page. */
const GPU_SLUG = 'gpu-notebooks';

const iso = (local: string) => (local ? new Date(local).toISOString() : '');

export function CohortForm({ labs }: { labs: FormLab[] }) {
  const router = useRouter();
  const toast = useToast();
  // A class can have several labs, each on its own platform.
  const first = labs.find(l => l.slug !== GPU_SLUG) ?? labs[0];
  const [picked, setPicked] = useState<Record<string, string>>(first ? { [first.slug]: first.platforms[0] ?? '' } : {});          // lab slug -> platform
  const toggle = (l: FormLab) => setPicked(p => {
    const next = { ...p };
    if (l.slug in next) delete next[l.slug]; else next[l.slug] = l.platforms[0] ?? '';
    return next;
  });
  const [f, setF] = useState({ name: '', startsAt: '', endsAt: '', budget: '50', maxHours: '4', learners: '', guide: '' });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  /** A CSV or Excel file: keep the emails it holds (any column), and say how many it found and which look wrong. */
  function fromFile(content: string, file: File) {
    const { emails, invalid } = parseEmails(content);
    setF(prev => ({ ...prev, learners: emails.join('\n') }));
    if (emails.length === 0) toast('error', `No email addresses found in ${file.name}.`);
    else toast(invalid.length ? 'error' : 'success', `${emails.length} email${emails.length === 1 ? '' : 's'} found in ${file.name}${invalid.length ? `. These look wrong and were left out: ${invalid.slice(0, 3).join(', ')}` : '.'}`);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (Object.keys(picked).length === 0) { toast('error', 'Choose at least one lab.'); return; }
    setBusy(true);
    const r = await api<{ cohort?: { id: string } }>('/api/cohorts', 'POST', {
      name: f.name, labs: labs.filter(l => l.slug in picked).map(l => ({ lab: l.slug, platform: picked[l.slug] || undefined })), startsAt: iso(f.startsAt), endsAt: iso(f.endsAt),
      budgetDollars: Number(f.budget), maxHours: Number(f.maxHours), learners: f.learners, description: f.guide });
    setBusy(false);
    if (!r.ok || !r.data.cohort) { toast('error', r.error ?? 'Could not create the cohort.'); return; }
    toast('success', 'Cohort created.');
    router.push(`/instructor/cohorts/${r.data.cohort.id}`);
  }

  return (
    <form onSubmit={submit}>
      <Card className="max-w-2xl"><CardContent className="p-6 grid gap-4">
        <Input label="Name" required value={f.name} onChange={set('name')} maxLength={80} />
        <fieldset className="grid gap-2">
          <legend className="text-sm font-medium text-gray-700 mb-1">Labs for this cohort</legend>
          {labs.map(l => (
            <div key={l.slug} className="flex flex-wrap items-center gap-3 rounded-md border border-gray-200 px-3 py-2">
              <label className="flex items-center gap-2 text-sm flex-1 min-w-[12rem]">
                <input type="checkbox" checked={l.slug in picked} onChange={() => toggle(l)} aria-label={l.title} />
                <span>{l.title}</span>
                {l.slug === GPU_SLUG && <span className="text-xs text-gray-500">(started from the GPU instances page)</span>}
              </label>
              {l.slug in picked && l.slug !== GPU_SLUG && l.platforms.length > 0 && (
                <Select aria-label={`Platform for ${l.title}`} value={picked[l.slug]} onChange={e => setPicked({ ...picked, [l.slug]: e.target.value })}
                  options={l.platforms.map(p => ({ value: p, label: p }))} />
              )}
            </div>
          ))}
        </fieldset>
        <div className="grid sm:grid-cols-2 gap-4">
          <Input label="Starts" type="datetime-local" required value={f.startsAt} onChange={set('startsAt')} />
          <Input label="Ends" type="datetime-local" required value={f.endsAt} onChange={set('endsAt')} />
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <Input label="Budget cap (USD)" type="number" min={0} step="1" required value={f.budget} onChange={set('budget')} hint="Launches stop at the cap. Labs are destroyed when it is reached." />
          <Input label="Hours cap per session" type="number" min={1} max={24} required value={f.maxHours} onChange={set('maxHours')} hint="The most a single lab can run, including extensions." />
        </div>
        <TextArea label="Instructions for students (optional)" rows={3} value={f.guide} onChange={set('guide')} maxLength={4000} placeholder="Shown on their cohort card: how to sign in, what to open first. You can change it later." />
        <TextArea label="Learners" rows={6} value={f.learners} onChange={set('learners')} placeholder={'one email per line, or comma separated'} />
        <div><TableFileInput onText={fromFile} /></div>
        <div className="flex gap-2"><Button type="submit" loading={busy}>Create cohort</Button><Button type="button" variant="outline" onClick={() => router.push('/instructor/cohorts')}>Cancel</Button></div>
      </CardContent></Card>
    </form>
  );
}
