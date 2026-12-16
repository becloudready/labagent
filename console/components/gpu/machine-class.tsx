'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

/** Which class a machine is for. Choosing one gives every enrolled student who has no notebook on it the next free one. Saved when the choice changes. */
export function MachineClass({ machineId, current, classes }: { machineId: string; current: string | null; classes: { id: string; name: string }[] }) {
  const router = useRouter(), toast = useToast();
  const [value, setValue] = useState(current ?? ''), [busy, setBusy] = useState(false);
  async function change(next: string) {
    const before = value;
    setValue(next); setBusy(true);
    const r = await api<{ assigned?: number; without?: number; free?: number }>(`/api/machines/${encodeURIComponent(machineId)}/class`, 'POST', { classId: next || null });
    setBusy(false);
    if (!r.ok) { setValue(before); toast('error', r.error ?? 'Could not save.'); return; }
    const { assigned = 0, without = 0 } = r.data;
    toast(without > 0 ? 'error' : 'success', !next ? 'Taken out of its cohort. Notebooks stay assigned.'
      : `Given to the cohort. ${assigned} notebook${assigned === 1 ? '' : 's'} assigned.${without > 0 ? ` ${without} enrolled learner${without === 1 ? ' has' : 's have'} no notebook: no sign-in yet, or the machine is full.` : ''}`);
    router.refresh();
  }
  return (
    <label className="inline-flex items-center gap-2 text-sm text-gray-600">Cohort
      <select value={value} disabled={busy} onChange={e => change(e.target.value)} aria-label="Cohort"
        className="h-8 rounded-lg border border-gray-300 bg-white px-2 text-sm text-gray-800 disabled:opacity-50">
        <option value="">No cohort</option>
        {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </label>
  );
}
