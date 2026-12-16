'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';
import { formatDateTime } from '@/lib/utils';

export interface SlotRow { slot: string; state: 'free' | 'assigned' | 'retired'; email: string | null; name: string | null; openedAt: string | null }
export interface WaitingRow { enrollmentId: string; email: string; name: string | null }

type Filter = 'all' | 'free' | 'assigned' | 'opened' | 'unopened';

/**
 * Who holds which slot of a GPU session. A slot is given to a learner of the class from here, or taken back. The learner sees their own address and
 * a sign-in button under My classes as soon as they hold a slot. A slot whose login was opened and is then taken back is retired, not reused.
 */
export function SlotTable({ sessionId, slots, waiting, canAssign, live }: { sessionId: string; slots: SlotRow[]; waiting: WaitingRow[]; canAssign: boolean; live: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>('all');
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [takeBack, setTakeBack] = useState<string | null>(null);

  async function act(key: string, body: Record<string, unknown>, done: (d: Record<string, unknown>) => string) {
    setBusy(key);
    const r = await api<Record<string, unknown>>(`/api/gpu/${sessionId}/slots`, 'POST', body);
    setBusy(null);
    if (!r.ok) { toast('error', r.error ?? 'That did not work.'); return; }
    toast('success', done(r.data));
    router.refresh();
  }

  const shown = slots.filter(s => filter === 'all' ? true : filter === 'free' ? s.state === 'free' : filter === 'assigned' ? s.state === 'assigned'
    : filter === 'opened' ? !!s.openedAt : s.state === 'assigned' && !s.openedAt);
  const chips: { id: Filter; label: string }[] = [{ id: 'all', label: `All ${slots.length}` }, { id: 'free', label: 'Free' }, { id: 'assigned', label: 'Assigned' }, { id: 'opened', label: 'Opened' }, { id: 'unopened', label: 'Not opened yet' }];
  const enabled = canAssign && live;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter slots">
          {chips.map(c => (
            <button key={c.id} type="button" onClick={() => setFilter(c.id)} aria-pressed={filter === c.id}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${filter === c.id ? 'border-azure bg-azure-50 text-azure-700' : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'}`}>{c.label}</button>
          ))}
        </div>
        <Button size="sm" disabled={!enabled || waiting.length === 0 || !slots.some(s => s.state === 'free')} loading={busy === 'auto'}
          onClick={() => act('auto', { action: 'auto' }, d => `${d.assigned ?? 0} learner${Number(d.assigned) === 1 ? '' : 's'} given a slot${Number(d.stillWaiting) ? `. ${d.stillWaiting} still waiting: no free slots left` : ''}.`)}>
          Give every waiting learner a slot{waiting.length ? ` (${waiting.length})` : ''}
        </Button>
      </div>
      {!canAssign && <p className="text-sm text-amber-700 mb-3">This session has no cohort yet. Give it to a cohort from the GPU instances page, then hand out its slots here.</p>}
      <div className="bg-white rounded-xl border border-gray-200">
        <Table>
          <TableHead><tr><TableHeader>Slot</TableHeader><TableHeader>Status</TableHeader><TableHeader>Given to</TableHeader><TableHeader>Opened</TableHeader><TableHeader>Action</TableHeader></tr></TableHead>
          <TableBody>
            {shown.map(s => (
              <TableRow key={s.slot}>
                <TableCell className="font-mono text-sm">{s.slot}</TableCell>
                <TableCell>
                  {s.state === 'free' && <Badge variant="info">Free</Badge>}
                  {s.state === 'assigned' && <Badge variant={s.openedAt ? 'success' : 'warning'}>{s.openedAt ? 'Opened' : 'Not opened yet'}</Badge>}
                  {s.state === 'retired' && <Badge variant="danger">Retired</Badge>}
                </TableCell>
                <TableCell>{s.email ? <><div className="text-sm text-gray-900">{s.email}</div>{s.name && <div className="text-xs text-gray-500">{s.name}</div>}</> : <span className="text-gray-400">{s.state === 'retired' ? 'Login was opened, then taken back' : '-'}</span>}</TableCell>
                <TableCell className="text-xs whitespace-nowrap">{s.openedAt ? formatDateTime(s.openedAt) : <span className="text-gray-400">-</span>}</TableCell>
                <TableCell>
                  {s.state === 'free' && enabled && (waiting.length > 0
                    ? (
                      <div className="flex items-center gap-2">
                        <Select aria-label={`Give ${s.slot} to`} value={pick[s.slot] ?? ''} onChange={e => setPick({ ...pick, [s.slot]: e.target.value })}
                          options={[{ value: '', label: 'Choose a learner' }, ...waiting.map(w => ({ value: w.enrollmentId, label: w.email }))]} />
                        <Button size="sm" variant="outline" disabled={!pick[s.slot]} loading={busy === s.slot}
                          onClick={() => act(s.slot, { action: 'assign', slot: s.slot, enrollmentId: pick[s.slot] }, d => `${d.slot} given to ${d.email}.`)}>Give</Button>
                      </div>)
                    : <span className="text-xs text-gray-400">Everyone in the cohort has a slot</span>)}
                  {s.state === 'assigned' && live && (takeBack === s.slot
                    ? (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-gray-600">{s.openedAt ? 'They opened it: it will be retired.' : 'It goes back to the pool.'}</span>
                        <Button size="sm" variant="danger" loading={busy === s.slot} onClick={() => act(s.slot, { action: 'unassign', slot: s.slot }, d => `${d.slot} ${d.state === 'retired' ? 'retired' : 'is free again'}.`).then(() => setTakeBack(null))}>Confirm</Button>
                        <Button size="sm" variant="outline" onClick={() => setTakeBack(null)}>Cancel</Button>
                      </div>)
                    : <Button size="sm" variant="outline" onClick={() => setTakeBack(s.slot)} aria-label={`Take back ${s.slot}`}>Take back</Button>)}
                </TableCell>
              </TableRow>
            ))}
            {shown.length === 0 && <TableRow><TableCell colSpan={5} className="text-center text-sm text-gray-500 py-6">No slots match.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
