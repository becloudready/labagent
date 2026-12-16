import { Shell, PageHeader } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { PeopleAdmin } from '@/components/people/people-admin';
import { PeopleTable } from '@/components/people/people-table';
import { requireDirectoryPage } from '@/lib/session-page';
import { listDepartments, listPeople } from '@/lib/services/people';
import { listCohorts } from '@/lib/services/cohorts';
import { ROLE_LABEL } from '@/components/layout/shell';

export const dynamic = 'force-dynamic';

export default async function People({ searchParams }: { searchParams: Promise<{ q?: string; department?: string }> }) {
  const me = await requireDirectoryPage();
  const actor = { id: me.id, email: me.email, cRole: me.cRole, lpRole: me.role };
  const q = await searchParams;
  const [people, depts] = await Promise.all([listPeople(actor, { search: q.q, department: q.department }), listDepartments(actor)]);
  const opts = depts.map(d => ({ value: d.id, label: d.name }));
  const canAssign = me.cRole === 'admin' || me.cRole === 'instructor';
  const classes = canAssign ? (await listCohorts(actor)).filter(c => c.state !== 'ended').map(c => ({ id: c.id, name: c.name, labs: c.lab_title })) : [];
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(' ')}>
      <PageHeader title="People" subtitle={`${people.length} ${people.length === 1 ? 'person' : 'people'}`}
        actions={me.cRole === 'admin' ? <PeopleAdmin departments={opts} /> : undefined} />
      <form className="flex gap-2 mb-4">
        <input name="q" defaultValue={q.q} placeholder="Search name, email, employee ID" className="h-9 w-72 rounded-lg border border-gray-300 px-3 text-sm" />
        <select name="department" defaultValue={q.department ?? ''} className="h-9 rounded-lg border border-gray-300 px-2 text-sm">
          <option value="">All departments</option>{opts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <button className="h-9 rounded-lg border border-gray-300 bg-white px-3 text-sm hover:bg-gray-50">Filter</button>
      </form>
      {people.length === 0 ? <Empty title="No people yet" hint={me.cRole === 'admin' ? 'Add one, or paste a list.' : 'People who report to you or are in your cohorts appear here.'} /> : (
        <PeopleTable canAssign={canAssign} classes={classes} people={people.map(p => ({
          email: p.email, firstName: p.first_name, lastName: p.last_name, jobTitle: p.job_title, department: p.department_name,
          roleLabel: p.role ? (ROLE_LABEL[p.role] ?? p.role) : null, manager: p.manager_email, liveLabs: p.live_labs, status: p.status }))} />
      )}
    </Shell>
  );
}
