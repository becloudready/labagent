import Link from 'next/link';
import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { StatusBadge } from '@/components/ui/badge';
import { FilterForm } from '@/components/filter-form';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requirePage } from '@/lib/session-page';
import { listJobs } from '@/lib/services/admin';
import { JOB_TYPES } from '@/lib/types';
import { formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function Jobs({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const me = await requirePage(['admin']);
  const sp = await searchParams;
  const jobs = await listJobs(me, { status: sp.status, type: sp.type, runner: sp.runner, q: sp.q });
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(" ")}>
      <h1 className="text-xl font-semibold mb-4">Jobs</h1>
      <FilterForm values={sp} fields={[
        { name: 'status', label: 'Status', options: ['queued', 'submitted', 'running', 'succeeded', 'partial', 'failed', 'cancelled'] },
        { name: 'type', label: 'Type', options: JOB_TYPES },
        { name: 'runner', label: 'Runner', options: ['github-actions', 'modal', 'local'] },
        { name: 'q', label: 'Job, lab or cohort id' }]} />
      {jobs.length === 0 ? <Empty title="No jobs match" hint="Change the filters, or launch a lab to create one." /> : (
        <div className="bg-white rounded-xl border border-gray-200">
          <Table>
            <TableHead><tr><TableHeader>Job</TableHeader><TableHeader>Type</TableHeader><TableHeader>Status</TableHeader><TableHeader>Runner</TableHeader><TableHeader>Created</TableHeader><TableHeader>Finished</TableHeader></tr></TableHead>
            <TableBody>
              {jobs.map(j => (
                <TableRow key={j.id}>
                  <TableCell><Link href={`/admin/jobs/${j.id}`} className="font-mono text-xs text-azure hover:underline">{j.id.slice(0, 8)}</Link></TableCell>
                  <TableCell>{j.type}</TableCell>
                  <TableCell><StatusBadge status={j.status} /></TableCell>
                  <TableCell>{j.runner}</TableCell>
                  <TableCell className="text-xs">{formatDateTime(j.created_at)}</TableCell>
                  <TableCell className="text-xs">{formatDateTime(j.finished_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Shell>
  );
}
