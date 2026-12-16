'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

export interface Choice { key: string; label: string; platform: string; cohortId: string | null }
export interface CardLab { slug: string; title: string; summary: string; cost_tier: string; choices: Choice[] }

const TIER: Record<string, { label: string; variant: 'success' | 'info' | 'warning' | 'default' }> = {
  free: { label: 'Free', variant: 'success' }, low: { label: 'Low cost', variant: 'info' }, metered: { label: 'Paid, metered', variant: 'warning' }, unknown: { label: 'Cost varies', variant: 'default' },
};

export function LaunchCard({ lab }: { lab: CardLab }) {
  const router = useRouter();
  const toast = useToast();
  const [key, setKey] = useState(lab.choices[0]?.key ?? '');
  const [busy, setBusy] = useState(false);
  const tier = TIER[lab.cost_tier] ?? TIER.unknown;
  const choice = lab.choices.find(c => c.key === key);

  async function launch() {
    if (!choice) return;
    setBusy(true);
    const r = await api('/api/instances', 'POST', { lab: lab.slug, platform: choice.platform, cohort_id: choice.cohortId ?? undefined });
    setBusy(false);
    if (!r.ok) { toast('error', r.error ?? 'Could not start the lab.'); return; }
    toast('success', 'Starting your lab. This can take a few minutes.');
    router.push('/learner/labs');
  }

  return (
    <Card className="flex flex-col">
      <CardContent className="p-5 flex flex-col gap-3 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h3 className="font-semibold text-gray-900">{lab.title}</h3>
          <Badge variant={tier.variant}>{tier.label}</Badge>
        </div>
        <p className="text-sm text-gray-600 flex-1">{lab.summary}</p>
        {lab.choices.length > 1 && (
          <Select label="Run it" value={key} onChange={e => setKey(e.target.value)} options={lab.choices.map(c => ({ value: c.key, label: c.label }))} />
        )}
        {lab.choices.length === 1 && <p className="text-xs text-gray-500">{lab.choices[0].label}</p>}
        {lab.choices.length === 0
          ? <p className="text-sm text-gray-500">Join a cohort to use this lab.</p>
          : <Button onClick={launch} loading={busy}>Launch</Button>}
      </CardContent>
    </Card>
  );
}
