import Link from 'next/link';
import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { StatusBadge } from '@/components/ui/badge';
import { ProgressBar } from '@/components/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requirePage } from '@/lib/session-page';
import { cohortCost } from '@/lib/services/cohorts';
import { money } from '@/lib/services/instances';

export const dynamic = 'force-dynamic';

export default async function Cost() {
  const me = await requirePage(['instructor', 'admin']);
  const rows = await cohortCost(me);
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(" ")}>
      <h1 className="text-xl font-semibold mb-1">Cost</h1>
      <p className="text-sm text-gray-500 mb-5">Estimates from hours and platform rates, not a bill. Check your cloud account for actual charges.</p>
      {rows.length === 0 ? <Empty title="No cohorts yet" hint="Spend shows here once you have a cohort." /> : (
        <div className="bg-white rounded-xl border border-gray-200">
          <Table>
            <TableHead><tr><TableHeader>Cohort</TableHeader><TableHeader>State</TableHeader><TableHeader>Spend</TableHeader><TableHeader>Cap</TableHeader><TableHeader>Used</TableHeader></tr></TableHead>
            <TableBody>
              {rows.map(r => (
                <TableRow key={r.id}>
                  <TableCell><Link href={`/instructor/cohorts/${r.id}`} className="text-azure hover:underline">{r.name}</Link></TableCell>
                  <TableCell><StatusBadge status={r.state} /></TableCell>
                  <TableCell>{money(r.spent_cents)}</TableCell>
                  <TableCell>{money(r.cap_cents)}</TableCell>
                  <TableCell className="min-w-48"><div className="flex items-center gap-2"><div className="flex-1"><ProgressBar value={r.pct} /></div><span className="text-xs w-9">{r.pct}%</span></div></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Shell>
  );
}
