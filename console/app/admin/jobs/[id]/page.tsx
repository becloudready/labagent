import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Shell } from '@/components/layout/shell';
import { StatusBadge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { AutoRefresh } from '@/components/auto-refresh';
import { LiveLog } from '@/components/live-log';
import { requirePage } from '@/lib/session-page';
import { getJobDetail } from '@/lib/services/admin';
import { ServiceError } from '@/lib/services/errors';
import { formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requirePage(['admin']);
  const { id } = await params;
  const job = await getJobDetail(me, id).catch(e => { if (e instanceof ServiceError) return null; throw e; });
  if (!job) notFound();
  const pre = 'max-h-96 overflow-auto rounded-lg bg-gray-900 text-gray-100 text-xs p-3';
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(" ")}>
      <AutoRefresh active={['queued', 'submitted', 'running'].includes(job.status)} />
      <Link href="/admin/jobs" className="text-sm text-azure hover:underline">All jobs</Link>
      <div className="flex items-center gap-3 mt-2 mb-1"><h1 className="text-xl font-semibold">{job.type} job</h1><StatusBadge status={job.status} /></div>
      <p className="text-xs font-mono text-gray-500 mb-5">{job.id}</p>
      <div className="grid gap-4 max-w-4xl">
        <Card><CardContent className="p-4 grid sm:grid-cols-2 gap-2 text-sm">
          <div><span className="text-gray-500">Runner</span> {job.runner} {job.runner_run_id && <span className="font-mono text-xs">({job.runner_run_id})</span>}</div>
          <div><span className="text-gray-500">Created by</span> {job.created_by}</div>
          <div><span className="text-gray-500">Created</span> {formatDateTime(job.created_at)}</div>
          <div><span className="text-gray-500">Finished</span> {formatDateTime(job.finished_at)}</div>
        </CardContent></Card>
        <section><h2 className="font-medium mb-2">Result envelope</h2><p className="text-xs text-gray-500 mb-2">Secrets are removed before storage: only a count is kept.</p>
          <pre className={pre}>{job.result ? JSON.stringify(job.result, null, 2) : 'No result yet.'}</pre></section>
        <section><h2 className="font-medium mb-2">Input</h2><pre className={pre}>{JSON.stringify(job.input, null, 2)}</pre></section>
        {job.status === 'running' && <section><h2 className="font-medium mb-2">Log so far</h2><LiveLog jobId={job.id} className={pre} /></section>}
        {job.log_key ? <a href={`/api/jobs/${job.id}/log`} className="text-sm text-azure hover:underline">Download log</a> : <p className="text-sm text-gray-500">No log was stored for this job.</p>}
      </div>
    </Shell>
  );
}
