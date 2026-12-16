// The background loops of one console process: the job worker and the cleanup sweep. Started once from instrumentation.ts.
// A lock file in the data directory keeps a second process on the same data from running jobs at the same time.
import fs from 'fs';
import path from 'path';
import { runCleanup } from '@/lib/cron/cleanup';
import { recover, runNext, type WorkerOptions } from './run';
import { teardownTick } from './teardown';

interface State { started: boolean; busy: boolean; timers: NodeJS.Timeout[] }
const g = globalThis as typeof globalThis & { __labagentWorker?: State };
const state: State = (g.__labagentWorker ??= { started: false, busy: false, timers: [] });

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** Take <dir>/worker.lock, or throw if a live process holds it. A lock left by a dead process is taken over. */
export function takeLock(dir: string): void {
  const file = path.join(dir, 'worker.lock');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 }); return; }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const pid = Number(fs.readFileSync(file, 'utf-8'));
      if (pid === process.pid) return;
      if (Number.isInteger(pid) && pid > 0 && alive(pid)) throw new Error(`another console process (pid ${pid}) is running jobs on ${dir}`);
      fs.rmSync(file, { force: true });
    }
  }
  throw new Error(`could not take ${file}`);
}

/** Run every waiting job, one after another. Never two at once: a second call while one is running returns at once. */
export async function drain(o: WorkerOptions = {}): Promise<number> {
  if (state.busy) return 0;
  state.busy = true;
  let n = 0;
  try { while (await runNext(o)) n++; }
  finally { state.busy = false; }
  return n;
}

export async function startLoops(o: WorkerOptions & { dataDir: string; pollMs?: number; cleanupMin?: number } ): Promise<void> {
  if (state.started) return;
  takeLock(o.dataDir);
  state.started = true;
  const rec = await recover(o);
  if (rec.requeued || rec.failed || rec.dispatched) console.log(`labagent console: after restart ${rec.requeued} destroy job(s) requeued, ${rec.failed} failed, ${rec.dispatched} dispatched`);
  const tick = () => {
    teardownTick(o.dataDir)
      .then(() => drain(o))
      .catch(e => console.error('job worker:', (e as Error).message));
  };
  const sweep = () => { runCleanup().catch(e => console.error('cleanup:', (e as Error).message)); };
  state.timers.push(setInterval(tick, o.pollMs ?? 2000));
  state.timers.push(setInterval(sweep, (o.cleanupMin ?? 10) * 60_000));
  tick();
  sweep();
}
