// The environment labagent runs with. An allow-list, so the console's own secrets (session key, the private key that opens every stored
// password, the admin password, mail and Turnstile keys) never reach a child process or anything it starts.
const EXACT = new Set([
  'PATH', 'HOME', 'USER', 'LANG', 'TZ', 'TMPDIR', 'TERM',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE',
]);
// Cloud logins and labagent's own settings. A cloud whose variables are absent is simply not offered by labagent.
const PREFIXES = ['LC_', 'LABAGENT_', 'AWS_', 'SHADEFORM_', 'LAMBDA_', 'NEBIUS_', 'RUNPOD_', 'DATABRICKS_', 'ARM_', 'AZURE_', 'MODAL_', 'TF_', 'GROQ_', 'OPENAI_'];
// Never passed, whatever the prefix rules say.
const NEVER = new Set(['JWT_SECRET', 'CREDENTIALS_PRIVATE_KEY', 'CONSOLE_ADMIN_PASSWORD', 'RESEND_API_KEY', 'TURNSTILE_SECRET_KEY']);

export function childEnv(env: Record<string, string | undefined> = process.env): NodeJS.ProcessEnv {
  const out = {} as NodeJS.ProcessEnv;
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || NEVER.has(k)) continue;
    if (EXACT.has(k) || PREFIXES.some(p => k.startsWith(p))) out[k] = v;
  }
  out.NO_COLOR = '1';        // plain output in the stored log
  out.PYTHONUNBUFFERED = '1'; // each line reaches the live log as it is written
  return out;
}
