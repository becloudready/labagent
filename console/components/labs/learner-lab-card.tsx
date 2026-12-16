import { Card, CardContent } from '@/components/ui/card';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { CopyField } from '@/components/labs/copy-field';
import { LabActions } from '@/components/labs/lab-actions';
import { CopyLoginLinkButton, OpenLabButton } from '@/components/labs/open-lab-button';
import { TimeLeft } from '@/components/time-left';
import { GPU_LAB } from '@/lib/gpu';
import type { MyClassLab } from '@/lib/services/my-classes';

/**
 * One lab of a learner's class. It answers one question: how do I get in? Before the trainer starts the lab it says so,
 * and once it runs it shows the address, user, command or link that applies to this kind of lab.
 */
export function LearnerLabCard({ item, classEnded = false }: { item: MyClassLab; classEnded?: boolean }) {
  const { lab, state, instance: i, credentialId, url } = item;
  const gpu = lab.slug === GPU_LAB;
  return (
    <Card><CardContent className="p-5"><section aria-label={lab.title} className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-semibold text-gray-900">{lab.title}</h3>
        {state === 'not_started' ? <Badge>Not started</Badge>
          : state === 'finished' ? <Badge>Ended</Badge>
          : <StatusBadge status={i?.status ?? 'queued'} />}
      </div>
      {state === 'ready' && i && (
        <>
          {url && <CopyField label={gpu ? 'JupyterLab address' : 'Lab address'} value={url} />}
          {url && gpu && <p className="text-xs text-gray-500 -mt-1">This address alone shows a login page. Use Open, or Copy sign-in link: both include your login.</p>}
          {!url && i.ip && <CopyField label="IP address" value={i.ip} />}
          {!url && i.ip && i.ssh_user && <CopyField label="Sign in as" value={i.ssh_user} />}
          {!url && i.ip && i.ssh_user && <CopyField label="Command" value={`ssh ${i.ssh_user}@${i.ip}`} />}
          <div className="flex flex-wrap items-center gap-2">
            {url && (gpu
              // The link is the login: this fetches the person's own token and opens it. A plain link would arrive without one.
              ? (credentialId ? <><OpenLabButton credentialId={credentialId} url={url} label={lab.title} /><CopyLoginLinkButton credentialId={credentialId} url={url} /></> : <span className="text-xs text-gray-500">No lab for you in this session</span>)
              : <a href={url} target="_blank" rel="noopener noreferrer" className="text-sm text-azure hover:underline">Open the lab</a>)}
            {!gpu && <LabActions id={i.id} status={i.status} credentialId={credentialId} destroying={false} canExtend={false} canManage={false} showLog={false} label={lab.title} />}
          </div>
          {!url && !i.ip && <p className="text-sm text-gray-500">The lab is running but has no address to show yet. Ask your trainer.</p>}
          <p className="text-xs text-gray-500">Available until <TimeLeft expiresAt={i.expires_at} /></p>
        </>
      )}
      {state === 'preparing' && <p className="text-sm text-gray-600">Your lab is being prepared. This page updates by itself.</p>}
      {state === 'failed' && <p className="text-sm text-gray-600">This lab did not start. Tell your trainer.</p>}
      {state === 'finished' && <p className="text-sm text-gray-600">This lab has been shut down. Ask your trainer if you still need it.</p>}
      {state === 'not_started' && (
        <p className="text-sm text-gray-600">
          {classEnded ? 'This cohort has ended.' : 'Your trainer has not started this lab yet. How to sign in appears here when it is ready. Reload this page to check.'}
        </p>
      )}
    </section></CardContent></Card>
  );
}
