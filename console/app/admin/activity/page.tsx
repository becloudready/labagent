import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { FilterForm } from '@/components/filter-form';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requirePage } from '@/lib/session-page';
import { listEvents } from '@/lib/services/admin';
import { formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function Activity({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const me = await requirePage(['admin']);
  const sp = await searchParams;
  const events = await listEvents(me, { action: sp.action, entityType: sp.entity_type, actor: sp.actor, from: sp.from, to: sp.to });
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(" ")}>
      <h1 className="text-xl font-semibold mb-4">Activity</h1>
      <FilterForm values={sp} fields={[
        { name: 'action', label: 'Action starts with' },
        { name: 'entity_type', label: 'Entity', options: ['instance', 'cohort', 'job'] },
        { name: 'actor', label: 'Person (email)' },
        { name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' }]} />
      {events.length === 0 ? <Empty title="No activity matches" /> : (
        <div className="bg-white rounded-xl border border-gray-200">
          <Table>
            <TableHead><tr><TableHeader>When</TableHeader><TableHeader>Who</TableHeader><TableHeader>Action</TableHeader><TableHeader>On</TableHeader><TableHeader>Details</TableHeader></tr></TableHead>
            <TableBody>
              {events.map(e => (
                <TableRow key={e.id}>
                  <TableCell className="text-xs whitespace-nowrap">{formatDateTime(e.created_at)}</TableCell>
                  <TableCell className="text-xs">{e.actor_email ?? e.actor_id}</TableCell>
                  <TableCell className="font-mono text-xs">{e.action}</TableCell>
                  <TableCell className="text-xs">{e.entity_type} <span className="font-mono">{e.entity_id?.slice(0, 8)}</span></TableCell>
                  <TableCell className="font-mono text-xs text-gray-500 max-w-xs"><span className="block truncate" title={e.details}>{e.details}</span></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Shell>
  );
}
