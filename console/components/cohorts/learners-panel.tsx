'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/ui/confirm';
import { TextArea } from '@/components/ui/input';
import { TableFileInput } from '@/components/ui/table-file-input';
import { parseEmails } from '@/lib/emails';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

export interface RosterItem { enrollmentId: string; email: string; name: string | null; signedIn: boolean; ownLab: boolean; slot: string | null; openedAt: string | null }

/**
 * The people in a class: add more (paste or CSV), and take several out at once. Taking someone out withdraws their GPU slot but leaves the shared machine
 * running (destroy it from the GPU instances page when you choose). A learner with a machine of their own stays listed while it is destroyed.
 */
export function LearnersPanel({ cohortId, roster, open }: { cohortId: string; roster: RosterItem[]; open: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const chosen = roster.filter(r => picked.has(r.enrollmentId));
  const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOn = roster.length > 0 && chosen.length === roster.length;
  const holding = chosen.filter(r => r.slot);
  const opened = holding.filter(r => r.openedAt).length;
  const own = chosen.filter(r => r.ownLab).length;

  /** A CSV or Excel file: keep the emails it holds (any column), and say how many it found and which look wrong. */
  function fromFile(content: string, file: File) {
    const { emails, invalid } = parseEmails(content);
    setText(emails.join('\n'));
    if (emails.length === 0) toast('error', `No email addresses found in ${file.name}.`);
    else toast(invalid.length ? 'error' : 'success', `${emails.length} email${emails.length === 1 ? '' : 's'} found in ${file.name}${invalid.length ? `. These look wrong and were left out: ${invalid.slice(0, 3).join(', ')}` : '. Review them, then add.'}`);
  }

  async function add() {
    setSaving(true);
    const r = await api<{ added: string[]; already: string[] }>(`/api/cohorts/${cohortId}/learners`, 'POST', { learners: text });
    setSaving(false);
    if (!r.ok) { toast('error', r.error ?? 'That did not work.'); return; }
    const { added = [], already = [] } = r.data;
    toast('success', `${added.length} added${already.length ? `, ${already.length} already in the cohort` : ''}.`);
    setText('');
    router.refresh();
  }

  async function removeChosen() {
    const r = await api<{ removed?: string[]; waiting?: string[]; freed?: number; retired?: number }>(`/api/cohorts/${cohortId}/learners/remove`, 'POST', { enrollmentIds: chosen.map(c => c.enrollmentId) });
    setConfirm(false);
    if (!r.ok) { toast('error', r.error ?? 'That did not work.'); return; }
    const { removed = [], waiting = [] } = r.data;
    toast(waiting.length ? 'error' : 'success', `${removed.length} removed${waiting.length ? `. ${waiting.length} still ha${waiting.length === 1 ? 's' : 've'} a lab of their own, which is being destroyed: remove ${waiting.length === 1 ? 'them' : 'those'} again in a minute` : ''}.`);
    setPicked(new Set());
    router.refresh();
  }

  return (
    <Card className="mb-8" >
      <CardContent className="p-4">
        <h2 className="text-base font-semibold mb-1">Learners ({roster.length})</h2>
        <p className="text-xs text-gray-500 mb-3">People you add can see this cohort and its labs under My cohorts after they sign in with the same email. Labs already started do not include them: use Launch all for per-learner labs, or start a new GPU session.</p>
        {roster.length > 0 && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <label className="flex items-center gap-2 text-sm text-gray-600">
                <input type="checkbox" checked={allOn} onChange={() => setPicked(allOn ? new Set() : new Set(roster.map(r => r.enrollmentId)))} aria-label="Select everyone" />
                {chosen.length > 0 ? `${chosen.length} selected` : 'Select everyone'}
              </label>
              <Button variant="outline" size="sm" disabled={chosen.length === 0} onClick={() => setConfirm(true)}>Remove selected{chosen.length ? ` (${chosen.length})` : ''}</Button>
            </div>
            <ul className="divide-y divide-gray-100 border border-gray-200 rounded-lg mb-4 max-h-80 overflow-auto" aria-label="Cohort roster">
              {roster.map(l => (
                <li key={l.enrollmentId} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                  <input type="checkbox" checked={picked.has(l.enrollmentId)} onChange={() => toggle(l.enrollmentId)} aria-label={`Select ${l.email}`} />
                  <span className="truncate flex-1">{l.email}{l.name ? <span className="text-gray-500"> ({l.name})</span> : null}{!l.signedIn && <span className="text-xs text-gray-400"> not signed in yet</span>}</span>
                  {l.slot && <Badge variant={l.openedAt ? 'success' : 'info'}>{l.slot}{l.openedAt ? ' opened' : ''}</Badge>}
                  {l.ownLab && <Badge variant="warning">own lab running</Badge>}
                </li>
              ))}
            </ul>
            <ConfirmDialog open={confirm} danger title="Remove from this cohort?" confirmLabel={`Remove ${chosen.length} ${chosen.length === 1 ? 'learner' : 'learners'}`} onClose={() => setConfirm(false)} onConfirm={removeChosen}
              message={[
                chosen.length === 1 ? '1 learner leaves this cohort and no longer sees it.' : `${chosen.length} learners leave this cohort and no longer see it.`,
                holding.length ? `Their GPU ${holding.length === 1 ? 'slot goes' : 'slots go'} back to the pool${opened ? `, except ${opened} that ${opened === 1 ? 'was' : 'were'} opened: that login still works until the machine is destroyed, so ${opened === 1 ? 'it is' : 'they are'} retired` : ''}.` : '',
                holding.length ? 'The GPU machine keeps running and billing until you destroy it on the GPU instances page.' : '',
                own ? `${own} ${own === 1 ? 'has' : 'have'} a lab of their own running: it is destroyed now, and they stay listed until it is gone.` : '',
              ].filter(Boolean).join(' ')} />
          </>
        )}
        {open ? (
          <div className="max-w-lg space-y-2">
            <TextArea label="Add learners" rows={4} value={text} onChange={e => setText(e.target.value)} placeholder="one email per line, or comma separated" />
            <TableFileInput onText={fromFile} />
            <Button onClick={add} loading={saving} disabled={!text.trim()}>Add learners</Button>
          </div>
        ) : <p className="text-sm text-gray-500">This cohort has ended, so learners cannot be added.</p>}
      </CardContent>
    </Card>
  );
}
