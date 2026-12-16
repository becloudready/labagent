import { Building2 } from 'lucide-react';
import Link from 'next/link';
import { Shell, PageHeader } from '@/components/layout/shell';
import { Card, CardContent } from '@/components/ui/card';
import { Empty } from '@/components/ui/empty';
import { DepartmentAdmin } from '@/components/people/department-admin';
import { requirePage } from '@/lib/session-page';
import { listDepartments } from '@/lib/services/people';

export const dynamic = 'force-dynamic';
const colors = ['bg-blue-500', 'bg-emerald-500', 'bg-purple-500', 'bg-amber-500', 'bg-red-500', 'bg-indigo-500'];

export default async function Departments() {
  const me = await requirePage(['admin']);
  const depts = await listDepartments({ id: me.id, email: me.email, cRole: me.cRole, lpRole: me.role });
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(' ')}>
      <PageHeader title="Departments" subtitle={`${depts.length} configured`} actions={<DepartmentAdmin />} />
      {depts.length === 0 ? <Empty title="No departments yet" hint="Add one, then put people and cohorts in it." /> : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {depts.map((d, n) => (
            <Card key={d.id}><CardContent className="p-5">
              <div className="flex items-center gap-3 mb-3">
                <div className={`w-10 h-10 rounded-xl ${colors[n % colors.length]} flex items-center justify-center`}><Building2 className="w-5 h-5 text-white" /></div>
                <div><h3 className="font-semibold text-gray-900">{d.name}</h3>{d.head_email && <p className="text-xs text-gray-500">{d.head_email}</p>}</div>
              </div>
              {d.description && <p className="text-sm text-gray-500 mb-3 line-clamp-2">{d.description}</p>}
              <Link href={`/people?department=${d.id}`} className="text-sm text-azure hover:underline">{d.people} {d.people === 1 ? 'person' : 'people'}</Link>
            </CardContent></Card>
          ))}
        </div>
      )}
    </Shell>
  );
}
