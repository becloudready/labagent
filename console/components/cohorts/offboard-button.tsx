'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

/** Ends a cohort: destroys every lab it still has (shared GPU machine included), keeps the roster, and closes it. */
export function OffboardButton({ cohortId, cohortName, learners, running }: { cohortId: string; cohortName: string; learners: number; running: number }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

  async function confirmed() {
    const r = await api(`/api/cohorts/${cohortId}/offboard`);
    setOpen(false);
    if (!r.ok) toast('error', r.error ?? 'That did not work.'); else { toast('success', 'Done. Status updates in a moment.'); router.refresh(); }
  }

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>Offboard cohort</Button>
      <ConfirmDialog open={open} title={`End ${cohortName}?`} confirmLabel={running ? `End cohort, destroy ${plural(running, 'lab')}` : 'End cohort'} danger onClose={() => setOpen(false)} onConfirm={confirmed}
        message={`This ends the cohort and destroys ${plural(running, 'running lab')}, a shared GPU machine included, so the cost stops. The ${plural(learners, 'learner')} stay listed and nobody can launch a lab in it afterwards. To take people out and keep a machine running instead, select them in the roster and use Remove selected.`} />
    </>
  );
}
