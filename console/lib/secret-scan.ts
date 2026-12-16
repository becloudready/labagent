// Patterns that must never be stored in a job result, log or event. Used to scrub on the way in and to test the database afterwards.
export const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { name: 'password assignment', re: /\b(pass(?:word|wd)?|pwd)(["']?\s*[:=]\s*["']?)(?!\[removed\])[^\s"',}]{3,}/gi },
  { name: 'bearer token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { name: 'provider key', re: /\b(?:gsk_|dapi|ghp_|gho_|ghs_|github_pat_|sk-ant-|sk-)[A-Za-z0-9_-]{16,}/g },
  { name: 'aws access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
];

export function findSecrets(text: string): string[] {
  return SECRET_PATTERNS.filter(p => { p.re.lastIndex = 0; return p.re.test(text); }).map(p => p.name);
}

/** Replace anything that looks like a secret. Returns the clean text and which kinds were found, so the caller can record that it happened. */
export function scrubText(text: string): { text: string; found: string[] } {
  const found: string[] = [];
  let out = text;
  for (const p of SECRET_PATTERNS) {
    p.re.lastIndex = 0;
    if (!p.re.test(out)) continue;
    found.push(p.name);
    p.re.lastIndex = 0;
    out = p.name === 'password assignment' ? out.replace(p.re, (_m, k: string, sep: string) => `${k}${sep}[removed]`) : out.replace(p.re, '[removed]');
  }
  return { text: out, found };
}
