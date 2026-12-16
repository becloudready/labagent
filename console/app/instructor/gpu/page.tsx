import Link from 'next/link';
import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { StatusBadge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AutoRefresh } from '@/components/auto-refresh';
import { TimeLeft } from '@/components/time-left';
import { GpuLaunchForm } from '@/components/gpu/gpu-launch-form';
import { GpuSessionActions } from '@/components/gpu/gpu-session-actions';
import { GpuKeyPanel } from '@/components/gpu/gpu-key-panel';
import { GpuLogLink } from '@/components/gpu/gpu-log-link';
import { allowedGpuCounts, GPU_CARDS, GPU_LAB, gpuMaxHours, gpuMaxLive, priceCapUsd } from '@/lib/gpu';
import { requirePage } from '@/lib/session-page';
import { COHORTS_ENABLED } from '@/lib/features';
import { ComputeMarketplace } from '@/components/compute/marketplace';
import { listGpuClasses, listGpuSessions } from '@/lib/services/gpu';
import { gpuKeyPanel } from '@/lib/services/gpu-key';
import { listLabs } from '@/lib/services/labs';
import { money } from '@/lib/services/instances';
import { formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function GpuLabs({ searchParams }: { searchParams: Promise<{ class?: string; card?: string; gpus?: string; cloud?: string; vendor?: string; region?: string; type?: string }> }) {
  const me = await requirePage(['instructor', 'admin']);
  const sp = await searchParams;
  const classParam = COHORTS_ENABLED ? sp.class : undefined;
  const initial = { card: sp.card, gpus: Number(sp.gpus) || undefined, cloud: sp.cloud, vendor: sp.vendor, region: sp.region, type: sp.type };     // a machine picked in the marketplace
  const [sessions, labs, keyPanel, classes] = await Promise.all([listGpuSessions(me), listLabs(), gpuKeyPanel(me), COHORTS_ENABLED ? listGpuClasses(me) : []]);
  const labReady = labs.some(l => l.slug === GPU_LAB);
  const ready = labReady;
  const mine = sessions.filter(s => s.owner_id === me.id).length;
  const moving = sessions.some(s => ['queued', 'launching'].includes(s.status) || s.destroying);
  const limits = { maxHours: gpuMaxHours(), liveLeft: Math.max(gpuMaxLive() - mine, 0), caps: Object.fromEntries(GPU_CARDS.map(c => [c.id, priceCapUsd(c)])), counts: allowedGpuCounts(me.cRole) };

  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(' ')}>
      <AutoRefresh active={moving} />
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div>
          <h1 className="text-xl font-semibold mb-1">GPU instances</h1>
          <p className="text-sm text-gray-500">Each notebook is its own JupyterLab on a GPU, or on a slice of one. Launch picks the machine you choose below.</p>
        </div>
        {me.cRole === 'admin' && <Link href="/admin/machines" className="text-sm text-azure hover:underline">Notebooks and assignments</Link>}
      </div>

      <section aria-label="Instances">
      <h2 className="text-base font-semibold mb-3">Instances</h2>
      {sessions.length === 0 ? <Empty title="No GPU instances" hint="Launch one below." /> : (
        <div className="bg-white rounded-xl border border-gray-200">
          <Table>
            <TableHead><tr><TableHeader>GPU</TableHeader><TableHeader>Where</TableHeader><TableHeader>Status</TableHeader><TableHeader>Time left</TableHeader><TableHeader>Cost</TableHeader><TableHeader>Actions</TableHeader></tr></TableHead>
            <TableBody>
              {sessions.map(s => (
                <TableRow key={s.id}>
                  <TableCell>
                    <div className="font-medium text-gray-900">{s.gpus > 1 ? `${s.gpus} x ` : ''}{s.card}{s.gpus === 8 && <span className="ml-1.5 text-xs font-normal text-gray-500">full HGX</span>}</div>
                    <div className="text-xs text-gray-500">{s.learners} notebook{s.learners === 1 ? '' : 's'}{s.memory ? `, ${s.memory} each` : ''} - started {formatDateTime(s.created_at)}</div>
                    {COHORTS_ENABLED && ['running', 'idle'].includes(s.status) && <div className="text-xs text-gray-600"><Link href={`/instructor/gpu/${s.id}`} className="text-azure hover:underline">Slots</Link>: {s.slots_assigned} given to learners{s.class_id ? '' : ', give it to a cohort first'}</div>}
                    {COHORTS_ENABLED && s.class_id && <div className="text-xs text-gray-600">For <Link href={`/instructor/cohorts/${s.class_id}`} className="text-azure hover:underline">{s.class_name}</Link>: each learner opens theirs from My cohorts</div>}
                    {me.cRole === 'admin' && s.owner_email && <div className="text-xs text-gray-400">{s.owner_email}</div>}
                  </TableCell>
                  <TableCell>{[s.cloud, s.region ?? s.location].filter(Boolean).join(' · ')}</TableCell>
                  <TableCell>
                    <StatusBadge status={s.destroying ? 'stopped' : s.status} />{s.destroying && <span className="ml-1 text-xs text-gray-500">destroying</span>}
                    {s.error && <div className="text-xs text-red-600 mt-1 max-w-xs">{s.error}</div>}
                    {s.status === 'failed' && !s.destroying && <div className="text-xs text-gray-500 mt-1 max-w-xs">{s.released ? 'The GPU was deleted. Nothing is billing.' : 'Deleting the GPU now.'}</div>}
                    <div className="mt-1 -ml-2"><GpuLogLink id={s.id} /></div>
                  </TableCell>
                  <TableCell>{['running', 'idle'].includes(s.status) ? <TimeLeft expiresAt={s.expires_at} /> : '-'}</TableCell>
                  <TableCell>
                    {s.status === 'failed' && !s.hourly_cents ? '-' : money(s.cost_estimate_cents)}          {/* a failed launch never learned its price */}
                    {!(s.status === 'failed' && !s.hourly_cents) && <div className="text-xs text-gray-500">{s.hourly_cents ? `$${(s.hourly_cents / 100).toFixed(2)}/h` : 'at most'}</div>}
                  </TableCell>
                  <TableCell><GpuSessionActions id={s.id} status={s.status} destroying={s.destroying} canSeeLinks={s.owner_id === me.id} canManage
                    shareWith={!COHORTS_ENABLED || s.class_id ? undefined : classes.filter(c => c.learners <= s.learners)} slots={s.learners} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      </section>

      {me.cRole !== 'admin' && <div className="mt-8"><ComputeMarketplace /></div>}         {/* admins have it on Overview */}

      <details id="launch" open={sessions.length === 0 || !!classParam || !!sp.card} className="group mt-8 rounded-xl border border-gray-200 bg-white">
        <summary className="cursor-pointer list-none px-5 py-4 flex items-center justify-between">
          <span className="text-base font-semibold">Launch instance</span>
          <span className="text-sm text-azure group-open:hidden">Open</span><span className="text-sm text-gray-500 hidden group-open:inline">Close</span>
        </summary>
        <div className="px-5 pb-5">
          {!labReady && (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              GPU instances are not set up yet, so Launch is off. The console loads its templates from labagent when it starts; restart it with a labagent that includes the gpu-notebooks template.
            </div>
          )}
          <GpuLaunchForm limits={limits} ready={ready} classes={classes} initialClass={classParam ?? ''} initial={initial} />
        </div>
      </details>

      {keyPanel && <GpuKeyPanel panel={keyPanel} />}
    </Shell>
  );
}
