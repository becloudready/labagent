import { redirect } from 'next/navigation';
import Link from 'next/link';
import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { MyClassesView } from '@/components/labs/my-classes-view';
import { StatusBadge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { LabActions } from '@/components/labs/lab-actions';
import { OpenLabButton } from '@/components/labs/open-lab-button';
import { GPU_LAB } from '@/lib/gpu';
import { AutoRefresh } from '@/components/auto-refresh';
import { TimeLeft } from '@/components/time-left';
import { query } from '@/lib/db';
import { homeFor, requirePage } from '@/lib/session-page';
import { COHORTS_ENABLED } from '@/lib/features';
import { learnerAccess, listInstances } from '@/lib/services/instances';
import { money } from '@/lib/services/instances';
import { formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function MyLabs() {
  const me = await requirePage(['learner', 'instructor', 'admin']);
  if (!COHORTS_ENABLED) redirect(homeFor(me.cRole, me.role));                     // cohorts are switched off (lib/features.ts)
  if (me.cRole === 'learner') return <MyClassesView me={me} />;

  const all = await listInstances(me);
  const mine = all.filter(i => i.owner_id === me.id || i.enrollment_id === null && i.cohort_id !== null);       // own labs, plus shared boxes of my cohorts
  const enrollments = await query<{ id: string; cohort_id: string }>('SELECT id, cohort_id FROM enrollments WHERE learner_id = ?', [me.id]);
  const rows = await Promise.all(mine.map(async i => {
    const enr = enrollments.find(e => e.cohort_id === i.cohort_id);
    const access = await learnerAccess(i.id, { learnerId: me.id, enrollmentId: enr?.id });
    return { i, credentialId: access.credentialId ?? (i.owner_id === me.id ? i.credential_id : null), url: access.url ?? i.url };
  }));
  const moving = rows.some(r => ['queued', 'launching'].includes(r.i.status) || r.i.destroying);

  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(" ")}>
      <AutoRefresh active={moving} />
      <h1 className="text-xl font-semibold mb-1">My labs</h1>
      <p className="text-sm text-gray-500 mb-5">Time left is when the console will stop the lab. Extend adds time up to the lab&apos;s limit.</p>
      {rows.length === 0
        ? <div><Empty title="You have no labs running" hint="Launch one from the catalog." /><Link href="/learner/catalog" className="text-sm text-azure mt-3 inline-block">Go to the catalog</Link></div>
        : (
          <div className="bg-white rounded-xl border border-gray-200">
            <Table>
              <TableHead><tr><TableHeader>Lab</TableHeader><TableHeader>Status</TableHeader><TableHeader>Link</TableHeader><TableHeader>Time left</TableHeader><TableHeader>Est. cost</TableHeader><TableHeader>Actions</TableHeader></tr></TableHead>
              <TableBody>
                {rows.map(({ i, credentialId, url }) => (
                  <TableRow key={i.id}>
                    <TableCell><div className="font-medium text-gray-900">{i.lab_title}</div><div className="text-xs text-gray-500">{i.platform} - started {formatDateTime(i.created_at)}</div></TableCell>
                    <TableCell><StatusBadge status={i.destroying ? 'stopped' : i.status} />{i.destroying && <span className="ml-1 text-xs text-gray-500">destroying</span>}</TableCell>
                    <TableCell>{url && ['running', 'idle'].includes(i.status)
                      // A GPU lab's link is the login: the button fetches this person's own token and opens it. A plain link would arrive without one.
                      ? (i.lab_slug === GPU_LAB ? (credentialId ? <OpenLabButton credentialId={credentialId} url={url} /> : <span className="text-xs text-gray-500">No lab for you in this session</span>)
                        : <a href={url} target="_blank" rel="noopener noreferrer" className="text-azure hover:underline">Open</a>)
                      : <span className="text-gray-400">-</span>}</TableCell>
                    <TableCell>{['running', 'idle'].includes(i.status) ? <TimeLeft expiresAt={i.expires_at} /> : '-'}</TableCell>
                    <TableCell>{money(i.cost_estimate_cents)}</TableCell>
                    <TableCell><LabActions id={i.id} status={i.status} credentialId={credentialId} destroying={i.destroying}
                      canExtend={i.owner_id === me.id} canManage={i.owner_id === me.id} label={i.lab_title} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
    </Shell>
  );
}
