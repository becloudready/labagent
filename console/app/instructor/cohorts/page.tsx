import { redirect } from 'next/navigation';
import Link from 'next/link';
import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { ProgressBar } from '@/components/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { homeFor, requirePage } from '@/lib/session-page';
import { COHORTS_ENABLED } from '@/lib/features';
import { listCohorts } from '@/lib/services/cohorts';
import { money } from '@/lib/services/instances';
import { formatDateTime } from '@/lib/utils';
import { GPU_LAB } from '@/lib/gpu';

export const dynamic = 'force-dynamic';

export default async function Cohorts() {
  const me = await requirePage(['instructor', 'admin']);
  if (!COHORTS_ENABLED) redirect(homeFor(me.cRole, me.role));                     // cohorts are switched off (lib/features.ts)
  const cohorts = await listCohorts(me);
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(" ")}>
      <div className="flex items-center justify-between mb-5">
        <h1 className="text-xl font-semibold">Cohorts</h1>
        <Link href="/instructor/cohorts/new" className="inline-flex h-9 items-center rounded-lg bg-azure px-4 text-sm font-medium text-white hover:bg-azure-700">New cohort</Link>
      </div>
      {cohorts.length === 0
        ? <Empty title="No cohorts yet" hint="Create one to enroll learners and launch their labs together." />
        : (
          <div className="bg-white rounded-xl border border-gray-200">
            <Table>
              <TableHead><tr><TableHeader>Cohort</TableHeader><TableHeader>Labs</TableHeader><TableHeader>Dates</TableHeader><TableHeader>Learners</TableHeader><TableHeader>Running</TableHeader><TableHeader>Spend</TableHeader><TableHeader>State</TableHeader></tr></TableHead>
              <TableBody>
                {cohorts.map(c => (
                  <TableRow key={c.id}>
                    <TableCell><Link href={`/instructor/cohorts/${c.id}`} className="font-medium text-azure hover:underline">{c.name}</Link></TableCell>
                    <TableCell><div className="flex flex-wrap gap-x-3 gap-y-1">{c.labs.map(l => <span key={l.slug}>{l.title} {l.slug !== GPU_LAB && <Badge>{l.platform}</Badge>}</span>)}</div></TableCell>
                    <TableCell className="text-xs">{formatDateTime(c.starts_at)}<br />to {formatDateTime(c.ends_at)}</TableCell>
                    <TableCell>{c.learners}</TableCell>
                    <TableCell>{c.live}</TableCell>
                    <TableCell className="min-w-40"><div className="text-xs mb-1">{money(c.spent_cents)} of {money(c.budget_cap_cents)}</div>
                      <ProgressBar value={c.budget_cap_cents > 0 ? Math.min(100, (c.spent_cents / c.budget_cap_cents) * 100) : 0} /></TableCell>
                    <TableCell><StatusBadge status={c.state === 'active' ? 'active' : c.state} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
    </Shell>
  );
}
