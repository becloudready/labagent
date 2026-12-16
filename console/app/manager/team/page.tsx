import { Shell, PageHeader, ROLE_LABEL } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requireDirectoryPage } from '@/lib/session-page';
import { teamOf } from '@/lib/services/people';

export const dynamic = 'force-dynamic';

/** A manager's view of the people who report to them: who is learning, and which labs are running. Read only. */
export default async function Team() {
  const me = await requireDirectoryPage();
  const team = await teamOf({ id: me.id, email: me.email, cRole: me.cRole, lpRole: me.role });
  const live = team.reduce((n, p) => n + p.live_labs, 0);
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(' ')}>
      <PageHeader title="My team" subtitle={`${team.length} direct report${team.length === 1 ? '' : 's'}, ${live} lab${live === 1 ? '' : 's'} running`} />
      {team.length === 0 ? <Empty title="No one reports to you yet" hint="An admin sets who reports to whom in People." /> : (
        <div className="bg-white rounded-xl border border-gray-200">
          <Table>
            <TableHead><tr><TableHeader>Name</TableHeader><TableHeader>Department</TableHeader><TableHeader>Role</TableHeader><TableHeader>Live labs</TableHeader></tr></TableHead>
            <TableBody>
              {team.map(p => (
                <TableRow key={p.email}>
                  <TableCell><div className="font-medium">{p.first_name} {p.last_name}</div><div className="text-xs text-gray-500">{p.email}</div></TableCell>
                  <TableCell>{p.department_name ?? ''}</TableCell>
                  <TableCell>{p.role ? <Badge>{ROLE_LABEL[p.role] ?? p.role}</Badge> : <span className="text-xs text-gray-400">Not signed in yet</span>}</TableCell>
                  <TableCell>{p.live_labs}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Shell>
  );
}
