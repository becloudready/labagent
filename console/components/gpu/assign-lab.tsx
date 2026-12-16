'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

/** Give a lab to a student (or take it back). The change is saved when the choice changes. */
export function AssignLab({ credentialId, current, students }: { credentialId: string; current: string | null; students: { id: string; name: string | null; email: string }[] }) {
  const router = useRouter(), toast = useToast();
  const [value, setValue] = useState(current ?? ''), [busy, setBusy] = useState(false);
  async function change(next: string) {
    const before = value;
    setValue(next); setBusy(true);
    const r = await api(`/api/lab-links/${credentialId}/assign`, 'POST', { userId: next || null });
    setBusy(false);
    if (!r.ok) { setValue(before); toast('error', r.error ?? 'Could not save.'); return; }
    toast('success', next ? 'Assigned.' : 'Taken back.'); router.refresh();
  }
  return (
    <select value={value} disabled={busy} onChange={e => change(e.target.value)} aria-label="Assigned to"
      className="h-8 rounded-lg border border-gray-300 bg-white px-2 text-sm text-gray-800 disabled:opacity-50">
      <option value="">Not assigned</option>
      {students.map(s => <option key={s.id} value={s.id}>{s.name ?? s.email}</option>)}
    </select>
  );
}
