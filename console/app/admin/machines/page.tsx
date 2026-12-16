import { Shell } from '@/components/layout/shell';
import { Card, CardContent } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/badge';
import { TimeLeft } from '@/components/time-left';
import { OpenLabButton } from '@/components/labs/open-lab-button';
import { AssignLab } from '@/components/gpu/assign-lab';
import { MachineClass } from '@/components/gpu/machine-class';
import { StudentsPanel } from '@/components/gpu/students-panel';
import { emailOn } from '@/lib/email';
import { requirePage } from '@/lib/session-page';
import { listMachines, type Machine } from '@/lib/services/machines';
import { dollars } from '@/lib/charts';
import { formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

type Student = { id: string; name: string | null; email: string };

type ClassChoice = { id: string; name: string; labs: string[] };

function MachineCard({ m, students, classes }: { m: Machine; students: Student[]; classes: ClassChoice[] }) {
  return (
    <Card className="mb-4"><CardContent className="p-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-3">
        <h3 className="font-semibold text-gray-900">{m.name}</h3>
        <StatusBadge status={m.status} />
        <span className="text-sm text-gray-600">{m.platform}</span>
        {m.hourly_cents ? <span className="text-sm text-gray-600">{dollars(m.hourly_cents)}/h</span> : null}
        {m.status !== 'destroyed' && <span className="text-sm text-gray-600"><TimeLeft expiresAt={m.expires_at} /></span>}
        {m.ip && <span className="font-mono text-xs text-gray-500">{m.ssh_user ?? 'user'}@{m.ip}</span>}
        {m.synced && m.status !== 'destroyed' && <span className="ml-auto"><MachineClass machineId={m.id} current={m.classId} classes={classes.filter(c => c.labs.includes(m.labSlug) || c.id === m.classId)} /></span>}
      </div>
      {m.links.length === 0
        ? (m.url ? <a href={m.url} target="_blank" rel="noopener noreferrer" className="text-sm text-azure hover:underline break-all">{m.url}</a> : <p className="text-sm text-gray-500">No notebooks reported for this machine.</p>)
        : (
          <table className="w-full text-sm text-left">
            <thead><tr className="text-xs uppercase text-gray-500"><th className="py-2 pr-4 font-medium">Notebook</th><th className="py-2 pr-4 font-medium">Assigned to</th><th className="py-2 pr-4 font-medium">Opened by student</th><th className="py-2 font-medium">Open</th></tr></thead>
            <tbody>
              {m.links.map(l => (
                <tr key={l.id} className="border-t border-gray-100">
                  <td className="py-2 pr-4 font-medium text-gray-900">{l.lab}</td>
                  <td className="py-2 pr-4">{m.status === 'destroyed' ? (l.assignedName ?? '-') : <AssignLab credentialId={l.id} current={l.assignedTo} students={students} />}</td>
                  <td className="py-2 pr-4 text-xs whitespace-nowrap">{l.openedAt ? formatDateTime(l.openedAt) : <span className="text-gray-400">{l.assignedTo ? 'Not yet' : '-'}</span>}</td>
                  <td className="py-2">{l.sealed && m.status !== 'destroyed'
                    ? <OpenLabButton credentialId={l.id} url={l.url} label={l.lab} />
                    : <a href={l.url} target="_blank" rel="noopener noreferrer" className="text-azure hover:underline text-xs">{l.sealed ? 'address' : 'no token synced'}</a>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </CardContent></Card>
  );
}

export default async function GpuLabs() {
  const me = await requirePage(['admin']);
  const d = await listMachines(me);
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(' ')}>
      <div className="mb-5">
        <h1 className="text-xl font-semibold">GPU machines and notebooks</h1>
        <p className="text-sm text-gray-500">
          Machines launched with labagent, their notebooks, and who each notebook is assigned to. A student signs in and sees only what is assigned to them.
          {d.live.length > 0 && d.burnCentsPerHour > 0 ? ` Running now costs about ${dollars(d.burnCentsPerHour)} an hour at list price.` : ''}
        </p>
      </div>
      <h2 className="font-medium mb-2">Running ({d.live.length})</h2>
      {d.live.length === 0 ? <p className="text-sm text-gray-500 mb-4">Nothing is running. Start one from GPU instances.</p> : d.live.map(m => <MachineCard key={m.id} m={m} students={d.students} classes={d.classes} />)}
      <Card className="mb-4"><CardContent className="p-5"><h2 className="font-medium mb-3">Students</h2><StudentsPanel students={d.students} canEmail={emailOn()} /></CardContent></Card>
      {d.recent.length > 0 && (<><h2 className="font-medium mb-2">Recently ended</h2>{d.recent.map(m => <MachineCard key={m.id} m={m} students={d.students} classes={d.classes} />)}</>)}
    </Shell>
  );
}
