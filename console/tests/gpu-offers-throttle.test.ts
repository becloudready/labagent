import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// Every inventory run calls every provider's API. A page reloaded in a loop must not become a labagent process per request.
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('asking the providers', () => {
  it('runs labagent once for requests at the same moment, and a "fresh" request reuses a list a few seconds old', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fake-offers-'));
    const bin = join(dir, 'labagent'), count = join(dir, 'runs');
    writeFileSync(count, '');
    writeFileSync(bin, `#!/bin/sh\necho run >> "${count}"\nsleep 0.3\necho '{"status":"ok","cloud":"shadeform","fetched_at":"2026-12-16T00:00:00Z","offers":[]}'\n`);
    chmodSync(bin, 0o755);
    vi.stubEnv('LABAGENT_BIN', bin);
    const { findInventory } = await import('@/lib/gpu-offers');
    const all = await Promise.all([findInventory(true), findInventory(true), findInventory(true), findInventory()]);
    for (const x of all) expect(x).toEqual(all[0]);
    expect(readFileSync(count, 'utf-8').trim().split('\n')).toHaveLength(1);
    await findInventory(true);                                  // under 20 seconds old: no new run
    expect(readFileSync(count, 'utf-8').trim().split('\n')).toHaveLength(1);
  });
});
