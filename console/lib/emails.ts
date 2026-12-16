export const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** Emails from a pasted list or a CSV: split on commas, semicolons, whitespace; any column may hold them, other cells are ignored. */
export function parseEmails(text: string): { emails: string[]; invalid: string[] } {
  const seen = new Set<string>(), invalid: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const raw of line.split(/[,;\s]+/)) {
      const t = raw.trim().replace(/^["']|["']$/g, '').toLowerCase();
      if (!t) continue;
      if (EMAIL.test(t)) seen.add(t);
      else if (t.includes('@') || /^[a-z]+@/.test(t)) invalid.push(t);       // headers like "name" or "email" are ignored, near-misses are reported
    }
  }
  return { emails: [...seen], invalid };
}
