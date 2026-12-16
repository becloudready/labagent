// The SSH key GPU launches log in with. It is its own key: made only for this, never the cloud account's default key and never a key from
// anyone's laptop, and ONE key serves every cloud (`labagent compute ssh-key-add --cloud all`). The private half is a file on the console's machine (LABAGENT_SSH_KEY_FILE).
// By default the console holds nothing about it: labagent finds the key in the cloud account by the fingerprint of that private file, and checks
// before it rents anything. An admin can still pin a key by id here, which is then sent as an override (ids differ per cloud, so only use it with one).
import { execute, query, queryFirst } from '@/lib/db';
import { recordEvent } from '@/lib/events';
import { GPU_LAB } from '@/lib/gpu';
import type { Actor } from '@/lib/permissions';
import type { Job } from '@/lib/types';
import { nowIso } from '@/lib/utils';
import { ServiceError } from './errors';

const SETTING = 'gpu_ssh_key_id';
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export interface GpuKey { id: string | null; source: 'setting' | 'env' | 'none' }

/** The key id to pin: what an admin set on the page, else GPU_SSH_KEY_ID from the environment, else none, meaning the shared key found by fingerprint. */
export async function getGpuKey(env: Record<string, string | undefined> = process.env): Promise<GpuKey> {
  const row = await queryFirst<{ value: string }>('SELECT value FROM settings WHERE key = ?', [SETTING]);
  if (row?.value) return { id: row.value, source: 'setting' };
  const fromEnv = (env.GPU_SSH_KEY_ID ?? '').trim();
  return fromEnv && KEY_ID.test(fromEnv) ? { id: fromEnv, source: 'env' } : { id: null, source: 'none' };
}

/** Admins only. An empty id removes the setting, so GPU_SSH_KEY_ID (if any) applies again. */
export async function setGpuKey(actor: Actor, keyId: unknown): Promise<GpuKey> {
  if (actor.cRole !== 'admin') throw new ServiceError('Only an admin can change the GPU SSH key.', 403);
  const id = String(keyId ?? '').trim();
  if (id && !KEY_ID.test(id)) throw new ServiceError('That is not a key id. Copy it from `labagent compute ssh-keys --cloud <cloud>`: letters, digits, dots, dashes, at most 80.', 400);
  const before = (await getGpuKey()).id;
  if (id) {
    await execute(
      `INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      [SETTING, id, actor.id, nowIso()]);
  } else {
    await execute('DELETE FROM settings WHERE key = ?', [SETTING]);
  }
  const now = await getGpuKey();
  await recordEvent(actor, 'gpu.key.set', 'setting', SETTING, { from: before, to: now.id, source: now.source });
  return now;
}

/** What the newest launch that used a key said about it, as labagent reported it. Key facts only: why a launch failed is in that session's log. */
export interface KeyCheck {
  at: string;
  keyId: string; name: string | null; fingerprint: string | null;
  /** true: the private file was compared with the key in the cloud account and matched. false: it could not be compared. */
  verified: boolean;
}

export interface GpuKeyPanel { key: GpuKey; envKeyId: string | null; lastCheck: KeyCheck | null }

type Outputs = { ssh_key_id?: unknown; ssh_key_name?: unknown; ssh_key_fingerprint?: unknown; ssh_key_verified?: unknown };
const text = (v: unknown, max = 200) => (typeof v === 'string' && v ? v.slice(0, max) : null);

/** Admins only: everything needed to troubleshoot the key. Nothing here is secret: an id, a name and a fingerprint of a PUBLIC key. */
export async function gpuKeyPanel(actor: Actor): Promise<GpuKeyPanel | null> {
  if (actor.cRole !== 'admin') return null;
  const [key, jobs] = await Promise.all([
    getGpuKey(),
    query<Pick<Job, 'result' | 'finished_at' | 'updated_at'>>(
      `SELECT j.result, j.finished_at, j.updated_at FROM jobs j JOIN instances i ON i.id = j.instance_id
       WHERE j.type = 'launch' AND i.lab_slug = ? AND j.result IS NOT NULL ORDER BY j.created_at DESC LIMIT 20`, [GPU_LAB]),
  ]);
  const envId = (process.env.GPU_SSH_KEY_ID ?? '').trim();
  let lastCheck: KeyCheck | null = null;
  for (const j of jobs) {                                        // the newest launch that got far enough to use a key
    let o: Outputs = {};
    try { o = (JSON.parse(j.result ?? '{}') as { summary?: { outputs?: Outputs } }).summary?.outputs ?? {}; } catch { continue; }
    const keyId = text(o.ssh_key_id);
    if (!keyId) continue;
    lastCheck = { at: j.finished_at ?? j.updated_at, keyId, name: text(o.ssh_key_name), fingerprint: text(o.ssh_key_fingerprint), verified: o.ssh_key_verified === true };
    break;
  }
  return { key, envKeyId: KEY_ID.test(envId) ? envId : null, lastCheck };
}
