// The result envelope from labagent (docs/job-contract.md in the labagent repo). Treated as untrusted input.
export interface Envelope {
  run_id?: string | null; command: string; mode?: string; cohort?: string | null;
  status: 'ok' | 'partial' | 'failed';
  summary?: {
    outputs?: {
      learners?: Record<string, { url?: string | null }>; labs?: Record<string, { url?: string | null }>; host?: string; app_url?: string; url?: string; hourly_cents?: number;
      cloud?: string; ip?: string; public_ip?: string; ssh_user?: string; workspace_url?: string;      // where the lab runs, and how a learner gets in
      ssh_key_id?: string; ssh_key_name?: string; ssh_key_fingerprint?: string; ssh_key_verified?: boolean;    // GPU labs: which key logged in (public facts only)
    };
    /** A launch that failed says what it did about anything billable it had rented. 'deleted' and 'nothing' mean nothing is left running. */
    cleanup?: { action?: 'deleted' | 'nothing' | 'kept' | 'failed' | string; host_id?: string | null; detail?: string };
  } & Record<string, unknown>;
  items?: Array<Record<string, unknown>>; pending?: Array<Record<string, unknown>>; warnings?: string[];
  secrets?: Array<{ user: string; kind: string; ciphertext: string }>;
  error?: string | null;
}

export function parseEnvelope(raw: unknown): Envelope {
  const o = raw as Partial<Envelope> | null;
  if (!o || typeof o !== 'object' || !['ok', 'partial', 'failed'].includes(o.status as string) || typeof o.command !== 'string') {
    throw new Error('not a labagent result envelope');
  }
  const secrets = Array.isArray(o.secrets) ? o.secrets.filter(s => s && typeof s.user === 'string' && typeof s.ciphertext === 'string') : [];
  return { ...(o as Envelope), secrets };
}

/** What may be stored in jobs.result: the envelope without secrets. Ciphertext goes to the credentials table instead. */
export function storableEnvelope(env: Envelope): Omit<Envelope, 'secrets'> & { secrets_count: number } {
  const { secrets, ...rest } = env;
  return { ...rest, secrets_count: secrets?.length ?? 0 };
}
