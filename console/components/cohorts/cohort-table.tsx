'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/ui/confirm';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { LabActions } from '@/components/labs/lab-actions';
import { OpenLabButton } from '@/components/labs/open-lab-button';
import { TimeLeft } from '@/components/time-left';
import { api } from '@/components/client-api';

export interface Row {
  enrollmentId: string; email: string; name: string | null; instanceId: string | null; status: string | null; destroying: boolean;
  url: string | null; expiresAt: string | null; credentialId: string | null; shared: boolean;
}

type Pending = null | { kind: 'launch' | 'destroy'; message: string; label: string; run: () => Promise<{ ok: boolean; error?: string }> };

/** One lab of a class. `gpu` is one rented machine for everybody: it is started and destroyed on the GPU instances page, and each learner's link carries their own token. */
export interface SectionLab { slug: string; title: string; gpu: boolean; multi: boolean }

export function CohortTable({ cohortId, cohortName, rows, canLaunch, lab }: { cohortId: string; cohortName: string; rows: Row[]; canLaunch: boolean; lab: SectionLab }) {
  const router = useRouter();
  const toast = useToast();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Pending>(null);
  const live = rows.filter(r => r.instanceId);
  const pickedIds = [...new Set(live.filter(r => picked.has(r.enrollmentId)).map(r => r.instanceId!))];
  const toggle = (id: string) => setPicked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

  async function confirmed() {
    if (!pending) return;
    const r = await pending.run();
    setPending(null);
    if (!r.ok) toast('error', r.error ?? 'That did not work.'); else { toast('success', 'Done. Status updates in a moment.'); setPicked(new Set()); router.refresh(); }
  }

  async function reset(id: string) {
    const r = await api(`/api/instances/${id}/reset`);
    if (!r.ok) toast('error', r.error ?? 'Could not reset.'); else { toast('success', 'Resetting: the lab restarts with a new password.'); router.refresh(); }
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-4">
        {lab.gpu ? (
          <Button disabled={!canLaunch} onClick={() => router.push(`/instructor/gpu?class=${cohortId}`)}>{live.length ? 'Open GPU instances page' : 'Start GPU session'}</Button>
        ) : (
          <>
            <Button disabled={!canLaunch} onClick={() => setPending({ kind: 'launch', label: `Launch ${plural(rows.length - live.length || rows.length, 'lab')}`,
              message: `This starts labs for the learners in ${cohortName} who do not have one${lab.multi ? ` (${lab.title})` : ''}. Running labs are left alone, and the budget cap still applies.`,
              run: async () => api(`/api/cohorts/${cohortId}/launch`, 'POST', { lab: lab.slug }) })}>{lab.multi ? `Launch ${lab.title} for all` : 'Launch all'}</Button>
            <Button variant="danger" disabled={pickedIds.length === 0} onClick={() => setPending({ kind: 'destroy', label: `Destroy ${plural(pickedIds.length, 'lab')}`,
              message: `This destroys ${plural(pickedIds.length, 'lab')} and removes their passwords. Files saved in them may be lost.`,
              run: async () => api('/api/instances/destroy', 'POST', { ids: pickedIds }) })}>Destroy selected ({pickedIds.length})</Button>
          </>
        )}
      </div>
      {lab.gpu && <p className="text-xs text-gray-500 mb-3">One machine serves the whole cohort and each learner gets their own link under My cohorts. Extend and destroy it from the GPU instances page.</p>}

      <div className="bg-white rounded-xl border border-gray-200">
        <Table>
          <TableHead><tr><TableHeader>{' '}</TableHeader><TableHeader>Learner</TableHeader><TableHeader>Status</TableHeader><TableHeader>Link</TableHeader><TableHeader>Time left</TableHeader><TableHeader>Actions</TableHeader></tr></TableHead>
          <TableBody>
            {rows.map(r => (
              <TableRow key={r.enrollmentId}>
                <TableCell>{r.instanceId && !r.shared && <input type="checkbox" aria-label={`Select ${r.email}`} checked={picked.has(r.enrollmentId)} onChange={() => toggle(r.enrollmentId)} />}</TableCell>
                <TableCell><div className="text-gray-900">{r.name ?? r.email}</div>{r.name && <div className="text-xs text-gray-500">{r.email}</div>}</TableCell>
                <TableCell>{r.status ? <StatusBadge status={r.destroying ? 'stopped' : r.status} /> : <span className="text-gray-400 text-sm">No lab</span>}{r.destroying && <span className="ml-1 text-xs text-gray-500">destroying</span>}</TableCell>
                <TableCell>{r.url && ['running', 'idle'].includes(r.status ?? '')
                  ? (lab.gpu ? (r.credentialId ? <OpenLabButton credentialId={r.credentialId} url={r.url} label={r.email} /> : <span className="text-gray-400">-</span>)
                    : <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-azure hover:underline">Open</a>)
                  : <span className="text-gray-400">-</span>}</TableCell>
                <TableCell>{['running', 'idle'].includes(r.status ?? '') ? <TimeLeft expiresAt={r.expiresAt} /> : '-'}</TableCell>
                <TableCell>
                  {r.instanceId ? (
                    <div className="flex flex-wrap gap-2 items-center">
                      <LabActions id={r.instanceId} status={r.status!} credentialId={r.credentialId} destroying={r.destroying} canExtend={!lab.gpu} canManage={!r.shared} label={r.email} />
                      {!r.shared && !lab.gpu && ['running', 'idle', 'failed'].includes(r.status!) && <Button size="sm" variant="outline" onClick={() => reset(r.instanceId!)}>Reset password</Button>}
                    </div>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ConfirmDialog open={pending !== null} title="Are you sure?" message={pending?.message ?? ''} confirmLabel={pending?.label ?? 'Confirm'}
        danger={pending?.kind !== 'launch'} onClose={() => setPending(null)} onConfirm={confirmed} />
    </div>
  );
}
