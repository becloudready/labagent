'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { TextArea } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

/** What the students read on their class card: how to sign in, what to open first, who to ask. Plain text; line breaks are kept. */
export function ClassGuide({ cohortId, guide }: { cohortId: string; guide: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [text, setText] = useState(guide ?? '');
  const [busy, setBusy] = useState(false);
  const changed = text.trim() !== (guide ?? '').trim();

  async function save() {
    setBusy(true);
    const r = await api(`/api/cohorts/${cohortId}`, 'PATCH', { guide: text });
    setBusy(false);
    if (!r.ok) { toast('error', r.error ?? 'That did not work.'); return; }
    toast('success', 'Saved. Students see it on their cohort card.');
    router.refresh();
  }

  return (
    <Card className="mb-5 max-w-2xl"><CardContent className="p-4">
      <h2 className="text-base font-semibold mb-1">Instructions for students</h2>
      <p className="text-xs text-gray-500 mb-3">Shown on the cohort card under My cohorts: how to sign in, what to open first, who to ask.</p>
      <TextArea label="Instructions" rows={5} value={text} maxLength={4000} onChange={e => setText(e.target.value)}
        placeholder={'1. Click Open on the GPU notebooks card.\n2. Open the notebook called Start-here.ipynb.\n3. Ask in the cohort chat if something is stuck.'} />
      <div className="mt-2"><Button size="sm" onClick={save} loading={busy} disabled={!changed}>Save instructions</Button></div>
    </CardContent></Card>
  );
}
