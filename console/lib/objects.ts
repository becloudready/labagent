// Job logs and result files, as plain files under CONSOLE_OBJECT_DIR (default: <data dir>/objects). Keys are made here, never taken from a client.
// Without a directory (unit tests) objects stay in memory.
import fs from 'fs';
import path from 'path';

const memory = new Map<string, string>();
const KEY = /^[a-z0-9-]+(\/[a-z0-9.-]+)*$/i;

function dir(): string | null {
  if (process.env.CONSOLE_OBJECT_DIR) return process.env.CONSOLE_OBJECT_DIR;
  if (process.env.CONSOLE_DATA_DIR) return path.join(process.env.CONSOLE_DATA_DIR, 'objects');
  return null;
}

/** The file for a key. Refuses anything that could leave the directory (.., absolute paths, odd characters). */
export function objectPath(root: string, key: string): string {
  if (!KEY.test(key) || key.split('/').some(p => p === '..' || p === '.')) throw new Error('bad object key');
  const file = path.resolve(/* turbopackIgnore: true */ root, key);      // a runtime directory: not part of the build
  if (!file.startsWith(path.resolve(root) + path.sep)) throw new Error('bad object key');
  return file;
}

export function jobLogKey(jobId: string): string {
  return `jobs/${jobId}/log.txt`;
}

export function jobResultKey(jobId: string): string {
  return `jobs/${jobId}/result.json`;
}

export async function putText(key: string, body: string): Promise<void> {
  const root = dir();
  if (!root) { memory.set(key, body); return; }
  const file = objectPath(root, key);
  await fs.promises.mkdir(/* turbopackIgnore: true */ path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.promises.writeFile(/* turbopackIgnore: true */ tmp, body, { mode: 0o600 });
  await fs.promises.rename(/* turbopackIgnore: true */ tmp, file);       // a reader never sees half a file
}

export async function getText(key: string): Promise<string | null> {
  const root = dir();
  if (!root) return memory.get(key) ?? null;
  try { return await fs.promises.readFile(/* turbopackIgnore: true */ objectPath(root, key), 'utf-8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
}

export async function deleteObject(key: string): Promise<void> {
  const root = dir();
  if (!root) { memory.delete(key); return; }
  await fs.promises.rm(/* turbopackIgnore: true */ objectPath(root, key), { force: true });
}
