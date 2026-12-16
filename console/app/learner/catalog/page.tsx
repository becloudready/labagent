import { redirect } from 'next/navigation';
import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { LaunchCard, type CardLab, type Choice } from '@/components/labs/launch-card';
import { query } from '@/lib/db';
import { rateFor } from '@/lib/cost';
import { requirePage } from '@/lib/session-page';
import { listLabs } from '@/lib/services/labs';
import { cohortState } from '@/lib/services/cohorts';
import { cohortLabs } from '@/lib/services/cohort-labs';
import type { Cohort } from '@/lib/types';
import { GPU_LAB } from '@/lib/gpu';

export const dynamic = 'force-dynamic';

export default async function Catalog() {
  const me = await requirePage(['learner', 'instructor', 'admin']);
  if (me.cRole === 'learner') redirect('/learner/labs');         // learners only see how to sign in to their labs; trainers start them
  const labs = (await listLabs()).filter(l => l.slug !== GPU_LAB);       // GPU labs have their own page
  // Cohorts this person is enrolled in and that are running now: they launch inside the cohort, with its platform and caps.
  const cohorts = await query<Cohort>(
    `SELECT c.* FROM cohorts c JOIN enrollments e ON e.cohort_id = c.id WHERE e.learner_id = ? AND c.status != 'ended'`, [me.id]);
  const open = cohorts.filter(c => cohortState(c) === 'active');
  // A class can have several labs, each on its own platform.
  const classLabs = new Map(await Promise.all(open.map(async c => [c.id, await cohortLabs(c.id)] as const)));
  const gpuClasses = open.filter(c => classLabs.get(c.id)?.some(l => l.slug === GPU_LAB));

  const cards: CardLab[] = labs.map(l => {
    const choices: Choice[] = open.flatMap(c => {
      const inClass = classLabs.get(c.id)?.find(x => x.slug === l.slug);
      return inClass ? [{ key: `c:${c.id}`, label: `Cohort ${c.name} (${inClass.platform}, up to ${c.max_hours_per_session}h)`, platform: inClass.platform, cohortId: c.id }] : [];
    });
    // Outside a cohort learners may only start free platforms: there is no budget cap to protect.
    for (const p of l.platforms) if (me.cRole !== 'learner' || rateFor(p) === 0) choices.push({ key: `p:${p}`, label: `On ${p}`, platform: p, cohortId: null });
    return { slug: l.slug, title: l.title, summary: l.summary, cost_tier: l.cost_tier, choices };
  });

  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(" ")}>
      <h1 className="text-xl font-semibold mb-1">Templates</h1>
      <p className="text-sm text-gray-500 mb-5">Pick a lab and launch it. Your cohorts and labs are under My cohorts.</p>
      {gpuClasses.length > 0 && (
        <div className="mb-5 rounded-xl border border-azure/30 bg-azure-50 px-4 py-3 text-sm text-gray-700">
          Your trainer starts the GPU lab for {gpuClasses.map(c => c.name).join(', ')}. When it is running, your own link is under <a href="/learner/labs" className="text-azure hover:underline">My cohorts</a>.
        </div>
      )}
      {cards.length === 0
        ? <Empty title="No labs yet" hint="An admin needs to sync the lab list from labagent." />
        : <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{cards.map(c => <LaunchCard key={c.slug} lab={c} />)}</div>}
    </Shell>
  );
}
