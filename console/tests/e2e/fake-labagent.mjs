#!/usr/bin/env node
// A stand-in for `labagent run --job FILE --output FILE` used by the end-to-end test. Same contract, no cloud: it seals a password to the
// public key in the job with RSA-OAEP SHA-256, exactly as labagent does.
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicKey, publicEncrypt, constants } from 'node:crypto';

const args = process.argv.slice(2);
if (args[0] === 'packs') {        // `labagent packs --json`: the console loads its lab list with this at start
  process.stdout.write(readFileSync(new URL('./catalog.json', import.meta.url), 'utf-8'));
  process.exit(0);
}
if (args[0] === 'compute' && args[1] === 'offers') {        // `labagent compute offers --json`: the GPUs free now (inventory) and the machines the form shows
  const want = args.includes('--gpus') ? Number(args[args.indexOf('--gpus') + 1]) : null;
  const types = [{ gpu: 'H100', vram: 80, mig: 7, usd: 0.73, counts: [1, 2, 4, 8] }, { gpu: 'RTX5090', vram: 32, mig: null, usd: 0.4, counts: [1] }, { gpu: 'L40S', vram: 48, mig: null, usd: 0.9, counts: [1] }];
  const offers = [];
  for (const t of types) for (const n of t.counts) {
    if (want !== null && n !== want) continue;
    for (const [vendor, region, regionName, k] of [['scaleway', 'paris-france-1', 'France, Paris', 1], ['massedcompute', 'desmoines-usa-1', 'US, Des Moines, IA', 1.5]]) {
      const shape = n === 1 ? t.gpu : `${t.gpu}x${n}`;
      offers.push({ instance_type: shape, vendor, region, region_name: regionName, gpu_type: t.gpu, num_gpus: n, vram_gb: t.vram, vcpus: 20 * n, memory_gb: 128 * n, kind: 'vm',
        hourly_usd: Math.round(t.usd * k * n * 100) / 100, available: true, boot_seconds: 480, max_labs: t.mig ? t.mig * n : null,
        launch: { cloud: 'shadeform', instance_type: shape, vendor, region } });
    }
  }
  process.stdout.write(JSON.stringify({ schema: 'compute.offers/1', status: 'ok', cloud: 'shadeform', fetched_at: new Date().toISOString(), warnings: [], offers }));
  process.exit(0);
}
const job = JSON.parse(readFileSync(args[args.indexOf('--job') + 1], 'utf-8'));
const out = args[args.indexOf('--output') + 1];
let env;
if (job.command === 'launch' && job.pack === 'gpu-notebooks') {
  // What the real pack returns: one lab and one sealed token per learner, the price it found, and where.
  const labs = Array.from({ length: Number(job.params.labs) || 1 }, (_, i) => `lab-${String(i + 1).padStart(2, '0')}`);
  const key = createPublicKey(job.secrets_pubkey_pem);
  const seal = text => publicEncrypt({ key, oaepHash: 'sha256', padding: constants.RSA_PKCS1_OAEP_PADDING }, Buffer.from(text)).toString('base64');
  const keyId = job.params.ssh_key_id || 'shared-1';        // none sent: the runner's shared key, found in the account by its fingerprint
  const keyFacts = { ssh_key_id: keyId, ssh_key_name: 'labagent-console', ssh_key_fingerprint: 'SHA256:e2eFingerprint0000000000000000000000000000', ssh_key_verified: true };
  if (keyId === 'bad-key') {        // the private file is the other half of some other key: stopped before anything was rented
    env = { command: 'launch:gpu-notebooks', status: 'failed', run_id: job.run_id,
      error: "step 'preflight' failed: the SSH key file gpu (SHA256:aaa) is not the private half of key labagent-console (SHA256:bbb). Nothing was rented.", summary: { cleanup: { action: 'nothing' } } };
  } else if (keyId === 'stuck-key') {      // a VM was rented, ssh failed, and the delete failed too: the console must send its own destroy
    env = { command: 'launch:gpu-notebooks', status: 'failed', run_id: job.run_id, error: "step 'setup' failed: cannot log in to the VM over ssh",
      summary: { outputs: keyFacts, cleanup: { action: 'failed', host_id: 'inst-1', detail: 'cloud is down' } } };
  } else {
    env = { command: 'launch:gpu-notebooks', status: 'ok', run_id: job.run_id,
      summary: { outputs: { hourly_cents: 273, region: 'paris-france-1', ...keyFacts, labs: Object.fromEntries(labs.map(l => [l, { url: `http://127.0.0.1:9/${l}/lab` }])) } },
      secrets: labs.map(l => ({ user: l, kind: 'ide_password', ciphertext: seal('fake-token-' + l) })) };
  }
} else if (job.command === 'launch') {
  const labels = String(job.params.learners || '').split(',').filter(Boolean);
  const key = createPublicKey(job.secrets_pubkey_pem);
  const seal = text => publicEncrypt({ key, oaepHash: 'sha256', padding: constants.RSA_PKCS1_OAEP_PADDING }, Buffer.from(text)).toString('base64');
  env = { command: 'launch', status: 'ok', run_id: job.run_id,
    summary: { outputs: { learners: Object.fromEntries(labels.map(l => [l, { url: `http://127.0.0.1:9/${l}/` }])) } },
    secrets: labels.map(l => ({ user: l, kind: 'ide_password', ciphertext: seal('fake-pass-' + l) })) };
} else {
  env = { command: job.command, status: 'ok', run_id: job.run_id, summary: {} };
}
writeFileSync(out, JSON.stringify(env));
