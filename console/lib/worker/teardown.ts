// Shutting a console down safely: every machine it started is destroyed before the server goes away, so nothing keeps billing with nobody left to
// remove it. `labagent-console down` creates <data dir>/teardown.request; each worker tick then calls teardownTick(), which
//   1. fails launches that have not started yet (they never rent anything),
//   2. queues a destroy for every machine that may exist (idempotent: one open destroy per machine),
//   3. writes teardown.done once nothing is live and no job is open. The script waits for that file before it stops the container.
// A destroy that fails is retried after a minute, at most MAX_TRIES times per machine. After that the machine is listed in teardown.stuck (names and
// the reason only) and the console keeps running, so somebody can fix the cause (a key, a quota) and run the shutdown again.
import fs from 'fs';
import path from 'path';
import { query } from '@/lib/db';
import { applyResult } from '@/lib/jobs/service';
import { destroyInstances } from '@/lib/services/instances';
import type { Actor } from '@/lib/permissions';

const LIVE = "('queued','launching','running','idle','failed','stopped')";
export const SHUTDOWN_ACTOR: Actor = { id: 'system', email: 'system@localhost', cRole: 'admin' };

export const requestFile = (dataDir: string) => path.join(dataDir, 'teardown.request');
export const doneFile = (dataDir: string) => path.join(dataDir, 'teardown.done');
export const stuckFile = (dataDir: string) => path.join(dataDir, 'teardown.stuck');
export const MAX_TRIES = 3;
const RETRY_AFTER_MS = 60_000;

export async function teardownState(): Promise<{ live: number; open: number }> {
  const live = await query<{ id: string }>(`SELECT id FROM instances WHERE status IN ${LIVE}`);
  const open = await query<{ id: string }>("SELECT id FROM jobs WHERE status IN ('queued','submitted','running')");
  return { live: live.length, open: open.length };
}

/** One step of a requested shutdown. Returns true when it is finished. */
export async function teardownTick(dataDir: string): Promise<boolean> {
  if (!fs.existsSync(requestFile(dataDir))) return false;
  for (const j of await query<{ id: string }>("SELECT id FROM jobs WHERE type = 'launch' AND status IN ('queued','submitted') AND fetched_at IS NULL")) {
    await applyResult(j.id, { command: 'launch', run_id: j.id, status: 'failed', error: 'the console is shutting down', summary: { cleanup: { action: 'nothing' } } });
  }
  // When the shutdown started, by the same clock as the jobs' created_at: written into the request file on the first tick (the file's own
  // timestamp comes from another clock and can run ahead of it).
  let since = fs.readFileSync(requestFile(dataDir), 'utf-8').trim();
  if (!/^\d{4}-\d\d-\d\dT/.test(since)) { since = new Date().toISOString(); fs.writeFileSync(requestFile(dataDir), since, { mode: 0o600 }); }
  const live = await query<{ id: string; labagent_name: string; tries: number; last: string | null; open: number; error: string | null }>(
    `SELECT i.id, i.labagent_name,
       (SELECT COUNT(*) FROM jobs j WHERE j.instance_id = i.id AND j.type = 'destroy' AND j.status = 'failed' AND j.created_at >= ?) AS tries,
       (SELECT MAX(j.finished_at) FROM jobs j WHERE j.instance_id = i.id AND j.type = 'destroy' AND j.status = 'failed') AS last,
       (SELECT COUNT(*) FROM jobs j WHERE j.instance_id = i.id AND j.status IN ('queued','submitted','running')) AS open,
       (SELECT json_extract(j.result, '$.error') FROM jobs j WHERE j.instance_id = i.id AND j.type = 'destroy' AND j.status = 'failed' ORDER BY j.created_at DESC LIMIT 1) AS error
     FROM instances i WHERE i.status IN ${LIVE} ORDER BY i.created_at`, [since]);
  const now = Date.now();
  const stuck = live.filter(r => !r.open && r.tries >= MAX_TRIES);
  const due = live.filter(r => !r.open && r.tries < MAX_TRIES && (!r.last || now - Date.parse(r.last) >= RETRY_AFTER_MS)).map(r => r.id);
  if (due.length) await destroyInstances(SHUTDOWN_ACTOR, due);
  if (stuck.length && stuck.length === live.filter(r => !r.open).length && !due.length) {
    fs.writeFileSync(stuckFile(dataDir), stuck.map(r => `${r.labagent_name}: ${(r.error ?? 'destroy failed').slice(0, 300)}`).join('\n') + '\n', { mode: 0o600 });
  } else fs.rmSync(stuckFile(dataDir), { force: true });
  const s = await teardownState();
  if (s.live === 0 && s.open === 0) { fs.writeFileSync(doneFile(dataDir), new Date().toISOString(), { mode: 0o600 }); return true; }
  return false;
}

/** While a shutdown is under way, no new machine may be started. */
export function shuttingDown(dataDir = process.env.CONSOLE_DATA_DIR): boolean {
  return !!dataDir && fs.existsSync(requestFile(dataDir));
}
