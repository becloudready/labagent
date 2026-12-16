import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { GpuKeyForm } from '@/components/gpu/gpu-key-form';
import type { GpuKeyPanel as Panel } from '@/lib/services/gpu-key';
import { formatDateTime } from '@/lib/utils';

const SOURCE: Record<Panel['key']['source'], string> = { setting: 'set on this page', env: 'from GPU_SSH_KEY_ID', none: 'shared key' };

/**
 * Admins only. Which SSH key GPU launches log in with, so a failed login can be traced without reading logs.
 * It shows ids, names and fingerprints of a PUBLIC key. The private half is never in the console.
 */
export function GpuKeyPanel({ panel }: { panel: Panel }) {
  const { key, lastCheck: last, envKeyId } = panel;
  return (
    <section aria-label="SSH key" className="mt-8">
    <Card>
      <CardContent className="p-5 flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold">SSH key</h2>
          <Badge variant={key.id ? 'warning' : 'success'}>{key.id ? 'pinned by id' : 'shared key'}</Badge>
        </div>
        <p className="text-sm text-gray-600">
          GPU machines are logged in to with one key made only for GPU labs, the same on every cloud. It is not a cloud account&apos;s default key and not anyone&apos;s own key.
          Before a launch rents anything, LabAgent finds that key in the cloud account by the fingerprint of the private key file on the console&apos;s machine, so a missing or wrong key is caught for free.
        </p>

        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[11rem_1fr]">
          <dt className="text-gray-500">Key in use</dt>
          <dd>{key.id
            ? <><code className="font-mono">{key.id}</code> <span className="text-gray-500">({SOURCE[key.source]}; this id only exists in one cloud account)</span></>
            : <span>The shared key on the console&apos;s machine <span className="text-gray-500">(no id to copy: found in each cloud by its fingerprint)</span></span>}</dd>
          {key.source === 'setting' && envKeyId && envKeyId !== key.id && (<>
            <dt className="text-gray-500">Environment value</dt><dd><code className="font-mono">{envKeyId}</code> <span className="text-gray-500">(ignored while one is set here)</span></dd></>)}
          <dt className="text-gray-500">Last used</dt>
          <dd>
            {!last ? <span className="text-gray-500">No launch has used the key yet.</span> : (
              <div className="flex flex-col gap-1">
                <span>{formatDateTime(last.at)}: <span className="font-medium">{last.name ?? 'a key'}</span> <code className="font-mono text-xs">{last.keyId}</code></span>
                {last.fingerprint && <code className="font-mono text-xs break-all text-gray-600">{last.fingerprint}</code>}
                <span className={last.verified ? 'text-green-700' : 'text-amber-700'}>
                  {last.verified ? 'The private key file on the runner matched this key.' : 'The private key file could not be compared with this key.'}
                </span>
              </div>
            )}
          </dd>
        </dl>

        <GpuKeyForm current={key.source === 'setting' ? key.id : null} />

        <details className="text-sm text-gray-600">
          <summary className="cursor-pointer text-gray-700">How to set up the key</summary>
          <ol className="list-decimal ml-5 mt-2 flex flex-col gap-1">
            <li>On a machine with labagent and an API key for each cloud: <code className="font-mono">labagent compute ssh-key-add --cloud all --name labagent</code>. It makes ONE key file (kept apart from your own <code className="font-mono">~/.ssh</code>) and adds only its public half to every cloud that has an API key.</li>
            <li>Run <code className="font-mono">./labagent-console up</code> again: it copies that key from <code className="font-mono">~/.labagent/keys</code>. That is all: nothing to paste here.</li>
            <li>Only to pin one particular key, use the box above. Key ids differ per cloud, so leave it empty when more than one cloud is in use. To list the keys in an account with their fingerprints: <code className="font-mono">labagent compute ssh-keys --cloud &lt;cloud&gt;</code>.</li>
          </ol>
        </details>
      </CardContent>
    </Card>
    </section>
  );
}
