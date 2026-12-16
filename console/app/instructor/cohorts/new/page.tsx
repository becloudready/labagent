import { redirect } from 'next/navigation';
import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { CohortForm } from '@/components/cohorts/cohort-form';
import { homeFor, requirePage } from '@/lib/session-page';
import { COHORTS_ENABLED } from '@/lib/features';
import { listLabs } from '@/lib/services/labs';

export const dynamic = 'force-dynamic';

export default async function NewCohort() {
  const me = await requirePage(['instructor', 'admin']);
  if (!COHORTS_ENABLED) redirect(homeFor(me.cRole, me.role));                     // cohorts are switched off (lib/features.ts)
  const labs = await listLabs();
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(" ")}>
      <h1 className="text-xl font-semibold mb-5">New cohort</h1>
      {labs.length === 0 ? <Empty title="No labs to choose from" hint="An admin needs to sync the lab list from labagent first." />
        : <CohortForm labs={labs.map(l => ({ slug: l.slug, title: l.title, platforms: l.platforms }))} />}
    </Shell>
  );
}
