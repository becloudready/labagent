// Email to students, sent through Resend (https://resend.com). On only when both values are set, so local development and tests send nothing.
//   RESEND_API_KEY   secret, in labagent.env. Make it "Sending access" only, restricted to the one sending domain.
//   EMAIL_FROM       e.g. "LabAgent <no-reply@labs.example.com>" (labagent.env). The address must be on a domain verified in Resend.
// A password goes into an email exactly once, at the moment it is made; it is never stored or logged in plain text.
type Env = Record<string, string | undefined>;

export const emailOn = (env: Env = process.env): boolean => !!(env.RESEND_API_KEY && env.EMAIL_FROM);

export interface Mail { to: string; subject: string; text: string; html: string }
export interface Sent { ok: boolean; error?: string }

/** Sends one email. Never throws: a failure comes back as { ok: false, error } in words an admin can act on. */
export async function sendEmail(mail: Mail, env: Env = process.env, fetcher: typeof fetch = fetch): Promise<Sent> {
  if (!emailOn(env)) return { ok: false, error: 'Email is not set up on this console.' };
  try {
    const res = await fetcher('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'User-Agent': 'labagent-console/1.0' },   // Resend refuses a request with no User-Agent
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true };
    const body = await res.json().catch(() => ({})) as { name?: string; message?: string };
    if (res.status === 429) return { ok: false, error: body.name === 'rate_limit_exceeded' ? 'The mail service is busy. Try again in a moment.' : 'The mail service limit for today or this month is used up.' };
    return { ok: false, error: `The mail service refused it (${res.status}${body.message ? `: ${String(body.message).slice(0, 140)}` : ''}).` };
  } catch { return { ok: false, error: 'The mail service could not be reached.' }; }
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** The message that gives a student their sign-in. `url` is the console's address; left out when unknown. */
export function signInMail(to: string, name: string, password: string, url: string | null): Mail {
  const hello = name ? `Hi ${name},` : 'Hi,';
  const where = url ? `${url}/login` : null;
  const text = [hello, '', 'Your lab sign-in is ready.', '', ...(where ? [`Sign in at: ${where}`] : []), `Email: ${to}`, `Password: ${password}`, '',
    'After you sign in you will see the labs assigned to you. If this password stops working, ask your instructor for a new one.', '', 'LabAgent by beCloudReady'].join('\n');
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;color:#111">
<p>${esc(hello)}</p><p>Your lab sign-in is ready.</p>
<table cellpadding="0" cellspacing="0" style="border-collapse:collapse">${where ? `<tr><td style="padding:2px 12px 2px 0;color:#555">Sign in at</td><td><a href="${esc(where)}">${esc(where)}</a></td></tr>` : ''}
<tr><td style="padding:2px 12px 2px 0;color:#555">Email</td><td>${esc(to)}</td></tr>
<tr><td style="padding:2px 12px 2px 0;color:#555">Password</td><td style="font-family:ui-monospace,Menlo,Consolas,monospace;font-weight:600">${esc(password)}</td></tr></table>
<p>After you sign in you will see the labs assigned to you. If this password stops working, ask your instructor for a new one.</p>
<p style="color:#555">LabAgent by beCloudReady</p></div>`;
  return { to, subject: 'Your lab sign-in', text, html };
}
