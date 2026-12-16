// The console is part of a public repository: no deployment's ids, domains, keys or settings in any file it tracks.
// The repository-wide check (scripts/check_no_pii.py at the root) covers emails, account ids, UUIDs and key material; this adds what is specific to the console.
import { describe, it, expect } from 'vitest';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const tracked = execSync('git ls-files --cached --others --exclude-standard .', { encoding: 'utf8' }).split('\n').filter(Boolean);
const text = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const SELF = 'tests/repo-hygiene.test.ts';

describe('repo hygiene', () => {
  it('tracks no settings file other than the examples, and no database, key or job file', () => {
    const bad = tracked.filter(f => (/(^|\/)\.env(\.|$)/.test(f) && !f.endsWith('.env.example'))
      || (/(^|\/)labagent\.env$/.test(f))
      || /\.(sqlite|sqlite3|db|pem|key)$/.test(f)
      || /(^|\/)(job|result)\.json$/.test(f));
    expect(bad).toEqual([]);
  });

  it('holds no Turnstile site key, workers.dev account subdomain or real deployment domain', () => {
    const rules: [string, RegExp][] = [
      ['Turnstile site key', /0x4AAAA[A-Za-z0-9_-]{10,}/],
      ['workers.dev address with an account subdomain', /\b[a-z0-9-]+\.(?!example\b)[a-z0-9-]+\.workers\.dev\b/],
      ['a deployment domain', /becloudready\.com\b(?!\/)/],
    ];
    const hits: string[] = [];
    for (const f of tracked) {
      if (f === SELF || f === 'package-lock.json' || /\.(png|jpg|ico|xlsx|woff2?)$/.test(f)) continue;
      const t = text(f);
      for (const [name, re] of rules) if (re.test(t)) hits.push(`${f}: ${name}`);
    }
    expect(hits).toEqual([]);
  });
});
