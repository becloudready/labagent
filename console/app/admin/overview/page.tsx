import Link from 'next/link';
import { Shell } from '@/components/layout/shell';
import { Card, CardContent, StatCard } from '@/components/ui/card';
import { ChartCard } from '@/components/charts/chart-card';
import { ColumnChart } from '@/components/charts/column-chart';
import { SegmentBar } from '@/components/charts/segment-bar';
import { BarList } from '@/components/charts/bar-list';
import { requirePage } from '@/lib/session-page';
import { COHORTS_ENABLED } from '@/lib/features';
import { ComputeMarketplace } from '@/components/compute/marketplace';
import { dashboard, SPEND_GROUPS, SPEND_LABEL } from '@/lib/services/dashboard';
import { dollars, SERIES } from '@/lib/charts';
import { cn, timeAgo } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const RANGES = [7, 14, 30];

export default async function Overview({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const me = await requirePage(['admin']);
  const sp = await searchParams;
  const d = await dashboard(me, { days: Number(sp.days) || 30 });
  const { kpis: k } = d;
  const assignedUnopened = k.slots.assigned - k.slots.opened;

  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(' ')}>
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div>
          <h1 className="text-xl font-semibold">Overview</h1>
          <p className="text-sm text-gray-500">Every instance and lab, across all clouds.</p>
        </div>
        <nav aria-label="Period" className="inline-flex rounded-lg border border-gray-200 bg-white p-0.5 text-sm">
          {RANGES.map(n => (
            <Link key={n} href={`/admin/overview?days=${n}`} aria-current={d.days === n ? 'page' : undefined}
              className={cn('px-3 py-1 rounded-md', d.days === n ? 'bg-azure text-white' : 'text-gray-600 hover:bg-gray-50')}>{n} days</Link>
          ))}
        </nav>
      </div>

      <ComputeMarketplace />

      <div className="grid gap-4 lg:grid-cols-3 mb-4">
        <Card className="lg:col-span-1">
          <CardContent className="p-6">
            <p className="text-sm font-medium text-gray-500">Estimated spend, last {d.days} days</p>
            <p className="text-5xl font-bold text-gray-900 mt-1">{dollars(k.spendCents)}</p>
            <p className="text-xs text-gray-500 mt-1">{k.liveGpu > 0 ? `${dollars(k.burnCentsPerHour)} per hour while today's machines run. ` : ''}List price for the booked hours, not a bill.</p>
            <ul className="mt-4 m-0 p-0 list-none flex flex-col gap-1.5">
              {SPEND_GROUPS.map(g => {
                const cents = d.spendByCloud.find(x => x.group === g)?.cents ?? 0;
                return (
                  <li key={g} className="flex items-center justify-between text-sm">
                    <span className="inline-flex items-center gap-2 text-gray-700"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: SERIES[g] }} aria-hidden />{SPEND_LABEL[g]}</span>
                    <span className="tabular-nums text-gray-600">{dollars(cents)}</span>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
        <div className="lg:col-span-2 grid gap-4 sm:grid-cols-2">
          <StatCard title="GPU instances running" value={k.liveGpu} subtitle={`${k.liveLabs} lab${k.liveLabs === 1 ? '' : 's'} running in all`} color="blue" />
          <StatCard title="Notebooks" value={k.slots.total} subtitle={`${k.slots.assigned} given, ${k.slots.opened} opened, ${k.slots.free} free`} color="indigo" />
          {COHORTS_ENABLED && <StatCard title="Cohorts running" value={k.classesRunning} subtitle={`${k.learners} learner${k.learners === 1 ? '' : 's'} enrolled`} color="green" />}
          <div className={COHORTS_ENABLED ? 'contents' : 'sm:col-span-2 grid'}><StatCard title="Launches" value={k.launches} subtitle={k.failedLaunches ? `${k.failedLaunches} did not start` : 'all started'} color={k.failedLaunches ? 'amber' : 'green'} /></div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3 mb-4">
        <ChartCard className="lg:col-span-2" title="Spend per day" note="Estimated, by the day a lab was launched, split by cloud.">
          <ColumnChart label="Estimated spend per day" format={n => dollars(n, true)}
            days={d.series.map(p => ({ day: p.day, values: { ...p.spend } }))}
            series={SPEND_GROUPS.map(g => ({ id: g, name: SPEND_LABEL[g], color: SERIES[g] }))} />
        </ChartCard>
        <ChartCard title="Launches per day" note="Labs started, all clouds.">
          <ColumnChart label="Launches per day" width={360} format={n => String(Math.round(n))}
            days={d.series.map(p => ({ day: p.day, values: { launches: p.launches } }))}
            series={[{ id: 'launches', name: 'Launches', color: '#475569' }]} />
        </ChartCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 mb-4">
        <ChartCard title="Notebooks" note={`${k.slots.total} notebooks across ${k.liveGpu} running GPU session${k.liveGpu === 1 ? '' : 's'}.`}>
          <SegmentBar label="Notebooks" total={k.slots.total} empty="No GPU instance is running. Notebooks appear here when one is." segments={[
            { name: 'Opened', value: k.slots.opened, tone: 'good' },
            { name: 'Given, not opened', value: assignedUnopened, tone: 'warn' },
            { name: 'Free', value: k.slots.free, tone: 'idle' },
            { name: 'Retired', value: k.slots.retired, tone: 'bad' },
          ]} />
        </ChartCard>
        <ChartCard title="Jobs" note={`Launches, clean-ups and resets of the last ${d.days} days.`}>
          <SegmentBar label="Jobs" segments={[
            { name: 'Succeeded', value: d.jobs.succeeded, tone: 'good' },
            { name: 'Running or queued', value: d.jobs.running + d.jobs.queued, tone: 'warn' },
            { name: 'Failed', value: d.jobs.failed, tone: 'bad' },
          ]} />
        </ChartCard>
      </div>

      <div className={COHORTS_ENABLED ? 'grid gap-4 lg:grid-cols-2' : 'grid gap-4'}>
        {COHORTS_ENABLED && <ChartCard title="Cohort budgets" note="Estimated spend against each cohort's cap.">
          <BarList label="Cohort budgets" rows={d.classes.map(c => ({
            name: c.name, value: c.spent_cents, max: c.cap_cents, text: `${dollars(c.spent_cents)} of ${dollars(c.cap_cents)}`, hint: `${c.learners} learners`,
          }))} />
        </ChartCard>}
        <ChartCard title="Recent activity" note="Who did what, newest first.">
          {d.recent.length === 0 ? <p className="text-sm text-gray-500">Nothing yet.</p> : (
            <ul className="m-0 p-0 list-none divide-y divide-gray-100">
              {d.recent.map(e => (
                <li key={e.id} className="py-2 flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0"><span className="text-gray-800">{e.text}</span><span className="block text-xs text-gray-500 truncate">{e.who}</span></span>
                  <span className="text-xs text-gray-500 shrink-0">{timeAgo(e.when)}</span>
                </li>
              ))}
            </ul>
          )}
          <Link href="/admin/activity" className="inline-block mt-3 text-sm text-azure hover:underline">All activity</Link>
        </ChartCard>
      </div>
    </Shell>
  );
}
